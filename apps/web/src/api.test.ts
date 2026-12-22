import { describe, expect, it } from 'vitest';
import type { AgentEvent } from '@askai/core';
import { createHttpApi } from './api.ts';

const fakeFetch = (body: string, status = 200): typeof fetch =>
  (async () => new Response(body, { status })) as typeof fetch;

describe('createHttpApi.turn', () => {
  it('delivers events and resolves with the end timing', async () => {
    const seen: AgentEvent[] = [];
    const api = createHttpApi(
      fakeFetch(
        'event: clarify\ndata: {"kind":"clarify","turnId":"t","question":"Which?"}\n\n' +
          'event: end\ndata: {"turnId":"t","ms":42}\n\n',
      ),
    );
    await expect(api.turn('s', { text: 'x' }, (e) => seen.push(e))).resolves.toMatchObject({
      ms: 42,
    });
    expect(seen.map((e) => e.kind)).toEqual(['clarify']);
  });

  it('rejects a stream that stops before `end`', async () => {
    const api = createHttpApi(fakeFetch(''));
    await expect(api.turn('s', { text: 'x' }, () => undefined)).rejects.toThrow(/closed before/);
  });

  it('surfaces the server error message and status', async () => {
    const api = createHttpApi(fakeFetch('{"error":"busy"}', 409));
    await expect(api.turn('s', { text: 'x' }, () => undefined)).rejects.toMatchObject({
      status: 409,
      message: 'busy',
    });
  });
});
