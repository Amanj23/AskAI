import type { ActionDef, Registry } from '../types.ts';
import type { ActionCard } from './types.ts';

type ZodLike = { _zod?: { def?: { type?: string; shape?: Record<string, unknown>; innerType?: unknown; in?: unknown; element?: unknown } }; shape?: Record<string, unknown> };

/** Top-level input field names of an action's zod object schema (unwrapping optional/pipe wrappers). */
export function inputFieldNames(schema: unknown): string[] {
  let cur = schema as ZodLike | undefined;
  for (let i = 0; i < 8 && cur; i++) {
    if (cur.shape && typeof cur.shape === 'object') return Object.keys(cur.shape);
    const def = cur._zod?.def;
    if (!def) return [];
    if (def.shape) return Object.keys(def.shape);
    cur = (def.innerType ?? def.in) as ZodLike | undefined;
  }
  return [];
}

/** "dueDate" -> "due date", "contactIds" -> "contact ids". */
export function splitCamel(name: string): string {
  return name.replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[_-]+/g, ' ').toLowerCase();
}

export function buildCards(registry: Registry<unknown>, paraphrases: Record<string, string[]> = {}): ActionCard[] {
  const modules = new Map(registry.modules().map((m) => [m.id, m]));
  return registry.actions().map((a: ActionDef) => {
    const m = modules.get(a.moduleId);
    return {
      id: a.id,
      name: a.name,
      synonyms: a.synonyms.join(' ; '),
      paraphrases: (paraphrases[a.id] ?? []).join(' ; '),
      description: a.description,
      module: m ? `${m.name}. ${m.description}` : a.moduleId,
      useWhen: a.useWhen ?? '',
      inputs: inputFieldNames(a.input).map(splitCamel).join(' '),
    };
  });
}
