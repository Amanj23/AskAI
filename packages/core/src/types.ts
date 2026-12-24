/**
 * Core contracts for Ask AI. Every package builds against these.
 * Change only with an explicit decision (see CLAUDE.md rule 12).
 * Design notes: docs/DESIGN.md.
 */
import type { z } from 'zod';

/* ------------------------------------------------------------------ */
/* Identifiers                                                         */
/* ------------------------------------------------------------------ */

/** "M01".."M50" */
export type ModuleId = `M${number}`;
/** "M28.A10" */
export type ActionId = `M${number}.A${number}`;
/** Entity collection name in the store, e.g. "contacts", "invoices". */
export type EntityName = string;
/** Store record id, e.g. "con_0042". */
export type RecordId = string;

/* ------------------------------------------------------------------ */
/* Clock & errors                                                      */
/* ------------------------------------------------------------------ */

export interface Clock {
  now(): Date;
  /** IANA zone used to resolve calendar dates, e.g. "Asia/Kolkata". */
  readonly timeZone: string;
}

export type ActionErrorCode =
  | 'VALIDATION'          // input failed schema or a business rule
  | 'NOT_FOUND'           // referenced record does not exist
  | 'CONFLICT'            // uniqueness / duplicate / already in target state
  | 'INVALID_TRANSITION'  // state machine forbids it
  | 'GUARD_FAILED'        // domain guard (e.g. invoice has payments)
  | 'PERMISSION'          // actor not allowed
  | 'TIMEOUT'             // injected or simulated
  | 'RATE_LIMITED'        // injected or simulated
  | 'INTERNAL';

export interface ActionErrorShape {
  code: ActionErrorCode;
  message: string;
  /** True only for transient failures (TIMEOUT, RATE_LIMITED). */
  retryable: boolean;
  details?: Record<string, unknown>;
}

export class ActionError extends Error implements ActionErrorShape {
  readonly code: ActionErrorCode;
  readonly retryable: boolean;
  readonly details?: Record<string, unknown>;
  constructor(code: ActionErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'ActionError';
    this.code = code;
    this.retryable = code === 'TIMEOUT' || code === 'RATE_LIMITED';
    if (details !== undefined) this.details = details;
  }
}

/* ------------------------------------------------------------------ */
/* Actions & modules                                                   */
/* ------------------------------------------------------------------ */

/** Declared risk. "Bulk" is not declared: it is computed at run time (count > threshold). */
export type RiskLevel = 'read' | 'write' | 'destructive' | 'external';

export type ActionKind =
  | 'get' | 'search' | 'create' | 'patch' | 'transition' | 'link' | 'unlink' | 'custom';

export interface ActorRef {
  userId: RecordId;
  name: string;
  role: string;
}

/**
 * What a handler receives besides its input.
 * TStore is the concrete store type (defined in @askai/store); core stays independent of it.
 */
export interface HandlerContext<TStore = unknown> {
  store: TStore;
  clock: Clock;
  actor: ActorRef;
  /** Idempotency key for writes: `${turnId}:${stepId}:${itemKey}`. Handlers that create records must honour it. */
  idempotencyKey?: string;
}

export interface ActionDef<I = unknown, O = unknown, TStore = unknown> {
  id: ActionId;
  moduleId: ModuleId;
  /** snake_case, unique within module, e.g. "list_overdue". */
  key: string;
  /** Exactly as in the catalog PDF, e.g. "List overdue invoices". */
  name: string;
  /** One or two sentences: what it does and when to use it (shown to the planner). */
  description: string;
  kind: ActionKind;
  risk: RiskLevel;
  /** Primary entity the action reads or writes. */
  entity: EntityName;
  input: z.ZodType<I>;
  output: z.ZodType<O>;
  /** Alternative phrasings for retrieval, e.g. ["write off invoice", "cancel invoice"]. */
  synonyms: string[];
  /** Overlap group tag, e.g. "send", "cancel", "assign_owner", "publish". */
  overlapGroup?: string;
  /** One line shown next to look-alikes: when to choose this one over them. */
  useWhen?: string;
  /** Lookup actions usually needed to fill this action's inputs. */
  needs?: ActionId[];
  /** True if re-running with the same idempotency key is safe (all reads; some writes). */
  idempotent: boolean;
  handler: (input: I, ctx: HandlerContext<TStore>) => Promise<O> | O;
}

