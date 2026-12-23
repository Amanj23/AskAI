/**
 * Symbolic date resolution (DESIGN §4, ASSUMPTIONS A-08).
 * Resolved once, at plan time, against an injected clock and business time zone.
 * Weeks run Monday–Sunday. "Day" boundaries are local midnight in the time zone.
 */
import type { Clock } from './types.ts';

const SYMBOLIC = /^@(now|today|tomorrow|yesterday|lastWeek\.(start|end)|thisWeek\.(start|end)|nextWeek\.(start|end)|lastMonth\.(start|end)|thisMonth\.(start|end)|(now|today)([+-])(\d+)([hdw]))$/;

/** "@<day> HH:MM": a calendar-day expression plus a 24-hour local time in the business zone (D-38). */
const WITH_TIME = /^(@\S+) ([01]?\d|2[0-3]):([0-5]\d)$/;
/** Day expressions a time of day can follow: not @now-based ones, hour offsets or period ends. */
const DAY_BASE = /^@(today|tomorrow|yesterday|(last|this|next)Week\.start|(last|this)Month\.start|today[+-]\d+[dw])$/;
/** Starts like a symbolic date, so a string that doesn't parse is a mistake, not text (validator check). */
export const LOOKS_SYMBOLIC = /^@(now|today|tomorrow|yesterday|lastWeek|thisWeek|nextWeek|lastMonth|thisMonth)\b/;

export function isSymbolicDate(v: unknown): v is string {
  if (typeof v !== 'string') return false;
  if (SYMBOLIC.test(v)) return true;
  const t = WITH_TIME.exec(v);
  return t !== null && DAY_BASE.test(t[1]!);
}

/** Offset of a zone from UTC at a given instant, in minutes (e.g. +330 for Asia/Kolkata). */
function zoneOffsetMinutes(at: Date, timeZone: string): number {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit',
  }).formatToParts(at);
  const get = (t: string): number => Number(parts.find((p) => p.type === t)?.value);
  const asUtc = Date.UTC(get('year'), get('month') - 1, get('day'), get('hour'), get('minute'), get('second'));
  return Math.round((asUtc - at.getTime()) / 60000);
}

/** Local calendar parts of an instant in the zone. */
function localParts(at: Date, timeZone: string): { y: number; m: number; d: number; dow: number } {
  const off = zoneOffsetMinutes(at, timeZone);
  const local = new Date(at.getTime() + off * 60000);
  return { y: local.getUTCFullYear(), m: local.getUTCMonth(), d: local.getUTCDate(), dow: (local.getUTCDay() + 6) % 7 /* Mon=0 */ };
}

/** Instant of a local wall-clock time on a local calendar date in the zone. */
function localTime(y: number, m: number, d: number, hh: number, mm: number, timeZone: string): Date {
  const guess = new Date(Date.UTC(y, m, d, hh, mm));
  const off = zoneOffsetMinutes(guess, timeZone);
  return new Date(guess.getTime() - off * 60000);
}

/** Instant of local midnight for a local calendar date in the zone. */
function localMidnight(y: number, m: number, d: number, timeZone: string): Date {
  return localTime(y, m, d, 0, 0, timeZone);
}

/** Format as ISO-8601 with the zone's offset, e.g. 2026-12-17T00:00:00.000+05:30. */
export function toZonedIso(at: Date, timeZone: string): string {
  const off = zoneOffsetMinutes(at, timeZone);
  const local = new Date(at.getTime() + off * 60000).toISOString().slice(0, -1);
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return `${local}${sign}${String(Math.floor(abs / 60)).padStart(2, '0')}:${String(abs % 60).padStart(2, '0')}`;
}

const END_MS = -1; // ends are inclusive: the last millisecond before the next boundary

/**
 * Resolve a symbolic date to an ISO string in the business zone.
 * `.start` = local midnight; `.end` = last millisecond of the period (inclusive).
 */
export function resolveSymbolicDate(expr: string, clock: Clock): string {
  const t = WITH_TIME.exec(expr);
  if (t && DAY_BASE.test(t[1]!)) {
    // the day's local date, then that wall-clock time in the zone (offset looked up for that instant)
    const { y, m, d } = localParts(new Date(resolveSymbolicDate(t[1]!, clock)), clock.timeZone);
    return toZonedIso(localTime(y, m, d, Number(t[2]), Number(t[3]), clock.timeZone), clock.timeZone);
  }
  const m = SYMBOLIC.exec(expr);
  if (!m) throw new Error(`Unknown symbolic date: ${expr}`);
  const tz = clock.timeZone;
  const now = clock.now();
  const { y, m: mo, d, dow } = localParts(now, tz);
  const day = (offsetDays: number): Date => localMidnight(y, mo, d + offsetDays, tz);
  const plusMs = (dt: Date, ms: number): Date => new Date(dt.getTime() + ms);
  const iso = (dt: Date): string => toZonedIso(dt, tz);

  const key = m[1]!;
  switch (key) {
    case 'now': return iso(now);
    case 'today': return iso(day(0));
    case 'tomorrow': return iso(day(1));
    case 'yesterday': return iso(day(-1));
    case 'thisWeek.start': return iso(day(-dow));
    case 'thisWeek.end': return iso(plusMs(day(7 - dow), END_MS));
    case 'lastWeek.start': return iso(day(-dow - 7));
    case 'lastWeek.end': return iso(plusMs(day(-dow), END_MS));
    case 'nextWeek.start': return iso(day(7 - dow));
    case 'nextWeek.end': return iso(plusMs(day(14 - dow), END_MS));
    case 'thisMonth.start': return iso(localMidnight(y, mo, 1, tz));
    case 'thisMonth.end': return iso(plusMs(localMidnight(y, mo + 1, 1, tz), END_MS));
    case 'lastMonth.start': return iso(localMidnight(y, mo - 1, 1, tz));
    case 'lastMonth.end': return iso(plusMs(localMidnight(y, mo, 1, tz), END_MS));
  }
  // @now±N(h|d|w) / @today±N(h|d|w)
  const base = m[7] === 'now' ? now : day(0);
  const sign = m[8] === '-' ? -1 : 1;
  const n = Number(m[9]);
  const unit = m[10];
  if (unit === 'h') return iso(plusMs(base, sign * n * 3_600_000));
  // days/weeks move by calendar days in the zone (DST-safe)
  const days = sign * n * (unit === 'w' ? 7 : 1);
  if (m[7] === 'today') return iso(day(days));
  return iso(plusMs(now, days * 86_400_000));
}

/** Recursively replace symbolic dates inside any JSON-like value. */
export function resolveDatesDeep<T>(value: T, clock: Clock): T {
  if (isSymbolicDate(value)) return resolveSymbolicDate(value, clock) as T;
  if (Array.isArray(value)) return value.map((v) => resolveDatesDeep(v, clock)) as T;
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, resolveDatesDeep(v, clock)])) as T;
  }
  return value;
}
