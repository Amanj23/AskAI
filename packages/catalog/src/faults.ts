/** Fault injection for failure scenarios (DESIGN §8): the first `times` calls of an action fail with a typed error.
 * `timeout_after_commit` runs the real handler first, then times out: the write happened but the caller can't know.
 */
import { ActionError, type ActionErrorCode, type ActionId, type Registry } from '@askai/core';

export interface Fault { action: string; mode: 'timeout' | 'rate_limit' | 'error' | 'timeout_after_commit'; times: number }

const CODE: Record<Fault['mode'], ActionErrorCode> = { timeout: 'TIMEOUT', rate_limit: 'RATE_LIMITED', error: 'INTERNAL', timeout_after_commit: 'TIMEOUT' };

/** Wrap a registry so faulted actions throw before their handler runs; other actions are returned untouched. */
export function withFaults<S>(registry: Registry<S>, faults: readonly Fault[]): Registry<S> {
  if (faults.length === 0) return registry;
  const left = new Map<string, Fault & { left: number }>(faults.map((f) => [f.action, { ...f, left: f.times }]));
  const wrapped = new Map<ActionId, ReturnType<Registry<S>['actions']>[number]>();
  const wrap = (def: ReturnType<Registry<S>['actions']>[number]): typeof def => {
    const f = left.get(def.id);
    if (!f) return def;
    let w = wrapped.get(def.id);
    if (!w) {
      w = {
        ...def,
        handler: (input, ctx) => {
          if (f.left > 0) {
            f.left -= 1;
            const fail = (): never => { throw new ActionError(CODE[f.mode], `Injected ${f.mode} on ${def.id}`, { injected: true }); };
            // A real handler error propagates as itself: only a successful call can be "lost".
            if (f.mode !== 'timeout_after_commit') return fail();
            return Promise.resolve(def.handler(input, ctx)).then(fail);
          }
          return def.handler(input, ctx);
        },
      };
      wrapped.set(def.id, w);
    }
    return w;
  };
  return {
    modules: () => registry.modules(),
    action: (id) => { const d = registry.action(id); return d && wrap(d); },
    actions: () => registry.actions().map(wrap),
    entityCard: (e) => registry.entityCard(e),
    refLabel: (field, id, ctx) => registry.refLabel?.(field, id, ctx),
  };
}
