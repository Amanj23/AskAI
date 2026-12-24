/**
 * Planners borrow "created"/"updated" from the follow-up syntax `$last.<step>.created` and use it on a write step of the
 * same plan, whose result already is the record written. Such refs are rewritten once, before validation, to the plain
 * form. A step's own declared `created`/`updated` field, a read step and an unknown output shape are all left alone.
 */
import type { Plan, Registry } from '../types.ts';
import { outputShape } from './shapes.ts';

export interface Normalized {
  plan: Plan;
  /** One "before → after" per rewritten ref, for the trace. */
  rewritten: string[];
}

const ALIAS = /^\$(s\d+)\.(created|updated)((?:[.[]\S*)?)$/;
const TEMPLATE = /\{\{\s*(s\d+\.(?:created|updated)[^}]*?)\s*\}\}/g;

export function normalizeRecordRefs(plan: Plan, registry: Registry): Normalized {
  const steps = new Map(plan.steps.map((s) => [s.id, s]));
  const rewritten: string[] = [];

  const rewrite = (ref: string): string => {
    const m = ALIAS.exec(ref);
    if (!m) return ref;
    const [, id = '', name = '', rest = ''] = m;
    const step = steps.get(id);
    const def = step && 'action' in step ? registry.action(step.action) : undefined;
    if (!step || !def || def.risk === 'read') return ref;
    const shape = outputShape(def.output);
    if (shape.list || !shape.fields || shape.fields.has(name)) return ref;
    // As on `$last`, "created"/"created[N]" name ids, so a bare one reads as the id; a field after it is that record's field.
    let path: string;
    if ('forEach' in step && step.forEach !== undefined) {
      // the step's result is the list of records written
      if (rest === '') path = '.ids';
      else if (/^\[\d+\]$/.test(rest)) path = `${rest}.id`;
      else if (rest.startsWith('[') || rest === '.ids' || rest === '.count') path = rest;
      else path = `[*]${rest}`;
    } else {
      // one record: only "the first one" is an index that means anything
      const tail = rest.replace(/^\[0\]/, '');
      if (tail.startsWith('[')) return ref;
      path = tail === '' ? '.id' : tail;
    }
    const out = `$${id}${path}`;
    rewritten.push(`${ref} → ${out}`);
    return out;
  };

  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') {
      if (v.startsWith('$')) return rewrite(v);
      return v.replace(TEMPLATE, (whole: string, expr: string) => {
        const out = rewrite(`$${expr}`);
        return out === `$${expr}` ? whole : `{{${out.slice(1)}}}`;
      });
    }
    if (Array.isArray(v)) return v.map(walk);
    if (typeof v === 'object' && v !== null) return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };

  const next = plan.steps.map((s) => Object.fromEntries(Object.entries(s).map(([k, v]) => [k, k === 'id' || k === 'label' ? v : walk(v)])) as unknown as Plan['steps'][number]);
  return rewritten.length ? { plan: { ...plan, steps: next }, rewritten } : { plan, rewritten };
}
