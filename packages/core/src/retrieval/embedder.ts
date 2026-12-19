import type { Embedder } from './types.ts';

export const BGE_MODEL = 'Xenova/bge-small-en-v1.5';
export const BGE_QUERY_PREFIX = 'Represent this sentence for searching relevant passages: ';

/** Local transformers.js embedder (q8 ONNX, mean pooling, normalised). Model loads lazily on first use. */
export function createTransformersEmbedder(model: string = BGE_MODEL): Embedder {
  type Extractor = (t: string[], o: { pooling: 'mean'; normalize: boolean }) => Promise<{ data: Float32Array; dims: number[] }>;
  let pipe: Promise<Extractor> | undefined;
  const load = (): Promise<Extractor> => {
    pipe ??= import('@huggingface/transformers').then(
      async (tf) => (await tf.pipeline('feature-extraction', model, { dtype: 'q8' })) as unknown as Extractor,
    );
    return pipe;
  };
  return {
    id: `${model}:q8`,
    queryPrefix: BGE_QUERY_PREFIX,
    async embed(texts) {
      if (texts.length === 0) return [];
      const extract = await load();
      const out: Float32Array[] = [];
      const batch = 32;
      for (let i = 0; i < texts.length; i += batch) {
        const t = await extract(texts.slice(i, i + batch), { pooling: 'mean', normalize: true });
        const dim = t.dims[t.dims.length - 1] ?? 0;
        for (let j = 0; j < t.dims[0]!; j++) out.push(Float32Array.from(t.data.subarray(j * dim, (j + 1) * dim)));
      }
      return out;
    },
  };
}
