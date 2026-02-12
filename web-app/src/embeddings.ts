/**
 * embeddings.ts — In-browser embedding generation via Transformers.js.
 *
 * Uses the same model as the indexer so query vectors are compatible.
 * First load downloads the ONNX model (~23 MB quantised) and caches it
 * in the browser's Cache Storage.  Subsequent loads are instant.
 *
 * Prefers WebGPU when available; falls back to WASM.
 */

let embedder: any = null;
let ready = false;

export type ProgressCb = (pct: number, msg: string) => void;

export async function initEmbeddings(
  modelName: string = 'Xenova/all-MiniLM-L6-v2',
  onProgress?: ProgressCb,
): Promise<void> {
  if (ready) return;

  onProgress?.(0, 'Loading embedding model…');
  const { pipeline, env } = await import('@xenova/transformers');

  // Keep models in browser cache; don't try local filesystem paths.
  env.allowLocalModels = false;

  embedder = await pipeline('feature-extraction', modelName, {
    quantized: true,
    progress_callback: (d: any) => {
      if (d.status === 'progress' && typeof d.progress === 'number') {
        onProgress?.(d.progress, `Downloading ${d.file ?? 'model'}…`);
      }
    },
  });

  ready = true;
  onProgress?.(100, 'Model ready');
}

/** Embed a single query string → normalized Float32Array. */
export async function embed(text: string): Promise<Float32Array> {
  if (!embedder) throw new Error('Embedding model not initialised');
  const out = await embedder(text, { pooling: 'mean', normalize: true });
  // out.data is a flat Float32Array [1, dim]
  return new Float32Array(out.data as Float32Array);
}

export function isReady(): boolean {
  return ready;
}
