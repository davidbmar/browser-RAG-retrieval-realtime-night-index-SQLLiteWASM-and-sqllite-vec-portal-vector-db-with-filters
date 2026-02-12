#!/usr/bin/env node
/**
 * build_db — Nightly indexer that reads transcript JSONL, generates embeddings,
 * and produces a single SQLite DB file with chunks + vectors.
 *
 * Usage:
 *   npx tsx src/build_db.ts --input ../data --out ../web-app/public/data/transcripts.db
 */
import Database from 'better-sqlite3';
import { readFileSync, readdirSync, mkdirSync, existsSync, unlinkSync } from 'fs';
import { join, dirname, resolve } from 'path';

// ---------- types ----------
interface ChunkInput {
  id: string;
  doc_id: string;
  ts_start: number;
  ts_end: number;
  speaker: string;
  text: string;
}

// ---------- CLI args ----------
function parseArgs() {
  const args = process.argv.slice(2);
  const map: Record<string, string> = {};
  for (let i = 0; i < args.length; i++) {
    if (args[i].startsWith('--') && args[i + 1]) {
      map[args[i].slice(2)] = args[i + 1];
      i++;
    }
  }
  return {
    input:     resolve(map.input     ?? '../data'),
    out:       resolve(map.out       ?? '../web-app/public/data/transcripts.db'),
    model:     map.model             ?? 'Xenova/all-MiniLM-L6-v2',
    dim:       parseInt(map.dim      ?? '384', 10),
    batchSize: parseInt(map.batch    ?? '32',  10),
  };
}

// ---------- read JSONL ----------
function readChunks(inputPath: string): ChunkInput[] {
  const chunks: ChunkInput[] = [];
  const files = inputPath.endsWith('.jsonl')
    ? [inputPath]
    : readdirSync(inputPath).filter(f => f.endsWith('.jsonl')).map(f => join(inputPath, f));

  for (const file of files) {
    const lines = readFileSync(file, 'utf-8').split('\n');
    for (const line of lines) {
      if (line.trim()) chunks.push(JSON.parse(line));
    }
  }
  return chunks;
}

// ---------- embeddings via @xenova/transformers ----------
async function loadEmbedder(model: string) {
  // Dynamic import so the module is resolved at runtime
  const { pipeline } = await import('@xenova/transformers');
  console.log(`  Loading model ${model} (quantised ONNX) …`);
  const embedder = await pipeline('feature-extraction', model, { quantized: true });
  return embedder;
}

async function batchEmbed(
  embedder: any,
  texts: string[],
  dim: number,
  batchSize: number,
): Promise<Float32Array[]> {
  const all: Float32Array[] = [];
  for (let i = 0; i < texts.length; i += batchSize) {
    const batch = texts.slice(i, i + batchSize);
    const out = await embedder(batch, { pooling: 'mean', normalize: true });
    // out.data is a flat Float32Array of shape [batch, dim]
    for (let j = 0; j < batch.length; j++) {
      const start = j * dim;
      all.push(new Float32Array(out.data.slice(start, start + dim)));
    }
    process.stdout.write(`\r  Embedded ${Math.min(i + batchSize, texts.length)} / ${texts.length}`);
  }
  process.stdout.write('\n');
  return all;
}

// ---------- database ----------
function createSchema(db: Database.Database, dim: number, hasVec: boolean) {
  db.exec(`
    CREATE TABLE chunks (
      id       TEXT PRIMARY KEY,
      doc_id   TEXT NOT NULL,
      ts_start REAL NOT NULL,
      ts_end   REAL NOT NULL,
      speaker  TEXT NOT NULL,
      text     TEXT NOT NULL
    );

    -- Raw Float32 blobs — used by the browser (sql.js) for JS-side vector search
    CREATE TABLE chunk_embeddings (
      id        TEXT PRIMARY KEY,
      embedding BLOB NOT NULL
    );

    CREATE TABLE db_metadata (
      key   TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE INDEX idx_chunks_doc_id  ON chunks(doc_id);
    CREATE INDEX idx_chunks_speaker ON chunks(speaker);
    CREATE INDEX idx_chunks_ts      ON chunks(ts_start, ts_end);
  `);

  if (hasVec) {
    // sqlite-vec virtual table — used by the indexer for verification
    // and available to any runtime that loads the sqlite-vec extension.
    db.exec(`
      CREATE VIRTUAL TABLE vec_chunks USING vec0(
        embedding float[${dim}]
      );
      -- Map vec0 rowid → chunk id so we can join back
      CREATE TABLE vec_rowmap (
        vec_rowid INTEGER PRIMARY KEY,
        chunk_id  TEXT NOT NULL
      );
    `);
  }
}

