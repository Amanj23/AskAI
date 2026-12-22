/** D-33: the baseline sends the same request settings as B1 so the comparison is fair. */
import { describe, expect, it } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';
import { createAnthropicToolModel } from './model.ts';

function fake() {
  const calls: Record<string, unknown>[] = [];
  const client = {
    messages: {
      stream(params: Record<string, unknown>) {
        calls.push(params);
        return { finalMessage: async () => ({ model: params.model, content: [{ type: 'text', text: 'ok' }], usage: { input_tokens: 1, output_tokens: 1 } }) };
      },
    },
  } as unknown as Pick<Anthropic, 'messages'>;
  return { client, calls };
}

describe('baseline tool model', () => {
  it('sends no sampling parameters and turns up-front thinking off like B1', async () => {
    const { client, calls } = fake();
    await createAnthropicToolModel(client).create({ model: 'claude-sonnet-5-5', system: 's', tools: [], messages: [{ role: 'user', content: 'hi' }], maxTokens: 10, cache: false });
    for (const k of ['temperature', 'top_p', 'top_k', 'tool_choice']) expect(calls[0]).not.toHaveProperty(k);
    expect(calls[0]!.thinking).toEqual({ type: 'between_tools' });
  });
});
