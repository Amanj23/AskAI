import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import type { ActionDef, ActionId, ModuleDef, Registry } from '../types.ts';
import { buildCards, splitCamel } from './cards.ts';
import { createRetriever, splitClauses } from './retriever.ts';
import type { Embedder } from './types.ts';

/** Deterministic bag-of-words hashing embedder (normalised). */
function fakeEmbedder(): Embedder & { calls: number } {
  const dim = 128;
  const e = {
    calls: 0,
    async embed(texts: string[]) {
      e.calls++;
      return texts.map((t) => {
        const v = new Float32Array(dim);
        for (const w of t.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)) {
          let h = 2166136261;
          for (const c of w) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0;
          v[h % dim]! += 1;
        }
        const n = Math.hypot(...v) || 1;
        return v.map((x) => x / n);
      });
    },
  };
  return e;
}

interface Spec { id: ActionId; name: string; desc: string; entity: string; risk?: ActionDef['risk']; syn?: string[]; group?: string; useWhen?: string; needs?: ActionId[]; input?: Record<string, z.ZodType> }

function mk(s: Spec): ActionDef {
  const moduleId = s.id.split('.')[0] as ActionDef['moduleId'];
  return {
    id: s.id, moduleId, key: s.name.toLowerCase().replace(/\W+/g, '_'), name: s.name, description: s.desc,
    kind: 'custom', risk: s.risk ?? 'read', entity: s.entity, input: z.object(s.input ?? {}), output: z.unknown(),
    synonyms: s.syn ?? [], idempotent: true, handler: () => ({}),
    ...(s.group ? { overlapGroup: s.group } : {}), ...(s.useWhen ? { useWhen: s.useWhen } : {}), ...(s.needs ? { needs: s.needs } : {}),
  };
}

function registryOf(specs: Spec[]): Registry<unknown> {
  const actions = specs.map(mk);
  const ids = [...new Set(actions.map((a) => a.moduleId))];
  const modules: ModuleDef[] = ids.map((id) => ({
    id, key: id.toLowerCase(), name: `Module ${id}`, description: `Things about ${id}`, entity: 'x',
    actions: actions.filter((a) => a.moduleId === id),
  }));
  return { modules: () => modules, action: (id) => actions.find((a) => a.id === id), actions: () => actions, entityCard: () => undefined };
}

const SPECS: Spec[] = [
  { id: 'M01.A01', name: 'Search contacts', desc: 'Find contacts by name or email.', entity: 'contacts', input: { emailAddress: z.string(), dueDate: z.string() } },
  { id: 'M01.A02', name: 'Get contact', desc: 'Fetch one contact by id.', entity: 'contacts' },
  { id: 'M13.A01', name: 'Send email', desc: 'Send an email message to a contact.', entity: 'emails', group: 'send', useWhen: 'One-off email to one person.', syn: ['mail someone', 'write to'], needs: ['M01.A01'] },
  { id: 'M12.A01', name: 'Send SMS', desc: 'Send a text message to a contact.', entity: 'sms', group: 'send', useWhen: 'Short text message.' },
  { id: 'M28.A01', name: 'Send invoice reminder', desc: 'Remind a customer about an unpaid invoice by email.', entity: 'invoices', group: 'send', useWhen: 'Payment chasing for an invoice.', needs: ['M28.A02'] },
  { id: 'M28.A02', name: 'Search invoices', desc: 'Find invoices by status or customer.', entity: 'invoices' },
  { id: 'M28.A03', name: 'Void invoice', desc: 'Void an issued invoice so it can no longer be paid.', entity: 'invoices', syn: ['cancel invoice', 'write off invoice'] },
  { id: 'M06.A01', name: 'Cancel task', desc: 'Cancel a task that is no longer needed.', entity: 'tasks', group: 'cancel', useWhen: 'To-do items.' },
  { id: 'M21.A01', name: 'Cancel appointment', desc: 'Cancel a booked appointment.', entity: 'appointments', group: 'cancel', useWhen: 'Booked meetings.' },
  { id: 'M24.A01', name: 'Cancel event', desc: 'Cancel a group event.', entity: 'events', group: 'cancel', useWhen: 'Group events.' },
  { id: 'M30.A01', name: 'Cancel subscription', desc: 'Cancel a recurring subscription.', entity: 'subscriptions', group: 'cancel', useWhen: 'Recurring billing.' },
  { id: 'M06.A02', name: 'List overdue tasks', desc: 'Tasks past their due date.', entity: 'tasks' },
  { id: 'M06.A03', name: 'Create task', desc: 'Create a task.', entity: 'tasks', group: 'create' },
  { id: 'M06.A04', name: 'Complete task', desc: 'Mark task done.', entity: 'tasks' },
  { id: 'M06.A05', name: 'Reopen task', desc: 'Reopen a task.', entity: 'tasks' },
  { id: 'M06.A06', name: 'Assign task', desc: 'Assign task to a user.', entity: 'tasks' },
  { id: 'M06.A07', name: 'Snooze task', desc: 'Snooze a task.', entity: 'tasks' },
  { id: 'M06.A08', name: 'Archive task', desc: 'Archive a task.', entity: 'tasks' },
  { id: 'M06.A09', name: 'Delete task', desc: 'Delete a task.', entity: 'tasks' },
];

