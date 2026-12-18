import { Faker, en } from '@faker-js/faker';
import { DEFAULT_NOW, FixedClock } from './clock.ts';
import { Store } from './store.ts';
import type { EntityTypes } from './entities/index.ts';

export interface SeedOptions {
  seed?: number;
  now?: string;
}

const MIN = 60_000;
const HOUR = 3_600_000;
const DAY = 86_400_000;
const IST_OFFSET = 19_800_000;

type Lead = EntityTypes['leads'];
type Invoice = EntityTypes['invoices'];
type LineItem = Invoice['lineItems'][number];
type LeadSource = Lead['source'];

const NON_FB_SOURCES: LeadSource[] = ['google_ads', 'website_form', 'referral', 'organic', 'event', 'cold_outreach', 'partner'];
const ALL_SOURCES: LeadSource[] = ['facebook_ads', ...NON_FB_SOURCES];
const INDUSTRIES = ['Software', 'Healthcare', 'Retail', 'Finance', 'Education', 'Manufacturing', 'Real Estate', 'Hospitality', 'Logistics', 'Media'];
const TZS = ['Asia/Kolkata', 'America/New_York', 'Europe/London', 'America/Los_Angeles', 'Asia/Singapore'];
const TAG_NAMES = ['VIP', 'Newsletter', 'Hot Lead', 'Cold', 'Webinar Attendee', 'Customer', 'Partner', 'Churn Risk', 'Beta Tester', 'Referral', 'Enterprise', 'SMB', 'Do Not Call', 'Event 2026', 'Facebook'];
const TAG_COLORS = ['#e11d48', '#2563eb', '#16a34a', '#d97706', '#7c3aed', '#0891b2'];

