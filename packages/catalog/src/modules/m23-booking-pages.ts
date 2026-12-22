/**
 * M23 Booking Pages. Catalog: "Configure the public booking experience."
 * Publishing is external (the page goes live publicly) and requires a linked, unarchived calendar with some working hours.
 */
import { z } from 'zod';
import { ActionError } from '@askai/core';
import type { HandlerContext } from '@askai/core';
import { ENTITIES } from '@askai/store';
import type { EntityTypes, Store } from '@askai/store';
import {
  defineModule, getAction, searchAction, createAction, patchAction, customAction, assertRef, eq, contains, derived,
} from '../factories/index.ts';
import { availabilityFor } from './_shared-m21-30.ts';

type Page = EntityTypes['bookingPages'];
type Ctx = HandlerContext<Store>;

const slugSchema = z.string().min(2).max(80).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'lowercase letters, digits and single hyphens');
const toSlug = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
const intakeField = z.object({ id: z.string().optional(), label: z.string().min(1).max(120), required: z.boolean().default(false) });
const pageOut = ENTITIES.bookingPages.schema;

function assertCalendarUsable(ctx: Ctx, calendarId: string): void {
  const cal = assertRef(ctx.store, 'calendars', calendarId);
  if (cal.archived) throw new ActionError('GUARD_FAILED', `Calendar ${cal.name} is archived`);
}

