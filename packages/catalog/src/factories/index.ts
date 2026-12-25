/**
 * Handler factories (C2.2): turn a declarative spec into a full ActionDef.
 * Every factory-built handler validates through the store's zod schemas and throws ActionError on guard violations.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import type { ActionDef, ActionId, ActionKind, HandlerContext, ModuleDef, ModuleId, RiskLevel } from '@askai/core';
import { ENTITIES } from '@askai/store';
import type { EntityKey, EntityTypes, InsertInput, OutboxItem, Store } from '@askai/store';
import { entityWords, tieredSearch, type Filter } from './filters.ts';

export { eq, inList, gte, lte, contains, derived, matchesText, tokenize, tieredSearch, entityWords } from './filters.ts';
export type { Filter } from './filters.ts';

type Ctx = HandlerContext<Store>;
type Rec<K extends EntityKey> = EntityTypes[K];

/** Metadata shared by every factory. */
export interface ActionMeta {
  id: ActionId;
  name: string;
  description: string;
  synonyms?: string[];
  overlapGroup?: string;
  useWhen?: string;
  needs?: ActionId[];
}

/** "Get task details" -> "get_task_details". */
export function snake(name: string): string {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function moduleOf(id: ActionId): ModuleId {
  return id.split('.')[0] as ModuleId;
}

function base<K extends EntityKey>(
  meta: ActionMeta, entity: K, kind: ActionKind, risk: RiskLevel,
): Omit<ActionDef<unknown, unknown, Store>, 'input' | 'output' | 'handler'> {
  const def: Omit<ActionDef<unknown, unknown, Store>, 'input' | 'output' | 'handler'> = {
    id: meta.id,
    moduleId: moduleOf(meta.id),
    key: snake(meta.name),
    name: meta.name,
    description: meta.description,
    kind,
    risk,
    entity,
    synonyms: meta.synonyms ?? [],
    idempotent: true,
  };
  if (meta.overlapGroup !== undefined) def.overlapGroup = meta.overlapGroup;
  if (meta.useWhen !== undefined) def.useWhen = meta.useWhen;
  if (meta.needs !== undefined) def.needs = meta.needs;
  return def;
}

/** The entity's zod schema typed as its record type (ENTITIES holds them with a widened type). */
function recordSchema<K extends EntityKey>(entity: K): z.ZodType<Rec<K>> {
  return ENTITIES[entity].schema as unknown as z.ZodType<Rec<K>>;
}

function isArchived(rec: unknown): boolean {
  return (rec as { archived?: unknown }).archived === true;
}

/* ------------------------------------------------------------------ */
/* Helpers                                                             */
/* ------------------------------------------------------------------ */

/** Returns the record or throws NOT_FOUND. */
export function assertRef<K extends EntityKey>(store: Store, entity: K, id: string): Rec<K> {
  const rec = store.c(entity).get(id);
  if (!rec) throw new ActionError('NOT_FOUND', `${entity} ${id} not found`, { entity, id });
  return rec;
}

/** Records a simulated external effect in the outbox (nothing leaves the process) and returns it. */
export function emitExternal(ctx: Ctx, channel: OutboxItem['channel'], payload: Record<string, unknown>): OutboxItem {
  return ctx.store.outbox.insert({ channel, payload, status: 'delivered' });
}

type RefMap<I> = { [P in keyof I]?: EntityKey };

function checkRefs<I>(store: Store, refs: RefMap<I> | undefined, input: I): void {
  if (!refs) return;
  for (const [field, entity] of Object.entries(refs) as [string, EntityKey][]) {
    const value = (input as Record<string, unknown>)[field];
    if (value === undefined || value === null) continue;
    for (const id of Array.isArray(value) ? value : [value]) assertRef(store, entity, String(id));
  }
}

/* ------------------------------------------------------------------ */
/* get                                                                 */
/* ------------------------------------------------------------------ */

const idInput = z.object({ id: z.string().min(1) });

export interface GetSpec<K extends EntityKey> extends ActionMeta { entity: K }

/** An action that returns one record by id. */
export function getAction<K extends EntityKey>(spec: GetSpec<K>): ActionDef<{ id: string }, Rec<K>, Store> {
  return {
    ...base(spec, spec.entity, 'get', 'read'),
    input: idInput,
    output: recordSchema(spec.entity),
    handler: (input, ctx) => assertRef(ctx.store, spec.entity, input.id),
  };
}

/* ------------------------------------------------------------------ */
/* search                                                              */
/* ------------------------------------------------------------------ */

export type FilterMap = Record<string, Filter>;

export type SearchInput<F extends FilterMap> = {
  query?: string | undefined;
  includeArchived: boolean;
  limit: number;
  offset: number;
} & { [P in keyof F]?: z.infer<F[P]['schema']> | undefined };

export interface SearchOutput<K extends EntityKey> { items: Rec<K>[]; total: number }

export interface SearchSpec<K extends EntityKey, F extends FilterMap> extends ActionMeta {
  entity: K;
  /** Record fields the free-text `query` is matched against. */
  textFields: (keyof Rec<K> & string)[];
  /** Fields that together hold the record's name; an exact name match wins. Default: the first of `textFields`. */
  nameFields?: (keyof Rec<K> & string)[];
  filters: F;
  defaultSort?: (a: Rec<K>, b: Rec<K>) => number;
}

/** An action that lists records by typed filters and text (best text matches first), paged; archived ones only when asked. */
export function searchAction<K extends EntityKey, F extends FilterMap>(
  spec: SearchSpec<K, F>,
): ActionDef<SearchInput<F>, SearchOutput<K>, Store> {
  const filterShape: Record<string, z.ZodType> = {};
  for (const [name, f] of Object.entries(spec.filters)) filterShape[name] = f.schema.optional();
  const input = z.object({
    query: z.string().optional(),
    includeArchived: z.boolean().default(false),
    limit: z.number().int().min(1).max(200).default(25),
    offset: z.number().int().min(0).default(0),
    ...filterShape,
  });
  const output = z.object({ items: z.array(recordSchema(spec.entity)), total: z.number() });

  // The action's name without its verb ("Search business listings") and the entity key name what is searched.
  const ownWords = entityWords(spec.name.replace(/^\S+\s+/, ''), spec.entity);

  return {
    ...base(spec, spec.entity, 'search', 'read'),
    // zod's inferred object type is widened by the dynamic filter shape; SearchInput is the precise type.
    input: input as unknown as z.ZodType<SearchInput<F>>,
    output: output as unknown as z.ZodType<SearchOutput<K>>,
    handler: (inp, ctx) => {
      const q = inp.query?.trim().toLowerCase();
      const active = Object.entries(spec.filters).filter(([name]) => (inp as Record<string, unknown>)[name] !== undefined);
      let items = ctx.store.c(spec.entity).all().filter((rec) => {
        if (!inp.includeArchived && isArchived(rec)) return false;
        const r = rec as Record<string, unknown>;
        return active.every(([name, f]) => f.match(r, (inp as Record<string, unknown>)[name], ctx));
      });
      // Tiers are picked among the records that pass the filters, so a filtered-out exact match hides nothing.
      if (q) {
        const join = (fields: (keyof Rec<K> & string)[]) => (rec: Rec<K>) => fields.map((f) => String(rec[f] ?? '')).join(' ');
        items = tieredSearch(items, q, { name: join(spec.nameFields ?? spec.textFields.slice(0, 1)), text: join(spec.textFields) }, ownWords);
      }
      if (spec.defaultSort) items = [...items].sort(spec.defaultSort);
      return { items: items.slice(inp.offset, inp.offset + inp.limit), total: items.length };
    },
  };
}

/* ------------------------------------------------------------------ */
/* create                                                              */
/* ------------------------------------------------------------------ */

export interface CreateSpec<K extends EntityKey, S extends z.ZodType> extends ActionMeta {
  entity: K;
  input: S;
  /** Maps input fields to the entity they must reference. Undefined/null values are skipped. */
  refs?: RefMap<z.infer<S>>;
  validate?: (input: z.infer<S>, ctx: Ctx) => void;
  build: (input: z.infer<S>, ctx: Ctx) => InsertInput<Rec<K>>;
  risk?: RiskLevel;
}

/** An action that validates refs and guards, then inserts one record built from the input. */
export function createAction<K extends EntityKey, S extends z.ZodType>(
  spec: CreateSpec<K, S>,
): ActionDef<z.infer<S>, Rec<K>, Store> {
  return {
    ...base(spec, spec.entity, 'create', spec.risk ?? 'write'),
    // S's input side is unconstrained (unknown); the output side is z.infer<S> by definition.
    input: spec.input as unknown as z.ZodType<z.infer<S>>,
    output: recordSchema(spec.entity),
    handler: (input, ctx) => {
      const col = ctx.store.c(spec.entity);
      checkRefs(ctx.store, spec.refs, input);
      spec.validate?.(input, ctx);
      const key = ctx.idempotencyKey;
      if (key !== undefined) {
        const existingId = ctx.store.idempotency.get(key);
        const existing = existingId === undefined ? undefined : col.get(existingId);
        if (existing) return existing;
      }
      const rec = col.insert(spec.build(input, ctx));
      if (key !== undefined) ctx.store.idempotency.set(key, rec.id);
      return rec;
    },
  };
}

/* ------------------------------------------------------------------ */
/* patch                                                               */
/* ------------------------------------------------------------------ */

export interface PatchSpec<K extends EntityKey, S extends z.ZodType<{ id: string }>> extends ActionMeta {
  entity: K;
  input: S;
  apply: (rec: Rec<K>, input: z.infer<S>, ctx: Ctx) => Partial<Rec<K>>;
  guard?: (rec: Rec<K>, input: z.infer<S>, ctx: Ctx) => void;
  refs?: RefMap<z.infer<S>>;
  kind?: ActionKind;
  risk?: RiskLevel;
  allowArchived?: boolean;
}

/** An action that changes fields of one record after its guard passes. */
export function patchAction<K extends EntityKey, S extends z.ZodType<{ id: string }>>(
  spec: PatchSpec<K, S>,
): ActionDef<z.infer<S>, Rec<K>, Store> {
  return {
    ...base(spec, spec.entity, spec.kind ?? 'patch', spec.risk ?? 'write'),
    input: spec.input as unknown as z.ZodType<z.infer<S>>,
    output: recordSchema(spec.entity),
    handler: (input, ctx) => {
      const rec = assertRef(ctx.store, spec.entity, input.id);
      if (isArchived(rec) && !spec.allowArchived) {
        throw new ActionError('GUARD_FAILED', `${spec.entity} ${input.id} is archived`, { entity: spec.entity, id: input.id });
      }
      checkRefs(ctx.store, spec.refs, input);
      spec.guard?.(rec, input, ctx);
      return ctx.store.c(spec.entity).update(input.id, spec.apply(rec, input, ctx)).after as Rec<K>;
    },
  };
}

/* ------------------------------------------------------------------ */
/* transition                                                          */
/* ------------------------------------------------------------------ */

type IdInput = z.ZodType<{ id: string }>;

export interface TransitionSpec<K extends EntityKey, S extends IdInput = typeof idInput> extends ActionMeta {
  entity: K;
  to: string;
  /** Field holding the state. Default "status". */
  field?: string;
  from?: string[];
  stateMachine?: Record<string, string[]>;
  /** Extra input fields besides id. */
  input?: S;
  guard?: (rec: Rec<K>, input: z.infer<S>, ctx: Ctx) => void;
  extra?: (rec: Rec<K>, input: z.infer<S>, ctx: Ctx) => Partial<Rec<K>>;
  risk?: RiskLevel;
}

/** An action that moves a record to one status, refusing a move its rules don't allow from the current one. */
export function transitionAction<K extends EntityKey, S extends IdInput = typeof idInput>(
  spec: TransitionSpec<K, S>,
): ActionDef<z.infer<S>, Rec<K>, Store> {
  const field = spec.field ?? 'status';
  return {
    ...base(spec, spec.entity, 'transition', spec.risk ?? 'write'),
    // The default id-only schema satisfies S when `input` is omitted.
    input: (spec.input ?? idInput) as unknown as z.ZodType<z.infer<S>>,
    output: recordSchema(spec.entity),
    handler: (input, ctx) => {
      const rec = assertRef(ctx.store, spec.entity, input.id);
      const current = (rec as Record<string, unknown>)[field];
      if (current === spec.to) {
        throw new ActionError('CONFLICT', `${spec.entity} ${input.id} is already ${spec.to}`, { entity: spec.entity, id: input.id });
      }
      const cur = String(current);
      const allowed = spec.from ? spec.from.includes(cur) : spec.stateMachine ? (spec.stateMachine[cur]?.includes(spec.to) ?? false) : true;
      if (!allowed) {
        throw new ActionError('INVALID_TRANSITION', `Cannot move ${spec.entity} ${input.id} from ${cur} to ${spec.to}`, { from: cur, to: spec.to });
      }
      spec.guard?.(rec, input, ctx);
      const patch = { [field]: spec.to, ...spec.extra?.(rec, input, ctx) } as Partial<Rec<K>>;
      return ctx.store.c(spec.entity).update(input.id, patch).after as Rec<K>;
    },
  };
}

/* ------------------------------------------------------------------ */
/* archive                                                             */
/* ------------------------------------------------------------------ */

export interface ArchiveSpec<K extends EntityKey> extends ActionMeta { entity: K }

/** An action that archives a record once; archived records refuse further changes. */
export function archiveAction<K extends EntityKey>(spec: ArchiveSpec<K>): ActionDef<{ id: string }, Rec<K>, Store> {
  return {
    ...base(spec, spec.entity, 'transition', 'destructive'),
    input: idInput,
    output: recordSchema(spec.entity),
    handler: (input, ctx) => {
      const rec = assertRef(ctx.store, spec.entity, input.id);
      if (isArchived(rec)) {
        throw new ActionError('CONFLICT', `${spec.entity} ${input.id} is already archived`, { entity: spec.entity, id: input.id });
      }
      // Entities without an `archived` field fail zod validation in update(), which is the intended loud failure.
      return ctx.store.c(spec.entity).update(input.id, { archived: true } as unknown as Partial<Rec<K>>).after as Rec<K>;
    },
  };
}

/* ------------------------------------------------------------------ */
/* module                                                              */
/* ------------------------------------------------------------------ */

/** Validates the 10-action contract of a module and returns it unchanged. */
export function defineModule(def: ModuleDef<Store>): ModuleDef<Store> {
  if (def.actions.length !== 10) {
    throw new Error(`Module ${def.id} must define exactly 10 actions, got ${def.actions.length}`);
  }
  const seen = new Set<string>();
  for (const a of def.actions) {
    if (a.moduleId !== def.id) throw new Error(`Action ${a.id} belongs to ${a.moduleId}, not module ${def.id}`);
    if (!a.id.startsWith(`${def.id}.`)) throw new Error(`Action id ${a.id} does not start with ${def.id}.`);
    if (seen.has(a.id)) throw new Error(`Duplicate action id ${a.id} in module ${def.id}`);
    seen.add(a.id);
  }
  return def;
}

/* ------------------------------------------------------------------ */
/* custom                                                              */
/* ------------------------------------------------------------------ */

export interface CustomSpec<K extends EntityKey, I extends z.ZodType, O extends z.ZodType> extends ActionMeta {
  entity: K;
  /** Usually 'custom'; use another kind when the action is a hand-written variant of a factory kind. */
  kind?: ActionKind;
  risk: RiskLevel;
  input: I;
  output: O;
  /** Safe to re-run with the same idempotency key. Reads are always idempotent. Default: risk === 'read'. */
  idempotent?: boolean;
  handler: (input: z.infer<I>, ctx: Ctx) => Promise<z.infer<O>> | z.infer<O>;
}

/**
 * A hand-written action (compute, simulate, derived data, multi-record changes).
 * Still declarative metadata + typed I/O; the handler must validate business rules and throw ActionError.
 */
export function customAction<K extends EntityKey, I extends z.ZodType, O extends z.ZodType>(
  spec: CustomSpec<K, I, O>,
): ActionDef<z.infer<I>, z.infer<O>, Store> {
  return {
    ...base(spec, spec.entity, spec.kind ?? 'custom', spec.risk),
    idempotent: spec.idempotent ?? spec.risk === 'read',
    // TS cannot see that an unconstrained ZodType's output is z.infer of itself.
    input: spec.input as unknown as z.ZodType<z.infer<I>>,
    output: spec.output as unknown as z.ZodType<z.infer<O>>,
    handler: spec.handler,
  };
}
