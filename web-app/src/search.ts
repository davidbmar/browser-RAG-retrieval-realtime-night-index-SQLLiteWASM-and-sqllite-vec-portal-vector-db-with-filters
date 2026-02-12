/**
 * search.ts — Vector similarity search over SQLite BLOB embeddings.
 *
 * Strategy:
 *  1. On DB load, all embeddings are read into a Map<id, Float32Array>.
 *  2. At query time, SQL filters narrow candidate chunk IDs.
 *  3. Dot-product scores are computed in JS (vectors are L2-normalised at
 *     index time, so dot product == cosine similarity).
 *  4. Top-k results returned.
 *
 * For datasets up to ~50 k chunks this runs in single-digit milliseconds
 * on any modern browser.  Beyond that, consider pre-filtering or ANN.
 */
import type { Database as SqlJsDatabase } from 'sql.js';

export interface SearchResult {
  id: string;
  doc_id: string;
  ts_start: number;
  ts_end: number;
  speaker: string;
  text: string;
  score: number;
}

export interface SearchFilters {
  doc_id?: string;
  speaker?: string;
  ts_start?: number;
  ts_end?: number;
}

// ── Embedding cache ──────────────────────────────────────────
const embeddingMap = new Map<string, Float32Array>();

/** Pre-load every embedding BLOB into a typed-array map. */
export function loadEmbeddings(db: SqlJsDatabase): number {
  embeddingMap.clear();
  const r = db.exec('SELECT id, embedding FROM chunk_embeddings');
  if (!r.length) return 0;

  for (const row of r[0].values) {
    const id   = row[0] as string;
    const blob = row[1] as Uint8Array;
    // Safe copy to guarantee 4-byte alignment
    const f32  = new Float32Array(blob.byteLength / 4);
    new Uint8Array(f32.buffer).set(blob);
    embeddingMap.set(id, f32);
  }
  return embeddingMap.size;
}

// ── Dot product (== cosine sim for unit vectors) ─────────────
function dot(a: Float32Array, b: Float32Array): number {
  let s = 0;
  for (let i = 0; i < a.length; i++) s += a[i] * b[i];
  return s;
}

// ── Search ───────────────────────────────────────────────────
export function search(
  db: SqlJsDatabase,
  queryVec: Float32Array,
  filters: SearchFilters,
  topK = 10,
): SearchResult[] {
  // 1. Build filter SQL
  let sql = 'SELECT id, doc_id, ts_start, ts_end, speaker, text FROM chunks WHERE 1=1';
  const params: (string | number)[] = [];

  if (filters.doc_id) {
    sql += ' AND doc_id = ?';
    params.push(filters.doc_id);
  }
  if (filters.speaker) {
    sql += ' AND speaker = ?';
    params.push(filters.speaker);
  }
  if (filters.ts_start != null) {
    sql += ' AND ts_end >= ?';   // chunk overlaps the window start
    params.push(filters.ts_start);
  }
  if (filters.ts_end != null) {
    sql += ' AND ts_start <= ?'; // chunk overlaps the window end
    params.push(filters.ts_end);
  }

  // 2. Execute filter query
  const stmt = db.prepare(sql);
  if (params.length) stmt.bind(params);

  const candidates: SearchResult[] = [];
  while (stmt.step()) {
    const r   = stmt.getAsObject();
    const id  = r.id as string;
    const vec = embeddingMap.get(id);
    if (!vec) continue;

    candidates.push({
      id,
      doc_id:   r.doc_id   as string,
      ts_start: r.ts_start as number,
      ts_end:   r.ts_end   as number,
      speaker:  r.speaker  as string,
      text:     r.text     as string,
      score:    dot(queryVec, vec),
    });
  }
  stmt.free();

  // 3. Sort descending by score, return top-k
  candidates.sort((a, b) => b.score - a.score);
  return candidates.slice(0, topK);
}