const reg = registryOf(SPECS);
const ids = (r: { id: string }[]) => r.map((x) => x.id);

describe('buildCards', () => {
  it('builds fields, splits camelCase inputs and tolerates missing paraphrases', () => {
    const cards = buildCards(reg, { 'M13.A01': ['shoot an email'] });
    const c = cards.find((x) => x.id === 'M01.A01')!;
    expect(c.inputs).toBe('email address due date');
    expect(c.paraphrases).toBe('');
    expect(cards.find((x) => x.id === 'M13.A01')!.paraphrases).toBe('shoot an email');
    expect(cards.find((x) => x.id === 'M13.A01')!.synonyms).toContain('mail someone');
    expect(splitCamel('contactIds')).toBe('contact ids');
  });
});

describe('retriever', () => {
  it('BM25-only mode ranks by lexical match and has no embedding ranks', async () => {
    const r = await createRetriever({ registry: reg, embedder: null });
    const out = await r.retrieve('void invoice', { k: 5 });
    expect(out[0]!.id).toBe('M28.A03');
    expect(out[0]!.reason).toBe('ranked');
    expect(out.every((x) => x.embRank === undefined)).toBe(true);
    expect(out[0]!.bm25Rank).toBe(1);
    expect(r.lastTimings.embed).toBe(0);
  });

  it('fuses BM25 and embedding rankings (RRF)', async () => {
    const r = await createRetriever({ registry: reg, embedder: fakeEmbedder(), config: { cacheDir: null } });
    const out = await r.retrieve('send an email to a contact', { k: 5 });
    const top = out[0]!;
    expect(top.id).toBe('M13.A01');
    expect(top.bm25Rank).toBeDefined();
    expect(top.embRank).toBeDefined();
    const expected = 1 / (60 + top.bm25Rank!) + 1 / (60 + top.embRank!);
    expect(top.score).toBeCloseTo(expected, 10);
    expect(r.lastTimings.embed).toBeGreaterThanOrEqual(0);
  });

  it('applies module and entity boosts multiplicatively', async () => {
    const r = await createRetriever({ registry: reg, embedder: null });
    const base = await r.retrieve('cancel', { k: 4, });
    const boostedMod = await r.retrieve('cancel', { k: 4, moduleHints: ['M30'] });
    const b = base.find((x) => x.id === 'M30.A01')!;
    const m = boostedMod.find((x) => x.id === 'M30.A01')!;
    expect(m.score).toBeCloseTo(b.score * 1.5, 10);
    const boostedEnt = await r.retrieve('cancel', { k: 4, entityHints: ['events'] });
    expect(boostedEnt.find((x) => x.id === 'M24.A01')!.score).toBeCloseTo(base.find((x) => x.id === 'M24.A01')!.score * 1.3, 10);
    const both = await r.retrieve('cancel', { k: 4, moduleHints: ['M24'], entityHints: ['events'] });
    expect(both[0]!.id).toBe('M24.A01');
    expect(both.find((x) => x.id === 'M24.A01')!.score).toBeCloseTo(base.find((x) => x.id === 'M24.A01')!.score * 1.5 * 1.3, 10);
  });

  it('enforces the per-module diversity quota', async () => {
    const r = await createRetriever({ registry: reg, embedder: null, config: { maxPerModule: 2 } });
    const out = await r.retrieve('task', { k: 8 });
    const ranked = out.filter((x) => x.reason === 'ranked');
    const m06 = ranked.filter((x) => x.id.startsWith('M06.'));
    expect(m06.length).toBeLessThanOrEqual(2);
    const unlimited = await (await createRetriever({ registry: reg, embedder: null })).retrieve('task', { k: 8 });
    expect(unlimited.filter((x) => x.reason === 'ranked' && x.id.startsWith('M06.')).length).toBeGreaterThan(2);
  });

  it('expands overlap groups with look-alikes, skipping generic groups, capped at k/2', async () => {
    const r = await createRetriever({ registry: reg, embedder: null });
    const out = await r.retrieve('void invoice', { k: 1 }); // top is M28.A03 (no group)
    expect(out.some((x) => x.reason === 'overlap')).toBe(false);

    const cancel = await r.retrieve('cancel appointment', { k: 1 });
    expect(cancel[0]!.id).toBe('M21.A01');
    expect(cancel.filter((x) => x.reason === 'overlap')).toHaveLength(0); // cap = floor(1/2) = 0
  });

  it('adds up to 2 look-alikes per action within the k/2 cap', async () => {
    const r = await createRetriever({ registry: reg, embedder: null });
    const out = await r.retrieve('cancel appointment', { k: 2 });
    const ov = out.filter((x) => x.reason === 'overlap');
    expect(out[0]!.id).toBe('M21.A01');
    expect(ov).toHaveLength(1); // cap = k/2 = 1 even though 2 per action allowed
    for (const o of ov) expect(['M06.A01', 'M24.A01', 'M30.A01', 'M21.A01']).toContain(o.id);
    expect(new Set(ids(out)).size).toBe(out.length);
    // ranked come first, then additions
    const firstExtra = out.findIndex((x) => x.reason !== 'ranked');
    expect(out.slice(firstExtra).every((x) => x.reason !== 'ranked')).toBe(true);
  });

  it('expands needs of needs one more level, with its own cap (D-45)', async () => {
    const chain = registryOf([
      { id: 'M01.A01', name: 'Assign owner', desc: 'Give a record to a person.', entity: 'records', needs: ['M02.A01'] },
      { id: 'M02.A01', name: 'Get workload', desc: 'Load per member of a group.', entity: 'groups', needs: ['M02.A02'] },
      { id: 'M02.A02', name: 'Find group', desc: 'Look up a group by name.', entity: 'groups' },
    ]);
    const hits = await (await createRetriever({ registry: chain, embedder: null })).retrieve('assign owner', { k: 1 });
    expect(hits.map((h) => [h.id, h.reason])).toEqual([['M01.A01', 'ranked'], ['M02.A01', 'needs'], ['M02.A02', 'needs']]);
    const one = await (await createRetriever({ registry: chain, embedder: null, config: { needsCap2: 0 } })).retrieve('assign owner', { k: 1 });
    expect(one.map((h) => h.id)).toEqual(['M01.A01', 'M02.A01']);
  });

  it('expands needs, deduped and capped', async () => {
    const r = await createRetriever({ registry: reg, embedder: null });
    const out = await r.retrieve('send invoice reminder', { k: 2 });
    expect(out[0]!.id).toBe('M28.A01');
    const needs = out.filter((x) => x.reason === 'needs');
    expect(ids(needs)).toContain('M28.A02');
    expect(new Set(ids(out)).size).toBe(out.length);

    const capped = await (await createRetriever({ registry: reg, embedder: null, config: { needsCap: 0 } })).retrieve('send invoice reminder', { k: 2 });
    expect(capped.some((x) => x.reason === 'needs')).toBe(false);
  });

  it('is deterministic', async () => {
    const mkr = () => createRetriever({ registry: reg, embedder: fakeEmbedder(), config: { cacheDir: null } });
    const [a, b] = await Promise.all([mkr(), mkr()]);
    const q = 'cancel the meeting and send a reminder';
    const o = { k: 10, moduleHints: ['M21'] };
    expect(await a.retrieve(q, o)).toEqual(await b.retrieve(q, o));
    expect(await a.retrieve(q, o)).toEqual(await a.retrieve(q, o));
  });

  it('returns empty ranking for a query with no matches in BM25-only mode', async () => {
    const r = await createRetriever({ registry: reg, embedder: null });
    expect(await r.retrieve('zzzqqq')).toEqual([]);
  });
});

