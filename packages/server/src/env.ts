import { existsSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

export function parseEmbeddings(value: string | undefined): 'local' | 'none' {
  if (!value || value === 'local') return 'local';
  if (value === 'none') return 'none';
  throw new Error(`embeddings must be "local" or "none", got "${value}"`);
}

/**
 * Loads a .env file into `env` without overriding anything already set there (the shell wins). Returns the names it
 * set, never their values. A missing file is not an error: the variables may come from the shell instead.
 */
export function loadDotEnv(file: string, env: NodeJS.ProcessEnv = process.env): string[] {
  if (!existsSync(file)) return [];
  const set: string[] = [];
  for (const [name, value] of Object.entries(parseEnv(readFileSync(file, 'utf8')))) {
    if (env[name] !== undefined || value === undefined) continue;
    env[name] = value;
    set.push(name);
  }
  return set;
}

/** A model key or token is needed unless the run replays recordings. */
export function missingKeyWarning(env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (env.LLM_MODE === 'replay' || env.ANTHROPIC_API_KEY || env.ANTHROPIC_AUTH_TOKEN) return undefined;
  return 'No ANTHROPIC_API_KEY found: add it to .env at the repo root (see .env.example). Requests will fail until then.';
}
