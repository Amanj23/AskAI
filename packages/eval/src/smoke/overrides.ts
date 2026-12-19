/**
 * Hand-written inputs for actions the schema-driven generator cannot satisfy.
 * Keep this map as small as possible; every entry says why it exists. Builders get a freshly restored seeded
 * store and may prepare state first (set up a record in the required state, or move the clock) because the
 * generator cannot know a domain precondition such as "must be a draft with an audience".
 * State preparation edits the store directly (as a test fixture would); it never calls the handler under test.
 */
import type { ActionId } from '@askai/core';
import type { EntityKey, Store } from '@askai/store';

type Any = Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- fixture access over heterogeneous records

const all = (s: Store, c: EntityKey): Any[] => s.c(c).all() as unknown as Any[];
const first = (s: Store, c: EntityKey, p: (r: Any) => boolean): Any => {
  const r = all(s, c).find(p);
  if (!r) throw new Error(`override fixture: no ${c} record matches`);
  return r;
};
const patch = (s: Store, c: EntityKey, id: string, change: Any): void => {
  (s.c(c) as unknown as { update(id: string, p: Any): unknown }).update(id, change);
};
/** Copy of a record without its identity/timestamps, ready for `insert` with changes applied. */
const cloneOf = (r: Any, change: Any): Any => {
  const copy = { ...r, ...change };
  delete copy.id; delete copy.createdAt; delete copy.updatedAt;
  return copy;
};
const insert = (s: Store, c: EntityKey, data: Any): Any => (s.c(c) as unknown as { insert(d: Any): Any }).insert(data);
const nowIso = (s: Store, plusDays = 0): string => new Date(s.clock.now().getTime() + plusDays * 86_400_000).toISOString();

const realField = (s: Store, c: EntityKey): string => Object.keys(all(s, c)[0]!).find((k) => !['id', 'createdAt', 'updatedAt'].includes(k))!;

