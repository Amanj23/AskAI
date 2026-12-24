/** Server process entry: reads env, builds the server, listens on 127.0.0.1. */
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { jsonlSink } from '@askai/core';
import { parseEmbeddings } from './env.ts';
import { createServer } from './server.ts';

const { EMBEDDINGS, LOG_LEVEL, PORT, TRACE_FILE } = process.env;
if (TRACE_FILE) mkdirSync(dirname(TRACE_FILE), { recursive: true });

const app = await createServer({
  embeddings: parseEmbeddings(EMBEDDINGS),
  ...(LOG_LEVEL ? { logLevel: LOG_LEVEL } : {}),
  ...(TRACE_FILE ? { traceSink: jsonlSink(TRACE_FILE) } : {}),
});
console.log(`Retrieval warmed up in ${Math.round(await app.warmUp())} ms`);
const address = await app.listen({ host: '127.0.0.1', port: Number(PORT || 8787) });
console.log(`Ask AI server listening on ${address}`);
