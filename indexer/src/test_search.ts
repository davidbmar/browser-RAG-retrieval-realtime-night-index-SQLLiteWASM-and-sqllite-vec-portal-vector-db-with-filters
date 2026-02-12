#!/usr/bin/env node
/**
 * Deterministic search test — runs queries against the built DB
 * and prints top-5 results using the same BLOB-based cosine search
 * the browser uses (no sqlite-vec required).
 */
import Database from 'better-sqlite3';
import { resolve } from 'path';

const DB_PATH = resolve(process.argv[2] ?? '../web-app/public/data/transcripts.db');

function dotProduct(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

function embeddingFromBlob(buf: Buffer): Float32Array {
  // Safe copy to guarantee 4-byte alignment
  const out = new Float32Array(buf.byteLength / 4);
  new Uint8Array(out.buffer).set(new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength));
  return out;
}

interface Row { id: string; text: string; speaker: string; doc_id: string; embedding: Buffer }

async function main() {
  const db = new Database(DB_PATH, { readonly: true });

  // Load embedding model
  const { pipeline } = await import('@xenova/transformers');
  const embedder = await pipeline('feature-extraction', 'Xenova/all-MiniLM-L6-v2', { quantized: true });

  // Load all embeddings
  const rows = db.prepare(`
    SELECT e.id, e.embedding, c.text, c.speaker, c.doc_id
    FROM chunk_embeddings e
    JOIN chunks c ON c.id = e.id
  `).all() as Row[];

  const index = rows.map(r => ({
    ...r,
    vec: embeddingFromBlob(r.embedding),
  }));

  // Run test queries
  const queries = [
    'quarterly revenue numbers',
    'deployment pipeline and rollback strategy',
    'memory leak fix in WebSocket',
    'embedding model accuracy comparison',
    'customer feedback from beta program',
  ];

  for (const q of queries) {
    const out = await embedder(q, { pooling: 'mean', normalize: true });
    const qvec = new Float32Array(out.data as Float32Array);

    const scored = index
      .map(r => ({ id: r.id, speaker: r.speaker, doc_id: r.doc_id, text: r.text, score: dotProduct(qvec, r.vec) }))
      .sort((a, b) => b.score - a.score)
      .slice(0, 5);

    console.log(`\n— Query: "${q}" —`);
    for (const r of scored) {
      console.log(`  [${r.score.toFixed(4)}] ${r.doc_id} | ${r.speaker}: ${r.text.slice(0, 90)}…`);
    }
  }
  db.close();
}

main().catch(err => { console.error(err); process.exit(1); });
