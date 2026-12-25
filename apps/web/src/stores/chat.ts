/**
 * Chat view state. `reduce` is pure (timestamps come in with each action) and turns the AgentEvent
 * stream into what the thread renders; the Pinia store below only does I/O around it.
 */
import { defineStore } from 'pinia';
import { computed, ref, shallowRef } from 'vue';
import type {
  AgentEvent,
  ConfirmationRequest,
  PlanStep,
  StepResult,
  TraceSpan,
  TriageRoute,
} from '@askai/core';
import { ApiError, type ApiClient, type Health, type TurnBody } from '../api.ts';

/** `closed`: the server no longer holds this confirmation (answered or lost outside the card). */
export type Decision = 'confirmed' | 'cancelled' | 'superseded';

export interface StepView {
  id: string;
  label: string;
  step?: PlanStep;
  result?: StepResult;
}

export interface PlanView {
  planId: string;
  intent: string;
  steps: StepView[];
  needsConfirmation: boolean;
  confirmation?: ConfirmationRequest;
  decision?: Decision;
}

export type Phase = 'request' | 'confirm';

export interface Turn {
  id: number;
  text: string;
  running: boolean;
  phase: Phase;
  startedAt: number;
  plan?: PlanView;
  clarify?: { question: string; options: string[] };
  unsupported?: { message: string; nearest: { id: string; name: string }[] };
  final?: Extract<AgentEvent, { kind: 'final' }>;
  errors: string[];
  /** The request itself failed (HTTP or network), so there is nothing more to wait for. */
  failed: boolean;
  /** Step results received in the current phase: if any, a blind retry could repeat writes. */
  stepsSeen: number;
  route?: TriageRoute;
  spans: TraceSpan[];
  ttfurMs?: number;
  totalMs?: number;
  /** Time from pressing Confirm to the end of that stream (A-20). */
  confirmMs?: number;
}

export interface ChatState {
  turns: Turn[];
  nextId: number;
}

export type ChatAction =
  | { type: 'send'; text: string; at: number }
  | { type: 'confirm'; turnId: number; decision: 'yes' | 'no'; at: number }
  | { type: 'retry'; turnId: number; at: number }
  | { type: 'event'; turnId: number; event: AgentEvent; at: number }
  | { type: 'end'; turnId: number; ms: number }
  | { type: 'fail'; turnId: number; message: string }
  | { type: 'reset' };

export const initialState = (): ChatState => ({ turns: [], nextId: 1 });

export const awaitingConfirmation = (t: Turn): boolean =>
  t.plan?.needsConfirmation === true && t.plan.decision === undefined;

export const canRetry = (t: Turn): boolean =>
  !t.running && t.errors.length > 0 && t.stepsSeen === 0;

const newTurn = (id: number, text: string, at: number): Turn => ({
  id,
  text,
  running: true,
  phase: 'request',
  startedAt: at,
  errors: [],
  failed: false,
  stepsSeen: 0,
  spans: [],
});

function update(state: ChatState, id: number, fn: (t: Turn) => Turn): ChatState {
  return { ...state, turns: state.turns.map((t) => (t.id === id ? fn(t) : t)) };
}

/** Marks earlier unanswered confirmations once the server has replaced or dropped them. */
function closePending(state: ChatState, exceptId: number, decision: Decision): ChatState {
  return {
    ...state,
    turns: state.turns.map((t) =>
      t.id !== exceptId && t.plan && awaitingConfirmation(t)
        ? { ...t, plan: { ...t.plan, decision } }
        : t,
    ),
  };
}

function withStep(plan: PlanView, result: StepResult, label: string): PlanView {
  const known = plan.steps.some((s) => s.id === result.stepId);
  const steps = known
    ? plan.steps.map((s) => (s.id === result.stepId ? { ...s, label, result } : s))
    : [...plan.steps, { id: result.stepId, label, result }];
  return { ...plan, steps };
}

