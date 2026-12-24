/**
 * R-49: every one of the 500 handlers is executable and behaves meaningfully.
 * Per action: valid input parses; handler returns schema-valid output or throws ActionError (never anything
 * else); output carries no undeclared fields (D-28); writes change store state (hash incl. outbox); reads do not; invalid input is rejected.
 * Overall: >= 95% of actions reach a successful call. Reports go to packages/eval/reports/.
 */
import { afterAll, describe, expect, it } from 'vitest';
import { createRegistry } from '@askai/catalog';
import { runAction, requiredKeys } from './generate.ts';
import type { ActionResult } from './generate.ts';
import { renderTable, summarize, writeReports } from './report.ts';
import { OVERRIDES } from './overrides.ts';

const registry = createRegistry();
const modules = registry.modules();
const names = Object.fromEntries(modules.map((m) => [m.id, m.name]));
const results: ActionResult[] = [];
const t0 = performance.now();

describe('smoke: 500 handlers', () => {
  it('registry has 500 actions', () => {
    expect(registry.actions()).toHaveLength(500);
  });

  for (const mod of modules) {
    describe(`${mod.id} ${mod.name}`, () => {
      for (const action of mod.actions) {
        it(`${action.id} ${action.name}`, async () => {
          const r = await runAction(action, mod);
          results.push(r);
          if (r.outcome === 'fail') {
            throw new Error(`${r.failure}\ninput: ${JSON.stringify(r.input)}${r.stack ? `\n${r.stack}` : ''}`);
          }
          // invalid input is rejected for every action that has a required field
          const req = requiredKeys(action.input);
          if (req.length > 0) {
            expect(action.input.safeParse({}).success, `${action.id} accepted {}`).toBe(false);
            expect(action.input.safeParse('not an object').success, `${action.id} accepted a string`).toBe(false);
          }
        });
      }
    });
  }

  it('at least 95% of actions reach a successful call', () => {
    const ok = results.filter((r) => r.outcome === 'success').length;
    expect(results).toHaveLength(500);
    expect(ok / results.length, `successful ${ok}/${results.length}`).toBeGreaterThanOrEqual(0.95);
  });

  afterAll(() => {
    const ms = performance.now() - t0;
    // Only `pnpm smoke` refreshes the committed report; a plain `pnpm test` leaves the working tree clean.
    if (process.env.SMOKE_REPORT === '1') writeReports(results, names, ms, new URL('../../reports/', import.meta.url));
    const rows = summarize(results, names);
    process.stdout.write(`\n${renderTable(rows)}\n\noverrides: ${Object.keys(OVERRIDES).length}, runtime ${(ms / 1000).toFixed(1)}s\n`);
  });
});
