import { describe, expect, it } from 'vitest';
import { ActionError } from '@askai/core';
import { DEFAULT_NOW, FixedClock } from './clock.ts';
import { Store } from './store.ts';

const mkContact = (over: Record<string, unknown> = {}) => ({
  firstName: 'Ada', lastName: 'Lovelace', email: 'ada@example.com', phone: null, companyId: null, ownerId: null, source: 'organic',
  timezone: 'Asia/Kolkata', city: 'Pune',
  communicationPreferences: { sms: true, email: true, phone: true, preferredChannel: null, smsOptOutAt: null, emailUnsubscribedAt: null },
  relationships: [], mergedIntoId: null, archived: false, ...over,
});

describe('FixedClock', () => {
  it('returns the same instant as a fresh Date each call, and advances', () => {
    const clock = new FixedClock();
    const a = clock.now();
    const b = clock.now();
    expect(a).not.toBe(b);
    expect(a.getTime()).toBe(b.getTime());
    expect(a.getTime()).toBe(Date.parse(DEFAULT_NOW));
    expect(clock.timeZone).toBe('Asia/Kolkata');
    clock.advance(1000);
    expect(clock.now().getTime()).toBe(a.getTime() + 1000);
  });
});

describe('Collection', () => {
  const fresh = () => new Store(new FixedClock());

  it('assigns sequential deterministic ids and timestamps from the clock', () => {
    const s = fresh();
    const a = s.c('contacts').insert(mkContact() as never);
    const b = s.c('contacts').insert(mkContact({ firstName: 'Grace' }) as never);
    expect([a.id, b.id]).toEqual(['con_0001', 'con_0002']);
    expect(a.createdAt).toBe(new Date(DEFAULT_NOW).toISOString());
    expect(s.c('contacts').all().map((x) => x.id)).toEqual(['con_0001', 'con_0002']);
    expect(s.c('contacts').count()).toBe(2);
  });

  it('rejects invalid records', () => {
    const s = fresh();
    expect(() => s.c('contacts').insert(mkContact({ firstName: '' }) as never)).toThrow(ActionError);
    expect(() => s.c('contacts').insert(mkContact({ source: undefined }) as never)).toThrow(/Invalid contacts/);
    expect(s.c('contacts').count()).toBe(0);
  });

  it('update validates, returns before/after and touches updatedAt', () => {
    const clock = new FixedClock();
    const s = new Store(clock);
    const a = s.c('contacts').insert(mkContact() as never);
    clock.advance(60_000);
    const ch = s.c('contacts').update(a.id, { city: 'Delhi' });
    expect(ch.before?.city).toBe('Pune');
    expect(ch.after?.city).toBe('Delhi');
    expect(ch.after?.updatedAt).not.toBe(a.updatedAt);
    expect(() => s.c('contacts').update(a.id, { firstName: '' })).toThrow(ActionError);
    expect(s.c('contacts').require(a.id).city).toBe('Delhi');
  });

  it('delete returns before/after and records audit; NOT_FOUND paths', () => {
    const s = fresh();
    const a = s.c('contacts').insert(mkContact() as never);
    const ch = s.c('contacts').delete(a.id);
    expect(ch.before?.id).toBe(a.id);
    expect(ch.after).toBeNull();
    expect(s.c('contacts').get(a.id)).toBeUndefined();
    expect(s.audit.map((e) => e.op)).toEqual(['insert', 'delete']);
    for (const fn of [() => s.c('contacts').require('con_9999'), () => s.c('contacts').update('con_9999', {}), () => s.c('contacts').delete('con_9999')]) {
      try {
        fn();
        expect.unreachable();
      } catch (e) {
        expect(e).toBeInstanceOf(ActionError);
        expect((e as ActionError).code).toBe('NOT_FOUND');
        expect((e as ActionError).message).toBe('contacts con_9999 not found');
      }
    }
  });

  it('ids are not reused after delete and find/count work', () => {
    const s = fresh();
    s.c('tags').insert({ name: 'a', color: '#fff' });
    const t2 = s.c('tags').insert({ name: 'b', color: '#fff' });
    s.c('tags').delete(t2.id);
    expect(s.c('tags').insert({ name: 'c', color: '#fff' }).id).toBe('tag_0003');
    expect(s.c('tags').find((t) => t.name === 'c')).toHaveLength(1);
    expect(s.c('tags').count((t) => t.name !== 'c')).toBe(1);
  });

  it('snapshot -> mutate -> restore gives the same hash and counters', () => {
    const s = fresh();
    s.c('tags').insert({ name: 'a', color: '#fff' });
    s.idempotency.set('k1', 'tag_0001');
    const snap = s.snapshot();
    const h = s.hash();
    expect(JSON.parse(JSON.stringify(snap))).toEqual(snap);
    s.c('tags').insert({ name: 'b', color: '#fff' });
    s.c('tags').update('tag_0001', { name: 'z' });
    s.idempotency.set('k2', 'x');
    expect(s.hash()).not.toBe(h);
    s.restore(snap);
    expect(s.hash()).toBe(h);
    expect(s.idempotency.size).toBe(1);
    expect(s.c('tags').insert({ name: 'next', color: '#fff' }).id).toBe('tag_0002');
  });

  it('outbox is a collection of the store', () => {
    const s = fresh();
    const o = s.outbox.insert({ channel: 'email', payload: { to: 'a@b.c' }, status: 'queued' });
    expect(s.c('outbox').require(o.id).channel).toBe('email');
  });
});
