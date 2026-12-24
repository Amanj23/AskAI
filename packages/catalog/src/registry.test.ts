/**
 * Catalog invariants (C2.5, R-04 R-05 R-24): checked against the names extracted from the catalog PDF.
 * Also audits the conventions in docs/MODULE-GUIDE.md across all 500 actions.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { MODULES, createRegistry, buildEntityCard } from './registry.ts';

const PDF: Record<string, { name: string; description: string; actions: string[] }> =
  JSON.parse(readFileSync(new URL('./catalog-names.json', import.meta.url), 'utf8'));
const reg = createRegistry();
const all = reg.actions();

describe('catalog invariants', () => {
  it('has exactly 50 modules × 10 actions = 500 unique actions', () => {
    expect(MODULES).toHaveLength(50);
    for (const m of MODULES) expect(m.actions, m.id).toHaveLength(10);
    expect(all).toHaveLength(500);
    expect(new Set(all.map((a) => a.id)).size).toBe(500);
  });

  it('module ids, names and descriptions match the catalog PDF', () => {
    for (const m of MODULES) {
      const p = PDF[m.id];
      expect(p, m.id).toBeDefined();
      expect(m.name, m.id).toBe(p!.name);
      expect(m.description, m.id).toBe(p!.description);
    }
  });

  it('every action id and name matches the PDF, in order', () => {
    for (const m of MODULES) {
      m.actions.forEach((a, i) => {
        expect(a.id).toBe(`${m.id}.A${String(i + 1).padStart(2, '0')}`);
        expect(a.name, a.id).toBe(PDF[m.id]!.actions[i]);
        expect(a.moduleId).toBe(m.id);
      });
    }
  });
});

describe('module guide conventions (audit)', () => {
  it('every action has a description, ≥3 synonyms, schemas and a handler', () => {
    const problems: string[] = [];
    for (const a of all) {
      if (!a.description || a.description.length < 15) problems.push(`${a.id} description`);
      if (a.synonyms.length < 3) problems.push(`${a.id} synonyms=${a.synonyms.length}`);
      if (typeof a.handler !== 'function' || !a.input || !a.output) problems.push(`${a.id} shape`);
    }
    expect(problems).toEqual([]);
  });

  it('reads never change state: kind get/search are risk read', () => {
    const bad = all.filter((a) => (a.kind === 'get' || a.kind === 'search') && a.risk !== 'read').map((a) => a.id);
    expect(bad).toEqual([]);
  });

  it('risk tags follow D-12 name rules', () => {
    const problems: string[] = [];
    for (const a of all) {
      const n = a.name.toLowerCase();
      if (/^(get|search|list|view|preview|check (?!in\b)|count|validate|calculate|find|summarize|render)\b/.test(n) && a.risk !== 'read' && !/^validate coupon/.test(n))
        if (!['M17.A09'].includes(a.id)) problems.push(`${a.id} "${a.name}" is ${a.risk}, expected read`);
      if (/^(send|publish|launch|issue invoice|invite|execute|record simulated payment)\b/.test(n) && a.risk !== 'external')
        problems.push(`${a.id} "${a.name}" is ${a.risk}, expected external`);
      if (/^(archive|delete|void|revoke|deactivate|merge|remove|disqualify|unpublish|retire)\b/.test(n) && a.risk !== 'destructive')
        problems.push(`${a.id} "${a.name}" is ${a.risk}, expected destructive`);
    }
    expect(problems).toEqual([]);
  });

  it('overlap groups carry a useWhen line', () => {
    const bad = all.filter((a) => a.overlapGroup && !a.useWhen).map((a) => a.id);
    expect(bad).toEqual([]);
  });

  it('needs references point at real actions', () => {
    const bad = all.flatMap((a) => (a.needs ?? []).filter((n) => !reg.action(n)).map((n) => `${a.id}→${n}`));
    expect(bad).toEqual([]);
  });
});

describe('entity cards', () => {
  it('build for every primary entity with fields and a sample row', () => {
    for (const m of MODULES) {
      const card = buildEntityCard(m.entity);
      expect(card, m.entity).toBeDefined();
      expect(card!.fields.length, m.entity).toBeGreaterThan(2);
    }
    const leads = buildEntityCard('leads')!;
    expect(leads.fields.find((f) => f.name === 'source')).toMatchObject({ type: 'enum' });
    expect(leads.fields.find((f) => f.name === 'contactId')).toMatchObject({ type: 'id' });
    expect(leads.sample.id).toBe('led_0001');
  });

  it('every entity names 1-4 display fields that it has', async () => {
    const { ENTITY_KEYS } = await import('@askai/store');
    const bad = ENTITY_KEYS.flatMap((e) => {
      const card = buildEntityCard(e)!;
      const names = new Set(card.fields.map((f) => f.name));
      const display = card.display ?? [];
      return display.length >= 1 && display.length <= 4 && display.every((f) => names.has(f)) ? [] : [`${e}: ${display.join(', ')}`];
    });
    expect(bad).toEqual([]);
  });

  it('options built from seeded records are distinct, readable and free of bare ids', async () => {
    const { clarifyOptions } = await import('../../core/src/agent/options.ts');
    const { createSeededStore, ENTITY_KEYS } = await import('@askai/store');
    const store = createSeededStore();
    const ctx = { timeZone: store.clock.timeZone, refLabel: (field: string, id: string) => reg.refLabel!(field, id, { store } as never) };
    for (const e of ENTITY_KEYS) {
      const out = clarifyOptions(store.c(e).all().slice(0, 8) as unknown as Record<string, unknown>[], buildEntityCard(e), ctx);
      expect(new Set(out).size, e).toBe(out.length);
      for (const o of out) expect(o, e).not.toMatch(/^[a-z]+_\d+$/);
    }
  }, 60_000);
});

describe('an action\'s entity is the kind of record its `id` names (D-43)', () => {
  it('holds for every action that takes an id: an id of its own entity is never NOT_FOUND as another entity', async () => {
    const { z } = await import('zod');
    const { createSeededStore } = await import('@askai/store');
    const bad: string[] = [];
    for (const a of createRegistry().actions()) {
      const props = (z.toJSONSchema(a.input, { io: 'input', unrepresentable: 'any' }) as { properties?: Record<string, unknown> }).properties ?? {};
      if (!('id' in props)) continue;
      const store = createSeededStore();
      const rec = store.c(a.entity as never).all()[0] as { id: string } | undefined;
      if (!rec) { bad.push(`${a.id}: no ${a.entity} records`); continue; }
      const ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
      try { await a.handler(a.input.parse({ id: rec.id }) as never, ctx as never); } catch (e) {
        const d = (e as { code?: string; details?: { entity?: string } });
        if (d.code === 'NOT_FOUND' && d.details?.entity && d.details.entity !== a.entity) bad.push(`${a.id}: id means ${d.details.entity}, entity says ${a.entity}`);
      }
    }
    expect(bad).toEqual([]);
  }, 60_000);
});