describe('clause-level retrieval', () => {
  const query = 'fetch a contact, void an issued invoice, cancel a booked appointment meeting, cancel a group event, cancel a recurring subscription billing and cancel a task to-do';

  it('splits on punctuation and connectors, keeping decimals and addresses whole', () => {
    expect(splitClauses('Find Ana. Email a@x.io about 4.5 hours, then make it live')).toEqual(['Find Ana', 'Email a@x.io about 4.5 hours', 'make it live']);
    expect(splitClauses('list overdue invoices; draft email')).toEqual(['list overdue invoices', 'draft email']);
    expect(splitClauses('cancel my appointment')).toEqual([]);
    expect(splitClauses('invoices, please')).toEqual([]); // one-word fragments are not parts
  });

  it('gives each part its best hit within k, where the whole query alone would not', async () => {
    const whole = await createRetriever({ registry: reg, embedder: fakeEmbedder(), config: { cacheDir: null, clauseHits: 0, needsCap: 0, needsCap2: 0, overlapPerAction: 0 } });
    const split = await createRetriever({ registry: reg, embedder: fakeEmbedder(), config: { cacheDir: null, clauseMinK: 4, needsCap: 0, needsCap2: 0, overlapPerAction: 0 } });
    const parts = [splitClauses(query)[0]!, splitClauses(query)[1]!]; // half of k is reserved: the first two parts' best
    const best = await Promise.all(parts.map(async (p) => ids(await whole.retrieve(p, { k: 1 }))[0]!));
    const plain = ids(await whole.retrieve(query, { k: 4 }));
    const got = ids(await split.retrieve(query, { k: 4 }));
    expect(got).toHaveLength(4);
    for (const id of best) expect(got).toContain(id);
    expect(best.some((id) => !plain.includes(id))).toBe(true);
  });

  it('a single-part query, or a list smaller than clauseMinK, ranks as before with one embedding call', async () => {
    const embedder = fakeEmbedder();
    const config = { cacheDir: null };
    const split = await createRetriever({ registry: reg, embedder, config });
    const whole = await createRetriever({ registry: reg, embedder: fakeEmbedder(), config: { ...config, clauseHits: 0 } });
    for (const [q, k] of [['void an invoice', 20], [query, 8]] as const) {
      const before = embedder.calls;
      expect(await split.retrieve(q, { k })).toEqual(await whole.retrieve(q, { k }));
      expect(embedder.calls - before).toBe(1);
    }
  });

  it('ranks each part on its own words: module hints boost the whole query, not the parts (D-56)', async () => {
    const config = { cacheDir: null, clauseMinK: 4, needsCap: 0, needsCap2: 0, overlapPerAction: 0, moduleBoost: 1000 };
    const split = await createRetriever({ registry: reg, embedder: fakeEmbedder(), config });
    const whole = await createRetriever({ registry: reg, embedder: fakeEmbedder(), config: { ...config, clauseHits: 0 } });
    const part = splitClauses(query)[1]!;
    const best = ids(await whole.retrieve(part, { k: 1 }))[0]!;
    const other = reg.actions().find((a) => a.moduleId !== best.split('.')[0])!.moduleId;
    // a hint for some other module must not push this part's best action out of its reserved place
    expect(ids(await split.retrieve(query, { k: 4, moduleHints: [other] }))).toContain(best);
  });

  it('splits by default at the planner’s k (15) and not at triage’s (8)', async () => {
    const embedder = fakeEmbedder();
    const retriever = await createRetriever({ registry: reg, embedder, config: { cacheDir: null } });
    for (const k of [8, 15] as const) {
      const before = embedder.calls;
      const q = `${query}, please ${k}`;
      await retriever.retrieve(q, { k });
      // the whole query, then (planner size only) one call per clause: each clause is embedded alone (D-59)
      expect(embedder.calls - before).toBe(k === 8 ? 1 : 1 + splitClauses(q).length);
    }
  });

  it('gives every part its first hit even when there are more parts than half of k', async () => {
    const config = { cacheDir: null, needsCap: 0, needsCap2: 0, overlapPerAction: 0 };
    const whole = await createRetriever({ registry: reg, embedder: fakeEmbedder(), config: { ...config, clauseHits: 0 } });
    const split = await createRetriever({ registry: reg, embedder: fakeEmbedder(), config: { ...config, clauseMinK: 4 } });
    const best = await Promise.all(splitClauses(query).map(async (p) => ids(await whole.retrieve(p, { k: 1 }))[0]!));
    const got = ids(await split.retrieve(query, { k: best.length }));
    for (const id of best) expect(got).toContain(id);
  });
});

