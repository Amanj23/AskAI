import type { Clock } from '@askai/core';

export const DEFAULT_NOW = '2026-12-17T10:00:00+05:30';

/** A frozen clock for seeds and tests. `now()` returns a fresh Date each call. */
export class FixedClock implements Clock {
  readonly timeZone: string;
  private ms: number;

  constructor(isoNow: string = DEFAULT_NOW, timeZone = 'Asia/Kolkata') {
    const ms = Date.parse(isoNow);
    if (Number.isNaN(ms)) throw new Error(`FixedClock: invalid ISO date "${isoNow}"`);
    this.ms = ms;
    this.timeZone = timeZone;
  }

  now(): Date {
    return new Date(this.ms);
  }

  /** Move the clock forward (or back, with a negative value). Tests only. */
  advance(ms: number): void {
    this.ms += ms;
  }
}
