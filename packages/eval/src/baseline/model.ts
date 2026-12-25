/**
 * The one model call the baselines need: a multi-turn request with native tool use. core's LlmClient is
 * text-in/JSON-out, so this is a separate, tiny interface with its own record/replay directory.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import Anthropic from '@anthropic-ai/sdk';
import { cassetteKey, orderedRecordings, thinkingOff, type LlmRequest, type LlmResponse } from '@askai/core';

export interface ToolRequest {
  model: string;
  system: string;
  tools: Anthropic.Tool[];
  messages: Anthropic.MessageParam[];
  maxTokens: number;
  /** Cache the static prefix (tools + system). Off for B0. */
  cache: boolean;
}

export type ReplyBlock = Anthropic.ContentBlockParam;

export interface ToolResponse {
  content: ReplyBlock[];
  usage: LlmResponse['usage'];
  model: string;
  durationMs: number;
  replayed?: boolean;
}

export interface ToolModel { create(req: ToolRequest): Promise<ToolResponse> }

export function createAnthropicToolModel(client?: Pick<Anthropic, 'messages'>): ToolModel {
  let c = client;
  return {
    async create(req) {
      c ??= new Anthropic();
      const t0 = performance.now();
      const msg = await c.messages.stream({
        // No sampling parameters (they return 400); same thinking setting as B1 so latency is comparable (D-33).
        model: req.model, max_tokens: req.maxTokens, tools: req.tools, messages: req.messages,
        ...(process.env.LLM_THINKING !== 'adaptive' && thinkingOff(req.model) ? { thinking: thinkingOff(req.model)! } : {}),
        system: [{ type: 'text', text: req.system, ...(req.cache && { cache_control: { type: 'ephemeral' as const } }) }],
      }).finalMessage();
      return {
        content: msg.content as ReplyBlock[],
        usage: {
          inputTokens: msg.usage.input_tokens,
          outputTokens: msg.usage.output_tokens,
          cacheReadTokens: msg.usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: msg.usage.cache_creation_input_tokens ?? 0,
        },
        model: msg.model,
        durationMs: performance.now() - t0,
      };
    },
  };
}

export const defaultToolCassetteDir = (): string => fileURLToPath(new URL('../../../../bench/cassettes-b0', import.meta.url));

/** core's cassette hash, with the tool list and cache flag in the schema slot. */
export const toolCassetteKey = (r: ToolRequest): string => cassetteKey({
  model: r.model, system: r.system, messages: r.messages as unknown as LlmRequest['messages'],
  outputSchema: { tools: r.tools, cache: r.cache }, maxTokens: r.maxTokens, purpose: 'baseline',
});

export function withToolRecording(inner: ToolModel, dir: string): ToolModel {
  return {
    async create(req) {
      const response = await inner.create(req);
      mkdirSync(dir, { recursive: true });
      writeFileSync(join(dir, `${toolCassetteKey(req)}.json`), JSON.stringify({ request: req, response }, null, 2));
      return response;
    },
  };
}

/** Answers from recordings in `dir`: by exact request, else by call position in the recorded run (another machine). */
export function createToolReplay(dir: string): ToolModel {
  let inOrder: string[] | undefined;
  let calls = 0;
  return {
    async create(req) {
      const key = toolCassetteKey(req);
      const n = calls++;
      let file = join(dir, `${key}.json`);
      if (!existsSync(file)) file = (inOrder ??= orderedRecordings(dir, () => 'baseline').get('baseline') ?? [])[n] ?? file;
      if (!existsSync(file)) throw new Error(`no recording for ${key} (purpose: baseline) in ${dir}; run with LLM_MODE=record and a key`);
      const { response } = JSON.parse(readFileSync(file, 'utf8')) as { response: ToolResponse };
      return { ...response, replayed: true };
    },
  };
}

export function toolModelFromEnv(dir = defaultToolCassetteDir()): ToolModel {
  const mode = process.env.LLM_MODE ?? 'live';
  if (mode === 'replay') return createToolReplay(dir);
  if (mode === 'record') return withToolRecording(createAnthropicToolModel(), dir);
  if (mode === 'live') return createAnthropicToolModel();
  throw new Error(`unknown LLM_MODE "${mode}" (expected live | record | replay)`);
}

/** Test double: scripted responses in order; keeps a copy of every request. */
export function createScriptedToolModel(script: ToolResponse[]): ToolModel & { calls: ToolRequest[] } {
  const calls: ToolRequest[] = [];
  return {
    calls,
    async create(req) {
      const entry = script[calls.length];
      calls.push(structuredClone(req));
      if (!entry) throw new Error(`scripted tool model exhausted after ${script.length} responses`);
      return entry;
    },
  };
}
