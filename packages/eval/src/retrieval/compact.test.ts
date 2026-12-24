/** The compact planner cards (config `smallPrompt`) over the real catalog: nothing needed to fill an action is dropped. */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createRegistry } from '@askai/catalog';
import { renderAction } from '../../../core/src/agent/prompts.ts';
import { renderActionBrief, renderActionCompact } from '../../../core/src/agent/compact.ts';

interface Node { properties?: Record<string, Node>; required?: string[]; items?: Node; anyOf?: Node[]; oneOf?: Node[]; enum?: unknown[]; const?: unknown }

describe('compact action cards', () => {
  it('keep every argument name, required marker and allowed value, and are shorter', () => {
    let full = 0;
    let compact = 0;
    for (const a of createRegistry().actions()) {
      const card = renderActionCompact(a as never);
      full += renderAction(a as never).length;
      compact += card.length;
      const walk = (n: Node): void => {
        for (const [name, p] of Object.entries(n.properties ?? {})) {
          expect(card, `${a.id} ${name}`).toContain(`${name}${n.required?.includes(name) ? ':' : '?:'}`);
          walk(p);
        }
        for (const v of [...(n.enum ?? []), ...(n.const === undefined ? [] : [n.const])]) expect(card, a.id).toContain(String(v));
        for (const c of [...(n.items ? [n.items] : []), ...(n.anyOf ?? []), ...(n.oneOf ?? [])]) walk(c);
      };
      walk(z.toJSONSchema(a.input, { io: 'input', unrepresentable: 'any' }) as Node);
      expect(card).not.toContain('additionalProperties');
    }
    expect(compact).toBeLessThan(full * 0.75);
  });

  it('brief cards (past the top candidates, D-59) keep every argument, marker and allowed value, and "use when"', () => {
    let compact = 0;
    let brief = 0;
    for (const a of createRegistry().actions()) {
      const card = renderActionBrief(a as never);
      compact += renderActionCompact(a as never).length;
      brief += card.length;
      if (a.useWhen) expect(card).toContain(a.useWhen);
      expect(card).not.toContain(a.description);
      const walk = (n: Node): void => {
        for (const [name, p] of Object.entries(n.properties ?? {})) {
          expect(card, `${a.id} ${name}`).toContain(`${name}${n.required?.includes(name) ? ':' : '?:'}`);
          walk(p);
        }
        for (const v of [...(n.enum ?? []), ...(n.const === undefined ? [] : [n.const])]) expect(card, a.id).toContain(String(v));
        for (const c of [...(n.items ? [n.items] : []), ...(n.anyOf ?? []), ...(n.oneOf ?? [])]) walk(c);
      };
      walk(z.toJSONSchema(a.input, { io: 'input', unrepresentable: 'any' }) as Node);
    }
    expect(brief).toBeLessThan(compact * 0.7);
  });
});