function applyEvent(state: ChatState, turnId: number, e: AgentEvent, at: number): ChatState {
  const turn = state.turns.find((t) => t.id === turnId);
  if (!turn) return state;
  const useful = (t: Turn): Turn =>
    t.ttfurMs === undefined && t.phase === 'request' ? { ...t, ttfurMs: at - t.startedAt } : t;

  switch (e.kind) {
    case 'triage':
      return update(state, turnId, (t) => ({ ...t, route: e.route }));
    case 'trace':
      return update(state, turnId, (t) => ({ ...t, spans: [...t.spans, e.span] }));
    case 'plan': {
      // A replan re-sends the plan on the same turn: keep the results of steps that survive it.
      const before = new Map(turn.plan?.steps.map((s) => [s.id, s.result]));
      const plan: PlanView = {
        planId: e.planId,
        intent: e.plan.intent,
        needsConfirmation: e.needsConfirmation,
        ...(e.confirmation ? { confirmation: e.confirmation } : {}),
        steps: e.plan.steps.map((step) => {
          const result = before.get(step.id);
          return { id: step.id, label: step.label, step, ...(result ? { result } : {}) };
        }),
      };
      return update(closePending(state, turnId, 'superseded'), turnId, (t) =>
        useful({ ...t, plan }),
      );
    }
    case 'step': {
      // A typed "yes" runs the pending plan without re-sending it: its steps belong to that card.
      const owner = turn.plan ? turn : state.turns.findLast(awaitingConfirmation);
      const next = update(state, turnId, (t) => ({ ...t, stepsSeen: t.stepsSeen + 1 }));
      if (!owner?.plan) return next;
      return update(next, owner.id, (t) => {
        const plan = withStep(t.plan!, e.result, e.label);
        return {
          ...t,
          plan: owner.id === turnId ? plan : { ...plan, decision: 'confirmed' },
        };
      });
    }
    case 'clarify':
      return update(closePending(state, turnId, 'superseded'), turnId, (t) =>
        useful({ ...t, clarify: { question: e.question, options: e.options ?? [] } }),
      );
    case 'unsupported':
      return update(state, turnId, (t) =>
        useful({ ...t, unsupported: { message: e.message, nearest: e.nearest } }),
      );
    case 'final': {
      const saidNo = turn.route === 'confirm_reply' && !turn.plan && turn.stepsSeen === 0;
      const next = saidNo ? closePending(state, turnId, 'cancelled') : state;
      return update(next, turnId, (t) => useful({ ...t, final: e }));
    }
    case 'error':
      return update(state, turnId, (t) => ({ ...t, errors: [...t.errors, e.message] }));
  }
}

/** The chat state, as a pure reducer: each server event updates one turn. */
export function reduce(state: ChatState, action: ChatAction): ChatState {
  switch (action.type) {
    case 'send':
      return {
        turns: [...state.turns, newTurn(state.nextId, action.text, action.at)],
        nextId: state.nextId + 1,
      };
    case 'confirm':
      return update(state, action.turnId, (t) => {
        if (!t.plan || !awaitingConfirmation(t)) return t;
        const rest = { ...t };
        delete rest.final;
        return {
          ...rest,
          running: true,
          phase: 'confirm',
          startedAt: action.at,
          errors: [],
          failed: false,
          stepsSeen: 0,
          plan: { ...t.plan, decision: action.decision === 'yes' ? 'confirmed' : 'cancelled' },
        };
      });
    case 'retry':
      return update(state, action.turnId, (t) => {
        if (!canRetry(t)) return t;
        if (t.phase === 'request') return newTurn(t.id, t.text, action.at);
        const rest = { ...t };
        delete rest.final;
        return { ...rest, running: true, startedAt: action.at, errors: [], failed: false };
      });
    case 'event':
      return applyEvent(state, action.turnId, action.event, action.at);
    case 'end':
      return update(state, action.turnId, (t) => ({
        ...t,
        running: false,
        ...(t.phase === 'confirm' ? { confirmMs: action.ms } : { totalMs: action.ms }),
      }));
    case 'fail':
      return update(state, action.turnId, (t) => ({
        ...t,
        running: false,
        failed: true,
        errors: [...t.errors, action.message],
      }));
    case 'reset':
      return initialState();
  }
}

