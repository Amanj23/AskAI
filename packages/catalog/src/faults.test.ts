import { describe, expect, it } from 'vitest';
import { ActionError, type HandlerContext } from '@askai/core';
import { createSeededStore, type Store } from '@askai/store';
import { withFaults } from './faults.ts';
import { createRegistry } from './registry.ts';

describe('timeout_after_commit fault', () => {
  it('writes, then times out; a retry with the same idempotency key creates no duplicate', async () => {
    const reg = withFaults(createRegistry(), [{ action: 'M06.A01', mode: 'timeout_after_commit', times: 1 }]);
    const store = createSeededStore();
    const ctx: HandlerContext<Store> = { store, clock: store.clock, actor: { userId: 'usr_0001', name: 'n', role: 'admin' }, idempotencyKey: 't1:s1:0' };
    const action = reg.action('M06.A01')!;
    const call = async (): Promise<unknown> => action.handler(action.input.parse({ title: 'Call back' }), ctx);
    const before = store.c('tasks').count();

    const lost = await call().catch((e: unknown) => e);
    expect(lost).toBeInstanceOf(ActionError);
    expect(lost).toMatchObject({ code: 'TIMEOUT', retryable: true });
    expect(store.c('tasks').count()).toBe(before + 1);

    await expect(call()).resolves.toMatchObject({ title: 'Call back' });
    expect(store.c('tasks').count()).toBe(before + 1);
  });
});