export interface EntityFieldCard {
  name: string;
  type: 'string' | 'number' | 'boolean' | 'date' | 'datetime' | 'enum' | 'id' | 'string[]' | 'id[]' | 'object';
  enumValues?: string[];
  /** For id fields: the entity it points to. */
  ref?: EntityName;
  description?: string;
}

/** Compact schema shown to the planner so filters name real fields (DESIGN 4.1). */
export interface EntityCard {
  entity: EntityName;
  fields: EntityFieldCard[];
  sample: Record<string, unknown>;
  /** The fields a person recognises a record by, shown when asking "which one?" (never sent to a model as such). */
  display?: string[];
  /** Number fields holding minor currency units, formatted with the record's `currency` for people. */
  moneyFields?: string[];
}

export interface ModuleDef<TStore = unknown> {
  id: ModuleId;
  /** snake_case, e.g. "invoices". */
  key: string;
  /** Exactly as in the catalog PDF, e.g. "Invoices". */
  name: string;
  description: string;
  entity: EntityName;
  /** Allowed transitions for the primary entity, e.g. { draft: ['issued','void'] }. */
  stateMachine?: Record<string, string[]>;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any -- heterogeneous action I/O; each ActionDef is typed at definition
  actions: ActionDef<any, any, TStore>[];
}

export interface Registry<TStore = unknown> {
  modules(): ModuleDef<TStore>[];
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  action(id: ActionId): ActionDef<any, any, TStore> | undefined;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  actions(): ActionDef<any, any, TStore>[];
  entityCard(entity: EntityName): EntityCard | undefined;
  /** A readable name for the record an id field points at, used in clarification options. */
  refLabel?(field: string, id: string, ctx: HandlerContext<TStore>): string | undefined;
}

/* ------------------------------------------------------------------ */
/* Plan DSL                                                            */
/* ------------------------------------------------------------------ */

/**
 * Reference string resolved by code:
 *   "$s1"                    whole result of step s1
 *   "$s1.items[*].contactId" projection over a list result
 *   "$s1.count"              scalar
 *   "$item" / "$item.id"     current element inside forEach
 * Symbolic dates: "@now" "@today" "@tomorrow" "@lastWeek.start" "@lastWeek.end"
 *   "@thisWeek.start" "@thisWeek.end" "@today-15d" "@today+7d"
 * Templates in strings: "Follow up with {{item.name}}"
 */
export type Ref = string;

export type FilterOp =
  | 'eq' | 'neq' | 'in' | 'nin' | 'gt' | 'gte' | 'lt' | 'lte' | 'contains' | 'exists';

export interface FilterCond {
  field: string;
  op: FilterOp;
  /** Literal, Ref or symbolic date. */
  value?: unknown;
}

export interface ActionStep {
  id: string;
  action: ActionId;
  /** Literal values, Refs, symbolic dates and templates. */
  args: Record<string, unknown>;
  /** Run once per element of this list Ref; "$item" is the element. */
  forEach?: Ref;
  /** Explicit ordering beyond what Refs imply. */
  dependsOn?: string[];
  /**
   * "one": this lookup must match exactly one record (e.g. "Sarah" → one contact).
   * Zero or several matches stop execution and ask the user, with the matches as options.
   */
  expect?: 'one';
  /** One short line shown in the plan card. */
  label: string;
}

export type OpStep =
  | { id: string; op: 'filter'; from: Ref; where: FilterCond[]; label: string }
  | { id: string; op: 'exclude'; from: Ref; by: string; in: Ref[]; label: string }
  | { id: string; op: 'intersect'; from: Ref; by: string; with: Ref[]; label: string }
  | { id: string; op: 'pick'; from: Ref; fields: string[]; label: string }
  | { id: string; op: 'dedupe'; from: Ref; by: string; label: string }
  | { id: string; op: 'sort'; from: Ref; by: string; dir: 'asc' | 'desc'; label: string }
  | { id: string; op: 'limit'; from: Ref; n: number; label: string }
  | { id: string; op: 'group_count'; from: Ref; by: string; label: string }
  | { id: string; op: 'assign_round_robin'; items: Ref; to: Ref; as: string; label: string }
  | { id: string; op: 'if'; cond: FilterCond & { subject: Ref }; then: string[]; else?: string[]; label: string }
  | { id: string; op: 'replan'; after: string[]; reason: string; label: string };

