import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import mod from './m14-message-templates.ts';

let store: Store;
let ctx: HandlerContext<Store>;
beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

describe('M14 Message Templates', () => {
  it('has the 10 catalog actions with exact names and risks', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create message template', 'Get template', 'Search templates', 'Update template content', 'Archive template',
      'Duplicate template', 'Define template variables', 'Validate template variables', 'Render template with sample data', 'Restore template version',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M14.A03': 'read', 'M14.A05': 'destructive', 'M14.A08': 'read', 'M14.A09': 'read', 'M14.A10': 'write', 'M14.A01': 'write' });
  });

  it('create detects variables and enforces channel/subject rules', async () => {
    const t = await run('M14.A01', { name: 'Welcome X', channel: 'email', subject: 'Hi {{firstName}}', body: 'Hello {{firstName}}, your code is {{code}}' });
    expect(t).toMatchObject({ version: 1, archived: false, variables: ['firstName', 'code'] });
    expect(t.versions).toHaveLength(1);
    await expect(run('M14.A01', { name: 'No subject', channel: 'email', body: 'x' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M14.A01', { name: 'Subject on sms', channel: 'sms', subject: 's', body: 'x' })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M14.A01', { name: 'Under-declared', channel: 'sms', body: 'Hi {{a}} {{b}}', variables: ['a'] })).rejects.toMatchObject({ code: 'VALIDATION' });
    await expect(run('M14.A01', { name: 'welcome x', channel: 'email', subject: 's', body: 'b' })).rejects.toMatchObject({ code: 'CONFLICT' });
  });

  it('update saves a new version and keeps history; no-op change conflicts', async () => {
    const t = store.c('messageTemplates').find((x) => x.channel === 'email' && !x.archived)[0]!;
    const u = await run('M14.A04', { id: t.id, body: 'Brand new {{extra}}' });
    expect(u).toMatchObject({ version: t.version + 1, body: 'Brand new {{extra}}' });
    expect(u.versions).toHaveLength(t.versions.length + 1);
    expect(u.variables).toContain('extra');
    await expect(run('M14.A04', { id: t.id, body: 'Brand new {{extra}}' })).rejects.toMatchObject({ code: 'CONFLICT' });
    const smsT = store.c('messageTemplates').find((x) => x.channel === 'sms' && !x.archived)[0]!;
    await expect(run('M14.A04', { id: smsT.id, body: 'x', subject: 'nope' })).rejects.toMatchObject({ code: 'VALIDATION' });
  });

  it('restore brings back old content as a NEW version', async () => {
    const t = store.c('messageTemplates').find((x) => x.version >= 2 && !x.archived)[0]!;
    const v1 = t.versions.find((v) => v.version === 1)!;
    const r = await run('M14.A10', { id: t.id, version: 1 });
    expect(r).toMatchObject({ body: v1.body, version: t.version + 1 });
    expect(r.versions).toHaveLength(t.versions.length + 1);
    await expect(run('M14.A10', { id: t.id, version: r.version })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M14.A10', { id: t.id, version: 99 })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const archived = store.c('messageTemplates').find((x) => x.archived)[0]!;
    await expect(run('M14.A10', { id: archived.id, version: 1 })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('duplicate copies content at version 1 and avoids name clashes', async () => {
    const t = store.c('messageTemplates').find((x) => !x.archived)[0]!;
    const d = await run('M14.A06', { id: t.id });
    expect(d).toMatchObject({ name: `${t.name} (copy)`, body: t.body, version: 1, channel: t.channel });
    await expect(run('M14.A06', { id: t.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M14.A06', { id: t.id, name: 'Custom copy' })).toMatchObject({ name: 'Custom copy' });
  });

  it('define variables must cover used placeholders', async () => {
    const t = await run('M14.A01', { name: 'Vars T', channel: 'sms', body: 'Hi {{a}} and {{b}}' });
    await expect(run('M14.A07', { id: t.id, variables: ['a'] })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await run('M14.A07', { id: t.id, variables: ['a', 'b', 'c', 'c'] })).toMatchObject({ variables: ['a', 'b', 'c'] });
  });

  it('validate reports undeclared, unused and missing-at-send', async () => {
    const t = await run('M14.A01', { name: 'Val T', channel: 'sms', body: 'Hi {{a}} and {{b}}' });
    store.c('messageTemplates').update(t.id, { variables: ['a', 'z'] });
    const v = await run('M14.A08', { id: t.id, provided: ['a'] });
    expect(v).toMatchObject({ valid: false, undeclared: ['b'], unused: ['z'], missingAtSend: ['b'] });
    expect((await run('M14.A08', { id: t.id })).valid).toBe(false);
    const ok = await run('M14.A01', { name: 'Val ok', channel: 'sms', body: 'Hi {{a}}' });
    expect((await run('M14.A08', { id: ok.id, provided: ['a'] })).valid).toBe(true);
  });

  it('render fills data and contact fields and lists missing variables; SMS gets segmentation', async () => {
    const t = await run('M14.A01', { name: 'Render T', channel: 'sms', body: 'Hi {{contact.firstName}}, code {{code}}, {{unknown}}' });
    const contact = store.c('contacts').all()[0]!;
    const r = await run('M14.A09', { id: t.id, data: { code: '42' }, contactId: contact.id });
    expect(r.body).toBe(`Hi ${contact.firstName}, code 42, {{unknown}}`);
    expect(r).toMatchObject({ missingVariables: ['unknown'], complete: false, sms: { encoding: 'GSM-7', segments: 1 } });
    const e = await run('M14.A01', { name: 'Render E', channel: 'email', subject: 'Re {{topic}}', body: 'Body' });
    expect(await run('M14.A09', { id: e.id, data: { topic: 'X' } })).toMatchObject({ subject: 'Re X', complete: true, sms: null });
  });

  it('archived templates are hidden from search by default; archive twice conflicts', async () => {
    const t = store.c('messageTemplates').find((x) => !x.archived)[0]!;
    await run('M14.A05', { id: t.id });
    const hidden = await run('M14.A03', { limit: 200 });
    expect(hidden.items.map((x: { id: string }) => x.id)).not.toContain(t.id);
    const shown = await run('M14.A03', { includeArchived: true, limit: 200 });
    expect(shown.items.map((x: { id: string }) => x.id)).toContain(t.id);
    await expect(run('M14.A05', { id: t.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M14.A04', { id: t.id, body: 'edit archived' })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });
});
