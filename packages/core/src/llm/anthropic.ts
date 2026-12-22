import Anthropic from '@anthropic-ai/sdk';
import type { LlmClient, LlmRequest, LlmResponse } from '../types.ts';

/** The slice of the SDK we use; lets tests inject a fake. */
export type AnthropicLike = Pick<Anthropic, 'messages'>;

/**
 * Anthropic-backed LlmClient. Auth is read by the SDK from ANTHROPIC_API_KEY or
 * ANTHROPIC_AUTH_TOKEN; retries use the SDK defaults. Credentials are never touched here.
 */
export function createAnthropicClient(opts: { client?: AnthropicLike; /** false = no prompt caching (eval ablation, A-19). */ cache?: boolean } = {}): LlmClient {
  let client = opts.client;
  return {
    async complete(req: LlmRequest): Promise<LlmResponse> {
      client ??= new Anthropic();
      const t0 = performance.now();
      const stream = client.messages.stream({
        model: req.model,
        max_tokens: req.maxTokens,
        temperature: req.temperature ?? 0,
        system: [{ type: 'text', text: req.system, ...(opts.cache !== false && { cache_control: { type: 'ephemeral' as const } }) }],
        messages: req.messages,
        ...(req.outputSchema && {
          tools: [{ name: 'respond', description: 'Return the structured response.', input_schema: req.outputSchema as Anthropic.Tool.InputSchema }],
          tool_choice: { type: 'tool' as const, name: 'respond' },
        }),
      });

      let firstTokenMs: number | undefined;
      let acc = '';
      for await (const ev of stream) {
        if (ev.type !== 'content_block_delta') continue;
        const d = ev.delta;
        if (d.type !== 'input_json_delta' && d.type !== 'text_delta') continue;
        firstTokenMs ??= performance.now() - t0;
        acc += d.type === 'input_json_delta' ? d.partial_json : d.text;
        if (req.onPartialJson && (d.type === 'input_json_delta' || !req.outputSchema)) req.onPartialJson(acc);
      }

      const msg = await stream.finalMessage();
      const tool = msg.content.find((b) => b.type === 'tool_use');
      const text = tool ? JSON.stringify(tool.input) : msg.content.flatMap((b) => (b.type === 'text' ? [b.text] : [])).join('');
      return {
        text,
        ...(tool && { json: tool.input }),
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
