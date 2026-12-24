import { describe, it, expect } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import contactsModule from '../modules/m01-contacts.ts';
import leadsModule from '../modules/m03-leads.ts';
import { entityWords, tieredSearch, tokenize } from './index.ts';

interface Row { name: string; description: string }
const rows: Row[] = [
  { name: 'Liz Martinez', description: '' },
  { name: 'Elizabeth Martinez', description: '' },
  { name: 'Jen Davis', description: '' },
  { name: 'Jennifer Davis', description: '' },
  { name: 'Luxurious Concrete Fish', description: 'A chair' },
  { name: 'Luxurious Concrete Pizza', description: 'Pairs well with Fish' },
  { name: 'High-Score Leads', description: '' },
  { name: 'Acme Downtown', description: '' },
  { name: 'Roger Kemmer', description: '' },
  { name: 'Zoë Brûlé', description: '' },
];
const find = (query: string): string[] =>
  tieredSearch(rows, query, { name: (r) => r.name, text: (r) => `${r.name} ${r.description}` }).map((r) => r.name);

describe('tokenize', () => {
  it('splits on punctuation, strips diacritics and possessives', () => {
    expect(tokenize("Zoë's High-Score O'Brien’s")).toEqual(['zoe', 'high', 'score', 'o', 'brien']);
  });
});

describe('tieredSearch', () => {
  it.each([
    ['Liz Martinez', ['Liz Martinez']],
    ['Jen Davis', ['Jen Davis']],
    ['Luxurious Concrete Fish', ['Luxurious Concrete Fish']],
    ['Martinez', ['Liz Martinez', 'Elizabeth Martinez']],
    ['high score leads', ['High-Score Leads']],
    ["Roger Kemmer's", ['Roger Kemmer']],
    ['roger kemmers', ['Roger Kemmer']],
    ['zoe brule', ['Zoë Brûlé']],
    ['acme downtown office', ['Acme Downtown']],
    ['downtown office', []],
    ['Elizab', ['Elizabeth Martinez']],
    ['concrete pizza pairs', ['Luxurious Concrete Pizza']],
    ['Liz Smith', []],
  ])('%s', (query, expected) => {
    expect(find(query)).toEqual(expected);
  });

  it('returns nothing when nothing matches, also for one address or code', () => {
    expect(find('Quentin Zorvane')).toEqual([]);
    expect(find('Zorvane')).toEqual([]);
    expect(find('nobody@acme.downtown')).toEqual([]);
    expect(find('Roger-1042')).toEqual([]);
  });
});

describe('entity words and abbreviations', () => {
  const named = (names: string[], entity: string[], query: string): string[] =>
    tieredSearch(names, query, { name: (n) => n, text: (n) => n }, entityWords(...entity));

  it.each([
    ['high score leads smart list', ['smart lists', 'smartLists'], 'High-Score Leads'],
    ['course customer success playbook', ['courses'], 'Customer Success Playbook'],
    ['Downtown Office listing', ['business listings', 'businessListings'], 'Downtown Office'],
    ['Dec referral push', ['campaigns'], 'December Referral Push'],
  ])('%s', (query, entity, expected) => {
    expect(named([expected, 'Winback Offer'], entity, query)).toEqual([expected]);
  });

  it('knows singular and plural forms of the labels', () => {
    const words = entityWords('business listings', 'businessListings', 'courses', 'taxRules', 'categories', 'lead');
    for (const w of ['business', 'listing', 'listings', 'course', 'courses', 'tax', 'rule', 'category', 'lead', 'leads']) expect(words).toContain(w);
  });

  it('keeps the entity words of a query made only of them', () => {
    expect(named(['Newsletter', 'Smart List Starter'], ['smartLists'], 'smart list')).toEqual(['Smart List Starter']);
  });

  it('prefers the name holding the entity word, and a whole word over the start of one', () => {
    expect(named(['Sales Basics', 'Sales Course'], ['courses'], 'sales course')).toEqual(['Sales Course']);
    expect(named(['December Push', 'Dec Push'], ['campaigns'], 'dec push')).toEqual(['Dec Push']);
    expect(named(['Jane Smith'], ['contacts'], 'Jane Doe contact')).toEqual([]);
  });
});

describe('search actions', () => {
  const store: Store = createSeededStore();
  const ctx: HandlerContext<Store> = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
  const template = store.c('contacts').all()[0]!;
  const add = (firstName: string, archived = false): string => {
    const rest: Partial<typeof template> = { ...template };
    delete rest.id;
    delete rest.createdAt;
    delete rest.updatedAt;
    return store.c('contacts').insert({ ...(rest as typeof template), firstName, lastName: 'Zorvane', email: null, phone: null, archived }).id;
  };
  const liz = add('Liz');
  const elizabeth = add('Elizabeth');
  add('Lizbeth', true);
  const run = async (actions: readonly ActionDef<unknown, unknown, Store>[], id: string, raw: unknown): Promise<string[]> => {
    const def = actions.find((a) => a.id === id)!;
    const out = (await def.handler(def.input.parse(raw), ctx)) as { items: { id: string }[] };
    return out.items.map((i) => i.id);
  };

  it('drops the entity words of the search action and of the lead search', async () => {
    const list = store.c('smartLists').insert({ name: 'Zorvane Score', entity: 'contacts', filters: [] }).id;
    const smartLists = (await import('../modules/m09-smart-lists.ts')).default.actions;
    expect(await run(smartLists, 'M09.A03', { query: 'zorvane score smart list' })).toEqual([list]);
    const all = await run(leadsModule.actions, 'M03.A03', { limit: 200 });
    const contact = store.c('contacts').require(store.c('leads').require(all[0]!).contactId);
    const byName = await run(leadsModule.actions, 'M03.A03', { query: `${contact.firstName} ${contact.lastName}` });
    expect(await run(leadsModule.actions, 'M03.A03', { query: `${contact.firstName} ${contact.lastName} lead` })).toEqual(byName);
  });

  it('prefers the exact contact name, keeping filters', async () => {
    expect(await run(contactsModule.actions, 'M01.A03', { query: 'Liz Zorvane' })).toEqual([liz]);
    expect((await run(contactsModule.actions, 'M01.A03', { query: 'Zorvane' })).sort()).toEqual([liz, elizabeth].sort());
  });

  it('applies the same tiers to lead search by contact name', async () => {
    const lead = (contactId: string): string => store.c('leads').insert({
      contactId, source: 'organic', campaignId: null, status: 'new', score: 1, ownerId: null,
      qualificationAnswers: {}, disqualifiedReason: null, convertedOpportunityId: null,
    }).id;
    const first = lead(liz);
    lead(elizabeth);
    expect(await run(leadsModule.actions, 'M03.A03', { query: 'Liz Zorvane' })).toEqual([first]);
  });
});
