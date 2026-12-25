import type { AgentEvent } from '@askai/core';
import { createSseParser } from './sse.ts';

export interface Health {
  ok: boolean;
  llmMode: string;
  models: { fast: string; strong: string };
  sessions: number;
}

export type TurnBody = { text: string } | { confirm: { planId: string; decision: 'yes' | 'no' } };

export interface ApiClient {
  health(): Promise<Health>;
  createSession(): Promise<{ sessionId: string }>;
  /** Streams one turn; resolves when the server's `end` event arrives, rejects otherwise. */
  turn(
    sessionId: string,
    body: TurnBody,
    onEvent: (e: AgentEvent) => void,
  ): Promise<{ ms: number }>;
  reset(): Promise<void>;
}

export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

const UNREACHABLE = 'Could not reach the server. Check that it is running, then try again.';
const CUT_OFF = 'The connection closed before the reply finished.';

/** The UI's client for the API: sessions, turns (streamed) and reset. */
export function createHttpApi(fetchFn: typeof fetch = (...args) => fetch(...args)): ApiClient {
  async function request(path: string, init?: RequestInit): Promise<Response> {
    let res: Response;
    try {
      res = await fetchFn(path, init);
    } catch {
      throw new ApiError(0, UNREACHABLE);
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => undefined)) as { error?: unknown } | undefined;
      const message =
        typeof body?.error === 'string' ? body.error : `The server returned ${res.status}.`;
      throw new ApiError(res.status, message);
    }
    return res;
  }

  const post = (body?: unknown): RequestInit => ({
    method: 'POST',
    ...(body === undefined
      ? {}
      : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });

  return {
    health: async () => (await (await request('/api/health')).json()) as Health,
    createSession: async () =>
      (await (await request('/api/sessions', post())).json()) as { sessionId: string },
    reset: async () => {
      await request('/api/admin/reset', post());
    },
    async turn(sessionId, body, onEvent) {
      const res = await request(`/api/sessions/${encodeURIComponent(sessionId)}/turns`, post(body));
      if (!res.body) throw new ApiError(res.status, CUT_OFF);
      let end: { ms: number } | undefined;
      const parser = createSseParser((m) => {
        const data: unknown = JSON.parse(m.data);
        if (m.event === 'end') end = data as { ms: number };
        else onEvent(data as AgentEvent);
      });
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      try {
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          parser.push(decoder.decode(value, { stream: true }));
        }
      } catch {
        throw new ApiError(0, CUT_OFF);
      }
      if (!end) throw new ApiError(0, CUT_OFF);
      return end;
    },
  };
}
