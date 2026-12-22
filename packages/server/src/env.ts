export function parseEmbeddings(value: string | undefined): 'local' | 'none' {
  if (!value || value === 'local') return 'local';
  if (value === 'none') return 'none';
  throw new Error(`embeddings must be "local" or "none", got "${value}"`);
}
