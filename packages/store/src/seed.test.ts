import { describe, expect, it } from 'vitest';
import { createSeededStore } from './seed.ts';
import { DEFAULT_NOW } from './clock.ts';
import { ENTITY_KEYS } from './entities/index.ts';
import type { Store } from './store.ts';

const T = Date.parse(DEFAULT_NOW);
const DAY = 86_400_000;
const LAST_MON = Date.parse('2026-12-07T00:00:00+05:30');
const THIS_MON = Date.parse('2026-12-14T00:00:00+05:30');

const store: Store = createSeededStore();

describe('determinism', () => {
  it('same seed gives the same hash, different seed differs', () => {
    expect(createSeededStore({ seed: 42 }).hash()).toBe(store.hash());
    expect(createSeededStore({ seed: 7 }).hash()).not.toBe(store.hash());
  });
  it('seeds in under 1s', () => {
    const t0 = performance.now();
    createSeededStore({ seed: 99 });
    expect(performance.now() - t0).toBeLessThan(1000);
  });
  it('starts with a clean audit log and valid snapshot round trip', () => {
    expect(store.audit).toHaveLength(0);
    const h = store.hash();
    const snap = store.snapshot();
    store.c('tags').insert({ name: 'tmp', color: '#000' });
    store.restore(snap);
    expect(store.hash()).toBe(h);
  });
});

describe('volumes', () => {
  const expected: Record<string, number> = {
    users: 14, contacts: 300, companies: 60, leads: 150, opportunities: 80, pipelines: 2, tasks: 200, notes: 120, tags: 15, conversations: 220,
    smsMessages: 300, emailMessages: 400, messageTemplates: 12, campaigns: 6, workflows: 8, eventTriggers: 8, forms: 6, surveys: 4, calendars: 5,
    appointments: 140, events: 6, products: 25, prices: 40, quotes: 30, invoices: 120, payments: 90, subscriptions: 40, coupons: 10, orders: 60,
    refunds: 12, taxRules: 6, websites: 3, funnels: 4, landingPages: 10, blogPosts: 20, mediaAssets: 40, courses: 5, lessons: 40, enrollments: 80,
    communities: 2, membershipPlans: 3, memberships: 50, reviewRequests: 30, reviews: 40, businessListings: 4, tickets: 60, savedReports: 8,
  };
  it.each(Object.entries(expected))('%s has %i records', (key, n) => {
    expect(store.c(key as never).count()).toBe(n);
  });
  it('every entity collection is non-empty', () => {
    for (const k of ENTITY_KEYS) expect(store.c(k).count(), k).toBeGreaterThan(0);
  });
});

describe('users and teams', () => {
  it('has the admin, Sales and Support teams as specified', () => {
    expect(store.c('users').require('usr_0001')).toMatchObject({ name: 'Priya Admin', role: 'admin', status: 'active' });
    const teams = store.c('teams').all();
    const sales = teams.find((t) => t.name === 'Sales')!;
    const support = teams.find((t) => t.name === 'Support')!;
    const members = sales.memberIds.map((id) => store.c('users').require(id));
    expect(members).toHaveLength(5);
    expect(members.every((m) => m.role === 'sales_rep')).toBe(true);
    expect(members.filter((m) => m.status === 'deactivated')).toHaveLength(1);
    expect(support.memberIds.map((id) => store.c('users').require(id).role)).toEqual(['support_agent', 'support_agent', 'support_agent']);
  });
  it('one sales rep has more than 15 open tasks and the others stay under', () => {
    const open = new Map<string, number>();
    for (const t of store.c('tasks').find((x) => x.status === 'open' && x.ownerId !== null)) open.set(t.ownerId!, (open.get(t.ownerId!) ?? 0) + 1);
    const sales = store.c('teams').all().find((t) => t.name === 'Sales')!;
    const counts = sales.memberIds.map((id) => open.get(id) ?? 0);
    expect(counts.filter((n) => n > 15)).toHaveLength(1);
    expect(Math.max(...[...open.entries()].filter(([, n]) => n <= 15).map(([, n]) => n))).toBeLessThanOrEqual(15);
  });
});

