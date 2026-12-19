/** Private helpers shared by modules M41-M50 (group E). */
import { ActionError, isSymbolicDate, resolveSymbolicDate } from '@askai/core';
import type { Clock, HandlerContext } from '@askai/core';
import type { EntityTypes, Store } from '@askai/store';
import { assertRef } from '../factories/index.ts';

type Ctx = HandlerContext<Store>;

/** True when a lesson's release time has passed (no schedule means released). */
export function isReleased(releaseAt: string | null, now: Date): boolean {
  return releaseAt === null || Date.parse(releaseAt) <= now.getTime();
}

export interface Progress {
  completed: number;
  total: number;
  percent: number;
  remainingLessonIds: string[];
}

/** Progress = completed published lessons / total published lessons of the course (D-09). */
export function enrollmentProgress(store: Store, enrollmentId: string): Progress {
  const enr = assertRef(store, 'enrollments', enrollmentId);
  const published = store.c('lessons').find((l) => l.courseId === enr.courseId && l.status === 'published')
    .sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
  const done = new Set(enr.completedLessonIds);
  const completed = published.filter((l) => done.has(l.id)).length;
  const total = published.length;
  return {
    completed,
    total,
    percent: total === 0 ? 0 : Math.round((completed / total) * 1000) / 10,
    remainingLessonIds: published.filter((l) => !done.has(l.id)).map((l) => l.id),
  };
}

/** True if an enrollment/membership expiry has passed. */
export function isExpired(expiresAt: string | null, now: Date): boolean {
  return expiresAt !== null && Date.parse(expiresAt) <= now.getTime();
}

function zoneOffsetMinutes(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at);
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
  return Math.round((Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second')) - at.getTime()) / 60000);
}

/** Instant (ms) of local midnight of a YYYY-MM-DD date in the clock's business zone. */
export function startOfLocalDay(date: string, clock: Clock): number {
  const [y, m, d] = date.split('-').map(Number) as [number, number, number];
  const guess = new Date(Date.UTC(y, m - 1, d));
  return guess.getTime() - zoneOffsetMinutes(guess, clock.timeZone) * 60000;
}

/**
 * Resolves a date bound to an instant (ms). Accepts symbolic dates ("@lastWeek.start"), full ISO instants,
 * and plain YYYY-MM-DD dates (start of day for `from`, last millisecond of the day for `to`).
 */
export function resolveBound(value: string, side: 'from' | 'to', clock: Clock): number {
  if (isSymbolicDate(value)) return Date.parse(resolveSymbolicDate(value, clock));
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const start = startOfLocalDay(value, clock);
    return side === 'from' ? start : start + 86_400_000 - 1;
  }
  const t = Date.parse(value);
  if (Number.isNaN(t)) throw new ActionError('VALIDATION', `Invalid date "${value}"`);
  return t;
}

/** Returns an active user or throws GUARD_FAILED. */
export function requireActiveUser(ctx: Ctx, id: string, what = 'user'): EntityTypes['users'] {
  const u = assertRef(ctx.store, 'users', id);
  if (u.status !== 'active') throw new ActionError('GUARD_FAILED', `${what} ${u.name} is ${u.status}, not active`);
  return u;
}

/** RFC-4180 CSV cell. */
export function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}
