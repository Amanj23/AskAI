import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
import mod from './m43-communities.ts';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

const outsider = (comId: string): string => {
  const com = store.c('communities').require(comId);
  return store.c('contacts').all().find((c) => !com.memberContactIds.includes(c.id))!.id;
};

describe('M43 Communities', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create community', 'Get community details', 'Update community guidelines', 'Create discussion channel', 'Join community',
      'Leave community', 'Create community post', 'Reply to community post', 'Pin community post', 'Remove reported post',
    ]);
    expect(act('M43.A10').risk).toBe('destructive');
    expect(act('M43.A05').kind).toBe('link');
    expect(act('M43.A06').kind).toBe('unlink');
  });

  it('create community / channel enforce unique names', async () => {
    const existing = store.c('communities').all()[0]!;
    await expect(run('M43.A01', { name: existing.name.toUpperCase() })).rejects.toMatchObject({ code: 'CONFLICT' });
    const c = await run('M43.A01', { name: 'Brand new' });
    expect(c.memberContactIds).toEqual([]);
    const ch = await run('M43.A04', { communityId: c.id, name: 'General' });
    expect(ch.communityId).toBe(c.id);
    await expect(run('M43.A04', { communityId: c.id, name: 'general' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M43.A04', { communityId: 'com_9999', name: 'x' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('join / leave: CONFLICT on double join and on leaving when not a member', async () => {
    const com = store.c('communities').all()[0]!;
    const who = outsider(com.id);
    expect((await run('M43.A05', { communityId: com.id, contactId: who })).memberContactIds).toContain(who);
    await expect(run('M43.A05', { communityId: com.id, contactId: who })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect((await run('M43.A06', { communityId: com.id, contactId: who })).memberContactIds).not.toContain(who);
    await expect(run('M43.A06', { communityId: com.id, contactId: who })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M43.A05', { communityId: com.id, contactId: 'con_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('posting and replying require membership and a matching channel', async () => {
    const com = store.c('communities').all()[0]!;
    const ch = store.c('communityChannels').find((c) => c.communityId === com.id)[0]!;
    const otherCh = store.c('communityChannels').find((c) => c.communityId !== com.id)[0]!;
    const member = com.memberContactIds[0]!;
    const who = outsider(com.id);
    await expect(run('M43.A07', { communityId: com.id, channelId: ch.id, authorContactId: who, title: 't', body: 'b' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    await expect(run('M43.A07', { communityId: com.id, channelId: otherCh.id, authorContactId: member, title: 't', body: 'b' })).rejects.toMatchObject({ code: 'VALIDATION' });
    const post = await run('M43.A07', { communityId: com.id, channelId: ch.id, authorContactId: member, title: 'Hello', body: 'World' });
    expect(post).toMatchObject({ parentPostId: null, pinned: false, reported: false, status: 'visible' });
    await expect(run('M43.A08', { postId: post.id, authorContactId: who, body: 'hi' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const reply = await run('M43.A08', { postId: post.id, authorContactId: member, body: 'hi' });
    expect(reply).toMatchObject({ parentPostId: post.id, channelId: ch.id, communityId: com.id });
  });

  it('cannot reply to a removed post', async () => {
    const removed = store.c('communityPosts').find((p) => p.status === 'removed')[0]!;
    const com = store.c('communities').require(removed.communityId);
    await expect(run('M43.A08', { postId: removed.id, authorContactId: com.memberContactIds[0]!, body: 'x' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('pin: top-level visible posts only, once', async () => {
    const post = store.c('communityPosts').find((p) => p.parentPostId === null && p.status === 'visible' && !p.pinned)[0]!;
    expect(await run('M43.A09', { id: post.id })).toMatchObject({ pinned: true });
    await expect(run('M43.A09', { id: post.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    const reply = store.c('communityPosts').find((p) => p.parentPostId !== null && p.status === 'visible')[0]!;
    await expect(run('M43.A09', { id: reply.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const removed = store.c('communityPosts').find((p) => p.status === 'removed')[0]!;
    await expect(run('M43.A09', { id: removed.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('remove reported post: only reported posts; unpins; keeps the record', async () => {
    const reported = store.c('communityPosts').find((p) => p.reported && p.status === 'visible')[0]!;
    store.c('communityPosts').update(reported.id, { pinned: true });
    expect(await run('M43.A10', { id: reported.id })).toMatchObject({ status: 'removed', pinned: false });
    expect(store.c('communityPosts').get(reported.id)).toBeDefined();
    await expect(run('M43.A10', { id: reported.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    const clean = store.c('communityPosts').find((p) => !p.reported && p.status === 'visible')[0]!;
    await expect(run('M43.A10', { id: clean.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('communityPosts').get(clean.id)!.status).toBe('visible');
  });
});
