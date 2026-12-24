/** `pnpm ask "message"` (one-shot) or `pnpm ask` (REPL): the agent in-process, no HTTP. */
import { createInterface } from 'node:readline';
import { parseArgs } from 'node:util';
import type { TraceSpan, TurnInput } from '@askai/core';
import { footer, formatEvent, isUseful, promptAfter, promptText, toInput, type Prompt } from './cli-format.ts';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadDotEnv, missingKeyWarning, parseEmbeddings } from './env.ts';
import { createRuntime } from './runtime.ts';

// Same as the server: the repo root's .env, without overriding the shell.
loadDotEnv(join(dirname(fileURLToPath(import.meta.url)), '../../../.env'));
const warning = missingKeyWarning();
if (warning) console.warn(warning);

const { values, positionals } = parseArgs({ allowPositionals: true, options: { embeddings: { type: 'string' } } });
const runtime = await createRuntime({ embeddings: parseEmbeddings(values.embeddings ?? process.env.EMBEDDINGS) });
const session = runtime.newSession('cli');

async function run(input: TurnInput): Promise<Prompt> {
  const t0 = performance.now();
  const spans: TraceSpan[] = [];
  let ttfur: number | undefined;
  let prompt: Prompt;
  await runtime.turn(session, input, (e) => {
    if (e.kind === 'trace') spans.push(e.span);
    if (e.kind === 'error' || (e.kind === 'final' && e.summary.failed > 0)) process.exitCode = 1;
    if (isUseful(e)) ttfur ??= performance.now() - t0;
    prompt = promptAfter(prompt, e);
    for (const line of formatEvent(e)) console.log(line);
  });
  console.log(footer(spans, ttfur, performance.now() - t0));
  return prompt;
}

const message = positionals.join(' ').trim();
let prompt = message ? await run({ text: message }) : undefined;

// One-shot keeps reading only while the agent is waiting for an answer. End of input never confirms anything.
if (!message || prompt) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  let closed = false;
  rl.on('close', () => { closed = true; });
  const ask = (): void => {
    if (closed) return;
    rl.setPrompt(promptText(prompt));
    rl.prompt();
  };
  ask();
  for await (const line of rl) {
    const input = toInput(line, prompt);
    if (input) prompt = await run(input);
    if (message && !prompt) break;
    ask();
  }
  rl.close();
}
