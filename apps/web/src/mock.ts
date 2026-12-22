/**
 * Demo mode (?mock=1): replays canned AgentEvent streams with realistic delays, without a server.
 * The reply is chosen by rotation (or ?scenario=), never by reading what was typed.
 * All names and numbers here are invented.
 */
import type { AgentEvent, Plan, ResultHandle, StepResult, TraceSpan } from '@askai/core';
import { ApiError, type ApiClient } from './api.ts';

export const SCENARIOS = ['direct', 'bulk', 'clarify', 'unsupported', 'partial', 'error'] as const;
export type Scenario = (typeof SCENARIOS)[number];
type Script = (AgentEvent | { wait: number })[];

const T = 'mock';

function span(
  n: number,
  name: string,
  kind: TraceSpan['kind'],
  durationMs: number,
  llm?: { model: string; input: number; output: number; costUsd: number },
): AgentEvent {
  return {
    kind: 'trace',
    turnId: T,
    span: {
      traceId: T,
      spanId: `${T}.${n}`,
      name,
      kind,
      startMs: n,
      durationMs,
      ...(llm
        ? {
            model: llm.model,
            inputTokens: llm.input,
            outputTokens: llm.output,
            costUsd: llm.costUsd,
          }
        : {}),
    },
  };
}

const triageSpans = (): Script => [
  span(1, 'retrieve', 'retrieval', 11),
  { wait: 450 },
  span(2, 'llm.triage', 'llm', 430, {
    model: 'mock-fast',
    input: 1240,
    output: 86,
    costUsd: 0.0017,
  }),
];
const plannerSpan = (): AgentEvent =>
  span(3, 'llm.planner', 'llm', 1320, {
    model: 'mock-strong',
    input: 4180,
    output: 390,
    costUsd: 0.0184,
  });

const list = (stepId: string, count: number, preview: Record<string, unknown>[]): ResultHandle => ({
  stepId,
  kind: 'list',
  count,
  ids: preview.map((r) => String(r.id)),
  preview,
  data: preview,
});

function step(label: string, result: Partial<StepResult> & { stepId: string }): AgentEvent {
  return {
    kind: 'step',
    turnId: T,
    label,
    result: { status: 'done', attempts: 1, ms: 120, ...result },
  };
}

const final = (
  message: string,
  summary: Partial<Extract<AgentEvent, { kind: 'final' }>['summary']> = {},
): AgentEvent => ({
  kind: 'final',
  turnId: T,
  message,
  summary: { done: 0, failed: 0, skipped: 0, pending: 0, ...summary },
});

const invoices = [
  { id: 'inv_0012', number: 'INV-0012', customer: 'Northwind Dental', amount: 1840 },
  { id: 'inv_0031', number: 'INV-0031', customer: 'Blue Harbor Cafe', amount: 620 },
  { id: 'inv_0047', number: 'INV-0047', customer: 'Kestrel Fitness', amount: 2275 },
];

function direct(): Script {
  const label = 'List overdue invoices';
  const plan: Plan = {
    intent: 'Show overdue invoices',
    steps: [{ id: 's1', action: 'M28.A10', args: {}, label }],
  };
  return [
    ...triageSpans(),
    { kind: 'plan', turnId: T, planId: 'plan_direct', plan, needsConfirmation: false },
    step(label, { stepId: 's1', handle: list('s1', 7, invoices) }),
    final('There are 7 overdue invoices. The first three are listed in the step above.', {
      done: 1,
    }),
  ];
}

const BULK_LABELS = [
  'Find invoices more than 15 days overdue',
  'Draft a reminder for each invoice',
  'Send the reminders',
];
const bulkPlan: Plan = {
  intent: 'Remind customers whose invoices are more than 15 days overdue',
  steps: [
    { id: 's1', action: 'M28.A10', args: {}, label: BULK_LABELS[0]! },
    { id: 's2', action: 'M13.A01', args: {}, forEach: '$s1', label: BULK_LABELS[1]! },
    { id: 's3', action: 'M13.A02', args: {}, forEach: '$s2', label: BULK_LABELS[2]! },
  ],
};

function bulk(planId: string): Script {
  return [
    ...triageSpans(),
    { wait: 900 },
    plannerSpan(),
    span(4, 'preview', 'agent', 38),
    span(5, 'policy', 'policy', 2),
    {
      kind: 'plan',
      turnId: T,
      planId,
      plan: bulkPlan,
      needsConfirmation: true,
      confirmation: {
        planId,
        reasons: [
          { stepId: 's2', reason: 'bulk', count: 5 },
          { stepId: 's3', reason: 'external', count: 5 },
          { stepId: 's3', reason: 'bulk', count: 5 },
        ],
        preview: [
          { stepId: 's2', label: BULK_LABELS[1]!, count: 5, examples: invoices },
          { stepId: 's3', label: BULK_LABELS[2]!, count: 5, examples: invoices },
        ],
      },
    },
  ];
}

function bulkRun(): Script {
  const running = (i: number): AgentEvent =>
    step(BULK_LABELS[i]!, { stepId: `s${i + 1}`, status: 'running' });
  const items = ['inv_0012', 'inv_0031', 'inv_0047', 'inv_0052', 'inv_0068'].map((key) => ({
    key,
    status: 'done' as const,
  }));
  return [
    step(BULK_LABELS[0]!, { stepId: 's1', handle: list('s1', 5, invoices) }),
    running(1),
    { wait: 900 },
    step(BULK_LABELS[1]!, { stepId: 's2', items }),
    running(2),
    { wait: 1100 },
    step(BULK_LABELS[2]!, { stepId: 's3', items }),
    { wait: 300 },
    span(6, 'llm.summary', 'llm', 520, {
      model: 'mock-fast',
      input: 710,
      output: 64,
      costUsd: 0.001,
    }),
    final('Drafted and sent 5 reminders.', { done: 3 }),
  ];
}

