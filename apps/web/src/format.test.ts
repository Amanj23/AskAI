import { describe, expect, it } from 'vitest';
import type { TriageRoute } from '@askai/core';
import { waitingText } from './format.ts';

describe('waitingText', () => {
  it('says something before triage has answered', () => {
    expect(waitingText(undefined)).toBe('Reading your request…');
  });
  it('has its own line for every route, none of them empty', () => {
    const routes: TriageRoute[] = ['direct', 'complex', 'followup', 'confirm_reply', 'clarify_reply', 'unsupported', 'smalltalk'];
    const lines = routes.map(waitingText);
    expect(lines.every((l) => l.trim().length > 0)).toBe(true);
    expect(new Set(lines).size).toBe(routes.length);
    expect(lines).not.toContain(waitingText(undefined));
  });
});
