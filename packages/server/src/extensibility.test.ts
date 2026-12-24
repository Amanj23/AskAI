/**
 * R-12: a new module is added with the catalog's factories and runs on the unchanged agent. Module 51 lives only in this
 * test; it reuses the tickets collection, so no store or core change is involved.
 */
import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { createScriptedClient, createRetriever, type AgentEvent, type LlmResponse, type ModuleDef, type Registry } from '@askai/core';
import { MODULES, createAction, createRegistry, eq, loadParaphrases, searchAction } from '@askai/catalog';
import type { Store } from '@askai/store';
import { createRuntime } from './runtime.ts';

// An object literal, not defineModule(): that helper insists on the catalog's exactly-10-actions shape.
const warrantyClaims: ModuleDef<Store> = {
  id: 'M51',
  key: 'warranty_claims',
  name: 'Warranty Claims',
  description: 'Repair or replacement claims for products still under guarantee.',
  entity: 'tickets',
  actions: [
    createAction({
      id: 'M51.A01',
      name: 'Register warranty claim',
      description: 'Open a claim for a faulty product that is still under warranty.',
      synonyms: ['file a warranty claim', 'product broke under guarantee', 'request a warranty repair'],
      entity: 'tickets',
      input: z.object({ product: z.string().min(1), fault: z.string().min(1), contactId: z.string().optional() }),
      refs: { contactId: 'contacts' },
      build: (i, ctx) => ({
        subject: `Warranty claim: ${i.product}`, description: i.fault, contactId: i.contactId ?? null, ownerId: null,
        priority: 'medium' as const, status: 'open' as const, notes: [], replies: [],
        slaDueAt: new Date(ctx.clock.now().getTime() + 24 * 3_600_000).toISOString(), firstResponseAt: null,
      }),
    }),
    searchAction({
      id: 'M51.A02',
      name: 'Search warranty claims',
      description: 'Find warranty claims by product or status.',
      synonyms: ['list warranty claims', 'open guarantee cases'],
      entity: 'tickets',
      textFields: ['subject', 'description'],
      filters: { status: eq('status', z.enum(['open', 'pending', 'resolved', 'closed'])) },
    }),
  ],
};

const usage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 0, cacheWriteTokens: 0 };
const resp = (json: unknown): LlmResponse => ({ text: JSON.stringify(json), json, usage, model: 'claude-haiku-5-5', durationMs: 1 });
const REQUEST = "A customer's blender stopped working while still under warranty, please file a claim";

describe('registering module 51 (R-12)', () => {
  const registry = createRegistry([...MODULES, warrantyClaims]);
  const retriever = createRetriever({ registry: registry as unknown as Registry, paraphrases: loadParaphrases(), embedder: null });

  it('adds its actions to the 500 and the retriever finds them from a natural request', async () => {
    expect(registry.actions()).toHaveLength(502);
    const hits = await (await retriever).retrieve(REQUEST, { k: 8 });
    expect(hits.map((h) => h.id)).toContain('M51.A01');
  });

  it('plans, validates and executes the new action on the unchanged agent, changing the store', async () => {
    const llm = createScriptedClient([resp({
      route: 'direct', searchQuery: REQUEST, changes: true,
      plan: { intent: 'file a warranty claim', steps: [{ id: 's1', action: 'M51.A01', args: { product: 'blender', fault: 'stopped working' }, label: 'File the claim' }] },
    })]);
    const rt = await createRuntime({ llm, retriever: await retriever, decorateRegistry: () => registry });
    const before = rt.store.c('tickets').all().length;
    const events: AgentEvent[] = [];
    await rt.turn(rt.newSession('m51'), { text: REQUEST }, (e) => events.push(e));

    expect(llm.calls[0]!.messages.map((m) => m.content).join('\n')).toContain('M51.A01'); // offered to the model
    expect(events.find((e) => e.kind === 'final')).toMatchObject({ summary: { done: 1, failed: 0 } });
    const tickets = rt.store.c('tickets').all();
    expect(tickets).toHaveLength(before + 1);
    expect(tickets.at(-1)).toMatchObject({ subject: 'Warranty claim: blender', description: 'stopped working', status: 'open' });
  });
});
