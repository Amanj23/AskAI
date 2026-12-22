/**
 * M43 Communities. Catalog: "Operate discussion spaces and moderate content."
 * Membership lives in communities.memberContactIds. Posting and replying require membership.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import { ENTITIES } from '@askai/store';
import {
  defineModule, getAction, createAction, patchAction, customAction, assertRef,
} from '../factories/index.ts';

export default defineModule({
  id: 'M43',
  key: 'communities',
  name: 'Communities',
  description: 'Operate discussion spaces and moderate content.',
  entity: 'communities',
  actions: [
    createAction({
      id: 'M43.A01', name: 'Create community',
      description: 'Create a discussion community with a name, description and guidelines. Names are unique (case-insensitive).',
      synonyms: ['start a community', 'new discussion space', 'set up a forum', 'add community'],
      overlapGroup: 'create',
      useWhen: 'Creating a whole community. For a channel inside one use Create discussion channel; for a post use Create community post.',
      entity: 'communities',
      input: z.object({ name: z.string().min(1).max(120), description: z.string().max(2000).optional(), guidelines: z.string().max(5000).optional() }),
      validate: (i, ctx) => {
        if (ctx.store.c('communities').count((c) => c.name.toLowerCase() === i.name.trim().toLowerCase()) > 0) {
          throw new ActionError('CONFLICT', `A community named "${i.name}" already exists`);
        }
      },
      build: (i) => ({ name: i.name.trim(), description: i.description ?? '', guidelines: i.guidelines ?? '', memberContactIds: [] }),
    }),

    getAction({
      id: 'M43.A02', name: 'Get community details',
      description: 'Fetch one community by id with its guidelines and member ids.',
      synonyms: ['show community', 'community info', 'open community'],
      overlapGroup: 'get',
      useWhen: 'You have a community id.',
      entity: 'communities',
    }),

    patchAction({
      id: 'M43.A03', name: 'Update community guidelines',
      description: "Replace a community's guidelines text.",
      synonyms: ['edit community rules', 'change house rules', 'set code of conduct'],
      entity: 'communities',
      input: z.object({ id: z.string(), guidelines: z.string().max(5000) }),
      apply: (_c, i) => ({ guidelines: i.guidelines }),
    }),

    createAction({
      id: 'M43.A04', name: 'Create discussion channel',
      description: 'Add a discussion channel to a community. Channel names are unique within a community (case-insensitive).',
      synonyms: ['add channel', 'new topic channel', 'create a forum section'],
      overlapGroup: 'create',
      useWhen: 'Creating a channel inside an existing community.',
      entity: 'communityChannels',
      input: z.object({ communityId: z.string(), name: z.string().min(1).max(80), description: z.string().max(500).optional() }),
      refs: { communityId: 'communities' },
      validate: (i, ctx) => {
        if (ctx.store.c('communityChannels').count((c) => c.communityId === i.communityId && c.name.toLowerCase() === i.name.trim().toLowerCase()) > 0) {
          throw new ActionError('CONFLICT', `Channel "${i.name}" already exists in ${i.communityId}`);
        }
      },
      build: (i) => ({ communityId: i.communityId, name: i.name.trim(), description: i.description ?? '' }),
    }),

    customAction({
      id: 'M43.A05', name: 'Join community',
      description: 'Add a contact to a community. A second join by the same contact fails with CONFLICT.',
      synonyms: ['add member to community', 'let contact join', 'subscribe contact to community'],
      needs: ['M01.A03'],
      kind: 'link', entity: 'communities', risk: 'write',
      input: z.object({ communityId: z.string(), contactId: z.string() }),
      output: ENTITIES.communities.schema,
      handler: (i, ctx) => {
        const com = assertRef(ctx.store, 'communities', i.communityId);
        const contact = assertRef(ctx.store, 'contacts', i.contactId);
        if (contact.archived || contact.mergedIntoId) throw new ActionError('GUARD_FAILED', `Contact ${contact.id} is archived or merged`);
        if (com.memberContactIds.includes(i.contactId)) throw new ActionError('CONFLICT', `Contact ${i.contactId} is already a member of ${com.id}`);
        return ctx.store.c('communities').update(com.id, { memberContactIds: [...com.memberContactIds, i.contactId] }).after!;
      },
    }),

    customAction({
      id: 'M43.A06', name: 'Leave community',
      description: 'Remove a contact from a community\'s member list. Their earlier posts stay. They can rejoin later.',
      synonyms: ['remove member from community', 'unsubscribe from community', 'contact leaves group'],
      needs: ['M01.A03'],
      kind: 'unlink', entity: 'communities', risk: 'write',
      input: z.object({ communityId: z.string(), contactId: z.string() }),
      output: ENTITIES.communities.schema,
      handler: (i, ctx) => {
        const com = assertRef(ctx.store, 'communities', i.communityId);
        assertRef(ctx.store, 'contacts', i.contactId);
        if (!com.memberContactIds.includes(i.contactId)) throw new ActionError('CONFLICT', `Contact ${i.contactId} is not a member of ${com.id}`);
        return ctx.store.c('communities').update(com.id, { memberContactIds: com.memberContactIds.filter((x) => x !== i.contactId) }).after!;
      },
    }),

    createAction({
      id: 'M43.A07', name: 'Create community post',
      description: 'Publish a new top-level post in a community channel on behalf of a member. The author must be a member and the channel must belong to the community.',
      synonyms: ['post in community', 'start a discussion', 'write forum post', 'new thread'],
      overlapGroup: 'create',
      useWhen: 'Starting a new thread. To answer an existing post use Reply to community post.',
      needs: ['M43.A02', 'M01.A03'],
      entity: 'communityPosts',
      input: z.object({
        communityId: z.string(), channelId: z.string(), authorContactId: z.string(),
        title: z.string().min(1).max(200), body: z.string().min(1).max(10000),
      }),
      refs: { communityId: 'communities', channelId: 'communityChannels', authorContactId: 'contacts' },
      validate: (i, ctx) => {
        const com = assertRef(ctx.store, 'communities', i.communityId);
        const ch = assertRef(ctx.store, 'communityChannels', i.channelId);
        if (ch.communityId !== com.id) throw new ActionError('VALIDATION', `Channel ${ch.id} does not belong to community ${com.id}`);
        if (!com.memberContactIds.includes(i.authorContactId)) throw new ActionError('GUARD_FAILED', `Contact ${i.authorContactId} is not a member of ${com.id}; join first`);
      },
      build: (i) => ({
        communityId: i.communityId, channelId: i.channelId, authorContactId: i.authorContactId, parentPostId: null,
        title: i.title, body: i.body, pinned: false, reported: false, status: 'visible' as const,
      }),
    }),

    createAction({
      id: 'M43.A08', name: 'Reply to community post',
      description: 'Add a reply under an existing visible post, on behalf of a community member. The reply inherits the parent\'s community and channel.',
      synonyms: ['comment on post', 'answer a thread', 'respond in community'],
      overlapGroup: 'create',
      useWhen: 'Answering an existing community post. For a new thread use Create community post.',
      needs: ['M43.A07'],
      entity: 'communityPosts',
      input: z.object({ postId: z.string().describe('communityPosts id being replied to'), authorContactId: z.string(), body: z.string().min(1).max(10000) }),
      refs: { postId: 'communityPosts', authorContactId: 'contacts' },
      validate: (i, ctx) => {
        const parent = assertRef(ctx.store, 'communityPosts', i.postId);
        if (parent.status !== 'visible') throw new ActionError('GUARD_FAILED', `Post ${parent.id} was removed and cannot be replied to`);
        const com = assertRef(ctx.store, 'communities', parent.communityId);
        if (!com.memberContactIds.includes(i.authorContactId)) throw new ActionError('GUARD_FAILED', `Contact ${i.authorContactId} is not a member of ${com.id}; join first`);
      },
      build: (i, ctx) => {
        const parent = assertRef(ctx.store, 'communityPosts', i.postId);
        return {
          communityId: parent.communityId, channelId: parent.channelId, authorContactId: i.authorContactId, parentPostId: parent.id,
          title: '', body: i.body, pinned: false, reported: false, status: 'visible' as const,
        };
      },
    }),

    patchAction({
      id: 'M43.A09', name: 'Pin community post',
      description: 'Pin a visible top-level post so it stays at the top of its channel. Replies and removed posts cannot be pinned.',
      synonyms: ['sticky post', 'feature post', 'keep post at top'],
      entity: 'communityPosts',
      input: z.object({ id: z.string().describe('communityPosts id') }),
      guard: (p) => {
        if (p.status !== 'visible') throw new ActionError('GUARD_FAILED', `Post ${p.id} was removed`);
        if (p.parentPostId !== null) throw new ActionError('GUARD_FAILED', `Post ${p.id} is a reply; only top-level posts can be pinned`);
        if (p.pinned) throw new ActionError('CONFLICT', `Post ${p.id} is already pinned`);
      },
      apply: () => ({ pinned: true }),
    }),

    patchAction({
      id: 'M43.A10', name: 'Remove reported post',
      description: 'Moderate a post that members reported: mark it removed (and unpinned). Only posts flagged as reported can be removed with this action; the record is kept for audit.',
      synonyms: ['delete flagged post', 'take down reported post', 'moderate post', 'remove offensive post'],
      overlapGroup: 'delete',
      useWhen: 'Removing a post that has been reported by members. For other records use their own delete/archive action.',
      entity: 'communityPosts',
      kind: 'transition',
      risk: 'destructive',
      input: z.object({ id: z.string().describe('communityPosts id') }),
      guard: (p) => {
        if (p.status === 'removed') throw new ActionError('CONFLICT', `Post ${p.id} is already removed`);
        if (!p.reported) throw new ActionError('GUARD_FAILED', `Post ${p.id} has not been reported; only reported posts can be removed`);
      },
      apply: () => ({ status: 'removed' as const, pinned: false }),
    }),
  ],
});
