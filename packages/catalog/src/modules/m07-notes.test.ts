import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from './m07-notes.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

describe('M07 Notes', () => {
  it('has the 10 catalog actions with exact names and D-12 risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create note', 'Get note', 'Search notes', 'Update note', 'Delete note',
      'Attach note to record', 'Detach note from record', 'Pin note', 'Unpin note', 'View note revision history',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M07.A02': 'read', 'M07.A03': 'read', 'M07.A10': 'read', 'M07.A05': 'destructive', 'M07.A01': 'write', 'M07.A07': 'write' });
  });

  it('create validates the attached record and defaults the author to the actor', async () => {
    const ct = store.c('contacts').all()[0]!;
    const n = await run('M07.A01', { body: 'Called, wants a demo', attachedTo: { entity: 'contacts', id: ct.id } });
    expect(n).toMatchObject({ authorId: 'usr_0001', attachedTo: { entity: 'contacts', id: ct.id }, pinned: false, revisions: [] });
    await expect(run('M07.A01', { body: 'x', attachedTo: { entity: 'contacts', id: 'con_9999' } })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M07.A01', { body: 'x', attachedTo: { entity: 'nonsense', id: 'x' } })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M07.A01', { body: 'x', authorId: 'usr_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(act('M07.A01').input.parseAsync({ body: '' })).rejects.toThrow();
  });

  it('search by attached record, entity, pinned and text; pinned sort first', async () => {
    const ct = store.c('contacts').all()[0]!;
    const n = await run('M07.A01', { body: 'zebra keyword', attachedTo: { entity: 'contacts', id: ct.id } });
    expect((await run('M07.A03', { attachedToId: ct.id })).items.map((x: { id: string }) => x.id)).toContain(n.id);
    expect((await run('M07.A03', { query: 'ZEBRA' })).items.map((x: { id: string }) => x.id)).toEqual([n.id]);
    const co = await run('M07.A03', { attachedToEntity: 'companies', limit: 200 });
    expect(co.total).toBe(store.c('notes').count((x) => x.attachedTo?.entity === 'companies'));
    const un = await run('M07.A03', { unattached: true, limit: 200 });
    expect(un.total).toBe(store.c('notes').count((x) => x.attachedTo === null));
    const pinned = await run('M07.A03', { pinned: true, limit: 200 });
    expect(pinned.items.every((x: { pinned: boolean }) => x.pinned)).toBe(true);
    const all = await run('M07.A03', { limit: 200 });
    const flags = all.items.map((x: { pinned: boolean }) => x.pinned);
    expect(flags).toEqual([...flags].sort((a, b) => Number(b) - Number(a)));
  });

  it('update stores the previous body as a revision; history is newest first; identical text refused', async () => {
    const n = store.c('notes').find((x) => x.revisions.length === 0)[0]!;
    await expect(run('M07.A04', { id: n.id, body: n.body })).rejects.toMatchObject({ code: 'VALIDATION' });
    const u1 = await run('M07.A04', { id: n.id, body: 'second version' });
    expect(u1.body).toBe('second version');
    expect(u1.revisions).toEqual([{ at: store.clock.now().toISOString(), body: n.body, authorId: 'usr_0001' }]);
    const u2 = await run('M07.A04', { id: n.id, body: 'third version' });
    expect(u2.revisions.map((r: { body: string }) => r.body)).toEqual([n.body, 'second version']);
    const h = await run('M07.A10', { id: n.id });
    expect(h).toMatchObject({ noteId: n.id, revisionCount: 2, current: { body: 'third version' } });
    await expect(run('M07.A10', { id: 'not_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('delete removes the note permanently', async () => {
    const n = store.c('notes').all()[0]!;
    const r = await run('M07.A05', { id: n.id });
    expect(r).toMatchObject({ deleted: true, id: n.id });
    expect(store.c('notes').get(n.id)).toBeUndefined();
    await expect(run('M07.A05', { id: n.id })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('attach / detach guards', async () => {
    const loose = store.c('notes').find((x) => x.attachedTo === null)[0] ?? await run('M07.A01', { body: 'loose' });
    const [c1, c2] = store.c('contacts').all();
    await expect(run('M07.A06', { id: loose.id, entity: 'contacts', recordId: 'con_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M07.A06', { id: loose.id, entity: 'nonsense', recordId: c1!.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M07.A07', { id: loose.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    const att = await run('M07.A06', { id: loose.id, entity: 'contacts', recordId: c1!.id });
    expect(att.attachedTo).toEqual({ entity: 'contacts', id: c1!.id });
    await expect(run('M07.A06', { id: loose.id, entity: 'contacts', recordId: c1!.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M07.A06', { id: loose.id, entity: 'contacts', recordId: c2!.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect((await run('M07.A07', { id: loose.id })).attachedTo).toBeNull();
    expect(store.c('notes').get(loose.id)).toBeDefined();
  });

  it('pin and unpin are strict toggles', async () => {
    const n = store.c('notes').find((x) => !x.pinned)[0]!;
    await expect(run('M07.A09', { id: n.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await run('M07.A08', { id: n.id })).pinned).toBe(true);
    await expect(run('M07.A08', { id: n.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await run('M07.A09', { id: n.id })).pinned).toBe(false);
  });
});
