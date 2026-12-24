/** A lookup for one record that matches many: up to 8 options for the user, 3 of them for later prompts. */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createScriptedClient } from '../llm/index.ts';
import { createRetriever } from '../retrieval/index.ts';
import type { ActionDef, AgentEvent, Registry } from '../types.ts';
import { createAgent } from './agent.ts';
import { contextBlock } from './session.ts';

const rows = Array.from({ length: 12 }, (_, i) => ({ id: `con_${i + 1}`, name: `Ana ${i + 1}` }));
const find: ActionDef = {
  id: 'M01.A01', moduleId: 'M01', key: 'find', name: 'Find contacts', description: 'Find contacts.', kind: 'search', risk: 'read',
  entity: 'contacts', input: z.object({}), output: z.unknown(), synonyms: [], idempotent: true, handler: () => ({ items: rows, total: 12 }),
};
const registry: Registry = {
  modules: () => [{ id: 'M01', key: 'contacts', name: 'Contacts', description: 'People.', entity: 'contacts', actions: [find] }],
  actions: () => [find], action: () => find,
  entityCard: (entity) => ({ entity, fields: [{ name: 'name', type: 'string' }], sample: {}, display: ['name'] }),
};
const usage = { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0 };
const reply = (json: unknown) => ({ text: JSON.stringify(json), json, usage, model: 'claude-haiku-5-5', durationMs: 1 });

describe('a lookup with many matches', () => {
  it('offers 8 to the user and keeps 3 for later prompts', async () => {
    const llm = createScriptedClient([reply({ route: 'complex', searchQuery: 'ana' }), reply({
      type: 'plan', plan: { intent: 'find Ana', steps: [{ id: 's1', action: 'M01.A01', args: {}, expect: 'one', label: 'Find Ana' }] },
    })]);
    const clock = { now: () => new Date('2026-12-17T10:00:00Z'), timeZone: 'UTC' };
    const agent = createAgent({
      registry, llm, clock, retriever: await createRetriever({ registry, embedder: null }), models: { fast: 'claude-haiku-5-5', strong: 'claude-sonnet-5-5' },
      recordChanges: async (fn) => ({ value: await fn(), changes: { created: [], updated: [], deleted: [], external: [] } }),
      makeContext: () => ({ store: {}, clock, actor: { userId: 'usr_1', name: 'Admin', role: 'admin' } }),
    });
    const session = agent.newSession('s');
    const events: AgentEvent[] = [];
    await agent.turn(session, { text: 'open Ana' }, (e) => events.push(e));
    const c = events.find((e): e is Extract<AgentEvent, { kind: 'clarify' }> => e.kind === 'clarify')!;
    expect(c.options).toEqual(rows.slice(0, 8).map((r) => r.name));
    expect(c.question).toContain('matched 12 records; the list shows the first 8.');
    const context = contextBlock(session, true);
    expect(context).toContain('Options: Ana 1 | Ana 2 | Ana 3');
    expect(context).not.toContain('Ana 4');
  });
});