export type PlanStep = ActionStep | OpStep;

export interface Plan {
  /** Short restatement of the user's goal, shown at the top of the plan card. */
  intent: string;
  steps: PlanStep[];
  /** What the reply should be, as the planner read the request. Asked for only with `readTemplates`. */
  answer?: 'count' | 'list' | 'text';
}

export type PlannerOutput =
  | { type: 'plan'; plan: Plan }
  | { type: 'clarify'; question: string; options?: string[]; missing: string[] }
  | { type: 'unsupported'; reason: string; nearest: ActionId[] }
  | { type: 'need_actions'; query: string };

/* ------------------------------------------------------------------ */
/* Execution                                                           */
/* ------------------------------------------------------------------ */

/** What flows between steps. Only count + preview may be shown to an LLM (CLAUDE.md rule 4). */
export interface ResultHandle {
  stepId: string;
  kind: 'list' | 'record' | 'scalar' | 'none';
  count: number;
  /** Matches in total, set only when a paged list holds fewer rows (`count`) than exist. */
  total?: number;
  /** Set when a step needed every match but the list is incomplete (paging cap or an explicit page limit). */
  truncated?: boolean;
  ids: RecordId[];
  /** At most 3 rows, trimmed to key fields. */
  preview: Record<string, unknown>[];
  /** Full data, for the executor and assertions only. */
  data: unknown;
}

export type StepStatus = 'pending' | 'running' | 'done' | 'failed' | 'skipped';

export interface StepResult {
  stepId: string;
  status: StepStatus;
  handle?: ResultHandle;
  error?: ActionErrorShape;
  /** For forEach steps. */
  items?: { key: string; status: 'done' | 'failed'; error?: ActionErrorShape; id?: RecordId }[];
  /** Why a step was skipped, e.g. "depends on s3 (failed)". */
  skippedBecause?: string;
  /** D-15: the action reported CONFLICT on a patch/link/unlink/transition, i.e. it was already in the desired state. */
  unchanged?: boolean;
  attempts: number;
  ms: number;
}

export interface LedgerEntry {
  turnId: string;
  stepId: string;
  actionId: ActionId;
  idempotencyKey: string;
  created: { entity: EntityName; id: RecordId }[];
  updated: { entity: EntityName; id: RecordId; before: Record<string, unknown>; after: Record<string, unknown> }[];
  deleted: { entity: EntityName; id: RecordId; before: Record<string, unknown> }[];
  /** Simulated external effects (outbox ids). */
  external: { channel: 'sms' | 'email' | 'publish' | 'payment'; id: RecordId }[];
}

/** What one executed step did: ids and error codes only, never record data, so a follow-up can name them. */
export interface StepOutcome {
  stepId: string;
  source: ActionId | OpStep['op'];
  status: StepStatus;
  /** True for a state-changing action. */
  write: boolean;
  count: number;
  ids: RecordId[];
  /** forEach steps, one per item. `key` is the item's id, or "#n" (its position) when it has none. */
  items?: { key: string; status: 'done' | 'failed'; id?: RecordId; code?: ActionErrorCode }[];
  /** Error code of a failed step. */
  code?: ActionErrorCode;
}

/* ------------------------------------------------------------------ */
/* Policy                                                              */
/* ------------------------------------------------------------------ */

export type ConfirmReason = 'destructive' | 'external' | 'bulk' | 'compensating';

export interface ConfirmationRequest {
  planId: string;
  reasons: { stepId: string; reason: ConfirmReason; count: number }[];
  /** Per write step: label, target count, up to 5 example records. */
  preview: { stepId: string; label: string; count: number; examples: Record<string, unknown>[] }[];
}

/* ------------------------------------------------------------------ */
/* Session context                                                     */
/* ------------------------------------------------------------------ */

