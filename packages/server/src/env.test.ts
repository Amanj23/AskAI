import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadDotEnv, missingKeyWarning } from './env.ts';

describe('loadDotEnv', () => {
  const file = (text: string): string => { const f = join(mkdtempSync(join(tmpdir(), 'env-')), '.env'); writeFileSync(f, text); return f; };

  it('sets what the shell has not, never overrides it, and returns names only', () => {
    const env: NodeJS.ProcessEnv = { PORT: '9000' };
    const names = loadDotEnv(file('ANTHROPIC_API_KEY="sk-test-value"\nPORT=8787\n# a comment\nEMPTY=\n'), env);
    expect(env).toEqual({ PORT: '9000', ANTHROPIC_API_KEY: 'sk-test-value', EMPTY: '' });
    expect(names.sort()).toEqual(['ANTHROPIC_API_KEY', 'EMPTY']);
    expect(JSON.stringify(names)).not.toContain('sk-test-value');
  });

  it('is a no-op for a missing file', () => {
    const env: NodeJS.ProcessEnv = {};
    expect(loadDotEnv(join(tmpdir(), 'no-such-dir', '.env'), env)).toEqual([]);
    expect(env).toEqual({});
  });
});

describe('missingKeyWarning', () => {
  it('warns without a key or token, unless the run replays recordings', () => {
    expect(missingKeyWarning({})).toMatch(/No ANTHROPIC_API_KEY/);
    expect(missingKeyWarning({ ANTHROPIC_API_KEY: '' })).toMatch(/No ANTHROPIC_API_KEY/);
    expect(missingKeyWarning({ ANTHROPIC_API_KEY: 'x' })).toBeUndefined();
    expect(missingKeyWarning({ ANTHROPIC_AUTH_TOKEN: 'x' })).toBeUndefined();
    expect(missingKeyWarning({ LLM_MODE: 'replay' })).toBeUndefined();
  });
});
