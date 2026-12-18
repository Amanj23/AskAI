import { z } from 'zod';
import { baseShape, iso, isoDate, isoOrNull, rid, ridOrNull } from './common.ts';

export const calendarSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  description: z.string(),
  timeZone: z.string(),
  hostId: ridOrNull,
  durationMinutes: z.number().int().positive(),
  bufferMinutes: z.number().int().nonnegative(),
  visibility: z.enum(['public', 'private']),
  archived: z.boolean(),
});

export const appointmentSchema = z.object({
  ...baseShape,
  calendarId: rid,
  contactId: rid,
  hostId: ridOrNull,
  title: z.string(),
  startAt: iso,
  endAt: iso,
  status: z.enum(['booked', 'cancelled', 'completed', 'no_show']),
  attendees: z.array(z.object({ contactId: rid, noShow: z.boolean() })),
  cancelledReason: z.string().nullable(),
});

const window = z.object({ start: z.string().regex(/^\d{2}:\d{2}$/), end: z.string().regex(/^\d{2}:\d{2}$/) });
const day = z.array(window);

export const availabilitySchema = z.object({
  ...baseShape,
  calendarId: rid,
  weeklyHours: z.object({ mon: day, tue: day, wed: day, thu: day, fri: day, sat: day, sun: day }),
  dateOverrides: z.array(z.object({ date: isoDate, windows: z.array(window) })),
  blocks: z.array(z.object({ id: rid, startAt: iso, endAt: iso, reason: z.string() })),
  minNoticeMinutes: z.number().int().nonnegative(),
  maxHorizonDays: z.number().int().positive(),
});

export const bookingPageSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  slug: z.string(),
  calendarId: ridOrNull,
  title: z.string(),
  description: z.string(),
  intakeFields: z.array(z.object({ id: rid, label: z.string(), required: z.boolean() })),
  confirmationMessage: z.string(),
  redirectUrl: z.string().nullable(),
  published: z.boolean(),
});

export const eventSchema = z.object({
  ...baseShape,
  name: z.string().min(1),
  description: z.string(),
  location: z.string(),
  startAt: iso,
  endAt: iso,
  capacity: z.number().int().positive(),
  status: z.enum(['draft', 'published', 'cancelled', 'completed']),
  hostId: ridOrNull,
});

export const eventRegistrationSchema = z.object({
  ...baseShape,
  eventId: rid,
  contactId: rid,
  status: z.enum(['registered', 'waitlisted', 'cancelled', 'checked_in']),
  checkedInAt: isoOrNull,
});
