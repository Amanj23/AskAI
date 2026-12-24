/** Server process entry: reads env, builds the server, listens on 127.0.0.1. */
import { mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { jsonlSink } from '@askai/core';
import { loadDotEnv, missingKeyWarning, parseEmbeddings } from './env.ts';
import { createServer } from './server.ts';

// The repo root's .env, so `pnpm dev` works without exporting anything first; variables set in the shell win.
loadDotEnv(join(dirname(fileURLToPath(import.meta.url)), '../../../.env'));
const warning = missingKeyWarning();
if (warning) console.warn(warning);

const { EMBEDDINGS, LOG_LEVEL, PORT, TRACE_FILE } = process.env;
if (TRACE_FILE) mkdirSync(dirname(TRACE_FILE), { recursive: true });

const app = await createServer({
  embeddings: parseEmbeddings(EMBEDDINGS),
  ...(LOG_LEVEL ? { logLevel: LOG_LEVEL } : {}),
  ...(TRACE_FILE ? { traceSink: jsonlSink(TRACE_FILE) } : {}),
});
console.log(`Retrieval warmed up in ${Math.round(await app.warmUp())} ms`);
const address = await app.listen({ host: '127.0.0.1', port: Number(PORT || 8787) });
console.log(`Ask AI API listening on ${address}; the chat UI is at http://localhost:5173 (pnpm dev)`);
