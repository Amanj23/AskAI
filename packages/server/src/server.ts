/** HTTP + SSE API over the runtime (DESIGN §1, §8). createServer builds the app; main.ts listens. */
import { randomUUID } from 'node:crypto';
import type { ServerResponse } from 'node:http';
import Fastify, { type FastifyBaseLogger, type FastifyInstance } from 'fastify';
import { z } from 'zod';
import type { AgentEvent, SessionContext, TurnInput } from '@askai/core';
import { createCatalogRetriever, createRuntime, warmUp, type Runtime, type RuntimeOptions } from './runtime.ts';

export interface ServerOptions extends Pick<RuntimeOptions, 'llm' | 'embeddings' | 'retriever' | 'traceSink'> {
  llmMode?: string;
  logLevel?: string;
  /** Where log lines go (default stdout). */
  logStream?: { write(line: string): void };
}

const turnInput: z.ZodType<TurnInput> = z.union([
  z.strictObject({ text: z.string().refine((s) => s.trim() !== '', 'must not be blank') }),
  z.strictObject({ confirm: z.strictObject({ planId: z.string().min(1), decision: z.enum(['yes', 'no']) }) }),
]);
const BAD_BODY = 'body must be { "text": string } or { "confirm": { "planId": string, "decision": "yes" | "no" } }';

declare module 'fastify' {
  interface FastifyInstance {
    /** The live runtime (replaced by reset); for tests and tooling, not exposed over HTTP. */
    runtime(): Runtime;
    /** Loads the retrieval model ahead of the first request; returns the milliseconds taken. Call before listen. */
    warmUp(): Promise<number>;
  }
}

interface Session { context: SessionContext; busy: boolean }

/**
 * Step results go to the browser without the raw rows of list results: count, ids and the 3-row preview describe
 * them, and a 200-row list would otherwise make every frame large. Scalars and single records keep their data, so the
 * UI can show a drafted email or note in full.
 */
export function toWire(e: AgentEvent): AgentEvent {
  const h = e.kind === 'step' ? e.result.handle : undefined;
  if (e.kind !== 'step' || !h || h.kind !== 'list') return e;
  return { ...e, result: { ...e.result, handle: { ...h, data: undefined } } }; // undefined is dropped by JSON.stringify
}

/** Runs one turn, writing each event as an SSE frame. A client that goes away never fails the turn. */
async function stream(raw: ServerResponse, runtime: Runtime, context: SessionContext, input: TurnInput, log: FastifyBaseLogger): Promise<void> {
  const t0 = performance.now();
  let turnId = '';
  raw.on('error', () => undefined);
  raw.writeHead(200, {
    'content-type': 'text/event-stream; charset=utf-8',
    'cache-control': 'no-cache, no-transform',
    connection: 'keep-alive',
    'x-accel-buffering': 'no',
  });
  raw.flushHeaders();
  const send = (event: string, data: unknown): void => {
    if (!raw.destroyed && !raw.writableEnded) raw.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  const emit = (e: AgentEvent): void => {
    turnId = e.turnId;
    send(e.kind, toWire(e));
  };
  try {
    await runtime.turn(context, input, emit);
  } catch (e) {
    log.error({ errorName: e instanceof Error ? e.name : typeof e, turnId }, 'turn failed');
    emit({ kind: 'error', turnId, message: 'The turn failed unexpectedly.' });
  }
  send('end', { turnId, ms: Math.round(performance.now() - t0) });
  if (!raw.destroyed) raw.end();
}

/** The HTTP API: sessions, turns streamed as server-sent events, health and reset. */
export async function createServer(opts: ServerOptions = {}): Promise<FastifyInstance> {
  const retriever = opts.retriever ?? await createCatalogRetriever(opts.embeddings);
  const build = (): Promise<Runtime> => createRuntime({
    retriever, ...(opts.llm ? { llm: opts.llm } : {}), ...(opts.traceSink ? { traceSink: opts.traceSink } : {}),
  });
  let runtime = await build();
  const sessions = new Map<string, Session>();
  const llmMode = opts.llmMode ?? process.env.LLM_MODE ?? 'live';

  const app = Fastify({ logger: { level: opts.logLevel ?? 'warn', ...(opts.logStream ? { stream: opts.logStream } : {}) } });

  // Own error handler: the default one logs the error object, and a JSON parse error can quote the request body.
  app.setErrorHandler((error, request, reply) => {
    const e = error as { statusCode?: number; name?: string; code?: string; message?: string };
    const status = e.statusCode && e.statusCode >= 400 ? e.statusCode : 500;
    if (status >= 500) request.log.error({ errorName: e.name, code: e.code }, 'request failed');
    return reply.code(status).send({ message: status >= 500 ? 'internal error' : (e.message ?? 'bad request') });
  });

  app.decorate('runtime', () => runtime);
  app.decorate('warmUp', () => warmUp(retriever));

  // The API serves no page: the chat UI is Vite's (apps/web). Say so instead of a bare 404.
  const pointer = async () => ({ message: 'This is the Ask AI API. The chat UI is at http://localhost:5173 (pnpm dev).', endpoints: ['GET /api/health', 'POST /api/sessions', 'POST /api/sessions/:id/turns', 'POST /api/admin/reset'] });
  app.get('/', pointer);
  app.get('/api', pointer);

  app.get('/api/health', async () => ({ ok: true, llmMode, models: runtime.models, sessions: sessions.size }));

  app.post('/api/sessions', async () => {
    const sessionId = randomUUID();
    sessions.set(sessionId, { context: runtime.newSession(sessionId), busy: false });
    return { sessionId };
  });

  app.post<{ Params: { id: string } }>('/api/sessions/:id/turns', async (request, reply) => {
    const session = sessions.get(request.params.id);
    if (!session) return reply.code(404).send({ message: 'unknown session' });
    const body = turnInput.safeParse(request.body);
    if (!body.success) return reply.code(400).send({ message: BAD_BODY });
    if (session.busy) return reply.code(409).send({ message: 'a turn is already running for this session' });
    session.busy = true;
    reply.hijack();
    try {
      await stream(reply.raw, runtime, session.context, body.data, request.log);
    } finally {
      session.busy = false;
    }
  });

  app.post('/api/admin/reset', async () => {
    runtime = await build();
    sessions.clear();
    return { ok: true };
  });

  return app;
}
