/**
 * The fields a person recognises a record of each entity by, in the order shown when the agent asks "which one?"
 * and in what it asks for when nothing matched. A new entity does not compile until it is listed here.
 */
import type { EntityKey, Store } from '@askai/store';

export const DISPLAY: Record<EntityKey, string[]> = {
  contacts: ['firstName', 'lastName', 'email', 'companyId'],
  companies: ['name', 'industry'],
  leads: ['contactId', 'source', 'status'],
  opportunities: ['name', 'valueMinor', 'status'],
  pipelines: ['name'],
  tasks: ['title', 'dueAt', 'status'],
  notes: ['body', 'createdAt'],
  tags: ['name', 'color'],
  tagAssignments: ['tagId', 'entity', 'createdAt'],
  smartLists: ['name', 'entity'],
  customFields: ['label', 'entity', 'type'],
  customFieldValues: ['fieldId', 'value', 'entity'],
  conversations: ['contactId', 'channel', 'status'],
  smsMessages: ['contactId', 'body', 'status'],
  emailMessages: ['subject', 'contactId', 'status'],
  outbox: ['channel', 'status', 'createdAt'],
  messageTemplates: ['name', 'channel'],
  campaigns: ['name', 'status'],
  workflows: ['name', 'status'],
  workflowRuns: ['workflowId', 'contactId', 'status', 'startedAt'],
  eventTriggers: ['name', 'eventType'],
  triggerFirings: ['triggerId', 'firedAt', 'matched'],
  forms: ['name', 'status'],
  formSubmissions: ['formId', 'contactId', 'submittedAt'],
  surveys: ['name', 'status'],
  surveyResponses: ['surveyId', 'contactId', 'submittedAt'],
  calendars: ['name', 'durationMinutes'],
  appointments: ['title', 'contactId', 'startAt', 'status'],
  availability: ['calendarId'],
  bookingPages: ['name', 'slug'],
  events: ['name', 'startAt', 'location'],
  eventRegistrations: ['eventId', 'contactId', 'status'],
  products: ['name', 'sku'],
  prices: ['label', 'amountMinor', 'interval'],
  quotes: ['number', 'total', 'status'],
  invoices: ['number', 'total', 'status', 'dueDate'],
  payments: ['contactId', 'amountMinor', 'status', 'paidAt'],
  paymentRequests: ['contactId', 'amountMinor', 'status'],
  subscriptions: ['contactId', 'priceId', 'status'],
  coupons: ['code', 'description'],
  orders: ['number', 'total', 'status'],
  refunds: ['paymentId', 'amountMinor', 'status'],
  taxRules: ['name', 'ratePercent', 'region'],
  taxExemptions: ['contactId', 'certificateNumber'],
  websites: ['name', 'domain'],
  funnels: ['name', 'status'],
  landingPages: ['name', 'slug', 'status'],
  blogPosts: ['title', 'status'],
  mediaAssets: ['name', 'folder'],
  courses: ['title', 'status'],
  lessons: ['title', 'courseId'],
  enrollments: ['contactId', 'courseId', 'status'],
  communities: ['name'],
  communityChannels: ['name', 'communityId'],
  communityPosts: ['title', 'authorContactId'],
  membershipPlans: ['name'],
  memberships: ['contactId', 'planId', 'status'],
  reviewRequests: ['contactId', 'channel', 'status'],
  reviews: ['contactId', 'rating', 'source'],
  businessListings: ['name', 'directory'],
  tickets: ['subject', 'contactId', 'status'],
  users: ['name', 'email', 'role'],
  teams: ['name'],
  savedReports: ['name', 'entity'],
};

/** The entity an id field points at; a field not listed stays unnamed. */
const TARGETS: Record<string, EntityKey> = {
  contactId: 'contacts', authorContactId: 'contacts', companyId: 'companies', leadId: 'leads', pipelineId: 'pipelines',
  ownerId: 'users', hostId: 'users', authorId: 'users', managerId: 'users', accountManagerId: 'users', instructorId: 'users',
  productId: 'products', priceId: 'prices', planId: 'membershipPlans', quoteId: 'quotes', invoiceId: 'invoices',
  orderId: 'orders', paymentId: 'payments', courseId: 'courses', calendarId: 'calendars', eventId: 'events',
  formId: 'forms', surveyId: 'surveys', workflowId: 'workflows', triggerId: 'eventTriggers', tagId: 'tags',
  fieldId: 'customFields', communityId: 'communities', channelId: 'communityChannels', campaignId: 'campaigns',
  smartListId: 'smartLists',
};

const NAME_FIELDS = ['name', 'title', 'number', 'label', 'code', 'subject', 'receiptNumber'];

/** The name of the record an id field points at ("con_0001" → "Ana Ray"), if it has one. */
export function refName(store: Store, field: string, id: string): string | undefined {
  const entity = TARGETS[field];
  const rec = entity && (store.c(entity).get(id) as Record<string, unknown> | undefined);
  if (!rec) return undefined;
  const person = [rec.firstName, rec.lastName].filter((v) => typeof v === 'string' && v !== '').join(' ');
  const name = person || NAME_FIELDS.map((f) => rec[f]).find((v): v is string => typeof v === 'string' && v !== '');
  return name || undefined;
}