function insertData(
  db: Database.Database,
  chunks: ChunkInput[],
  embeddings: Float32Array[],
  hasVec: boolean,
) {
  const insChunk = db.prepare(
    'INSERT INTO chunks (id, doc_id, ts_start, ts_end, speaker, text) VALUES (?,?,?,?,?,?)',
  );
  const insEmb = db.prepare(
    'INSERT INTO chunk_embeddings (id, embedding) VALUES (?,?)',
  );
  const insVec = hasVec
    ? db.prepare('INSERT INTO vec_chunks (rowid, embedding) VALUES (?,?)')
    : null;
  const insMap = hasVec
    ? db.prepare('INSERT INTO vec_rowmap (vec_rowid, chunk_id) VALUES (?,?)')
    : null;

  const tx = db.transaction(() => {
    for (let i = 0; i < chunks.length; i++) {
      const c = chunks[i];
      insChunk.run(c.id, c.doc_id, c.ts_start, c.ts_end, c.speaker, c.text);

      const buf = Buffer.from(embeddings[i].buffer);
      insEmb.run(c.id, buf);

      if (insVec && insMap) {
        const rowid = i + 1;
        insVec.run(rowid, buf);
        insMap.run(rowid, c.id);
      }
    }
  });
  tx();
}

function storeMeta(db: Database.Database, model: string, dim: number, count: number) {
  const ins = db.prepare('INSERT INTO db_metadata (key, value) VALUES (?,?)');
  ins.run('embedding_model', model);
  ins.run('embedding_dim',   String(dim));
  ins.run('chunk_count',     String(count));
  ins.run('created_at',      new Date().toISOString());
  ins.run('vectors_normalized', 'true');   // cosine sim == dot product
}

// ---------- verification ----------
function verify(db: Database.Database, embeddings: Float32Array[]) {
  console.log('\n— sqlite-vec verification —');
  const queryBuf = Buffer.from(embeddings[0].buffer);
  const rows = db.prepare(`
    SELECT v.rowid, v.distance, m.chunk_id
    FROM vec_chunks v
    JOIN vec_rowmap m ON m.vec_rowid = v.rowid
    WHERE v.embedding MATCH ?
    ORDER BY v.distance
    LIMIT 5
  `).all(queryBuf) as { rowid: number; distance: number; chunk_id: string }[];

  for (const r of rows) {
    const chunk = db.prepare('SELECT text FROM chunks WHERE id = ?').get(r.chunk_id) as any;
    console.log(`  [dist=${r.distance.toFixed(4)}] ${r.chunk_id}: ${(chunk?.text ?? '').slice(0, 80)}…`);
  }
}

// ---------- main ----------
async function main() {
  const cfg = parseArgs();
  console.log('Config:', JSON.stringify(cfg, null, 2));

  // 1. Read input
  console.log(`\nReading chunks from ${cfg.input} …`);
  const chunks = readChunks(cfg.input);
  console.log(`  ${chunks.length} chunks loaded`);
  if (!chunks.length) { console.error('No chunks found.'); process.exit(1); }

  // 2. Embed
  console.log(`\nLoading embedding model …`);
  const embedder = await loadEmbedder(cfg.model);
  console.log('Generating embeddings …');
  const embeddings = await batchEmbed(embedder, chunks.map(c => c.text), cfg.dim, cfg.batchSize);

  // 3. Create DB
  const outDir = dirname(cfg.out);
  if (!existsSync(outDir)) mkdirSync(outDir, { recursive: true });
  if (existsSync(cfg.out)) unlinkSync(cfg.out);

  const db = new Database(cfg.out);
  db.pragma('journal_mode = WAL');

  // Try loading sqlite-vec
  let hasVec = false;
  try {
    const sqliteVec = await import('sqlite-vec');
    sqliteVec.default.load(db);
    hasVec = true;
    console.log('  sqlite-vec extension loaded ✓');
  } catch {
    console.log('  sqlite-vec extension not available — skipping vec0 table');
  }

  createSchema(db, cfg.dim, hasVec);
  insertData(db, chunks, embeddings, hasVec);
  storeMeta(db, cfg.model, cfg.dim, chunks.length);

  if (hasVec) verify(db, embeddings);

  // 4. Checkpoint WAL so the DB is a single clean file for deployment
  db.pragma('journal_mode = DELETE');  // switches off WAL, checkpoints
  db.close();

  // Stats
  const size = readFileSync(cfg.out).length;
  console.log(`\n✓ Database written to ${cfg.out}`);
  console.log(`  Chunks:     ${chunks.length}`);
  console.log(`  Dimensions: ${cfg.dim}`);
  console.log(`  DB size:    ${(size / 1024).toFixed(1)} KB`);
}

main().catch(err => { console.error(err); process.exit(1); });
