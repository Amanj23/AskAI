import { createRetriever, type Embedder, type Registry, type Retriever } from '@askai/core';
import { createRegistry, loadParaphrases } from '@askai/catalog';

export { loadParaphrases };

export async function realRetriever(embedder: Embedder | null | undefined): Promise<Retriever> {
  return createRetriever({ registry: createRegistry() as unknown as Registry<unknown>, paraphrases: loadParaphrases(), embedder });
}

export const OBVIOUS_QUERIES: { q: string; any: string[] }[] = [
  { q: 'void this invoice', any: ['M28.A09'] },
  { q: 'book a meeting with John next tuesday', any: ['M21.A01'] },
  { q: "who hasn't replied to us", any: ['M11.A10', 'M03.A03'] },
  { q: "deactivate Rahul's account", any: ['M48.A07'] },
];

export const pct = (xs: number[], p: number): number => {
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] ?? 0;
};
