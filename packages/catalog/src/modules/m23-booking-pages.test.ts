import { describe, it, expect, beforeEach } from 'vitest';
import type { ActionDef, HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';

import mod from './m23-booking-pages.ts';

let store: Store;
let ctx: HandlerContext<Store>;
// eslint-disable-next-line @typescript-eslint/no-explicit-any -- test helper over heterogeneous actions
const act = (id: string): ActionDef<any, any, Store> => mod.actions.find((a) => a.id === id)!;
const run = async (id: string, raw: unknown): Promise<any> => act(id).handler(act(id).input.parse(raw), ctx); // eslint-disable-line @typescript-eslint/no-explicit-any

beforeEach(() => {
  store = createSeededStore();
  ctx = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'Priya Admin', role: 'admin' } };
});

const mkCal = (over: object = {}): string => store.c('calendars').insert({
  name: 'Fresh', description: '', timeZone: 'Asia/Kolkata', hostId: null, durationMinutes: 30, bufferMinutes: 0, visibility: 'public', archived: false, ...over,
}).id;
const hours = (calendarId: string, mon = [{ start: '09:00', end: '17:00' }]): void => {
  store.c('availability').insert({ calendarId, weeklyHours: { mon, tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] }, dateOverrides: [], blocks: [], minNoticeMinutes: 0, maxHorizonDays: 30 });
};

describe('M23 Booking Pages', () => {
  it('has the 10 catalog actions with exact names and risk tags', () => {
    expect(mod.actions.map((a) => a.name)).toEqual([
      'Create booking page', 'Get booking page', 'List booking pages', 'Update booking page content', 'Link calendar to booking page',
      'Set booking intake fields', 'Set booking confirmation message', 'Set booking redirect URL', 'Publish booking page', 'Unpublish booking page',
    ]);
    const risk = Object.fromEntries(mod.actions.map((a) => [a.id, a.risk]));
    expect(risk).toMatchObject({ 'M23.A02': 'read', 'M23.A03': 'read', 'M23.A09': 'external', 'M23.A10': 'destructive', 'M23.A04': 'write' });
  });

  it('create: slug defaults from the name, must be unique, starts unpublished; calendar must exist and be unarchived', async () => {
    const p = await run('M23.A01', { name: 'Free Strategy Call' });
    expect(p).toMatchObject({ slug: 'free-strategy-call', published: false, calendarId: null, intakeFields: [] });
    await expect(run('M23.A01', { name: 'Free Strategy Call' })).rejects.toMatchObject({ code: 'CONFLICT' });
    await expect(run('M23.A01', { name: 'Ex page', slug: 'Bad Slug' })).rejects.toThrow();
    await expect(run('M23.A01', { name: 'Why page', calendarId: 'cal_9999' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    await expect(run('M23.A01', { name: 'Zed page', calendarId: mkCal({ archived: true }) })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
  });

  it('list: published, calendar and unlinked filters', async () => {
    const pub = await run('M23.A03', { published: true });
    expect(pub.total).toBe(store.c('bookingPages').count((p) => p.published));
    const unl = await run('M23.A03', { unlinked: true });
    expect(unl.items.every((p: { calendarId: unknown }) => p.calendarId === null)).toBe(true);
    expect(unl.total).toBe(store.c('bookingPages').count((p) => p.calendarId === null));
  });

  it('update content needs at least one field', async () => {
    const p = await run('M23.A01', { name: 'Page' });
    await expect(run('M23.A04', { id: p.id })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect(await run('M23.A04', { id: p.id, title: 'New title' })).toMatchObject({ title: 'New title', name: 'Page' });
  });

  it('link calendar replaces the link and refuses archived calendars', async () => {
    const p = await run('M23.A01', { name: 'Page' });
    const c1 = mkCal();
    expect((await run('M23.A05', { id: p.id, calendarId: c1 })).calendarId).toBe(c1);
    await expect(run('M23.A05', { id: p.id, calendarId: mkCal({ archived: true }) })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    expect(store.c('bookingPages').require(p.id).calendarId).toBe(c1);
  });

  it('intake fields: ids are generated, duplicates rejected, list is replaced', async () => {
    const p = await run('M23.A01', { name: 'Page' });
    const r = await run('M23.A06', { id: p.id, fields: [{ label: 'Name', required: true }, { id: 'f1', label: 'Topic' }, { label: 'Phone' }] });
    expect(r.intakeFields).toEqual([{ id: 'f2', label: 'Name', required: true }, { id: 'f1', label: 'Topic', required: false }, { id: 'f3', label: 'Phone', required: false }]);
    await expect(run('M23.A06', { id: p.id, fields: [{ label: 'Name' }, { label: ' name ' }] })).rejects.toMatchObject({ code: 'VALIDATION' });
    expect((await run('M23.A06', { id: p.id, fields: [] })).intakeFields).toEqual([]);
  });

  it('confirmation message and redirect URL (http/https only, null clears)', async () => {
    const p = await run('M23.A01', { name: 'Page' });
    expect((await run('M23.A07', { id: p.id, confirmationMessage: 'See you soon' })).confirmationMessage).toBe('See you soon');
    expect((await run('M23.A08', { id: p.id, redirectUrl: 'https://acme-demo.test/thanks' })).redirectUrl).toBe('https://acme-demo.test/thanks');
    expect(() => act('M23.A08').input.parse({ id: p.id, redirectUrl: 'javascript:alert(1)' })).toThrow();
    expect(() => act('M23.A08').input.parse({ id: p.id, redirectUrl: 'not a url' })).toThrow();
    expect((await run('M23.A08', { id: p.id, redirectUrl: null })).redirectUrl).toBeNull();
  });

  it('publish needs a usable calendar with working hours; double publish and double unpublish are CONFLICT', async () => {
    const p = await run('M23.A01', { name: 'Page' });
    await expect(run('M23.A09', { id: p.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' });
    const cal = mkCal();
    await run('M23.A05', { id: p.id, calendarId: cal });
    await expect(run('M23.A09', { id: p.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' }); // no availability at all
    hours(cal, []);
    await expect(run('M23.A09', { id: p.id })).rejects.toMatchObject({ code: 'GUARD_FAILED' }); // availability but no windows
    store.c('availability').update(store.c('availability').find((a) => a.calendarId === cal)[0]!.id, { weeklyHours: { mon: [{ start: '09:00', end: '10:00' }], tue: [], wed: [], thu: [], fri: [], sat: [], sun: [] } });
    expect(await run('M23.A09', { id: p.id })).toMatchObject({ published: true });
    await expect(run('M23.A09', { id: p.id })).rejects.toMatchObject({ code: 'CONFLICT' });
    expect(await run('M23.A10', { id: p.id })).toMatchObject({ published: false });
    await expect(run('M23.A10', { id: p.id })).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});