/** Short text for the screen-reader live region. */
export function announce(event: AgentEvent): string {
  switch (event.kind) {
    case 'plan':
      return event.needsConfirmation
        ? `Plan ready, waiting for your confirmation: ${event.plan.intent}`
        : `Plan: ${event.plan.intent}`;
    case 'step':
      return event.result.status === 'running'
        ? ''
        : `${event.label}: ${event.result.status === 'done' && event.result.unchanged ? 'unchanged' : event.result.status}`;
    case 'clarify':
      return `Question: ${event.question}`;
    case 'unsupported':
    case 'final':
      return event.message;
    case 'error':
      return `Error: ${event.message}`;
    default:
      return '';
  }
}

export const useChatStore = defineStore('chat', () => {
  const api = shallowRef<ApiClient>();
  const state = ref<ChatState>(initialState());
  const health = ref<Health>();
  const healthError = ref('');
  const announcement = ref('');
  const resetError = ref('');
  const resetting = ref(false);
  let sessionId: string | undefined;

  const turns = computed(() => state.value.turns);
  const busy = computed(() => resetting.value || state.value.turns.some((t) => t.running));
  const dispatch = (a: ChatAction): void => {
    state.value = reduce(state.value, a);
  };
  const message = (e: unknown): string => (e instanceof Error ? e.message : String(e));

  async function loadHealth(): Promise<void> {
    try {
      health.value = await api.value!.health();
      healthError.value = '';
    } catch (e) {
      health.value = undefined;
      healthError.value = message(e);
    }
  }

  function connect(client: ApiClient): void {
    api.value = client;
    void loadHealth();
  }

  async function stream(turnId: number, body: TurnBody): Promise<void> {
    try {
      sessionId ??= (await api.value!.createSession()).sessionId;
      const { ms } = await api.value!.turn(sessionId, body, (event) => {
        dispatch({ type: 'event', turnId, event, at: performance.now() });
        announcement.value = announce(event) || announcement.value;
      });
      dispatch({ type: 'end', turnId, ms });
    } catch (e) {
      let text = message(e);
      if (e instanceof ApiError && e.status === 404) {
        sessionId = undefined;
        text = 'The server no longer has this conversation. Try again to start a new one.';
      }
      dispatch({ type: 'fail', turnId, message: text });
      announcement.value = `Error: ${text}`;
    }
    if (!health.value) void loadHealth();
  }

  async function send(text: string): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed || busy.value) return;
    const turnId = state.value.nextId;
    dispatch({ type: 'send', text: trimmed, at: performance.now() });
    await stream(turnId, { text: trimmed });
  }

  async function confirm(turnId: number, decision: 'yes' | 'no'): Promise<void> {
    const turn = state.value.turns.find((t) => t.id === turnId);
    if (busy.value || !turn?.plan || !awaitingConfirmation(turn)) return;
    const { planId } = turn.plan;
    dispatch({ type: 'confirm', turnId, decision, at: performance.now() });
    await stream(turnId, { confirm: { planId, decision } });
  }

  async function retry(turnId: number): Promise<void> {
    const turn = state.value.turns.find((t) => t.id === turnId);
    if (busy.value || !turn || !canRetry(turn)) return;
    dispatch({ type: 'retry', turnId, at: performance.now() });
    const body: TurnBody =
      turn.phase === 'confirm' && turn.plan
        ? {
            confirm: {
              planId: turn.plan.planId,
              decision: turn.plan.decision === 'cancelled' ? 'no' : 'yes',
            },
          }
        : { text: turn.text };
    await stream(turnId, body);
  }

  async function resetDemo(): Promise<void> {
    if (busy.value) return;
    resetting.value = true;
    resetError.value = '';
    try {
      await api.value!.reset();
      sessionId = undefined;
      dispatch({ type: 'reset' });
      announcement.value = 'Demo data reset.';
    } catch (e) {
      resetError.value = `Reset failed: ${message(e)}`;
    } finally {
      resetting.value = false;
    }
    void loadHealth();
  }

  return {
    turns,
    busy,
    health,
    healthError,
    announcement,
    resetError,
    connect,
    loadHealth,
    send,
    confirm,
    retry,
    resetDemo,
  };
});