describe('scenario-critical data', () => {
  const lastWeekLeads = () => store.c('leads').find((l) => Date.parse(l.createdAt) >= LAST_MON && Date.parse(l.createdAt) < THIS_MON);

  it('has about 25 leads created last week (Mon 7 to Sun 13 Dec) with 6+ from facebook_ads', () => {
    const lw = lastWeekLeads();
    expect(lw.length).toBeGreaterThanOrEqual(25);
    expect(lw.length).toBeLessThanOrEqual(30);
    expect(lw.filter((l) => l.source === 'facebook_ads').length).toBeGreaterThanOrEqual(6);
  });

  it('splits last week leads into replied, booked and at least 8 quiet', () => {
    const replied = (contactId: string, after: number) =>
      store.c('conversations').find((cv) => cv.contactId === contactId && cv.lastInboundAt !== null && Date.parse(cv.lastInboundAt) > after).length > 0 ||
      store.c('emailMessages').count((m) => m.contactId === contactId && m.direction === 'inbound' && Date.parse(m.createdAt) > after) > 0 ||
      store.c('smsMessages').count((m) => m.contactId === contactId && m.direction === 'inbound' && Date.parse(m.createdAt) > after) > 0;
    const booked = (contactId: string) => store.c('appointments').count((a) => a.contactId === contactId && a.status === 'booked') > 0;
    const lw = lastWeekLeads();
    let r = 0, b = 0, q = 0;
    for (const l of lw) {
      const rep = replied(l.contactId, Date.parse(l.createdAt));
      const bk = booked(l.contactId);
      if (rep) r += 1;
      else if (bk) b += 1;
      else q += 1;
    }
    expect(r).toBeGreaterThanOrEqual(5);
    expect(b).toBeGreaterThanOrEqual(5);
    expect(q).toBeGreaterThanOrEqual(8);
  });

  it('has the Facebook campaign linked to facebook_ads leads', () => {
    const fb = store.c('campaigns').find((c) => c.name === 'Facebook Lead Ads - Q4');
    expect(fb).toHaveLength(1);
    const linked = store.c('leads').find((l) => l.campaignId === fb[0]!.id);
    expect(linked.length).toBeGreaterThan(10);
    expect(linked.every((l) => l.source === 'facebook_ads')).toBe(true);
    expect(store.c('leads').find((l) => l.source === 'facebook_ads').every((l) => l.campaignId === fb[0]!.id)).toBe(true);
  });

  const overdue = () => store.c('invoices').find((i) => i.status === 'issued' && i.amountPaid === 0 && i.dueDate !== null && Date.parse(i.dueDate) < T);

  it('has ~30 unpaid overdue invoices (1..60 days), 12+ over 15 days', () => {
    const o = overdue();
    expect(o.length).toBeGreaterThanOrEqual(30);
    const days = o.map((i) => Math.round((T - Date.parse(i.dueDate!)) / DAY));
    expect(Math.min(...days)).toBeGreaterThanOrEqual(1);
    expect(Math.max(...days)).toBeLessThanOrEqual(60);
    expect(days.filter((d) => d > 15).length).toBeGreaterThanOrEqual(12);
  });

  it('has 4+ overdue (>15d) customers with an invoice_reminder sent this week', () => {
    const over15 = new Set(overdue().filter((i) => Date.parse(i.dueDate!) < T - 15 * DAY).map((i) => i.id));
    const reminded = new Set(
      store.c('emailMessages')
        .find((m) => m.direction === 'outbound' && m.purpose === 'invoice_reminder' && m.sentAt !== null && Date.parse(m.sentAt) >= THIS_MON && Date.parse(m.sentAt) <= T && m.relatedEntity?.entity === 'invoices')
        .map((m) => m.relatedEntity!.id),
    );
    expect([...reminded].filter((id) => over15.has(id)).length).toBeGreaterThanOrEqual(4);
    // reminders from before this week and drafts exist as distractors
    expect(store.c('emailMessages').count((m) => m.purpose === 'invoice_reminder' && m.sentAt !== null && Date.parse(m.sentAt) < THIS_MON)).toBeGreaterThan(0);
    expect(store.c('emailMessages').count((m) => m.purpose === 'invoice_reminder' && m.status === 'draft')).toBeGreaterThan(0);
  });

  it('has partial, void, paid and draft invoices with consistent amounts', () => {
    const inv = store.c('invoices').all();
    expect(inv.filter((i) => i.amountPaid > 0 && i.amountPaid < i.total).length).toBeGreaterThanOrEqual(5);
    expect(inv.filter((i) => i.status === 'void').length).toBeGreaterThanOrEqual(3);
    expect(inv.filter((i) => i.status === 'paid').length).toBeGreaterThanOrEqual(10);
    for (const i of inv) {
      expect(i.subtotal).toBe(i.lineItems.reduce((a, l) => a + l.quantity * l.unitAmountMinor, 0));
      expect(i.total).toBe(i.subtotal - i.discountMinor + i.taxMinor);
      if (i.status === 'paid') expect(i.amountPaid).toBe(i.total);
      expect(i.amountPaid).toBeLessThanOrEqual(i.total);
    }
  });

  it('has 2+ contacts named Sarah and near-duplicate contacts and companies', () => {
    expect(store.c('contacts').count((c) => c.firstName === 'Sarah')).toBeGreaterThanOrEqual(2);
    const byKey = new Map<string, number>();
    for (const c of store.c('contacts').all()) {
      const k = `${c.lastName.toLowerCase()}|${c.companyId}`;
      byKey.set(k, (byKey.get(k) ?? 0) + 1);
    }
    expect([...byKey.values()].filter((n) => n >= 2).length).toBeGreaterThanOrEqual(4);
    const byDomain = new Map<string, number>();
    for (const c of store.c('companies').all()) byDomain.set(c.domain ?? '', (byDomain.get(c.domain ?? '') ?? 0) + 1);
    expect([...byDomain.values()].filter((n) => n >= 2).length).toBeGreaterThanOrEqual(3);
  });

  it('has a full event with waitlisted registrations and quotes converted to invoices', () => {
    expect(store.c('eventRegistrations').count((r) => r.status === 'waitlisted')).toBeGreaterThan(0);
    const q = store.c('quotes').find((x) => x.status === 'converted');
    expect(q.length).toBeGreaterThan(0);
    for (const x of q) expect(store.c('invoices').require(x.invoiceId!).quoteId).toBe(x.id);
  });
});