export type PendingState =
  | { kind: 'confirm'; planId: string; plan: Plan; request: ConfirmationRequest; readResults: Record<string, ResultHandle> }
  | { kind: 'clarify'; planId: string; plan?: Plan; question: string; options?: string[]; missing: string[];
      /** Set when `options` come from records: the few of them a later prompt may carry. */
      promptOptions?: string[] };

export interface SessionContext {
  sessionId: string;
  /** Most recently referenced ids per entity ("them", "that invoice"). */
  focus: Record<EntityName, RecordId[]>;
  pending?: PendingState;
  lastPlan?: { planId: string; plan: Plan; executed: boolean };
  /** One line per turn; never the raw transcript. */
  turnSummaries: string[];
  /** The previous typed user message (D-20 retrieval context and clarify replies). */
  lastUserMessage?: string;
  ledger: LedgerEntry[];
  /** Per-step outcomes of `lastPlan`, including reads and failed items. */
  lastOutcomes?: StepOutcome[];
  /** A plan the user turned down, with what its reads found. Kept for the next typed turn only. */
  declined?: { planId: string; plan: Plan; reads: StepOutcome[] };
}

/* ------------------------------------------------------------------ */
/* Streaming events (SSE) — TTFUR = first event whose kind is useful   */
/* ------------------------------------------------------------------ */

export type AgentEvent =
  | { kind: 'triage'; turnId: string; route: TriageRoute; ms: number }
  | { kind: 'plan'; turnId: string; planId: string; plan: Plan; needsConfirmation: boolean; confirmation?: ConfirmationRequest }
  | { kind: 'clarify'; turnId: string; question: string; options?: string[] }
  | { kind: 'unsupported'; turnId: string; message: string; nearest: { id: ActionId; name: string }[] }
  | { kind: 'step'; turnId: string; result: StepResult; label: string }
  | { kind: 'final'; turnId: string; message: string; summary: { done: number; failed: number; skipped: number; pending: number } }
  | { kind: 'trace'; turnId: string; span: TraceSpan }
  | { kind: 'error'; turnId: string; message: string };

/** Event kinds that count as a "useful first response" (ASSUMPTIONS A-01). */
export const USEFUL_EVENT_KINDS = ['plan', 'clarify', 'unsupported', 'final'] as const;

export type TriageRoute =
  | 'direct' | 'complex' | 'followup' | 'confirm_reply' | 'clarify_reply' | 'unsupported' | 'smalltalk';

/* ------------------------------------------------------------------ */
/* Tracing & cost                                                      */
/* ------------------------------------------------------------------ */

export interface TraceSpan {
  traceId: string;   // one per turn
  spanId: string;
  parentId?: string;
  name: string;      // e.g. "llm.planner", "retrieve", "tool.M03.A03", "op.exclude"
  kind: 'llm' | 'retrieval' | 'tool' | 'op' | 'policy' | 'agent';
  startMs: number;   // epoch ms (wall clock; the only place real time is used)
  durationMs: number;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
  /** Retry attempt number (0 = first try). */
  attempt?: number;
  attrs?: Record<string, unknown>;
}

/** Abstraction over the LLM provider; implemented in core/llm. */
export interface LlmClient {
  complete(req: LlmRequest): Promise<LlmResponse>;
}

export interface LlmRequest {
  model: string;
  /** Static, cacheable prefix (system prompt, DSL spec). */
  system: string;
  /** Dynamic content (retrieved schemas, context, user message). */
  messages: { role: 'user' | 'assistant'; content: string }[];
  /** JSON schema the output must satisfy (structured output / tool-forced). */
  outputSchema?: Record<string, unknown>;
  maxTokens: number;
  temperature?: number;
  /** For tracing. */
  purpose: 'triage' | 'fastpath' | 'planner' | 'repair' | 'replan' | 'summary' | 'baseline';
  /** Streaming: called with the accumulated JSON text as it arrives (plan streaming, spike F6). */
  onPartialJson?: (accumulated: string) => void;
}

export interface LlmResponse {
  text: string;
  json?: unknown;
  usage: { inputTokens: number; outputTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
  model: string;
  durationMs: number;
  /** Time to first streamed token (ms), when streaming. */
  firstTokenMs?: number;
  /** True when served from a recorded cassette (LLM_MODE=replay): timings are the recorded ones. */
  replayed?: boolean;
}
