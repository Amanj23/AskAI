export { resolveRef, resolveArgs, toHandle, REF_RE, type RefEnv } from './refs.ts';
export { runOp } from './ops.ts';
export { validatePlan, MAX_PLAN_STEPS, type PlanError, type PlanValidation } from './validate.ts';
export { outputShape, undeclaredFields, type Shape } from './shapes.ts';
export { normalizeRecordRefs, type Normalized } from './aliases.ts';