export default defineModule({
  id: 'M23',
  key: 'booking_pages',
  name: 'Booking Pages',
  description: 'Configure the public booking experience.',
  entity: 'bookingPages',
  actions: [
    createAction({
      id: 'M23.A01', name: 'Create booking page',
      description: 'Create an unpublished booking page, optionally linked to a calendar. The slug defaults to the name and must be unique.',
      synonyms: ['new scheduling page', 'set up a booking link', 'make a public booking page'],
      overlapGroup: 'create',
      useWhen: 'Creating the public page where customers book time. For forms use Create form; for landing pages use Create landing page.',
      needs: ['M20.A03'],
      entity: 'bookingPages',
      input: z.object({
        name: z.string().min(1).max(120),
        slug: slugSchema.optional().describe('defaults to the slugified name'),
        calendarId: z.string().optional().describe('calendars id'),
        title: z.string().max(200).optional(),
        description: z.string().max(2000).optional(),
      }),
      refs: { calendarId: 'calendars' },
      validate: (input, ctx) => {
        const slug = input.slug ?? toSlug(input.name);
        if (slug.length < 2) throw new ActionError('VALIDATION', 'Could not derive a slug; pass slug');
        if (ctx.store.c('bookingPages').find((p) => p.slug === slug).length > 0) throw new ActionError('CONFLICT', `A booking page with slug "${slug}" already exists`, { slug });
        if (input.calendarId) assertCalendarUsable(ctx, input.calendarId);
      },
      build: (input) => ({
        name: input.name,
        slug: input.slug ?? toSlug(input.name),
        calendarId: input.calendarId ?? null,
        title: input.title ?? input.name,
        description: input.description ?? '',
        intakeFields: [],
        confirmationMessage: 'Thanks, your booking is confirmed.',
        redirectUrl: null,
        published: false,
      }),
    }),

    getAction({
      id: 'M23.A02', name: 'Get booking page',
      description: 'Fetch one booking page by id with its calendar, intake fields, confirmation message and publish state.',
      synonyms: ['show booking page', 'booking page details', 'open scheduling page'],
      overlapGroup: 'get',
      useWhen: 'You already know the booking page id.',
      entity: 'bookingPages',
    }),

    searchAction({
      id: 'M23.A03', name: 'List booking pages',
      description: 'List booking pages, filtered by name text, slug, linked calendar or published state.',
      synonyms: ['show my booking pages', 'all scheduling pages', 'which pages are live'],
      overlapGroup: 'search',
      useWhen: 'Finding public booking pages. For appointments themselves use Search appointments.',
      entity: 'bookingPages',
      textFields: ['name', 'title', 'slug'],
      filters: {
        published: eq('published', z.boolean()),
        calendarId: eq('calendarId', z.string()),
        slug: contains('slug', z.string()),
        unlinked: derived(z.boolean().describe('true = pages with no calendar'), (r, v) => (r.calendarId === null) === v),
      },
      defaultSort: (a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id),
    }),

    patchAction({
      id: 'M23.A04', name: 'Update booking page content',
      description: 'Change the name, public title or description of a booking page.',
      synonyms: ['edit booking page text', 'rename booking page', 'change the page headline'],
      entity: 'bookingPages',
      input: z.object({
        id: z.string(), name: z.string().min(1).max(120).optional(), title: z.string().max(200).optional(), description: z.string().max(2000).optional(),
      }),
      guard: (_p, i) => {
        if (i.name === undefined && i.title === undefined && i.description === undefined) throw new ActionError('VALIDATION', 'Provide at least one of name, title, description');
      },
      apply: (_p, i) => ({
        ...(i.name !== undefined ? { name: i.name } : {}), ...(i.title !== undefined ? { title: i.title } : {}), ...(i.description !== undefined ? { description: i.description } : {}),
      }),
    }),

    patchAction({
      id: 'M23.A05', name: 'Link calendar to booking page',
      description: 'Point a booking page at a calendar so bookings use that calendar\'s availability. Replaces any previous link.',
      synonyms: ['connect calendar to the page', 'use this calendar for bookings', 'attach calendar'],
      needs: ['M20.A03'],
      kind: 'link',
      entity: 'bookingPages',
      input: z.object({ id: z.string(), calendarId: z.string().describe('calendars id') }),
      refs: { calendarId: 'calendars' },
      guard: (_p, i, ctx) => assertCalendarUsable(ctx, i.calendarId),
      apply: (_p, i) => ({ calendarId: i.calendarId }),
    }),

    patchAction({
      id: 'M23.A06', name: 'Set booking intake fields',
      description: 'Replace the questions asked on the booking page (label and whether required). Existing fields are overwritten, so pass the full list.',
      synonyms: ['change the booking questions', 'add form questions to booking', 'what to ask when booking'],
      entity: 'bookingPages',
      input: z.object({ id: z.string(), fields: z.array(intakeField).max(20) }),
      guard: (_p, i) => {
        const labels = i.fields.map((f) => f.label.trim().toLowerCase());
        if (new Set(labels).size !== labels.length) throw new ActionError('VALIDATION', 'Intake field labels must be unique');
        const ids = i.fields.flatMap((f) => (f.id ? [f.id] : []));
        if (new Set(ids).size !== ids.length) throw new ActionError('VALIDATION', 'Intake field ids must be unique');
      },
      apply: (_p, i) => {
        const used = new Set(i.fields.flatMap((f) => (f.id ? [f.id] : [])));
        let n = 0;
        const intakeFields: Page['intakeFields'] = i.fields.map((f) => {
          if (f.id) return { id: f.id, label: f.label, required: f.required };
          do n += 1; while (used.has(`f${n}`));
          used.add(`f${n}`);
          return { id: `f${n}`, label: f.label, required: f.required };
        });
        return { intakeFields };
      },
    }),

    patchAction({
      id: 'M23.A07', name: 'Set booking confirmation message',
      description: 'Set the message shown to a customer after they book.',
      synonyms: ['change thank you text', 'booking confirmation wording', 'post-booking message'],
      entity: 'bookingPages',
      input: z.object({ id: z.string(), confirmationMessage: z.string().min(1).max(1000) }),
      apply: (_p, i) => ({ confirmationMessage: i.confirmationMessage }),
    }),

    patchAction({
      id: 'M23.A08', name: 'Set booking redirect URL',
      description: 'Redirect customers to an external URL after booking. Pass null to clear the redirect and show the confirmation message instead.',
      synonyms: ['send them to a thank-you page after booking', 'redirect after booking', 'clear redirect'],
      entity: 'bookingPages',
      input: z.object({ id: z.string(), redirectUrl: z.url({ protocol: /^https?$/ }).max(500).nullable() }),
      apply: (_p, i) => ({ redirectUrl: i.redirectUrl }),
    }),

    customAction({
      id: 'M23.A09', name: 'Publish booking page',
      description: 'Make a booking page publicly bookable. Requires a linked, unarchived calendar that has at least one weekly or override working window.',
      synonyms: ['make the booking page live', 'go live with booking link', 'activate the scheduling page'],
      overlapGroup: 'publish',
      useWhen: 'The thing to publish is a booking page, not a blog post, landing page, funnel, website or listing.',
      kind: 'transition', risk: 'external', entity: 'bookingPages',
      input: z.object({ id: z.string() }),
      output: pageOut,
      handler: (input, ctx) => {
        const page = assertRef(ctx.store, 'bookingPages', input.id);
        if (page.published) throw new ActionError('CONFLICT', `Booking page ${page.id} is already published`);
        if (!page.calendarId) throw new ActionError('GUARD_FAILED', `Booking page ${page.id} has no calendar; link one first`);
        assertCalendarUsable(ctx, page.calendarId);
        const av = availabilityFor(ctx.store, page.calendarId);
        const hasHours = !!av && (Object.values(av.weeklyHours).some((d) => d.length > 0) || av.dateOverrides.some((o) => o.windows.length > 0));
        if (!hasHours) throw new ActionError('GUARD_FAILED', `Calendar ${page.calendarId} has no working hours, so nothing could be booked`);
        return ctx.store.c('bookingPages').update(page.id, { published: true }).after!;
      },
    }),

    customAction({
      id: 'M23.A10', name: 'Unpublish booking page',
      description: 'Take a booking page offline. Existing appointments are unaffected and the page can be republished later.',
      synonyms: ['take the booking page down', 'disable the booking link', 'hide scheduling page'],
      overlapGroup: 'unpublish',
      useWhen: 'The thing to take offline is a booking page, not a blog post, landing page, funnel or listing.',
      kind: 'transition', risk: 'destructive', entity: 'bookingPages',
      input: z.object({ id: z.string() }),
      output: pageOut,
      handler: (input, ctx) => {
        const page = assertRef(ctx.store, 'bookingPages', input.id);
        if (!page.published) throw new ActionError('CONFLICT', `Booking page ${page.id} is not published`);
        return ctx.store.c('bookingPages').update(page.id, { published: false }).after!;
      },
    }),
  ],
});
