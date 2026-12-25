/**
 * Confirmation policy (ADR-005, DESIGN §5, ASSUMPTIONS A-03). Pure code, never the LLM:
 * a plan needs confirmation when any step that would change state is destructive, external, bulk (> threshold records),
 * or compensating (undoing what an earlier plan did). Read steps never need confirmation.
 */
import type { ActionStep, ConfirmReason, ConfirmationRequest, Plan, Registry, ResultHandle } from '../types.ts';

export interface PolicyInput {
  plan: Plan;
  planId: string;
  registry: Registry;
  /** Target record count per pending write step, from the read-only preview run. */
  writeTargets: Record<string, number>;
  /** Handles from the preview run; the forEach list of a write step supplies its example records. */
  previewHandles?: Record<string, ResultHandle>;
  /** Step ids that change records created or updated by a previous plan (a follow-up delta). */
  compensatingSteps?: string[];
  bulkThreshold?: number;
}

const forEachSource = (s: ActionStep): string | undefined => /^\$(s\d+)/.exec(s.forEach ?? '')?.[1];

/** Decides in code whether a plan needs the user's yes: any destructive, external or bulk write. Null when it doesn't. */
export function confirmationFor(input: PolicyInput): ConfirmationRequest | null {
  const threshold = input.bulkThreshold ?? 3;
  const compensating = new Set(input.compensatingSteps ?? []);
  const reasons: ConfirmationRequest['reasons'] = [];
  const preview: ConfirmationRequest['preview'] = [];

  for (const step of input.plan.steps) {
    if (!('action' in step)) continue;
    const def = input.registry.action(step.action);
    if (!def || def.risk === 'read') continue;
    const count = input.writeTargets[step.id] ?? (step.forEach ? 0 : 1);
    const why: ConfirmReason[] = [];
    if (def.risk === 'destructive') why.push('destructive');
    if (def.risk === 'external') why.push('external');
    if (count > threshold) why.push('bulk');
    if (compensating.has(step.id)) why.push('compensating');
    for (const reason of why) reasons.push({ stepId: step.id, reason, count });

    const src = forEachSource(step);
    const examples = (src && input.previewHandles?.[src]?.preview) || [];
    // say on the card when the step will not reach every match
    const short = [...JSON.stringify([step.args, step.forEach ?? '']).matchAll(/\$(s\d+)/g)].some((m) => input.previewHandles?.[m[1]!]?.truncated);
    const label = short ? `${step.label} (incomplete: not every matching record is included)` : step.label;
    preview.push({ stepId: step.id, label, count, examples: examples.slice(0, 5) });
  }
  return reasons.length ? { planId: input.planId, reasons, preview } : null;
}
