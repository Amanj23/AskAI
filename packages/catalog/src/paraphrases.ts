/** Extra retrieval phrases per action (cards/paraphrases.json), keyed by action id. Missing or broken file → none. */
import { existsSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export function loadParaphrases(): Record<string, string[]> {
  const file = fileURLToPath(new URL('./cards/paraphrases.json', import.meta.url));
  if (!existsSync(file)) return {};
  try { return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string[]>; } catch { return {}; }
}