describe('referential integrity', () => {
  const REF: Record<string, string> = {
    contactId: 'contacts', companyId: 'companies', ownerId: 'users', hostId: 'users', authorId: 'users', instructorId: 'users', accountManagerId: 'users',
    managerId: 'users', leadId: 'leads', campaignId: 'campaigns', pipelineId: 'pipelines', tagId: 'tags', fieldId: 'customFields',
    conversationId: 'conversations', templateId: 'messageTemplates', workflowId: 'workflows', triggerId: 'eventTriggers', formId: 'forms',
    surveyId: 'surveys', calendarId: 'calendars', eventId: 'events', productId: 'products', priceId: 'prices', quoteId: 'quotes', invoiceId: 'invoices',
    paymentId: 'payments', orderId: 'orders', couponId: 'coupons', courseId: 'courses', communityId: 'communities', channelId: 'communityChannels',
    planId: 'membershipPlans', requestId: 'reviewRequests', mediaId: 'mediaAssets', coverMediaId: 'mediaAssets', landingPageId: 'landingPages',
    smartListId: 'smartLists', authorContactId: 'contacts', paymentRequestId: 'paymentRequests', runId: 'workflowRuns', convertedOpportunityId: 'opportunities',
    parentPostId: 'communityPosts', memberIds: 'users', memberContactIds: 'contacts', audienceContactIds: 'contacts', mediaIds: 'mediaAssets',
    prerequisiteIds: 'courses', productIds: 'products', completedLessonIds: 'lessons',
  };
  const MERGED: Record<string, string> = { contacts: 'contacts', companies: 'companies' };

  it('every id field points at an existing record', () => {
    const problems: string[] = [];
    const exists = (col: string, id: string) => store.has(col) && store.c(col).get(id) !== undefined;
    const walk = (entity: string, rid: string, value: unknown, key: string | null): void => {
      if (Array.isArray(value)) {
        for (const v of value) walk(entity, rid, v, key);
        return;
      }
      if (value && typeof value === 'object') {
        const o = value as Record<string, unknown>;
        if (key === 'attachedTo' || key === 'relatedEntity') {
          if (!exists(String(o.entity), String(o.id))) problems.push(`${entity}.${rid}.${key} -> ${String(o.entity)}/${String(o.id)}`);
          return;
        }
        for (const [k, v] of Object.entries(o)) walk(entity, rid, v, k);
        return;
      }
      if (typeof value !== 'string' || key === null) return;
      const target = key === 'mergedIntoId' ? MERGED[entity] : REF[key];
      if (target && !exists(target, value)) problems.push(`${entity}.${rid}.${key} -> ${target}/${value}`);
    };
    for (const k of ENTITY_KEYS) {
      for (const r of store.c(k).all()) {
        walk(k, r.id, r, null);
        // polymorphic targets
        const rec = r as unknown as { entity?: string; recordId?: string };
        if ((k === 'tagAssignments' || k === 'customFieldValues') && !exists(rec.entity!, rec.recordId!)) problems.push(`${k}.${r.id} -> ${rec.entity}/${rec.recordId}`);
      }
    }
    expect(problems).toEqual([]);
  });

  it('embedded references resolve (stages, sections, funnel steps, entitlements, workflow triggers)', () => {
    for (const o of store.c('opportunities').all()) {
      expect(store.c('pipelines').require(o.pipelineId).stages.some((s) => s.id === o.stageId), o.id).toBe(true);
    }
    for (const l of store.c('lessons').all()) {
      if (l.sectionId) expect(store.c('courses').require(l.courseId).sections.some((s) => s.id === l.sectionId), l.id).toBe(true);
    }
    for (const w of store.c('websites').all()) expect(w.pages.some((p) => p.id === w.homePageId)).toBe(true);
    for (const p of store.c('membershipPlans').all()) {
      for (const e of p.entitlements) expect(store.c(e.type === 'course' ? 'courses' : e.type === 'community' ? 'communities' : 'products').get(e.refId)).toBeDefined();
    }
    for (const t of store.c('eventTriggers').all()) {
      if (t.workflowId) expect(store.c('workflows').require(t.workflowId).triggerId).toBe(t.id);
    }
    for (const p of store.c('payments').all()) {
      const total = p.allocations.reduce((a, x) => a + x.amountMinor, 0);
      expect(total).toBeLessThanOrEqual(p.amountMinor);
    }
  });

  it('timestamps never lie in the future for created records', () => {
    for (const k of ENTITY_KEYS) {
      for (const r of store.c(k).all() as { id: string; createdAt: string }[]) {
        expect(Date.parse(r.createdAt), `${k} ${r.id}`).toBeLessThanOrEqual(T);
      }
    }
  });
});
