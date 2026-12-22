import Anthropic from '@anthropic-ai/sdk';
import type { LlmClient, LlmRequest, LlmResponse } from '../types.ts';

/** The slice of the SDK we use; lets tests inject a fake. */
export type AnthropicLike = Pick<Anthropic, 'messages'>;

export interface AnthropicClientOptions {
  client?: AnthropicLike;
  /** false = no prompt caching (eval ablation, A-19). */
  cache?: boolean;
  /** 'off' (default) turns up-front thinking off where the model allows it; 'adaptive' leaves the model's default on (D-33). */
  thinking?: 'off' | 'adaptive';
}

/**
 * How each model turns up-front thinking off (D-33). Haiku 5.5 accepts "disabled"; Sonnet 5.5 rejects it and uses
 * "between_tools", which with no tools in the request means no thinking. Models not listed keep their default.
 */
const THINKING_OFF: Record<string, Anthropic.ThinkingConfigParam | undefined> = {
  'claude-haiku-5-5': { type: 'disabled' },
  'claude-sonnet-5-5': { type: 'between_tools' },
};

/** The thinking setting that turns up-front thinking off for `model`, or undefined where it can't be (keep the default). */
export const thinkingOff = (model: string): Anthropic.ThinkingConfigParam | undefined => THINKING_OFF[model];

/** Structured output is requested in the system prompt and parsed from text (D-33): Sonnet 5.5 rejects forced tool use. */
export const jsonInstruction = (schema: Record<string, unknown>): string =>
  `\n\nReply with exactly one JSON object and nothing else: no prose, no markdown fences. It must match this JSON Schema:\n${JSON.stringify(schema)}`;

/** The JSON object in a reply, tolerating fences or stray text around it; undefined if there is none. */
export function extractJson(text: string): unknown {
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end < start) return undefined;
  try { return JSON.parse(text.slice(start, end + 1)); } catch { return undefined; }
}

/**
 * Anthropic-backed LlmClient. Auth is read by the SDK from ANTHROPIC_API_KEY or
 * ANTHROPIC_AUTH_TOKEN; retries use the SDK defaults. Credentials are never touched here.
 * No sampling parameters are sent: current models reject temperature/top_p/top_k (D-33).
 */
export function createAnthropicClient(opts: AnthropicClientOptions = {}): LlmClient {
  let client = opts.client;
  const thinkingFor = (model: string): Anthropic.ThinkingConfigParam | undefined =>
    (opts.thinking ?? 'off') === 'off' ? thinkingOff(model) : undefined;
  return {
    async complete(req: LlmRequest): Promise<LlmResponse> {
      client ??= new Anthropic();
      const t0 = performance.now();
      const system = req.outputSchema ? req.system + jsonInstruction(req.outputSchema) : req.system;
      const thinking = thinkingFor(req.model);
      const stream = client.messages.stream({
        model: req.model,
        max_tokens: req.maxTokens,
        system: [{ type: 'text', text: system, ...(opts.cache !== false && { cache_control: { type: 'ephemeral' as const } }) }],
        messages: req.messages,
        ...(thinking && { thinking }),
      });

      let firstTokenMs: number | undefined;
      let acc = '';
      for await (const ev of stream) {
        if (ev.type !== 'content_block_delta' || ev.delta.type !== 'text_delta') continue; // thinking blocks are skipped
        firstTokenMs ??= performance.now() - t0;
        acc += ev.delta.text;
        req.onPartialJson?.(acc);
      }

      const msg = await stream.finalMessage();
      const text = msg.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
      const json = req.outputSchema ? extractJson(text) : undefined;
      return {
        text,
        ...(json !== undefined && { json }),
        usage: {
          inputTokens: msg.usage.input_tokens,
          outputTokens: msg.usage.output_tokens,
          cacheReadTokens: msg.usage.cache_read_input_tokens ?? 0,
          cacheWriteTokens: msg.usage.cache_creation_input_tokens ?? 0,
        },
        model: msg.model,
        durationMs: performance.now() - t0,
        ...(firstTokenMs !== undefined && { firstTokenMs }),
      };
    },
  };
}