describe('planner-size lists (D-59)', () => {
  // names share no words (or near-words) with the queries, so these never come in as ranked hits
  const lookups: Spec[] = [0, 1, 2].map((i) => ({ id: `M0${i + 2}.A01` as ActionId, name: `Zebra quux ${i}`, desc: `Plugh xyzzy ${i}.`, entity: `zebras${i}` }));
  const deps = lookups.map((l) => l.id);
  const write: Spec = { id: 'M01.A01', name: 'Book meeting', desc: 'Book a meeting for a contact.', entity: 'meetings', risk: 'write', needs: deps };
  const read: Spec = { id: 'M01.A02', name: 'Show meetings', desc: 'List booked meetings.', entity: 'meetings', needs: deps };
  const needsOf = (hits: { id: string; reason: string }[]) => hits.filter((h) => h.reason === 'needs').map((h) => h.id);
  const config = { needsCap: 1, cacheDir: null };

  it('give a selected write all of its declared lookups, past needsCap, only in the planner\'s lists', async () => {
    const r = await createRetriever({ registry: registryOf([write, ...lookups]), embedder: null, config });
    expect(needsOf(await r.retrieve('book meeting', { k: 15 }))).toEqual(deps);
    expect(needsOf(await r.retrieve('book meeting', { k: 1 }))).toHaveLength(1); // triage-size list: capped as before
  });

  it('keep the cap on a read\'s lookups', async () => {
    const r = await createRetriever({ registry: registryOf([read, ...lookups]), embedder: null, config });
    expect(needsOf(await r.retrieve('show meetings', { k: 15 }))).toHaveLength(1);
  });

  it('embed each part of a multi-part request on its own, so it ranks exactly as it would alone', async () => {
    const sizes: number[] = [];
    const base = fakeEmbedder();
    const embedder: Embedder = { async embed(texts) { sizes.push(texts.length); return base.embed(texts); } };
    const r = await createRetriever({ registry: reg, embedder, config: { cacheDir: null } });
    sizes.length = 0; // the catalog index is built in batches; only query embedding is checked
    await r.retrieve('cancel the appointment, void the invoice and send the reminder', { k: 15 });
    expect(sizes.length).toBeGreaterThan(1);
    expect(sizes.every((n) => n === 1)).toBe(true);
  });

  it('allow more look-alikes in the planner\'s lists than in triage\'s', async () => {
    const mates: Spec[] = [{ ...write, group: 'g', needs: [] }, ...lookups.map((l) => ({ ...l, group: 'g' }))];
    const r = await createRetriever({ registry: registryOf(mates), embedder: null, config: { overlapCapFraction: 0, plannerOverlapCapFraction: 1, cacheDir: null } });
    expect((await r.retrieve('book meeting', { k: 8 })).some((x) => x.reason === 'overlap')).toBe(false);
    expect((await r.retrieve('book meeting', { k: 15 })).filter((x) => x.reason === 'overlap')).toHaveLength(2); // 2 per action
  });
});