export const OVERRIDES: Partial<Record<ActionId, (store: Store) => unknown>> = {
  // answers is a free-form record; the generator emits {} which the handler rightly rejects.
  'M03.A07': (s) => ({ id: first(s, 'leads', (l) => l.status === 'contacted').id, answers: { budget: '5k' } }),

  // needs a stage of the opportunity's own pipeline other than its current one (guards: open, same pipeline, no no-op).
  'M04.A05': (s) => {
    const o = first(s, 'opportunities', (x) => x.status === 'open');
    const p = first(s, 'pipelines', (x) => x.id === o.pipelineId);
    return { id: o.id, stageId: p.stages.find((st: Any) => st.id !== o.stageId).id };
  },

  // guard: a pipeline can be archived only with no open opportunities, so close pipeline #2's open deals first.
  'M05.A05': (s) => {
    for (const o of all(s, 'opportunities')) if (o.pipelineId === 'pip_0002' && o.status === 'open') patch(s, 'opportunities', o.id, { status: 'lost', lostReason: 'x', closedAt: nowIso(s) });
    return { id: 'pip_0002' };
  },

  // guard: only an empty stage can be removed; append a fresh stage (nothing points at it).
  'M05.A09': (s) => {
    const p = first(s, 'pipelines', (x) => x.id === 'pip_0002');
    const stage = { id: 'stg_smoke_empty', name: 'Smoke empty', order: p.stages.length, winProbability: 50 };
    patch(s, 'pipelines', p.id, { stages: [...p.stages, stage] });
    return { id: p.id, stageId: stage.id };
  },

  // guard: the note must be unattached (115 of 120 seeded notes are attached already).
  'M07.A06': (s) => ({ id: first(s, 'notes', (n) => !n.attachedTo).id, entity: 'contacts', recordId: all(s, 'contacts')[0]!.id }),

  // guard: a tag still applied to records cannot be deleted; clone a tag nobody uses.
  'M08.A05': (s) => {
    return { id: insert(s, 'tags', cloneOf(all(s, 'tags')[0]!, { name: 'Smoke unused tag' })).id };
  },

  // the {entity, recordId} pair must be an existing assignment of that tag.
  'M08.A07': (s) => { const a = all(s, 'tagAssignments')[0]!; return { tagId: a.tagId, entity: a.entity, recordId: a.recordId }; },

  // filter `field` must be a real field of the list's entity (free-form string to the schema).
  'M09.A01': (s) => ({ name: 'Smoke list', entity: 'contacts', filters: [{ field: realField(s, 'contacts'), op: 'exists' }] }),
  'M09.A05': (s) => { const l = all(s, 'smartLists')[0]!; return { id: l.id, filters: [{ field: realField(s, l.entity), op: 'exists' }] }; },

  // value must be an existing option of a dropdown custom field.
  'M10.A08': (s) => {
    const f = first(s, 'customFields', (x) => x.type === 'dropdown' && x.options.length > 0 && !x.archived);
    const o = f.options[0];
    return { id: f.id, value: typeof o === 'string' ? o : o.value };
  },

  // scheduledAt must be in the future of the injected clock; use an existing outbound draft.
  'M13.A04': (s) => ({ messageId: first(s, 'emailMessages', (m) => m.direction === 'outbound' && m.status === 'draft').id, scheduledAt: nowIso(s, 3) }),

  // "variables must include every placeholder used": existing placeholders plus one extra so the write is real.
  'M14.A07': (s) => { const t = all(s, 'messageTemplates').find((x) => !x.archived)!; return { id: t.id, variables: [...t.variables, 'smoke.extra'] }; },

  // guards: draft/scheduled status, non-empty audience, valid templates; seeded campaigns have no audience.
  'M15.A07': (s) => {
    const c = first(s, 'campaigns', (x) => x.status === 'draft' && x.steps.length > 0);
    patch(s, 'campaigns', c.id, { audienceContactIds: [all(s, 'contacts')[0]!.id] });
    return { id: c.id };
  },

  // seeded draft workflows hold placeholder steps ({config:{note}}) that fail publish validation; give one valid steps.
  'M16.A08': (s) => {
    const w = first(s, 'workflows', (x) => x.status === 'draft');
    const tpl = first(s, 'messageTemplates', (t) => t.channel === 'email' && !t.archived);
    patch(s, 'workflows', w.id, { steps: [
      { id: 'ws_1', order: 0, type: 'send_email', config: { templateId: tpl.id } },
      { id: 'ws_2', order: 1, type: 'wait', config: { delayHours: 24 } },
    ] });
    return { id: w.id };
  },

  // bind to a workflow that has no trigger yet (a workflow holds one trigger).
  'M17.A06': (s) => ({ id: all(s, 'eventTriggers')[0]!.id, workflowId: first(s, 'workflows', (w) => !w.triggerId).id }),

  // strict toggle: needs a disabled trigger whose workflow is published (disable an enabled one as a fixture).
  'M17.A07': (s) => {
    const t = first(s, 'eventTriggers', (x) => all(s, 'workflows').some((w) => w.id === x.workflowId && w.status === 'published'));
    patch(s, 'eventTriggers', t.id, { enabled: false });
    return { id: t.id };
  },

  // data is keyed by field LABEL and must satisfy required/format rules of a published form.
  'M18.A09': (s) => {
    const f = first(s, 'forms', (x) => x.status === 'published');
    const sample: Record<string, string> = { text: 'Smoke', textarea: 'Smoke message', email: 'smoke.test@example.com', phone: '+919876543210', number: '5', date: '2026-12-24', checkbox: 'true' };
    const data: Record<string, string> = {};
    for (const fld of f.fields) data[fld.label] = fld.type === 'dropdown' || fld.type === 'radio' ? String(fld.options[0] ?? 'x') : (sample[fld.type] ?? 'Smoke');
    return { id: f.id, data };
  },

  // only draft surveys can change questions, and only rating/nps/choice questions can branch.
  'M19.A06': (s) => {
    const sv = first(s, 'surveys', (x) => x.status === 'draft' && x.questions.some((q: Any) => q.options.length > 0));
    const q = sv.questions.find((x: Any) => x.options.length > 0);
    const target = sv.questions.find((x: Any) => x.order > q.order) ?? sv.questions.find((x: Any) => x.id !== q.id);
    return { id: sv.id, questionId: q.id, rules: [{ ifAnswer: q.options[0], goToQuestionId: target.id }] };
  },

  // answers must be valid options (last option, so first-option branching does not skip questions) of a published survey.
  'M19.A09': (s) => {
    const sv = first(s, 'surveys', (x) => x.status === 'published');
    return { id: sv.id, answers: sv.questions.map((q: Any) => ({ questionId: q.id, answer: q.options[q.options.length - 1] ?? 'Smoke answer' })) };
  },

  // guard: calendar must have no upcoming booked appointments; cancel them (fixture) first.
  'M20.A10': (s) => {
    const cal = all(s, 'calendars')[0]!;
    for (const a of all(s, 'appointments')) if (a.calendarId === cal.id && a.status === 'booked') patch(s, 'appointments', a.id, { status: 'cancelled', cancelledReason: 'fixture' });
    return { id: cal.id };
  },

  // needs a booked appointment and a contact that is not yet an attendee.
  'M21.A07': (s) => {
    const a = first(s, 'appointments', (x) => x.status === 'booked');
    const have = new Set(a.attendees.map((t: Any) => t.contactId));
    return { id: a.id, contactId: all(s, 'contacts').find((c) => !have.has(c.id))!.id };
  },

  // the primary contact cannot be removed, so add a second attendee (fixture) and remove that one.
  'M21.A08': (s) => {
    const a = first(s, 'appointments', (x) => x.status === 'booked');
    const extra = all(s, 'contacts').find((c) => c.id !== a.contactId)!;
    patch(s, 'appointments', a.id, { attendees: [...a.attendees, { contactId: extra.id, noShow: false }] });
    return { id: a.id, contactId: extra.id };
  },

  // no-show / completed require the appointment to have started: all booked ones are in the future,
  // so move one into the past (fixture).
  'M21.A09': (s) => {
    const a = first(s, 'appointments', (x) => x.status === 'booked');
    patch(s, 'appointments', a.id, { startAt: nowIso(s, -2), endAt: nowIso(s, -2 + 0.02) });
    return { id: a.id };
  },
  'M21.A10': (s) => {
    const a = first(s, 'appointments', (x) => x.status === 'booked');
    patch(s, 'appointments', a.id, { startAt: nowIso(s, -2), endAt: nowIso(s, -2 + 0.02) });
    return { id: a.id };
  },

  // the date must be an existing date override; the generator cannot know which.
  'M22.A04': (s) => { const v = first(s, 'availability', (x) => x.dateOverrides.length > 0); return { calendarId: v.calendarId, date: v.dateOverrides[0].date }; },

  // blockId is embedded in the availability record and not an id of any collection.
  'M22.A06': (s) => { const v = first(s, 'availability', (x) => x.blocks.length > 0); return { calendarId: v.calendarId, blockId: v.blocks[0].id }; },

  // needs a waitlisted registration and a free seat on its event (cancel one registered attendee as a fixture).
  'M24.A09': (s) => {
    const r = first(s, 'eventRegistrations', (x) => x.status === 'waitlisted');
    const seated = all(s, 'eventRegistrations').find((x) => x.eventId === r.eventId && x.status === 'registered');
    if (seated) patch(s, 'eventRegistrations', seated.id, { status: 'cancelled' });
    return { id: r.id };
  },

  // only drafts are editable, and the update must actually change something.
  'M28.A05': (s) => ({ id: first(s, 'invoices', (i) => i.status === 'draft').id, dueDate: nowIso(s, 14) }),

  // allocation needs an issued invoice with a balance and an unallocated succeeded payment of the same customer.
  'M29.A07': (s) => {
    const inv = first(s, 'invoices', (i) => i.status === 'issued' && i.total - i.amountPaid > 0);
    const base = first(s, 'payments', (p) => p.status === 'succeeded');
    const pay = insert(s, 'payments', cloneOf(base, { contactId: inv.contactId, currency: inv.currency, amountMinor: inv.total - inv.amountPaid, allocations: [] }));
    return { paymentId: pay.id, invoiceId: inv.id, amountMinor: 1 };
  },

  // needs a payment that actually has an allocation, and that allocation's invoice.
  'M29.A08': (s) => { const p = first(s, 'payments', (x) => x.allocations.length > 0); return { paymentId: p.id, invoiceId: p.allocations[0].invoiceId }; },

  // target price must be recurring with the same interval and currency, and different from the current one.
  'M30.A04': (s) => {
    const sub = first(s, 'subscriptions', (x) => x.status === 'active');
    const cur = first(s, 'prices', (p) => p.id === sub.priceId);
    return { id: sub.id, priceId: first(s, 'prices', (p) => p.id !== cur.id && p.interval === cur.interval && p.currency === cur.currency && !p.archived).id };
  },

  // only draft funnels can change structure; the new order must be a permutation of the existing step ids.
  'M36.A05': (s) => {
    const f = first(s, 'funnels', (x) => x.steps.length > 1);
    if (f.status !== 'draft') patch(s, 'funnels', f.id, { status: 'draft' });
    return { id: f.id, stepIds: f.steps.map((x: Any) => x.id).reverse() };
  },

  // (type, refId) must be an existing entitlement of the plan.
  'M44.A06': (s) => { const p = first(s, 'membershipPlans', (x) => x.entitlements.length > 0); return { id: p.id, type: p.entitlements[0].type, refId: p.entitlements[0].refId }; },

  // hours is a free-form record (day -> "HH:MM-HH:MM"); needs at least one real day key.
  'M46.A07': (s) => ({ id: all(s, 'businessListings')[0]!.id, hours: { mon: '10:00-16:00' } }),

  // link to a contact the ticket is not already linked to.
  'M47.A09': (s) => { const t = all(s, 'tickets')[0]!; return { id: t.id, contactId: all(s, 'contacts').find((c) => c.id !== t.contactId)!.id }; },

  // role must equal the user's current role; user must be active and not the last admin.
  'M48.A06': (s) => { const u = first(s, 'users', (x) => x.status === 'active' && x.role !== 'admin'); return { id: u.id, role: u.role }; },

  // the new manager must already be a member of the team.
  'M49.A07': (s) => { const t = all(s, 'teams')[0]!; return { id: t.id, managerId: t.memberIds.find((m: string) => m !== t.managerId) }; },
};