function clarify(): Script {
  return [
    ...triageSpans(),
    { wait: 500 },
    plannerSpan(),
    {
      kind: 'clarify',
      turnId: T,
      question: '"Sam" matched 3 contacts. Which one did you mean?',
      options: [
        'Sam Okafor, Northwind Dental',
        'Sam Lindqvist, Kestrel Fitness',
        'Samira Haddad, Blue Harbor Cafe',
      ],
    },
  ];
}

function unsupported(): Script {
  return [
    ...triageSpans(),
    {
      kind: 'unsupported',
      turnId: T,
      message: "I can't book travel. None of the available actions covers flights or hotels.",
      nearest: [
        { id: 'M20.A01', name: 'Create appointment' },
        { id: 'M06.A01', name: 'Create task' },
      ],
    },
  ];
}

function partial(): Script {
  const labels = [
    'Find new leads from last week',
    'Create a follow-up task for each lead',
    'Look up the campaign budget',
    'Raise the campaign budget by 10%',
    'Tag the leads as contacted',
  ];
  const plan: Plan = {
    intent: 'Follow up on last week’s leads and adjust the campaign',
    steps: [
      { id: 's1', action: 'M03.A03', args: {}, label: labels[0]! },
      { id: 's2', action: 'M06.A01', args: {}, forEach: '$s1', label: labels[1]! },
      { id: 's3', action: 'M16.A02', args: {}, label: labels[2]! },
      { id: 's4', action: 'M16.A04', args: {}, dependsOn: ['s3'], label: labels[3]! },
      { id: 's5', action: 'M03.A04', args: {}, forEach: '$s1', label: labels[4]! },
    ],
  };
  const timeout = {
    code: 'TIMEOUT',
    message: 'The task service timed out.',
    retryable: true,
  } as const;
  return [
    ...triageSpans(),
    { wait: 800 },
    plannerSpan(),
    { kind: 'plan', turnId: T, planId: 'plan_partial', plan, needsConfirmation: false },
    step(labels[0]!, {
      stepId: 's1',
      handle: list('s1', 3, [
        { id: 'lead_0004', name: 'Dana Whitfield', source: 'referral' },
        { id: 'lead_0009', name: 'Marco Ruiz', source: 'web form' },
        { id: 'lead_0015', name: 'Ines Karlsson', source: 'event' },
      ]),
    }),
    step(labels[1]!, { stepId: 's2', status: 'running' }),
    { wait: 900 },
    step(labels[1]!, {
      stepId: 's2',
      attempts: 5,
      items: [
        { key: 'lead_0004', status: 'done' },
        { key: 'lead_0009', status: 'failed', error: timeout },
        { key: 'lead_0015', status: 'done' },
      ],
    }),
    step(labels[2]!, {
      stepId: 's3',
      status: 'failed',
      error: { code: 'NOT_FOUND', message: 'No campaign with that name exists.', retryable: false },
    }),
    step(labels[3]!, { stepId: 's4', status: 'skipped', skippedBecause: 'depends on s3 (failed)' }),
    { wait: 500 },
    step(labels[4]!, { stepId: 's5', unchanged: true }),
    final(
      'Created 2 of 3 follow-up tasks; the task for Marco Ruiz timed out. The campaign was not found, so its budget is unchanged. The leads were already tagged.',
      { done: 3, failed: 1, skipped: 1 },
    ),
  ];
}

function failure(): Script {
  return [
    ...triageSpans(),
    { kind: 'error', turnId: T, message: 'The language model is unavailable right now.' },
    final('Something went wrong: The language model is unavailable right now.', { failed: 1 }),
  ];
}

export function createMockApi(
  options: { scenario?: string | null; speed?: number } = {},
): ApiClient {
  const speed = options.speed ?? 1;
  const fixed = SCENARIOS.find((s) => s === options.scenario);
  let turns = 0;
  let plans = 0;
  let pending: string | undefined;
  let asked = false;

  function next(): Scenario {
    if (asked) return 'direct'; // whatever follows a question is treated as its answer
    return fixed ?? SCENARIOS[turns++ % SCENARIOS.length]!;
  }

  function script(scenario: Scenario): Script {
    asked = scenario === 'clarify';
    if (scenario === 'bulk') {
      pending = `plan_bulk_${++plans}`;
      return bulk(pending);
    }
    const scripts = { direct, clarify, unsupported, partial, error: failure };
    return scripts[scenario]();
  }

  const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms * speed));

  return {
    health: async () => ({
      ok: true,
      llmMode: 'mock',
      models: { fast: 'mock-fast', strong: 'mock-strong' },
      sessions: 1,
    }),
    createSession: async () => ({ sessionId: 'mock-session' }),
    reset: async () => {
      turns = 0;
      pending = undefined;
      asked = false;
    },
    async turn(_sessionId, body, onEvent) {
      let events: Script;
      let total = 0;
      if ('confirm' in body) {
        if (body.confirm.planId !== pending) throw new ApiError(409, 'That plan is not pending.');
        pending = undefined;
        events =
          body.confirm.decision === 'yes' ? bulkRun() : [final('Cancelled. Nothing was changed.')];
      } else {
        events = script(next());
      }
      for (const e of events) {
        const wait = 'wait' in e ? e.wait : 90;
        total += wait;
        await sleep(wait);
        if (!('wait' in e)) onEvent(e);
      }
      return { ms: total };
    },
  };
}
