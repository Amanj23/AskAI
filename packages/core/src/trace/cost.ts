import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { LlmResponse } from '../types.ts';
import { repoRoot } from '../util/root.ts';

const Price = z.object({ input: z.number(), cacheWrite5m: z.number(), cacheRead: z.number(), output: z.number() });
const PricingSchema = z.object({ models: z.record(z.string(), Price) });
export type Pricing = z.infer<typeof PricingSchema>;

export function loadPricing(path = join(repoRoot(), 'config', 'pricing.json')): Pricing {
  return PricingSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}

/** `input_tokens` from Anthropic already excludes cached tokens, so nothing is subtracted. */
let cached: Pricing | undefined;

export function costUsd(model: string, u: LlmResponse['usage'], pricing: Pricing = (cached ??= loadPricing())): number {
  const p = pricing.models[model];
  if (!p) throw new Error(`no pricing for model "${model}"`);
  return (u.inputTokens * p.input + u.cacheReadTokens * p.cacheRead + u.cacheWriteTokens * p.cacheWrite5m + u.outputTokens * p.output) / 1e6;
}