/** Builds the deterministic, cross-linked fixture world. Same seed + now => identical hash(). */
export function createSeededStore({ seed = 42, now = DEFAULT_NOW }: SeedOptions = {}): Store {
  const clock = new FixedClock(now);
  const store = new Store(clock);
  const f = new Faker({ locale: [en] });
  f.seed(seed);

  const T = clock.now().getTime();
  const ts = (ms: number): string => new Date(ms).toISOString();
  const ago = (days: number, hours = 0): number => T - days * DAY - hours * HOUR;
  const int = (min: number, max: number): number => f.number.int({ min, max });
  const pick = <X>(a: readonly X[]): X => f.helpers.arrayElement(a);
  const chance = (p: number): boolean => f.datatype.boolean({ probability: p });
  const shuffle = <X>(a: readonly X[]): X[] => f.helpers.shuffle([...a]);
  const sample = <X>(a: readonly X[], n: number): X[] => shuffle(a).slice(0, Math.min(n, a.length));
  const sentence = (): string => f.lorem.sentence({ min: 4, max: 12 });
  const phone = (): string => `+1-${int(200, 999)}-${int(200, 999)}-${int(1000, 9999)}`;
  const pad = (n: number, w = 4): string => String(n).padStart(w, '0');
  const slug = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

  // Calendar weeks resolved in the business time zone (fixed +05:30, no DST).
  const localDay = Math.floor((T + IST_OFFSET) / DAY);
  const weekday = (((localDay + 3) % 7) + 7) % 7; // Monday = 0
  const thisMon = (localDay - weekday) * DAY - IST_OFFSET;
  const lastMon = thisMon - 7 * DAY;

  const c = {
    users: store.c('users'), contacts: store.c('contacts'), companies: store.c('companies'),
  };

  /* ------------------------------ users & teams ------------------------------ */
  const userSpecs: { name: string; role: EntityTypes['users']['role']; status?: EntityTypes['users']['status'] }[] = [
    { name: 'Priya Admin', role: 'admin' },
    { name: f.person.fullName(), role: 'manager' },
    { name: f.person.fullName(), role: 'manager' },
    ...Array.from({ length: 5 }, (_, i) => ({ name: f.person.fullName(), role: 'sales_rep' as const, status: i === 4 ? ('deactivated' as const) : undefined })),
    ...Array.from({ length: 3 }, () => ({ name: f.person.fullName(), role: 'support_agent' as const })),
    { name: f.person.fullName(), role: 'marketer' },
    { name: f.person.fullName(), role: 'marketer', status: 'invited' },
    { name: f.person.fullName(), role: 'instructor' },
  ];
  for (const u of userSpecs) {
    const created = ago(int(200, 700));
    c.users.insert({
      name: u.name,
      email: `${slug(u.name).replace(/-/g, '.')}@acme-demo.test`,
      role: u.role,
      status: u.status ?? 'active',
      lastLoginAt: u.status === 'invited' ? null : ts(ago(int(0, 5), int(0, 20))),
      createdAt: ts(created),
      updatedAt: ts(created),
    });
  }
  const allUsers = c.users.all();
  const salesMgr = allUsers[1]!, supportMgr = allUsers[2]!;
  const reps = allUsers.filter((u) => u.role === 'sales_rep');
  const activeReps = reps.filter((u) => u.status === 'active');
  const heavyRep = activeReps[0]!;
  const agents = allUsers.filter((u) => u.role === 'support_agent');
  const marketers = allUsers.filter((u) => u.role === 'marketer');
  const instructor = allUsers.find((u) => u.role === 'instructor')!;
  const activeUsers = allUsers.filter((u) => u.status === 'active');
  const staffIds = activeUsers.map((u) => u.id);

  const teamStamp = ts(ago(300));
  const teams = [
    { name: 'Sales', memberIds: reps.map((u) => u.id), managerId: salesMgr.id, assignmentStrategy: 'round_robin' as const },
    { name: 'Support', memberIds: agents.map((u) => u.id), managerId: supportMgr.id, assignmentStrategy: 'least_busy' as const },
    { name: 'Marketing', memberIds: marketers.map((u) => u.id), managerId: allUsers[0]!.id, assignmentStrategy: 'manual' as const },
  ];
  for (const t of teams) store.c('teams').insert({ ...t, archived: false, createdAt: teamStamp, updatedAt: teamStamp });

  /* -------------------------------- companies -------------------------------- */
  const companyNames = new Set<string>();
  const dupCompanyPairs: [string, string, string][] = [
    ['Acme Corp', 'Acme Corporation', 'acme.com'],
    ['Globex Inc', 'Globex Incorporated', 'globex.io'],
    ['Initech LLC', 'Initech', 'initech.co'],
    ['Umbrella Health', 'Umbrella Health Ltd', 'umbrellahealth.com'],
  ];
  const companySpecs: { name: string; domain: string }[] = [];
  for (const [a, b, d] of dupCompanyPairs) companySpecs.push({ name: a, domain: d }, { name: b, domain: d });
  for (const p of companySpecs) companyNames.add(p.name);
  while (companySpecs.length < 60) {
    const name = f.company.name();
    if (companyNames.has(name)) continue;
    companyNames.add(name);
    companySpecs.push({ name, domain: `${slug(name).slice(0, 18)}.com` });
  }
  for (const p of companySpecs) {
    const created = ago(int(40, 600));
    c.companies.insert({
      name: p.name, domain: p.domain, industry: pick(INDUSTRIES), phone: phone(), employeeCount: int(3, 900),
      address: { line1: f.location.streetAddress(), city: f.location.city(), state: f.location.state(), postalCode: f.location.zipCode(), country: 'US' },
      accountManagerId: chance(0.8) ? pick(activeReps).id : null, mergedIntoId: null, archived: false,
      createdAt: ts(created), updatedAt: ts(created),
    });
  }
  const companyIds = c.companies.all().map((x) => x.id);

  /* -------------------------------- contacts --------------------------------- */
  interface ContactSpec { first: string; last: string; email: string | null; companyId: string | null; phone: string | null }
  const contactSpecs: ContactSpec[] = [];
  const mkEmail = (first: string, last: string, domain: string): string => `${slug(first)}.${slug(last)}@${domain}`;
  // Ambiguity: several Sarahs.
  for (const last of ['Johnson', 'Mitchell', 'Chen']) {
    const cid = pick(companyIds);
    contactSpecs.push({ first: 'Sarah', last, email: mkEmail('Sarah', last, `${slug(last)}-mail.com`), companyId: cid, phone: phone() });
  }
  // Near-duplicate pairs (same person, slightly different record).
  const dupPairs: [string, string, string, string][] = [
    ['Robert', 'Taylor', 'Bob', 'Taylor'], ['Michael', 'Brown', 'Mike', 'Brown'], ['Jennifer', 'Davis', 'Jen', 'Davis'],
    ['William', 'Garcia', 'Will', 'Garcia'], ['Elizabeth', 'Martinez', 'Liz', 'Martinez'], ['Anthony', 'Wilson', 'Tony', 'Wilson'],
  ];
  dupPairs.forEach(([f1, l1, f2, l2], i) => {
    const cid = pick(companyIds);
    const domain = `${slug(l1)}-co.com`;
    const sharedPhone = phone();
    const email1 = mkEmail(f1, l1, domain);
    contactSpecs.push({ first: f1, last: l1, email: email1, companyId: cid, phone: sharedPhone });
    contactSpecs.push({ first: f2, last: l2, email: i % 2 === 0 ? email1 : mkEmail(f2, l2, domain), companyId: cid, phone: i % 2 === 0 ? phone() : sharedPhone });
  });
  while (contactSpecs.length < 300) {
    const first = f.person.firstName();
    const last = f.person.lastName();
    contactSpecs.push({
      first, last,
      email: chance(0.96) ? mkEmail(first, last, pick(['gmail.com', 'outlook.com', 'yahoo.com', ...companySpecs.map((x) => x.domain)])) : null,
      companyId: chance(0.7) ? pick(companyIds) : null,
      phone: chance(0.9) ? phone() : null,
    });
  }
  for (const s of shuffle(contactSpecs)) {
    const created = lastMon - int(2, 500) * DAY - int(0, 23) * HOUR;
    const optSms = chance(0.04), optMail = chance(0.05);
    c.contacts.insert({
      firstName: s.first, lastName: s.last, email: s.email, phone: s.phone, companyId: s.companyId,
      ownerId: chance(0.85) ? pick(activeReps).id : null,
      source: pick(ALL_SOURCES), timezone: pick(TZS), city: f.location.city(),
      communicationPreferences: {
        sms: !optSms, email: !optMail, phone: chance(0.8),
        preferredChannel: pick(['sms', 'email', 'phone', null] as const),
        smsOptOutAt: optSms ? ts(created + DAY) : null, emailUnsubscribedAt: optMail ? ts(created + DAY) : null,
      },
      relationships: [], mergedIntoId: null, archived: chance(0.02),
      createdAt: ts(created), updatedAt: ts(created),
    });
  }
  const contacts = c.contacts.all();
  // A few relationships between existing contacts.
  for (const a of sample(contacts, 20)) {
    const b = pick(contacts.filter((x) => x.id !== a.id));
    c.contacts.update(a.id, { relationships: [{ contactId: b.id, type: pick(['spouse', 'colleague', 'manager', 'referrer']) }], updatedAt: a.updatedAt });
  }

  /* --------------------------------- leads ----------------------------------- */
  const campaignDefs = [
    { name: 'Facebook Lead Ads - Q4', status: 'running' as const },
    { name: 'Google Search - Q4', status: 'running' as const },
    { name: 'Year-End Newsletter', status: 'scheduled' as const },
    { name: 'Webinar Follow-up', status: 'completed' as const },
    { name: 'Winback - Dormant Customers', status: 'paused' as const },
    { name: 'Holiday Promo 2026', status: 'draft' as const },
  ];
  const templates = [
    { name: 'Invoice Reminder', channel: 'email' as const, subject: 'Reminder: invoice {{invoice.number}} is overdue', body: 'Hi {{contact.firstName}}, invoice {{invoice.number}} for {{invoice.total}} was due on {{invoice.dueDate}}.' },
    { name: 'Lead Follow-up', channel: 'email' as const, subject: 'Following up, {{contact.firstName}}', body: 'Hi {{contact.firstName}}, thanks for your interest. Can we book a quick call?' },
    { name: 'Welcome Email', channel: 'email' as const, subject: 'Welcome to Acme', body: 'Welcome {{contact.firstName}}! Here is how to get started.' },
    { name: 'Quote Sent', channel: 'email' as const, subject: 'Your quote {{quote.number}}', body: 'Hi {{contact.firstName}}, your quote {{quote.number}} is attached.' },
    { name: 'Monthly Newsletter', channel: 'email' as const, subject: 'What is new this month', body: 'Hi {{contact.firstName}}, here is our monthly update.' },
    { name: 'Event Invitation', channel: 'email' as const, subject: 'You are invited: {{event.name}}', body: 'Join us at {{event.name}} on {{event.date}}.' },
    { name: 'Appointment Reminder', channel: 'sms' as const, subject: null, body: 'Hi {{contact.firstName}}, reminder of your appointment on {{appointment.date}}.' },
    { name: 'Payment Due SMS', channel: 'sms' as const, subject: null, body: 'Hi {{contact.firstName}}, invoice {{invoice.number}} is due. Pay: {{invoice.link}}' },
    { name: 'Review Request SMS', channel: 'sms' as const, subject: null, body: 'Thanks {{contact.firstName}}! Please rate us: {{review.link}}' },
    { name: 'Lead Intro SMS', channel: 'sms' as const, subject: null, body: 'Hi {{contact.firstName}}, this is {{user.firstName}} from Acme. How can I help?' },
    { name: 'Cart Recovery', channel: 'email' as const, subject: 'You left something behind', body: 'Hi {{contact.firstName}}, your cart is waiting.' },
    { name: 'Holiday Greeting SMS', channel: 'sms' as const, subject: null, body: 'Season greetings from Acme, {{contact.firstName}}!' },
  ];
  templates.forEach((t, i) => {
    const created = ago(int(60, 300));
    const vars = [...new Set([...t.body.matchAll(/\{\{([\w.]+)\}\}/g)].map((m) => m[1]!))];
    const versions = [{ version: 1, subject: t.subject, body: t.body, at: ts(created) }];
    if (i % 3 === 0) versions.push({ version: 2, subject: t.subject, body: `${t.body} Thanks!`, at: ts(created + 10 * DAY) });
    store.c('messageTemplates').insert({
      name: t.name, channel: t.channel, subject: t.subject, body: versions[versions.length - 1]!.body, variables: vars,
      version: versions.length, versions, archived: i === 11, createdAt: ts(created), updatedAt: ts(created),
    });
  });
  const emailTplIds = store.c('messageTemplates').find((t) => t.channel === 'email').map((t) => t.id);
  const smsTplIds = store.c('messageTemplates').find((t) => t.channel === 'sms').map((t) => t.id);

  // Smart lists first (campaign audiences reference them).
  const smartListSpecs: { name: string; entity: string; filters: EntityTypes['smartLists']['filters'] }[] = [
    { name: 'Facebook Leads', entity: 'leads', filters: [{ field: 'source', op: 'eq', value: 'facebook_ads' }] },
    { name: 'New Leads', entity: 'leads', filters: [{ field: 'status', op: 'eq', value: 'new' }] },
    { name: 'High-Score Leads', entity: 'leads', filters: [{ field: 'score', op: 'gte', value: 70 }] },
    { name: 'Open Deals', entity: 'opportunities', filters: [{ field: 'status', op: 'eq', value: 'open' }] },
    { name: 'Overdue Invoices', entity: 'invoices', filters: [{ field: 'status', op: 'eq', value: 'issued' }, { field: 'dueDate', op: 'lt', value: '@today' }] },
    { name: 'Newsletter Subscribers', entity: 'contacts', filters: [{ field: 'communicationPreferences.email', op: 'eq', value: true }] },
    { name: 'Open Urgent Tasks', entity: 'tasks', filters: [{ field: 'priority', op: 'eq', value: 'urgent' }, { field: 'status', op: 'eq', value: 'open' }] },
    { name: 'Unpaid Subscriptions', entity: 'subscriptions', filters: [{ field: 'status', op: 'eq', value: 'past_due' }] },
  ];
  for (const s of smartListSpecs) {
    const created = ago(int(10, 120));
    store.c('smartLists').insert({ ...s, createdAt: ts(created), updatedAt: ts(created) });
  }
  const smartListIds = store.c('smartLists').all().map((s) => s.id);

  campaignDefs.forEach((d, i) => {
    const created = ago(int(20, 90));
    const launched = d.status === 'draft' || d.status === 'scheduled' ? null : ts(created + DAY);
    const sent = launched ? int(100, 900) : 0;
    store.c('campaigns').insert({
      name: d.name, status: d.status, smartListId: smartListIds[i] ?? null, audienceContactIds: [],
      steps: [
        { id: 'step_1', channel: 'email', templateId: pick(emailTplIds), delayHours: 0 },
        { id: 'step_2', channel: 'sms', templateId: pick(smsTplIds), delayHours: 48 },
      ],
      scheduleAt: d.status === 'scheduled' ? ts(T + 3 * DAY) : null, launchedAt: launched,
      stats: { sent, delivered: Math.floor(sent * 0.95), opened: Math.floor(sent * 0.4), replied: Math.floor(sent * 0.05) },
      createdAt: ts(created), updatedAt: ts(created),
    });
  });
  const campaigns = store.c('campaigns').all();
  const fbCampaign = campaigns[0]!;
  const sourceCampaign = (s: LeadSource): string | null =>
    s === 'facebook_ads' ? fbCampaign.id : s === 'google_ads' ? campaigns[1]!.id : s === 'event' ? campaigns[3]!.id : null;

  // Lead plan: 25 last week (8 replied / 7 booked / 10 quiet), 4 this week, 121 older.
  type Group = 'replied' | 'booked' | 'quiet' | 'other';
  interface LeadPlan { group: Group; createdMs: number; source: LeadSource }
  const plans: LeadPlan[] = [];
  const lwSources: LeadSource[][] = [
    ['facebook_ads', 'facebook_ads', ...sample(NON_FB_SOURCES, 6)], // replied (8)
    ['facebook_ads', 'facebook_ads', ...sample(NON_FB_SOURCES, 5)], // booked (7)
    ['facebook_ads', 'facebook_ads', 'facebook_ads', 'facebook_ads', ...sample(NON_FB_SOURCES, 6)], // quiet (10)
  ];
  (['replied', 'booked', 'quiet'] as const).forEach((g, gi) => {
    for (const source of lwSources[gi]!) plans.push({ group: g, createdMs: lastMon + int(1, 7 * 24 * 60 - 1) * MIN, source });
  });
  for (let i = 0; i < 4; i += 1) plans.push({ group: 'other', createdMs: thisMon + int(1, Math.max(2, Math.floor((T - thisMon - 2 * HOUR) / MIN))) * MIN, source: pick(ALL_SOURCES) });
  while (plans.length < 150) {
    plans.push({ group: 'other', createdMs: lastMon - int(1, 120 * 24) * HOUR, source: chance(0.2) ? 'facebook_ads' : pick(NON_FB_SOURCES) });
  }
  const leadContactIds = sample(contacts.filter((x) => !x.archived).map((x) => x.id), 150);
  const leadsOut: { lead: Lead; group: Group }[] = [];
  plans.forEach((p, i) => {
    const contactId = leadContactIds[i]!;
    const contactCreated = p.createdMs - int(2, 40) * MIN;
    c.contacts.update(contactId, { createdAt: ts(contactCreated), updatedAt: ts(contactCreated), source: p.source });
    const status: Lead['status'] =
      p.group === 'quiet' ? 'new' : p.group === 'replied' ? 'contacted' : p.group === 'booked' ? 'qualified'
        : pick(['new', 'contacted', 'qualified', 'disqualified', 'converted'] as const);
    const ownerId = p.group === 'quiet' ? (chance(0.6) ? null : pick(activeReps).id) : chance(0.85) ? pick(activeReps).id : null;
    const lead = store.c('leads').insert({
      contactId, source: p.source, campaignId: sourceCampaign(p.source), status, score: int(8, 98), ownerId,
      qualificationAnswers: status === 'qualified' || status === 'converted' ? { budget: pick(['<5k', '5k-20k', '20k+']), timeline: pick(['now', '1-3 months', 'later']) } : {},
      disqualifiedReason: status === 'disqualified' ? pick(['No budget', 'Not a fit', 'Unresponsive', 'Competitor']) : null,
      convertedOpportunityId: null,
      createdAt: ts(p.createdMs), updatedAt: ts(p.createdMs + int(0, 3) * HOUR),
    });
    leadsOut.push({ lead, group: p.group });
  });
  const reservedContacts = new Set(leadsOut.filter((l) => l.group !== 'other').map((l) => l.lead.contactId));
  const freeContacts = contacts.filter((x) => !reservedContacts.has(x.id));
  const freeContactIds = freeContacts.map((x) => x.id);

  /* ------------------------ pipelines & opportunities ------------------------ */
  const pipeSpecs = [
    { name: 'Sales Pipeline', stages: [['New', 10], ['Contacted', 20], ['Qualified', 40], ['Proposal', 60], ['Negotiation', 80]] as [string, number][] },
    { name: 'Partnerships', stages: [['Intro', 10], ['Evaluation', 35], ['Contract', 70], ['Onboarding', 90]] as [string, number][] },
  ];
  for (const p of pipeSpecs) {
    const created = ago(400);
    store.c('pipelines').insert({
      name: p.name, archived: false, createdAt: ts(created), updatedAt: ts(created),
      stages: p.stages.map(([name, winProbability], i) => ({ id: `stg_${slug(p.name).slice(0, 5)}_${i + 1}`, name, order: i, winProbability })),
    });
  }
  const pipelines = store.c('pipelines').all();
  const convertibleLeads = leadsOut.filter((l) => l.lead.status === 'converted' || l.lead.status === 'qualified' || chance(0.1)).map((l) => l.lead);
  const oppNames = ['Website Redesign', 'Annual Retainer', 'CRM Rollout', 'Support Plan', 'Marketing Package', 'Training Program', 'Platform License', 'Consulting Engagement'];
  for (let i = 0; i < 80; i += 1) {
    const pipe = i < 60 ? pipelines[0]! : pipelines[1]!;
    const stage = pick(pipe.stages);
    const contact = pick(freeContacts);
    const status: EntityTypes['opportunities']['status'] = i % 8 === 0 ? 'won' : i % 8 === 1 ? 'lost' : 'open';
    const created = ago(int(5, 200));
    const closedAt = status === 'open' ? null : ts(created + int(3, 40) * DAY);
    const lead = i < convertibleLeads.length && i < 14 ? convertibleLeads[i]! : null;
    const opp = store.c('opportunities').insert({
      name: `${pick(oppNames)} - ${contact.lastName}`, contactId: lead ? lead.contactId : contact.id, companyId: contact.companyId,
      leadId: lead?.id ?? null, pipelineId: pipe.id, stageId: stage.id, status,
      valueMinor: int(5, 900) * 10_000, currency: 'USD', ownerId: pick(activeReps).id,
      expectedCloseDate: status === 'open' ? ts(T + int(-10, 60) * DAY) : null,
      lostReason: status === 'lost' ? pick(['Price', 'Competitor', 'No decision', 'Timing']) : null, closedAt,
      createdAt: ts(created), updatedAt: ts(created),
    });
    if (lead) store.c('leads').update(lead.id, { convertedOpportunityId: opp.id, status: 'converted', updatedAt: lead.updatedAt });
  }

  /* ---------------------------- tags, fields, lists --------------------------- */
  TAG_NAMES.forEach((name, i) => {
    const created = ago(int(30, 400));
    store.c('tags').insert({ name, color: TAG_COLORS[i % TAG_COLORS.length]!, createdAt: ts(created), updatedAt: ts(created) });
  });
  const tagIds = store.c('tags').all().slice(0, 14).map((t) => t.id); // last tag stays unused
  for (const ct of sample(contacts, 220)) {
    for (const tagId of sample(tagIds, int(1, 3))) {
      store.c('tagAssignments').insert({ tagId, entity: 'contacts', recordId: ct.id, createdAt: ct.createdAt, updatedAt: ct.createdAt });
    }
  }
  for (const co of sample(c.companies.all(), 15)) {
    store.c('tagAssignments').insert({ tagId: pick(tagIds), entity: 'companies', recordId: co.id, createdAt: co.createdAt, updatedAt: co.createdAt });
  }

  const cfSpecs: { entity: string; key: string; label: string; type: EntityTypes['customFields']['type']; options?: string[] }[] = [
    { entity: 'contacts', key: 'lead_source_detail', label: 'Lead Source Detail', type: 'text' },
    { entity: 'contacts', key: 'budget', label: 'Budget', type: 'number' },
    { entity: 'contacts', key: 'preferred_plan', label: 'Preferred Plan', type: 'dropdown', options: ['Starter', 'Growth', 'Scale'] },
    { entity: 'contacts', key: 'birthday', label: 'Birthday', type: 'date' },
    { entity: 'contacts', key: 'newsletter_opt_in', label: 'Newsletter Opt-in', type: 'checkbox' },
    { entity: 'contacts', key: 'industry_segment', label: 'Industry Segment', type: 'dropdown', options: ['SMB', 'Mid-market', 'Enterprise', 'Legacy'] },
    { entity: 'companies', key: 'annual_revenue', label: 'Annual Revenue', type: 'number' },
    { entity: 'companies', key: 'tier', label: 'Tier', type: 'dropdown', options: ['Gold', 'Silver', 'Bronze'] },
    { entity: 'opportunities', key: 'competitor', label: 'Competitor', type: 'text' },
    { entity: 'opportunities', key: 'decision_maker', label: 'Decision Maker Identified', type: 'checkbox' },
    { entity: 'leads', key: 'campaign_note', label: 'Campaign Note', type: 'text' },
    { entity: 'tickets', key: 'product_area', label: 'Product Area', type: 'dropdown', options: ['Billing', 'Onboarding', 'Bug', 'Feature'] },
  ];
  cfSpecs.forEach((s, i) => {
    const created = ago(int(40, 300));
    store.c('customFields').insert({
      entity: s.entity, key: s.key, label: s.label, type: s.type, helpText: `${s.label} for ${s.entity}`, required: false,
      validation: s.type === 'number' ? { min: 0, max: null, pattern: null } : null,
      options: (s.options ?? []).map((o, j) => ({ value: slug(o), label: o, retired: i === 5 && j === 3 })),
      archived: false, createdAt: ts(created), updatedAt: ts(created),
    });
  });
  const cfs = store.c('customFields').all();
  for (const ct of sample(contacts, 60)) {
    for (const cf of cfs.filter((x) => x.entity === 'contacts')) {
      if (!chance(0.45)) continue;
      const live = cf.options.filter((o) => !o.retired);
      const value = cf.type === 'number' ? int(1, 50) * 1000 : cf.type === 'dropdown' ? pick(live).value : cf.type === 'checkbox' ? chance(0.5) : cf.type === 'date' ? ts(ago(int(3000, 14000))).slice(0, 10) : sentence();
      store.c('customFieldValues').insert({ fieldId: cf.id, entity: 'contacts', recordId: ct.id, value, createdAt: ct.createdAt, updatedAt: ct.createdAt });
    }
  }

  /* ----------------------------------- tasks --------------------------------- */
  const taskTitles = ['Follow up with {n}', 'Send proposal to {n}', 'Schedule demo for {n}', 'Review contract for {n}', 'Call {n} about renewal', 'Prepare quote for {n}', 'Onboarding check-in with {n}'];
  const nonHeavy = activeUsers.filter((u) => u.id !== heavyRep.id && u.role !== 'admin').map((u) => u.id);
  const deactivatedRep = reps.find((u) => u.status === 'deactivated')!;
  for (let i = 0; i < 200; i += 1) {
    const ct = pick(freeContacts);
    const status: EntityTypes['tasks']['status'] = i < 18 ? 'open' : i % 5 === 0 ? 'completed' : i % 17 === 0 ? 'cancelled' : 'open';
    const created = ago(int(0, 60), int(0, 20));
    const ownerId = i < 18 ? heavyRep.id : i % 25 === 0 ? null : i % 40 === 7 ? deactivatedRep.id : pick(nonHeavy);
    store.c('tasks').insert({
      title: pick(taskTitles).replace('{n}', `${ct.firstName} ${ct.lastName}`), description: sentence(), contactId: ct.id,
      relatedEntity: chance(0.3) ? { entity: 'contacts', id: ct.id } : null, ownerId,
      dueAt: chance(0.9) ? ts(T + int(-15, 21) * DAY) : null, priority: pick(['low', 'medium', 'high', 'urgent'] as const), status,
      completedAt: status === 'completed' ? ts(created + int(1, 5) * DAY) : null,
      createdAt: ts(created), updatedAt: ts(created),
    });
  }
  // Keep every non-heavy owner under the capacity threshold (A-09): reassign overflow to null.
  const openByOwner = new Map<string, string[]>();
  for (const t of store.c('tasks').find((x) => x.status === 'open' && x.ownerId !== null)) {
    const arr = openByOwner.get(t.ownerId!) ?? [];
    arr.push(t.id);
    openByOwner.set(t.ownerId!, arr);
  }
  for (const [owner, ids] of openByOwner) {
    if (owner === heavyRep.id) continue;
    for (const id of ids.slice(12)) store.c('tasks').update(id, { ownerId: null, updatedAt: store.c('tasks').require(id).updatedAt });
  }

  /* ----------------------------------- notes --------------------------------- */
  const noteTargets: { entity: string; id: string }[] = [
    ...sample(contacts, 70).map((x) => ({ entity: 'contacts', id: x.id })),
    ...sample(c.companies.all(), 20).map((x) => ({ entity: 'companies', id: x.id })),
    ...sample(store.c('opportunities').all(), 15).map((x) => ({ entity: 'opportunities', id: x.id })),
    ...sample(store.c('leads').all(), 10).map((x) => ({ entity: 'leads', id: x.id })),
  ];
  for (let i = 0; i < 120; i += 1) {
    const created = ago(int(1, 150));
    const body = f.lorem.sentences({ min: 1, max: 3 });
    const revisions: EntityTypes['notes']['revisions'] = [];
    const author = pick(staffIds);
    if (i % 4 === 0) revisions.push({ at: ts(created + HOUR), body: `${body} (draft)`, authorId: author });
    if (i % 12 === 0) revisions.push({ at: ts(created + 2 * HOUR), body: `${body} (edited)`, authorId: author });
    store.c('notes').insert({
      body, authorId: author, attachedTo: noteTargets[i] ?? null, pinned: i % 10 === 0, revisions,
      createdAt: ts(created), updatedAt: ts(created),
    });
  }

  /* ------------------------ products, prices, quotes ------------------------- */
  const productNames = new Set<string>();
  const products = store.c('products');
  for (let i = 0; i < 25; i += 1) {
    let name = f.commerce.productName();
    while (productNames.has(name)) name = `${f.commerce.productName()} ${int(2, 9)}`;
    productNames.add(name);
    const physical = i % 2 === 1;
    const variants = i % 3 === 1 ? ['S', 'M', 'L'].map((v, j) => ({ id: `var_${i + 1}_${j + 1}`, name: v, sku: `SKU-${pad(i + 1)}-${v}`, inventory: int(0, 60) })) : [];
    const created = ago(int(60, 500));
    products.insert({
      name, description: f.commerce.productDescription(), sku: `SKU-${pad(i + 1)}`,
      inventory: variants.length ? variants.reduce((a, v) => a + v.inventory, 0) : physical ? (i % 7 === 0 ? int(0, 4) : int(10, 200)) : 0,
      trackInventory: physical, variants, taxCategory: pick(['general', 'digital', 'services']), defaultPriceId: null,
      archived: i >= 23, createdAt: ts(created), updatedAt: ts(created),
    });
  }
  const prices = store.c('prices');
  const allProducts = products.all();
  allProducts.forEach((p, i) => {
    const base = int(10, 500) * 100;
    const inr = i % 9 === 8;
    const mk = (label: string, amountMinor: number, interval: EntityTypes['prices']['interval'], trialDays: number | null): string =>
      prices.insert({ productId: p.id, label, amountMinor: inr ? amountMinor * 80 : amountMinor, currency: inr ? 'INR' : 'USD', interval, trialDays, archived: false, createdAt: p.createdAt, updatedAt: p.createdAt }).id;
    if (i % 3 === 0) {
      const monthly = mk('Monthly', base, 'month', i % 6 === 0 ? 14 : null);
      mk('Yearly', base * 10, 'year', null);
      products.update(p.id, { defaultPriceId: monthly, updatedAt: p.createdAt });
    } else {
      products.update(p.id, { defaultPriceId: mk('Standard', base, 'one_time', null), updatedAt: p.createdAt });
    }
  });
  for (const p of sample(products.all().filter((x) => x.defaultPriceId && prices.require(x.defaultPriceId).interval === 'one_time'), 6)) {
    prices.insert({ productId: p.id, label: 'Bulk', amountMinor: int(5, 80) * 100, currency: 'USD', interval: 'one_time', trialDays: null, archived: chance(0.3), createdAt: p.createdAt, updatedAt: p.createdAt });
  }
  const liveProducts = allProducts.filter((p) => !p.archived);
  const mkLines = (n: number, inr: boolean): LineItem[] =>
    sample(liveProducts, n).map((p, i) => ({
      id: `li_${i + 1}`, productId: p.id, description: p.name, quantity: int(1, 5),
      unitAmountMinor: inr ? int(40, 4000) * 100 : int(20, 900) * 100,
    }));
  const subtotalOf = (lines: LineItem[]): number => lines.reduce((a, l) => a + l.quantity * l.unitAmountMinor, 0);

  const quoteStatuses: EntityTypes['quotes']['status'][] = [
    ...Array<EntityTypes['quotes']['status']>(6).fill('draft'), ...Array<EntityTypes['quotes']['status']>(8).fill('sent'),
    ...Array<EntityTypes['quotes']['status']>(5).fill('accepted'), ...Array<EntityTypes['quotes']['status']>(3).fill('declined'),
    ...Array<EntityTypes['quotes']['status']>(3).fill('expired'), ...Array<EntityTypes['quotes']['status']>(5).fill('converted'),
  ];
  quoteStatuses.forEach((status, i) => {
    const ct = pick(freeContacts);
    const lines = mkLines(int(1, 3), false);
    const subtotal = subtotalOf(lines);
    const discountMinor = chance(0.3) ? Math.round(subtotal * 0.1) : 0;
    const created = ago(int(2, 120));
    const sentAt = status === 'draft' ? null : ts(created + HOUR);
    store.c('quotes').insert({
      number: `Q-${2000 + i}`, contactId: ct.id, companyId: ct.companyId, status, lineItems: lines, discountMinor, subtotal,
      total: subtotal - discountMinor, currency: 'USD',
      expiresAt: ts(status === 'expired' ? created + 10 * DAY : T + int(1, 30) * DAY), sentAt,
      acceptedAt: status === 'accepted' || status === 'converted' ? ts(created + 3 * DAY) : null, invoiceId: null,
      createdAt: ts(created), updatedAt: ts(created),
    });
  });

  /* --------------------------------- invoices -------------------------------- */
  interface InvSpec {
    kind: 'overdue' | 'partial' | 'void' | 'draft' | 'future' | 'paid';
    overdueDays?: number;
    contactId: string;
    lines?: LineItem[];
    quoteId?: string;
  }
  const overdueContacts = sample(freeContacts, 30).map((x) => x.id);
  const overdueDays = [...Array.from({ length: 16 }, (_, i) => i + 1), ...Array.from({ length: 14 }, (_, i) => 16 + Math.round((i * 44) / 13))];
  const invSpecs: InvSpec[] = [];
  overdueDays.forEach((d, i) => invSpecs.push({ kind: 'overdue', overdueDays: d, contactId: overdueContacts[i]! }));
  const quoteConverted = store.c('quotes').find((q) => q.status === 'converted');
  const mk = (kind: InvSpec['kind'], n: number): void => {
    for (let i = 0; i < n; i += 1) invSpecs.push({ kind, contactId: pick(freeContacts).id, ...(kind === 'partial' ? { overdueDays: i < 4 ? int(5, 40) : -int(3, 20) } : {}) });
  };
  mk('partial', 8); mk('void', 8); mk('draft', 8); mk('future', 16); mk('paid', 45);
  for (const q of quoteConverted) invSpecs.push({ kind: 'paid', contactId: q.contactId, lines: q.lineItems, quoteId: q.id });
  const invoiceOut: { inv: Invoice; spec: InvSpec }[] = [];
  shuffle(invSpecs).forEach((spec, i) => {
    const ct = c.contacts.require(spec.contactId);
    const inr = !spec.lines && chance(0.15);
    const lines = spec.lines ?? mkLines(int(1, 3), inr);
    const subtotal = subtotalOf(lines);
    const discountMinor = chance(0.1) ? Math.round(subtotal * 0.05) : 0;
    const taxMinor = Math.round((subtotal - discountMinor) * 0.1);
    const total = subtotal - discountMinor + taxMinor;
    let status: Invoice['status'] = 'issued';
    let amountPaid = 0, dueMs: number | null = null, issuedMs: number | null = null, paidMs: number | null = null, voidedMs: number | null = null;
    switch (spec.kind) {
      case 'overdue': dueMs = T - spec.overdueDays! * DAY; issuedMs = dueMs - 30 * DAY; break;
      case 'partial':
        dueMs = T - spec.overdueDays! * DAY; issuedMs = Math.min(dueMs - 30 * DAY, T - DAY);
        amountPaid = Math.max(1, Math.round(total * (int(2, 7) / 10))); break;
      case 'void': issuedMs = ago(int(20, 150)); dueMs = issuedMs + 30 * DAY; voidedMs = issuedMs + int(1, 10) * DAY; status = 'void'; break;
      case 'draft': status = 'draft'; dueMs = chance(0.5) ? T + int(10, 40) * DAY : null; break;
      case 'future': issuedMs = ago(int(1, 20)); dueMs = T + int(1, 30) * DAY; break;
      case 'paid':
        status = 'paid'; issuedMs = ago(int(12, 220)); dueMs = issuedMs + 30 * DAY;
        paidMs = Math.min(issuedMs + int(1, 35) * DAY, T - 2 * HOUR); amountPaid = total; break;
    }
    const created = issuedMs ?? ago(int(0, 10));
    const inv = store.c('invoices').insert({
      number: `INV-${1001 + i}`, contactId: ct.id, companyId: ct.companyId, status, lineItems: lines, subtotal, discountMinor, taxMinor, total,
      amountPaid, currency: inr ? 'INR' : 'USD', dueDate: dueMs === null ? null : ts(dueMs), issuedAt: issuedMs === null ? null : ts(issuedMs),
      paidAt: paidMs === null ? null : ts(paidMs), voidedAt: voidedMs === null ? null : ts(voidedMs), quoteId: spec.quoteId ?? null,
      createdAt: ts(created), updatedAt: ts(paidMs ?? voidedMs ?? created),
    });
    invoiceOut.push({ inv, spec });
    if (spec.quoteId) store.c('quotes').update(spec.quoteId, { invoiceId: inv.id, updatedAt: store.c('quotes').require(spec.quoteId).updatedAt });
  });
  const overdueUnpaid = invoiceOut.filter((x) => x.spec.kind === 'overdue').map((x) => x.inv);

  /* ---------------------------- orders and payments --------------------------- */
  const coupons = store.c('coupons');
  const couponSpecs: { code: string; type: 'percent' | 'fixed'; value: number; from: number | null; until: number | null; limit: number | null; active: boolean }[] = [
    { code: 'WELCOME10', type: 'percent', value: 10, from: null, until: null, limit: null, active: true },
    { code: 'HOLIDAY25', type: 'percent', value: 25, from: ago(20), until: T + 14 * DAY, limit: 200, active: true },
    { code: 'SAVE500', type: 'fixed', value: 500, from: null, until: null, limit: 100, active: true },
    { code: 'SPRING15', type: 'percent', value: 15, from: ago(300), until: ago(240), limit: null, active: true },
    { code: 'FLASH50', type: 'percent', value: 50, from: ago(90), until: ago(85), limit: 20, active: true },
    { code: 'NEWYEAR20', type: 'percent', value: 20, from: T + 14 * DAY, until: T + 30 * DAY, limit: null, active: true },
    { code: 'VIP1000', type: 'fixed', value: 1000, from: null, until: null, limit: 5, active: true },
    { code: 'LEGACY5', type: 'percent', value: 5, from: null, until: null, limit: null, active: false },
    { code: 'PARTNER30', type: 'percent', value: 30, from: null, until: T + 90 * DAY, limit: 50, active: true },
    { code: 'ONLYPRO', type: 'percent', value: 12, from: null, until: null, limit: null, active: true },
  ];
  couponSpecs.forEach((s, i) => {
    const created = ago(int(30, 320));
    coupons.insert({
      code: s.code, description: `${s.code} promotion`, discountType: s.type, discountValue: s.value, currency: s.type === 'fixed' ? 'USD' : null,
      validFrom: s.from === null ? null : ts(s.from), validUntil: s.until === null ? null : ts(s.until), redemptionLimit: s.limit,
      redemptions: s.limit === null ? int(0, 30) : i === 4 || i === 6 ? s.limit : int(0, Math.floor(s.limit / 2)),
      productIds: i === 9 ? sample(liveProducts, 3).map((p) => p.id) : [], active: s.active, createdAt: ts(created), updatedAt: ts(created),
    });
  });
  const usableCoupons = coupons.find((cp) => cp.active && cp.validUntil !== null && Date.parse(cp.validUntil) > T || cp.active && cp.validUntil === null);
  const orderStatuses: EntityTypes['orders']['status'][] = [
    ...Array<EntityTypes['orders']['status']>(8).fill('draft'), ...Array<EntityTypes['orders']['status']>(22).fill('submitted'),
    ...Array<EntityTypes['orders']['status']>(22).fill('fulfilled'), ...Array<EntityTypes['orders']['status']>(8).fill('cancelled'),
  ];
  const orders = store.c('orders');
  shuffle(orderStatuses).forEach((status, i) => {
    const ct = pick(freeContacts);
    const lines = mkLines(int(1, 3), false);
    const subtotal = subtotalOf(lines);
    const cp = chance(0.18) ? pick(usableCoupons) : null;
    const discountMinor = cp ? (cp.discountType === 'percent' ? Math.round((subtotal * cp.discountValue) / 100) : Math.min(subtotal, cp.discountValue)) : 0;
    const taxMinor = Math.round((subtotal - discountMinor) * 0.08);
    const created = ago(int(1, 150));
    const submitted = status === 'draft' ? null : created + HOUR;
    orders.insert({
      number: `ORD-${3000 + i}`, contactId: ct.id, status, lineItems: lines,
      shippingAddress: status === 'draft' && chance(0.5) ? null : { line1: f.location.streetAddress(), city: f.location.city(), state: f.location.state(), postalCode: f.location.zipCode(), country: 'US' },
      couponId: cp?.id ?? null, subtotal, discountMinor, taxMinor, total: subtotal - discountMinor + taxMinor, currency: 'USD',
      submittedAt: submitted === null ? null : ts(submitted), fulfilledAt: status === 'fulfilled' ? ts(created + 3 * DAY) : null,
      createdAt: ts(created), updatedAt: ts(created),
    });
  });

  const payments = store.c('payments');
  const methods = ['card', 'upi', 'bank_transfer', 'cash'] as const;
  let receiptN = 5000;
  for (const { inv, spec } of invoiceOut) {
    if (inv.amountPaid <= 0) continue;
    const paidAt = inv.paidAt ?? ts(Math.min(T - HOUR, Date.parse(inv.issuedAt!) + int(1, 10) * DAY));
    payments.insert({
      contactId: inv.contactId, amountMinor: inv.amountPaid, currency: inv.currency, method: pick(methods), status: 'succeeded', failureReason: null,
      paymentRequestId: null, orderId: null, allocations: [{ invoiceId: inv.id, amountMinor: inv.amountPaid }],
      receiptNumber: spec.kind === 'paid' && chance(0.3) ? null : `RCT-${receiptN++}`, paidAt, createdAt: paidAt, updatedAt: paidAt,
    });
  }
  const paidOrders = orders.find((o) => o.status === 'fulfilled' || o.status === 'submitted');
  const payBudget = 90 - payments.count();
  for (let i = 0; i < payBudget; i += 1) {
    const at = ago(int(1, 120), int(0, 20));
    const kind = i < 10 ? 'failed' : i < 18 ? 'pending' : 'order';
    const o = kind === 'order' ? paidOrders[i - 18] ?? pick(paidOrders) : null;
    const ct = o ? o.contactId : pick(freeContacts).id;
    payments.insert({
      contactId: ct, amountMinor: o ? o.total : int(20, 800) * 100, currency: 'USD', method: pick(methods),
      status: kind === 'failed' ? 'failed' : kind === 'pending' ? 'pending' : 'succeeded',
      failureReason: kind === 'failed' ? pick(['card_declined', 'insufficient_funds', 'expired_card', 'bank_timeout']) : null,
      paymentRequestId: null, orderId: o?.id ?? null, allocations: [], receiptNumber: kind === 'order' ? `RCT-${receiptN++}` : null,
      paidAt: kind === 'pending' ? null : ts(at), createdAt: ts(at), updatedAt: ts(at),
    });
  }
  const unpaidIssued = invoiceOut.filter((x) => x.inv.status === 'issued').map((x) => x.inv);
  sample(unpaidIssued, 25).forEach((inv, i) => {
    const st: EntityTypes['paymentRequests']['status'] = i < 12 ? 'pending' : i < 17 ? 'paid' : i < 21 ? 'cancelled' : 'expired';
    const at = Date.parse(inv.issuedAt!) + DAY;
    store.c('paymentRequests').insert({
      contactId: inv.contactId, invoiceId: inv.id, amountMinor: inv.total - inv.amountPaid, currency: inv.currency, status: st,
      dueAt: inv.dueDate, createdAt: ts(at), updatedAt: ts(at),
    });
  });
  const succeeded = payments.find((p) => p.status === 'succeeded');
  sample(succeeded, 12).forEach((p, i) => {
    const st: EntityTypes['refunds']['status'] = i < 4 ? 'requested' : i < 7 ? 'approved' : i < 9 ? 'rejected' : 'executed';
    const at = Date.parse(p.paidAt!) + int(1, 10) * DAY;
    const when = Math.min(at, T - HOUR);
    store.c('refunds').insert({
      paymentId: p.id, orderId: p.orderId, amountMinor: Math.max(1, Math.round(p.amountMinor * (int(3, 10) / 10))), currency: p.currency,
      reason: pick(['Duplicate charge', 'Product not as described', 'Customer request', 'Service not delivered']), status: st,
      executedAt: st === 'executed' ? ts(when) : null, createdAt: ts(when), updatedAt: ts(when),
    });
  });
  // Refund amounts must not exceed the payment.
  for (const r of store.c('refunds').all()) {
    const p = payments.require(r.paymentId);
    if (r.amountMinor > p.amountMinor) store.c('refunds').update(r.id, { amountMinor: p.amountMinor, updatedAt: r.updatedAt });
  }

  const recurring = prices.find((p) => p.interval === 'month' || p.interval === 'year');
  const subStatuses: EntityTypes['subscriptions']['status'][] = [
    ...Array<EntityTypes['subscriptions']['status']>(22).fill('active'), ...Array<EntityTypes['subscriptions']['status']>(5).fill('trialing'),
    ...Array<EntityTypes['subscriptions']['status']>(4).fill('paused'), ...Array<EntityTypes['subscriptions']['status']>(4).fill('past_due'),
    ...Array<EntityTypes['subscriptions']['status']>(5).fill('cancelled'),
  ];
  for (const status of shuffle(subStatuses)) {
    const start = ago(int(2, 300));
    const pr = pick(recurring);
    const periodMs = pr.interval === 'year' ? 365 * DAY : 30 * DAY;
    const periodStart = T - ((T - start) % periodMs);
    store.c('subscriptions').insert({
      contactId: pick(freeContacts).id, priceId: pr.id, quantity: int(1, 5), status,
      trialEnd: status === 'trialing' ? ts(T + int(2, 12) * DAY) : null, currentPeriodStart: ts(periodStart), currentPeriodEnd: ts(periodStart + periodMs),
      cancelledAt: status === 'cancelled' ? ts(T - int(1, 40) * DAY) : null, createdAt: ts(start), updatedAt: ts(start),
    });
  }

  const taxSpecs = [
    ['India GST 18%', 18, 'IN', null, true, true], ['India GST 5% Essentials', 5, 'IN', 'essentials', true, true], ['California Sales Tax', 7.25, 'US-CA', null, false, true],
    ['UK VAT', 20, 'GB', null, true, true], ['Texas Sales Tax', 6.25, 'US-TX', 'general', false, true], ['Legacy Service Tax', 14, 'IN', 'services', false, false],
  ] as const;
  for (const [name, ratePercent, region, productTaxCategory, inclusive, active] of taxSpecs) {
    const created = ago(int(100, 500));
    store.c('taxRules').insert({ name, ratePercent, region, productTaxCategory, inclusive, active, createdAt: ts(created), updatedAt: ts(created) });
  }
  for (const ct of sample(freeContacts, 4)) {
    const created = ago(int(10, 200));
    store.c('taxExemptions').insert({ contactId: ct.id, reason: pick(['Non-profit', 'Reseller', 'Government']), certificateNumber: `EX-${int(10000, 99999)}`, validUntil: chance(0.5) ? ts(T + 200 * DAY) : null, createdAt: ts(created), updatedAt: ts(created) });
  }

  /* ----------------------- conversations, sms and email ---------------------- */
  const convs = store.c('conversations');
  const smsC = store.c('smsMessages');
  const emailC = store.c('emailMessages');
  const outbox = store.c('outbox');
  const bizNumber = '+1-555-0100';
  const bizEmail = 'hello@acme-demo.test';
  const helpers = [...activeReps, ...agents].map((u) => u.id);

  const addSms = (conversationId: string | null, contactId: string, dir: 'inbound' | 'outbound', at: number, over: Partial<EntityTypes['smsMessages']> = {}): void => {
    const ct = c.contacts.require(contactId);
    const body = f.lorem.sentence({ min: 3, max: 18 });
    const outbound = dir === 'outbound';
    const status = over.status ?? (outbound ? (chance(0.08) ? 'failed' : chance(0.7) ? 'delivered' : 'sent') : 'received');
    const sentLike = status === 'sent' || status === 'delivered' || status === 'received';
    const m = smsC.insert({
      conversationId, contactId, direction: dir, status, body, from: outbound ? bizNumber : ct.phone ?? '+1-555-0199', to: outbound ? ct.phone ?? '+1-555-0199' : bizNumber,
      segments: Math.max(1, Math.ceil(body.length / 160)), sentAt: sentLike ? ts(at) : null, scheduledAt: status === 'scheduled' ? ts(at) : null,
      deliveredAt: status === 'delivered' ? ts(at + MIN) : null, failureReason: status === 'failed' ? 'carrier_rejected' : null,
      createdAt: ts(at), updatedAt: ts(at), ...over,
    });
    if (outbound && (m.status === 'sent' || m.status === 'delivered')) {
      outbox.insert({ channel: 'sms', payload: { messageId: m.id, to: m.to }, status: 'delivered', createdAt: ts(at), updatedAt: ts(at) });
    }
  };
  const addEmail = (conversationId: string | null, contactId: string, dir: 'inbound' | 'outbound', at: number, over: Partial<EntityTypes['emailMessages']> = {}): EntityTypes['emailMessages'] => {
    const ct = c.contacts.require(contactId);
    const outbound = dir === 'outbound';
    const status = over.status ?? (outbound ? (chance(0.04) ? 'bounced' : chance(0.75) ? 'delivered' : 'sent') : 'delivered');
    const sentLike = status === 'sent' || status === 'delivered' || status === 'bounced';
    const m = emailC.insert({
      conversationId, contactId, direction: dir, status, purpose: 'general', relatedEntity: null,
      subject: f.lorem.words({ min: 3, max: 7 }), body: f.lorem.sentences({ min: 1, max: 3 }),
      from: outbound ? bizEmail : ct.email ?? 'unknown@example.com', to: outbound ? ct.email ?? 'unknown@example.com' : bizEmail,
      sentAt: sentLike ? ts(at) : null, scheduledAt: status === 'scheduled' ? ts(at) : null, deliveredAt: status === 'delivered' ? ts(at + MIN) : null,
      failureReason: status === 'bounced' ? 'mailbox_full' : status === 'failed' ? 'smtp_error' : null, createdAt: ts(at), updatedAt: ts(at), ...over,
    });
    if (outbound && sentLike && status !== 'bounced') outbox.insert({ channel: 'email', payload: { messageId: m.id, to: m.to }, status: 'delivered', createdAt: ts(at), updatedAt: ts(at) });
    return m;
  };
  const mkConv = (contactId: string, channel: 'sms' | 'email' | 'chat', msgs: { dir: 'inbound' | 'outbound'; at: number }[], startAt: number): void => {
    const lastIn = [...msgs].reverse().find((m) => m.dir === 'inbound');
    const lastOut = [...msgs].reverse().find((m) => m.dir === 'outbound');
    const lastDir = msgs.length ? msgs[msgs.length - 1]!.dir : null;
    const comments = chance(0.12) ? [{ id: 'cm_1', authorId: pick(helpers), body: sentence(), at: ts((msgs[0]?.at ?? startAt) + HOUR) }] : [];
    const conv = convs.insert({
      contactId, channel, status: chance(0.28) ? 'closed' : 'open', unread: lastDir === 'inbound' && chance(0.7),
      ownerId: chance(0.8) ? pick(helpers) : null, lastInboundAt: lastIn ? ts(lastIn.at) : null, lastOutboundAt: lastOut ? ts(lastOut.at) : null,
      comments, createdAt: ts(msgs[0]?.at ?? startAt), updatedAt: ts(msgs[msgs.length - 1]?.at ?? startAt),
    });
    for (const m of msgs) {
      if (channel === 'sms') addSms(conv.id, contactId, m.dir, m.at);
      else if (channel === 'email') addEmail(conv.id, contactId, m.dir, m.at);
    }
  };

  // Last week's leads: replied (inbound after creation) vs quiet (outbound only or nothing).
  for (const { lead, group } of leadsOut) {
    const created = Date.parse(lead.createdAt);
    const channel: 'sms' | 'email' = chance(0.5) ? 'sms' : 'email';
    if (group === 'replied') {
      mkConv(lead.contactId, channel, [{ dir: 'outbound', at: created + 10 * MIN }, { dir: 'inbound', at: created + int(40, 2500) * MIN }], created);
    } else if (group === 'quiet' && chance(0.5)) {
      mkConv(lead.contactId, channel, [{ dir: 'outbound', at: created + int(10, 300) * MIN }], created);
    }
  }
  const convContacts = shuffle(freeContactIds);
  for (let i = 0; convs.count() < 220; i += 1) {
    const contactId = convContacts[i % convContacts.length]!;
    const channel: 'sms' | 'email' | 'chat' = i % 11 < 2 ? 'chat' : i % 2 ? 'sms' : 'email';
    let at = ago(int(1, 110), int(0, 12));
    const msgs: { dir: 'inbound' | 'outbound'; at: number }[] = [];
    if (channel !== 'chat') {
      let dir: 'inbound' | 'outbound' = chance(0.5) ? 'inbound' : 'outbound';
      for (let k = int(1, 4); k > 0 && at < T - 30 * MIN; k -= 1) {
        msgs.push({ dir, at });
        dir = dir === 'inbound' ? 'outbound' : 'inbound';
        at += int(5, 1500) * MIN;
      }
    }
    if (channel === 'chat') {
      const hasIn = chance(0.8);
      convs.insert({
        contactId, channel, status: chance(0.3) ? 'closed' : 'open', unread: hasIn && chance(0.5), ownerId: chance(0.7) ? pick(helpers) : null,
        lastInboundAt: hasIn ? ts(at) : null, lastOutboundAt: chance(0.6) ? ts(at + 5 * MIN) : null, comments: [], createdAt: ts(at), updatedAt: ts(at),
      });
    } else {
      mkConv(contactId, channel, msgs, at);
    }
  }

  // Invoice reminders: 5 this week and 6 earlier, plus drafts (do not count as sent).
  const over15 = overdueUnpaid.filter((inv) => Date.parse(inv.dueDate!) < T - 15 * DAY);
  const remindShuffled = shuffle(over15);
  const sendReminder = (inv: Invoice, at: number, status: EntityTypes['emailMessages']['status']): void => {
    addEmail(null, inv.contactId, 'outbound', at, {
      status, purpose: 'invoice_reminder', relatedEntity: { entity: 'invoices', id: inv.id },
      subject: `Reminder: invoice ${inv.number} is overdue`, body: `Invoice ${inv.number} was due on ${inv.dueDate!.slice(0, 10)}. Please arrange payment.`,
      sentAt: status === 'draft' ? null : ts(at),
    });
  };
  remindShuffled.slice(0, 5).forEach((inv) => sendReminder(inv, thisMon + int(8, Math.max(9, Math.floor((T - thisMon - HOUR) / HOUR))) * HOUR, chance(0.5) ? 'delivered' : 'sent'));
  remindShuffled.slice(3, 9).forEach((inv) => sendReminder(inv, thisMon - int(1, 6) * DAY - int(0, 10) * HOUR, 'delivered'));
  overdueUnpaid.filter((inv) => Date.parse(inv.dueDate!) >= T - 15 * DAY).slice(0, 2).forEach((inv) => sendReminder(inv, ago(0, 1), 'draft'));

  // Fill standalone (non-conversation) messages up to the target volumes.
  const anyContacts = contacts.map((x) => x.id);
  while (smsC.count() < 300) {
    const at = ago(int(0, 100), int(0, 20));
    const r = int(1, 20);
    const over: Partial<EntityTypes['smsMessages']> =
      r <= 2 ? { status: 'scheduled', scheduledAt: ts(T + int(1, 72) * HOUR), sentAt: null, createdAt: ts(ago(0, int(1, 30))) }
        : r === 3 || r === 4 ? { status: 'draft', sentAt: null, scheduledAt: null }
          : r === 5 ? { status: 'cancelled', sentAt: null, scheduledAt: null } : {};
    addSms(null, pick(anyContacts), 'outbound', at, over);
  }
  const purposes = ['marketing', 'follow_up', 'general'] as const;
  while (emailC.count() < 400) {
    const at = ago(int(0, 100), int(0, 20));
    const r = int(1, 20);
    const over: Partial<EntityTypes['emailMessages']> = { purpose: pick(purposes) };
    if (r <= 2) Object.assign(over, { status: 'scheduled', scheduledAt: ts(T + int(1, 72) * HOUR), sentAt: null });
    else if (r <= 4) Object.assign(over, { status: 'draft', sentAt: null });
    else if (r === 5) Object.assign(over, { status: 'cancelled', sentAt: null });
    addEmail(null, pick(anyContacts), 'outbound', at, over);
  }

  /* ------------------------ calendars and appointments ----------------------- */
  const hostPool = [...activeReps, salesMgr];
  const calNames = ['Discovery Call', 'Product Demo', 'Support Session', 'Onboarding Call', 'Consultation'];
  const weekdayHours = { start: '09:00', end: '17:00' };
  calNames.forEach((name, i) => {
    const created = ago(int(100, 400));
    const cal = store.c('calendars').insert({
      name, description: `${name} bookings`, timeZone: i === 4 ? 'America/New_York' : 'Asia/Kolkata', hostId: hostPool[i % hostPool.length]!.id,
      durationMinutes: pick([15, 30, 45, 60]), bufferMinutes: pick([0, 5, 10, 15]), visibility: i === 2 ? 'private' : 'public', archived: false,
      createdAt: ts(created), updatedAt: ts(created),
    });
    store.c('availability').insert({
      calendarId: cal.id,
      weeklyHours: { mon: [weekdayHours], tue: [weekdayHours], wed: [weekdayHours], thu: [weekdayHours], fri: [{ start: '09:00', end: '13:00' }], sat: [], sun: [] },
      dateOverrides: [{ date: ts(T + 12 * DAY).slice(0, 10), windows: [] }],
      blocks: [{ id: 'blk_1', startAt: ts(T + 2 * DAY + 4 * HOUR), endAt: ts(T + 2 * DAY + 5 * HOUR), reason: 'Team meeting' }],
      minNoticeMinutes: pick([60, 120, 240]), maxHorizonDays: pick([30, 60, 90]), createdAt: ts(created), updatedAt: ts(created),
    });
    store.c('bookingPages').insert({
      name: `${name} Page`, slug: slug(name), calendarId: i === 4 ? null : cal.id, title: `Book a ${name}`, description: sentence(),
      intakeFields: [{ id: 'f1', label: 'Your name', required: true }, { id: 'f2', label: 'What would you like to discuss?', required: false }],
      confirmationMessage: 'Thanks, your booking is confirmed.', redirectUrl: i === 1 ? 'https://acme-demo.test/thanks' : null, published: i < 3, createdAt: ts(created), updatedAt: ts(created),
    });
  });
  const calendars = store.c('calendars').all();
  const mkAppt = (contactId: string, startMs: number, status: EntityTypes['appointments']['status'], createdMs: number): void => {
    const cal = pick(calendars);
    store.c('appointments').insert({
      calendarId: cal.id, contactId, hostId: cal.hostId, title: cal.name, startAt: ts(startMs), endAt: ts(startMs + cal.durationMinutes * MIN), status,
      attendees: [{ contactId, noShow: status === 'no_show' }], cancelledReason: status === 'cancelled' ? pick(['Customer request', 'Host unavailable', 'Rescheduled']) : null,
      createdAt: ts(createdMs), updatedAt: ts(createdMs),
    });
  };
  const slotAt = (daysFromNow: number): number => {
    const dayStart = Math.floor((T + IST_OFFSET) / DAY) * DAY - IST_OFFSET + daysFromNow * DAY;
    return dayStart + int(9, 16) * HOUR + pick([0, 30]) * MIN;
  };
  for (const { lead, group } of leadsOut) {
    if (group !== 'booked') continue;
    mkAppt(lead.contactId, slotAt(int(1, 10)), 'booked', Date.parse(lead.createdAt) + int(30, 2000) * MIN);
  }
  const apptPool = shuffle(freeContactIds);
  for (let i = 0; store.c('appointments').count() < 140; i += 1) {
    const cid = apptPool[i % apptPool.length]!;
    if (i < 55) mkAppt(cid, slotAt(-int(1, 90)), i < 45 ? 'completed' : 'no_show', ago(int(5, 100)));
    else if (i < 70) mkAppt(cid, slotAt(-int(1, 60)), 'cancelled', ago(int(5, 80)));
    else mkAppt(cid, slotAt(int(1, 30)), 'booked', ago(int(0, 20)));
  }

  /* ----------------------------- events & forms etc. -------------------------- */
  const eventNames = ['Product Launch Webinar', 'Customer Summit 2026', 'Onboarding Workshop', 'Year-End Mixer', 'Sales Playbook Training', 'Q1 Planning Session'];
  const eventRows = eventNames.map((name, i) => {
    const start = i === 2 || i === 4 ? ago(int(10, 60)) : T + int(3, 60) * DAY;
    return store.c('events').insert({
      name, description: sentence(), location: i % 2 ? 'Online' : f.location.city(), startAt: ts(start), endAt: ts(start + 2 * HOUR),
      capacity: i === 0 ? 10 : int(30, 100), status: i === 2 || i === 4 ? 'completed' : i === 5 ? 'draft' : 'published', hostId: pick(hostPool).id,
      createdAt: ts(ago(int(70, 120))), updatedAt: ts(ago(int(70, 120))),
    });
  });
  const regPool = shuffle(contacts.map((x) => x.id));
  eventRows.forEach((ev, i) => {
    const n = i === 0 ? 13 : i === 5 ? 0 : 13;
    for (let k = 0; k < n; k += 1) {
      const completed = ev.status === 'completed';
      const status: EntityTypes['eventRegistrations']['status'] =
        i === 0 ? (k < 10 ? 'registered' : 'waitlisted') : completed ? (k < 8 ? 'checked_in' : k < 11 ? 'cancelled' : 'registered') : k < 11 ? 'registered' : 'cancelled';
      const created = ago(int(1, 60));
      store.c('eventRegistrations').insert({
        eventId: ev.id, contactId: regPool[(i * 20 + k) % regPool.length]!, status, checkedInAt: status === 'checked_in' ? ev.startAt : null,
        createdAt: ts(created), updatedAt: ts(created),
      });
    }
  });
  for (let k = 0; store.c('eventRegistrations').count() < 80; k += 1) {
    const ev = eventRows[1 + (k % 3)]!;
    const created = ago(int(1, 40));
    store.c('eventRegistrations').insert({ eventId: ev.id, contactId: regPool[100 + k]!, status: 'registered', checkedInAt: null, createdAt: ts(created), updatedAt: ts(created) });
  }

  const formSpecs: [string, string[]][] = [
    ['Contact Us', ['Name', 'Email', 'Message']], ['Free Trial Signup', ['Name', 'Email', 'Company', 'Team size']], ['Newsletter', ['Email']],
    ['Demo Request', ['Name', 'Email', 'Phone', 'Preferred time']], ['Feedback', ['Name', 'Rating', 'Comments']], ['Event RSVP', ['Name', 'Email', 'Dietary needs']],
  ];
  formSpecs.forEach(([name, labels], i) => {
    const created = ago(int(40, 300));
    store.c('forms').insert({
      name, status: i === 5 ? 'draft' : 'published', createdAt: ts(created), updatedAt: ts(created),
      fields: labels.map((label, j) => ({
        id: `fld_${j + 1}`, label, type: label === 'Email' ? 'email' : label === 'Phone' ? 'phone' : label === 'Message' || label === 'Comments' ? 'textarea' : 'text',
        required: j < 2, order: j, options: [], validation: { minLength: null, maxLength: label === 'Message' ? 1000 : null, pattern: null },
      })),
    });
  });
  const forms = store.c('forms').all();
  for (let i = 0; i < 90; i += 1) {
    const form = forms[i % 5]!;
    const ct = pick(contacts);
    const at = ago(int(0, 90), int(0, 20));
    const data: Record<string, string> = {};
    for (const fld of form.fields) data[fld.label] = fld.type === 'email' ? ct.email ?? 'n/a@example.com' : fld.label === 'Name' ? `${ct.firstName} ${ct.lastName}` : f.lorem.words(3);
    store.c('formSubmissions').insert({ formId: form.id, contactId: chance(0.8) ? ct.id : null, data, submittedAt: ts(at), createdAt: ts(at), updatedAt: ts(at) });
  }

  const surveyNames = ['Customer Satisfaction', 'Product Feedback', 'Onboarding Experience', 'NPS Pulse'];
  surveyNames.forEach((name, i) => {
    const created = ago(int(30, 200));
    store.c('surveys').insert({
      name, status: i === 3 ? 'draft' : i === 2 ? 'closed' : 'published', createdAt: ts(created), updatedAt: ts(created),
      questions: [
        { id: 'q1', order: 0, text: 'How satisfied are you overall?', type: 'rating', options: ['1', '2', '3', '4', '5'], branching: [{ ifAnswer: '1', goToQuestionId: 'q3' }, { ifAnswer: '2', goToQuestionId: 'q3' }] },
        { id: 'q2', order: 1, text: 'What did you like most?', type: 'text', options: [], branching: [] },
        { id: 'q3', order: 2, text: 'What could we improve?', type: 'text', options: [], branching: [] },
        { id: 'q4', order: 3, text: 'Would you recommend us?', type: 'single_choice', options: ['Yes', 'No', 'Maybe'], branching: [] },
      ],
    });
  });
  const surveys = store.c('surveys').all();
  for (let i = 0; i < 60; i += 1) {
    const sv = surveys[i % 3]!;
    const at = ago(int(0, 80));
    store.c('surveyResponses').insert({
      surveyId: sv.id, contactId: chance(0.8) ? pick(contacts).id : null, submittedAt: ts(at), createdAt: ts(at), updatedAt: ts(at),
      answers: [{ questionId: 'q1', answer: String(int(1, 5)) }, { questionId: 'q4', answer: pick(['Yes', 'No', 'Maybe']) }, { questionId: 'q2', answer: sentence() }],
    });
  }

  /* --------------------------- workflows & triggers --------------------------- */
  const wfNames = ['New Lead Welcome', 'Overdue Invoice Chase', 'Post-Appointment Follow-up', 'Failed Payment Recovery', 'Tag on Form Submit', 'Won Deal Onboarding', 'Birthday Greeting', 'Review Request After Purchase'];
  const eventTypes = ['lead.created', 'invoice.overdue', 'appointment.completed', 'payment.failed', 'form.submitted', 'opportunity.won', 'contact.birthday', 'order.fulfilled'];
  const stepTypes = ['send_email', 'wait', 'send_sms', 'create_task', 'add_tag', 'assign_owner'] as const;
  wfNames.forEach((name, i) => {
    const created = ago(int(30, 250));
    store.c('workflows').insert({
      name, status: i < 5 ? 'published' : i === 5 ? 'paused' : 'draft', triggerId: null, createdAt: ts(created), updatedAt: ts(created),
      steps: Array.from({ length: int(2, 5) }, (_, k) => ({ id: `ws_${k + 1}`, order: k, type: stepTypes[(i + k) % stepTypes.length]!, config: { note: sentence() } })),
    });
  });
  const workflows = store.c('workflows').all();
  eventTypes.forEach((eventType, i) => {
    const created = ago(int(30, 250));
    const trg = store.c('eventTriggers').insert({
      name: `${wfNames[i]} trigger`, eventType, conditions: i === 4 ? [{ field: 'formId', op: 'eq', value: forms[0]!.id }] : [], workflowId: i === 7 ? null : workflows[i]!.id,
      enabled: i < 5, createdAt: ts(created), updatedAt: ts(created),
    });
    if (i !== 7) store.c('workflows').update(workflows[i]!.id, { triggerId: trg.id, updatedAt: workflows[i]!.updatedAt });
  });
  for (let i = 0; i < 40; i += 1) {
    const wf = workflows[i % 6]!;
    const at = ago(int(0, 60), int(0, 20));
    const status: EntityTypes['workflowRuns']['status'] = i % 9 === 0 ? 'failed' : i % 7 === 0 ? 'running' : 'completed';
    store.c('workflowRuns').insert({
      workflowId: wf.id, contactId: pick(contacts).id, status, startedAt: ts(at), completedAt: status === 'running' ? null : ts(at + 10 * MIN),
      stepsCompleted: status === 'completed' ? wf.steps.length : int(0, wf.steps.length), error: status === 'failed' ? 'step_timeout' : null, createdAt: ts(at), updatedAt: ts(at),
    });
  }
  const triggers = store.c('eventTriggers').all();
  const runs = store.c('workflowRuns').all();
  for (let i = 0; i < 30; i += 1) {
    const trg = triggers[i % 6]!;
    const at = ago(int(0, 60), int(0, 20));
    const matched = chance(0.8);
    store.c('triggerFirings').insert({
      triggerId: trg.id, firedAt: ts(at), payload: { eventType: trg.eventType, sample: i % 10 === 0 }, matched, runId: matched && trg.workflowId ? pick(runs).id : null,
      test: i % 10 === 0, createdAt: ts(at), updatedAt: ts(at),
    });
  }

  /* ------------------------- websites, funnels, content ----------------------- */
  const media = store.c('mediaAssets');
  const mediaFolders = ['logos', 'blog', 'landing', 'courses', 'documents'];
  for (let i = 0; i < 40; i += 1) {
    const kind = i % 5 === 4 ? 'application/pdf' : i % 7 === 0 ? 'video/mp4' : 'image/png';
    const ext = kind === 'application/pdf' ? 'pdf' : kind === 'video/mp4' ? 'mp4' : 'png';
    const created = ago(int(5, 300));
    const name = `${f.word.noun()}-${pad(i + 1, 3)}.${ext}`;
    media.insert({
      name, folder: pick(mediaFolders), mimeType: kind, sizeBytes: int(20, 9000) * 1024, altText: kind === 'image/png' && i % 3 ? f.lorem.words(3) : '',
      url: `https://cdn.acme-demo.test/${name}`, version: 1, accessLinkExpiresAt: null, uploadedAt: ts(created), createdAt: ts(created), updatedAt: ts(created),
    });
  }
  const mediaIds = media.all().map((m) => m.id);
  const seo = (t: string): EntityTypes['websites']['seo'] => ({ title: t, description: sentence(), keywords: f.lorem.words(3).split(' ') });

  const lpNames = ['Free Trial', 'Webinar Signup', 'Demo Booking', 'Black Friday Offer', 'Ebook Download', 'Pricing', 'Partner Program', 'Customer Stories', 'Holiday Sale', 'Newsletter Signup'];
  lpNames.forEach((name, i) => {
    const created = ago(int(10, 200));
    store.c('landingPages').insert({
      name, slug: slug(name), status: i < 6 ? 'published' : i < 8 ? 'draft' : 'unpublished',
      sections: ['hero', 'benefits', 'testimonials', 'cta'].map((type, k) => ({ id: `sec_${k + 1}`, order: k, type, content: sentence(), mediaId: type === 'hero' ? mediaIds[i] ?? null : null })),
      formId: i % 2 === 0 ? forms[i % 5]!.id : null, seo: seo(name), createdAt: ts(created), updatedAt: ts(created),
    });
  });
  const lps = store.c('landingPages').all();
  ['Main Site', 'Docs Portal', 'Events Microsite'].forEach((name, i) => {
    const created = ago(int(100, 400));
    const pages = ['Home', 'About', 'Pricing', 'Contact'].slice(0, 3 + (i % 2)).map((title, k) => ({ id: `pg_${i + 1}_${k + 1}`, title, slug: slug(title) }));
    store.c('websites').insert({
      name, domain: `${slug(name)}.acme-demo.test`, status: i === 2 ? 'unpublished' : 'published', pages, homePageId: pages[0]!.id,
      navigation: pages.map((p) => ({ label: p.title, pageId: p.id })), seo: seo(name), createdAt: ts(created), updatedAt: ts(created),
    });
  });
  ['Free Trial Funnel', 'Webinar Funnel', 'Demo Funnel', 'Holiday Funnel'].forEach((name, i) => {
    const created = ago(int(20, 200));
    store.c('funnels').insert({
      name, status: i < 3 ? 'published' : 'draft', createdAt: ts(created), updatedAt: ts(created),
      steps: ['Landing', 'Opt-in', 'Thank you'].map((sn, k) => ({ id: `fs_${i + 1}_${k + 1}`, name: sn, order: k, landingPageId: lps[(i * 2 + k) % lps.length]!.id, visits: int(200, 3000) >> k, conversions: int(10, 300) >> k })),
      goal: i === 3 ? null : { type: pick(['form_submit', 'purchase', 'booking'] as const), stepId: `fs_${i + 1}_3` },
    });
  });
  const postStatuses: EntityTypes['blogPosts']['status'][] = [
    ...Array<EntityTypes['blogPosts']['status']>(5).fill('draft'), ...Array<EntityTypes['blogPosts']['status']>(3).fill('scheduled'),
    ...Array<EntityTypes['blogPosts']['status']>(10).fill('published'), ...Array<EntityTypes['blogPosts']['status']>(2).fill('unpublished'),
  ];
  postStatuses.forEach((status, i) => {
    const created = ago(int(5, 250));
    const title = f.lorem.words({ min: 3, max: 6 });
    store.c('blogPosts').insert({
      title, slug: `${slug(title)}-${i + 1}`, body: f.lorem.paragraphs(2), authorId: pick([...marketers, salesMgr]).id,
      categories: sample(['Product', 'Sales', 'Tips', 'News', 'Case Study'], int(1, 2)), coverMediaId: i % 2 ? mediaIds[10 + i] ?? null : null, seo: seo(title), status,
      scheduledAt: status === 'scheduled' ? ts(T + int(1, 20) * DAY) : null, publishedAt: status === 'published' || status === 'unpublished' ? ts(created + DAY) : null,
      createdAt: ts(created), updatedAt: ts(created),
    });
  });

  /* ------------------------------ learning & community ------------------------ */
  const courseNames = ['CRM Fundamentals', 'Advanced Sales Automation', 'Email Marketing Mastery', 'Funnel Building Bootcamp', 'Customer Success Playbook'];
  courseNames.forEach((title, i) => {
    const created = ago(int(60, 400));
    store.c('courses').insert({
      title, description: sentence(), instructorId: instructor.id,
      sections: ['Basics', 'Practice', 'Mastery'].map((st, k) => ({ id: `sec_c${i + 1}_${k + 1}`, title: st, order: k })),
      prerequisiteIds: i === 2 ? ['crs_0001'] : [], status: i === 4 ? 'draft' : 'published', archived: i === 3, createdAt: ts(created), updatedAt: ts(created),
    });
  });
  const courses = store.c('courses').all();
  for (let i = 0; i < 40; i += 1) {
    const course = courses[i % 5]!;
    const created = ago(int(20, 300));
    store.c('lessons').insert({
      courseId: course.id, sectionId: course.sections[Math.floor((i % 8) / 3)]!.id, title: f.lorem.words({ min: 3, max: 5 }), content: f.lorem.paragraph(), order: Math.floor(i / 5),
      mediaIds: i % 3 === 0 ? [mediaIds[(20 + i) % 40]!] : [], status: i % 10 === 9 ? 'draft' : i % 13 === 12 ? 'unpublished' : 'published',
      releaseAt: i % 8 === 7 ? ts(T + int(1, 20) * DAY) : null,
      completionCriteria: i % 4 === 0 ? { type: 'quiz', minSeconds: null, passScore: 70 } : { type: 'view', minSeconds: i % 4 === 1 ? 120 : null, passScore: null },
      createdAt: ts(created), updatedAt: ts(created),
    });
  }
  const lessonsByCourse = new Map<string, string[]>();
  for (const l of store.c('lessons').all()) lessonsByCourse.set(l.courseId, [...(lessonsByCourse.get(l.courseId) ?? []), l.id]);
  const enrolled = new Set<string>();
  for (let i = 0; store.c('enrollments').count() < 80; i += 1) {
    const course = courses[i % 5]!;
    const contactId = pick(contacts).id;
    if (enrolled.has(`${course.id}:${contactId}`)) continue;
    enrolled.add(`${course.id}:${contactId}`);
    const lessonIds = lessonsByCourse.get(course.id) ?? [];
    const at = ago(int(3, 200));
    const status: EntityTypes['enrollments']['status'] = i % 17 === 0 ? 'revoked' : i % 11 === 0 ? 'suspended' : i % 5 === 0 ? 'completed' : 'active';
    store.c('enrollments').insert({
      courseId: course.id, contactId, status, enrolledAt: ts(at), expiresAt: i % 4 === 0 ? ts(T + int(-20, 200) * DAY) : null,
      completedLessonIds: status === 'completed' ? lessonIds : sample(lessonIds, int(0, lessonIds.length - 1)), certificateIssuedAt: status === 'completed' && i % 10 === 0 ? ts(at + 30 * DAY) : null,
      createdAt: ts(at), updatedAt: ts(at),
    });
  }
  ['Acme Insiders', 'Customer Success Circle'].forEach((name, i) => {
    const created = ago(int(100, 300));
    store.c('communities').insert({
      name, description: sentence(), guidelines: 'Be kind. No spam. Stay on topic.', memberContactIds: sample(contacts, 40).map((x) => x.id), createdAt: ts(created), updatedAt: ts(created),
    });
    void i;
  });
  const communities = store.c('communities').all();
  for (const com of communities) {
    for (const ch of ['general', 'announcements', 'help']) store.c('communityChannels').insert({ communityId: com.id, name: ch, description: `${ch} discussions`, createdAt: com.createdAt, updatedAt: com.createdAt });
  }
  const channels = store.c('communityChannels').all();
  for (let i = 0; i < 40; i += 1) {
    const ch = channels[i % channels.length]!;
    const com = c.companies && store.c('communities').require(ch.communityId);
    const roots = store.c('communityPosts').find((p) => p.communityId === com.id && p.parentPostId === null);
    const isReply = i >= 25 && roots.length > 0;
    const at = ago(int(0, 100), int(0, 20));
    store.c('communityPosts').insert({
      communityId: com.id, channelId: ch.id, authorContactId: pick(com.memberContactIds), parentPostId: isReply ? pick(roots).id : null,
      title: isReply ? '' : f.lorem.words({ min: 3, max: 6 }), body: f.lorem.sentences({ min: 1, max: 3 }), pinned: i % 14 === 0 && !isReply,
      reported: i % 11 === 5, status: i === 30 || i === 31 ? 'removed' : 'visible', createdAt: ts(at), updatedAt: ts(at),
    });
  }
  const planSpecs = [
    { name: 'Basic', entitlements: [{ type: 'course' as const, refId: courses[0]!.id }] },
    { name: 'Pro', entitlements: [{ type: 'course' as const, refId: courses[0]!.id }, { type: 'course' as const, refId: courses[1]!.id }, { type: 'community' as const, refId: communities[0]!.id }] },
    { name: 'VIP', entitlements: [{ type: 'course' as const, refId: courses[2]!.id }, { type: 'community' as const, refId: communities[1]!.id }] },
  ];
  planSpecs.forEach((p, i) => {
    const created = ago(int(100, 300));
    store.c('membershipPlans').insert({ name: p.name, description: sentence(), entitlements: p.entitlements, priceId: recurring[i % recurring.length]!.id, createdAt: ts(created), updatedAt: ts(created) });
  });
  const plans2 = store.c('membershipPlans').all();
  for (let i = 0; i < 50; i += 1) {
    const at = ago(int(2, 200));
    const status: EntityTypes['memberships']['status'] = i % 9 === 0 ? 'expired' : i % 13 === 0 ? 'revoked' : 'active';
    store.c('memberships').insert({
      planId: plans2[i % 3]!.id, contactId: contacts[(i * 5) % contacts.length]!.id, status, startsAt: ts(at),
      expiresAt: status === 'expired' ? ts(T - int(1, 30) * DAY) : i % 3 === 0 ? ts(T + int(5, 300) * DAY) : null, createdAt: ts(at), updatedAt: ts(at),
    });
  }

  /* ------------------------ reviews, listings, tickets, reports ---------------- */
  for (let i = 0; i < 30; i += 1) {
    const at = ago(int(1, 90));
    const status: EntityTypes['reviewRequests']['status'] = i % 4 === 0 ? 'draft' : i % 4 === 1 ? 'sent' : i % 4 === 2 ? 'completed' : 'cancelled';
    store.c('reviewRequests').insert({ contactId: pick(contacts).id, channel: chance(0.5) ? 'sms' : 'email', status, sentAt: status === 'sent' || status === 'completed' ? ts(at) : null, createdAt: ts(at), updatedAt: ts(at) });
  }
  const completedReqs = store.c('reviewRequests').find((r) => r.status === 'completed');
  for (let i = 0; i < 40; i += 1) {
    const req = completedReqs[i] ?? null;
    const at = ago(int(0, 80));
    const rs = i % 3 === 0 ? 'none' : i % 3 === 1 ? 'draft' : 'published';
    store.c('reviews').insert({
      contactId: req ? req.contactId : chance(0.8) ? pick(contacts).id : null, requestId: req?.id ?? null, rating: pick([5, 5, 5, 4, 4, 4, 3, 2, 1]),
      comment: f.lorem.sentences({ min: 1, max: 2 }), source: pick(['google', 'facebook', 'yelp', 'direct'] as const),
      responseText: rs === 'none' ? null : f.lorem.sentence(), responseStatus: rs, respondedAt: rs === 'published' ? ts(at + DAY) : null, createdAt: ts(at), updatedAt: ts(at),
    });
  }
  ['Acme HQ', 'Acme Downtown', 'Acme West', 'Acme Online'].forEach((name, i) => {
    const created = ago(int(60, 400));
    store.c('businessListings').insert({
      name, address: { line1: f.location.streetAddress(), city: f.location.city(), state: f.location.state(), postalCode: f.location.zipCode(), country: 'US' }, phone: phone(),
      hours: { mon: '09:00-17:00', tue: '09:00-17:00', wed: '09:00-17:00', thu: '09:00-17:00', fri: '09:00-15:00', sat: 'closed', sun: 'closed' },
      categories: sample(['Software', 'Consulting', 'Marketing', 'Training'], 2), directory: pick(['Google Business', 'Yelp', 'Bing Places']),
      status: i === 3 ? 'draft' : 'published', syncStatus: i === 2 ? 'error' : i === 3 ? 'pending' : 'synced', lastSyncedAt: i === 3 ? null : ts(ago(int(0, 10))), createdAt: ts(created), updatedAt: ts(created),
    });
  });
  const slaHours = { urgent: 4, high: 8, medium: 24, low: 72 } as const;
  for (let i = 0; i < 60; i += 1) {
    const at = ago(int(0, 60), int(0, 20));
    const priority = pick(['low', 'medium', 'high', 'urgent'] as const);
    const status: EntityTypes['tickets']['status'] = i % 4 === 0 ? 'resolved' : i % 9 === 0 ? 'closed' : i % 5 === 0 ? 'pending' : 'open';
    const agent = pick(agents);
    const responded = i % 6 !== 0;
    store.c('tickets').insert({
      subject: f.lorem.words({ min: 3, max: 7 }), description: f.lorem.sentences({ min: 1, max: 3 }), contactId: i % 15 === 14 ? null : pick(contacts).id,
      ownerId: i % 10 === 9 ? null : agent.id, priority, status,
      notes: i % 4 === 1 ? [{ id: 'tn_1', authorId: agent.id, body: sentence(), at: ts(at + HOUR) }] : [],
      replies: responded ? [{ id: 'tr_1', authorId: agent.id, body: sentence(), at: ts(at + 2 * HOUR) }] : [],
      slaDueAt: ts(at + slaHours[priority] * HOUR), firstResponseAt: responded ? ts(at + 2 * HOUR) : null, createdAt: ts(at), updatedAt: ts(at),
    });
  }
  const reportSpecs: { name: string; entity: string; metric: 'count' | 'sum'; metricField: string | null; groupBy: string | null; dateField: string; scheduled?: boolean }[] = [
    { name: 'Leads by Source', entity: 'leads', metric: 'count', metricField: null, groupBy: 'source', dateField: 'createdAt' },
    { name: 'Revenue by Month', entity: 'payments', metric: 'sum', metricField: 'amountMinor', groupBy: null, dateField: 'paidAt', scheduled: true },
    { name: 'Open Pipeline Value', entity: 'opportunities', metric: 'sum', metricField: 'valueMinor', groupBy: 'stageId', dateField: 'createdAt' },
    { name: 'Overdue Invoices', entity: 'invoices', metric: 'sum', metricField: 'total', groupBy: null, dateField: 'dueDate', scheduled: true },
    { name: 'Tickets by Priority', entity: 'tickets', metric: 'count', metricField: null, groupBy: 'priority', dateField: 'createdAt' },
    { name: 'Appointments by Status', entity: 'appointments', metric: 'count', metricField: null, groupBy: 'status', dateField: 'startAt' },
    { name: 'New Contacts', entity: 'contacts', metric: 'count', metricField: null, groupBy: null, dateField: 'createdAt' },
    { name: 'Task Workload', entity: 'tasks', metric: 'count', metricField: null, groupBy: 'ownerId', dateField: 'createdAt' },
  ];
  for (const r of reportSpecs) {
    const created = ago(int(10, 200));
    store.c('savedReports').insert({
      name: r.name, entity: r.entity, metric: r.metric, metricField: r.metricField, filters: [], dateField: r.dateField,
      dateRange: { from: ts(lastMon).slice(0, 10), to: ts(T).slice(0, 10) }, groupBy: r.groupBy,
      schedule: r.scheduled ? { frequency: 'weekly', recipients: [allUsers[0]!.email] } : null, lastRunAt: chance(0.6) ? ts(ago(int(0, 14))) : null,
      createdAt: ts(created), updatedAt: ts(created),
    });
  }

  // Coupon redemptions should cover orders that used them.
  for (const cp of coupons.all()) {
    const used = orders.count((o) => o.couponId === cp.id && o.status !== 'draft' && o.status !== 'cancelled');
    if (cp.redemptions < used) coupons.update(cp.id, { redemptions: used, updatedAt: cp.updatedAt });
  }

  store.audit.length = 0;
  return store;
}
