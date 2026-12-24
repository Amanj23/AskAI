/** The server can load retrieval before it listens; a fake retriever stands in for the model. */
import { describe, expect, it } from 'vitest';
import { createScriptedClient, type Retriever } from '@askai/core';
import { createServer } from './server.ts';

function fakeRetriever(): Retriever & { queries: string[] } {
  const queries: string[] = [];
  return {
    queries,
    lastTimings: { bm25: 0, embed: 0, fuse: 0 },
    async retrieve(q) { queries.push(q); return []; },
  };
}

describe('server warm-up', () => {
  it('retrieves once when asked, and not just from building the server', async () => {
    const retriever = fakeRetriever();
    const app = await createServer({ retriever, llm: createScriptedClient([]), logLevel: 'silent' });
    expect(retriever.queries).toEqual([]);
    expect(await app.warmUp()).toBeGreaterThanOrEqual(0);
    expect(retriever.queries).toEqual(['warm up']);
    await app.close();
  });
});
