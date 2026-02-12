# browser-RAG-retrieval-realtime-night-index-SQLLiteWASM-and-sqllite-vec-portal-vector-db-with-filters

A fully offline, in-browser vector database for real-time transcription RAG retrieval using **SQLite WASM** + **sqlite-vec**.

No external APIs at query time. One SQLite file holds everything — transcript chunks, metadata, and 384-dimensional embeddings. The browser loads it once, caches it in IndexedDB, and runs sub-millisecond vector similarity search with metadata filters entirely client-side.

## Screenshots

### Semantic search — unfiltered

![Search results for "quarterly revenue numbers"](docs/search-results.png)

Top-k vector search across all 35 transcript chunks. The highest-ranked result (0.5577) is Bob discussing Q4 revenue — a direct semantic match. Embedding took 18 ms; search took 1.3 ms.

### Filtered search — by document + speaker

![Filtered search for "authentication and security" scoped to standup doc](docs/filtered-search.png)

Same query pipeline, but SQL metadata filters restrict candidates to a single document (`standup-2024-01-16`). Only chunks from that doc are scored. Search dropped to 0.3 ms.

---

## How It Works

```
 OFFLINE / NIGHTLY                          BROWSER (fully offline after first load)
┌────────────────────────┐                 ┌──────────────────────────────────────┐
│ JSONL ──▶ Indexer ──▶ │  transcripts.db  │ sql.js WASM  ──▶  SQLite DB        │
│  chunks    (Node.js)   │  (single file)  │ + IndexedDB       (chunks + blobs)  │
│  + embeddings via      │ ═══════════════▶│                                      │
│  all-MiniLM-L6-v2     │                 │ Transformers.js ──▶ query embedding  │
│  + sqlite-vec vec0     │                 │ (WASM / WebGPU)                      │
└────────────────────────┘                 │                                      │
                                           │ JS dot-product ──▶ top-k results    │
                                           │ + SQL metadata filters               │
                                           └──────────────────────────────────────┘
```

| Component | Tech | Purpose |
|---|---|---|
| Indexer | Node.js, `better-sqlite3`, `sqlite-vec`, `@xenova/transformers` | Reads JSONL transcripts, generates 384-dim embeddings, writes single SQLite DB |
| Browser | Vite + TypeScript, `sql.js` (WASM), `@xenova/transformers` | Loads DB, computes query embeddings client-side, vector search + SQL filters |
| Cache | IndexedDB | Caches DB after first fetch; fully offline on subsequent loads |

---

## Getting Started

### Prerequisites

- **Node.js >= 18** and **npm**
- ~200 MB disk for model caches (downloaded once, reused)

### 1. Clone and install

```bash
git clone <repo-url>
cd browser-RAG-retrieval-realtime-night-index-SQLLiteWASM-and-sqllite-vec-portal-vector-db-with-filters

# Install indexer deps (better-sqlite3, sqlite-vec, transformers)
cd indexer && npm install && cd ..

# Install web app deps (sql.js, transformers, vite)
cd web-app && npm install && cd ..
```

### 2. Build the database

The sample dataset (`data/sample.jsonl`) includes 35 transcript chunks across two meetings with six speakers.

```bash
# From project root:
./build_db --input ./data --out ./web-app/public/data/transcripts.db
```

First run downloads the ONNX model (~23 MB, cached afterwards). Output:

```
Reading chunks from ./data …
  35 chunks loaded
Generating embeddings …
  Embedded 35 / 35
✓ Database written to ./web-app/public/data/transcripts.db
  Chunks:     35
  Dimensions: 384
  DB size:    124.0 KB
```

### 3. Launch the web app

```bash
cd web-app
npm run dev
```

Open **http://localhost:5173**. The app will:

1. Load sql.js WASM and open `transcripts.db` from the server
2. Cache the DB in IndexedDB (instant on subsequent loads)
3. Pre-load all embedding BLOBs into a `Map<id, Float32Array>`
4. Download the embedding model into browser Cache Storage (first time only, ~23 MB)
5. Enable the search box — type a query and hit Enter

### 4. Run the deterministic search test

```bash
cd indexer
npx tsx src/test_search.ts
```

Runs five hardcoded queries against the DB using the same BLOB-based cosine search the browser uses, and prints top-5 results for each.

---

## Using Your Own Data

### JSONL input format

Each line is a JSON object:

```json
{
  "id": "chunk-001",
  "doc_id": "meeting-2024-01-15",
  "ts_start": 0.0,
  "ts_end": 18.2,
  "speaker": "Alice",
  "text": "Good morning everyone. Let's kick off the quarterly review."
}
```

| Field | Description |
|---|---|
| `id` | Unique chunk identifier |
| `doc_id` | Groups chunks into documents (populates the Document filter) |
| `ts_start` / `ts_end` | Timestamp in seconds from start of recording |
| `speaker` | Speaker label from diarization (populates the Speaker filter) |
| `text` | Transcript text to embed and search |

### CLI reference

```
./build_db [options]

  --input  <path>   Directory of .jsonl files or single file  (default: ./data)
  --out    <path>   Output SQLite DB path                      (default: ./web-app/public/data/transcripts.db)
  --model  <name>   HuggingFace model ID                       (default: Xenova/all-MiniLM-L6-v2)
  --dim    <int>    Embedding dimensions                       (default: 384)
  --batch  <int>    Batch size for embedding generation         (default: 32)
```

---

## Nightly / Incremental Updates

1. Add new transcript JSONL files to `data/`.
2. Re-run the indexer (it rebuilds the DB from scratch):
   ```bash
   ./build_db --input ./data --out ./web-app/public/data/transcripts.db
   ```
3. Deploy the updated `transcripts.db` to your static file host.
4. Browser users get the new DB on their next visit. To force a refresh, press **Cmd+Shift+R** (clears IndexedDB cache and reloads).

For true incremental updates, extend the indexer to `INSERT OR IGNORE` new chunks into the existing DB rather than rebuilding.

---

## Database Schema

```sql
-- Transcript chunks with metadata
CREATE TABLE chunks (
  id       TEXT PRIMARY KEY,
  doc_id   TEXT NOT NULL,
  ts_start REAL NOT NULL,
  ts_end   REAL NOT NULL,
  speaker  TEXT NOT NULL,
  text     TEXT NOT NULL
);

-- Embedding BLOBs (Float32 little-endian, 384 x 4 = 1536 bytes each)
CREATE TABLE chunk_embeddings (
  id        TEXT PRIMARY KEY,
  embedding BLOB NOT NULL
);

-- Key-value metadata (model name, dim, created_at, etc.)
CREATE TABLE db_metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Fast filter indexes
CREATE INDEX idx_chunks_doc_id  ON chunks(doc_id);
CREATE INDEX idx_chunks_speaker ON chunks(speaker);
CREATE INDEX idx_chunks_ts      ON chunks(ts_start, ts_end);

-- sqlite-vec virtual table (created when extension is available in the indexer)
CREATE VIRTUAL TABLE vec_chunks USING vec0(embedding float[384]);
CREATE TABLE vec_rowmap (vec_rowid INTEGER PRIMARY KEY, chunk_id TEXT NOT NULL);
```

The `vec_chunks` / `vec_rowmap` tables are created by the indexer when `sqlite-vec` is installed and are used for verification. The browser ignores them — sql.js doesn't load the sqlite-vec extension — and instead reads raw BLOBs from `chunk_embeddings` for JS-side vector search.

---

## Embedding Normalisation

All embeddings are **L2-normalised** at index time (`normalize: true` in the Transformers.js pipeline). This means:

- **Cosine similarity** reduces to a simple **dot product** — no division needed at query time.
- sqlite-vec's default L2 distance and cosine similarity produce equivalent orderings for unit vectors.
- The browser computes `dot(query, doc)` and sorts descending.

---

## Performance

| Metric | Value |
|---|---|
| Embedding latency (browser, WASM) | ~4–80 ms per query |
| Embedding latency (browser, WebGPU) | ~5–15 ms per query |
| Vector search, 35 chunks | < 1 ms |
| Vector search, 10 k chunks | ~3–5 ms |
| Vector search, 50 k chunks | ~15–25 ms |
| DB file size per chunk | ~1.6 KB (metadata + 1536-byte embedding) |
| Model download | ~23 MB (quantised ONNX, cached in browser) |
| sql.js WASM binary | ~1.2 MB |

### Scaling limits

- **< 50 k chunks** — brute-force dot product is fast enough.
- **50 k–200 k** — pre-filter aggressively via SQL, then score the smaller candidate set.
- **> 200 k** — use sqlite-vec's IVF index or shard by doc_id.

---

## Project Structure

```
.
├── build_db                # Root CLI wrapper (bash)
├── data/
│   └── sample.jsonl        # 35 sample transcript chunks, 2 docs, 6 speakers
├── docs/
│   ├── search-results.png  # Screenshot: unfiltered search
│   └── filtered-search.png # Screenshot: filtered search
├── indexer/
│   ├── package.json
│   ├── tsconfig.json
│   └── src/
│       ├── build_db.ts     # Nightly indexer CLI
│       └── test_search.ts  # Deterministic search test
├── web-app/
│   ├── package.json
│   ├── vite.config.ts
│   ├── index.html
│   ├── scripts/
│   │   └── copy-wasm.js    # postinstall: copies sql-wasm.wasm to public/
│   ├── public/
│   │   ├── data/           # transcripts.db goes here
│   │   └── sql-wasm.wasm   # sql.js WASM binary (copied by postinstall)
│   └── src/
│       ├── main.ts         # Entry point, UI wiring, event handlers
│       ├── db.ts           # sql.js WASM init + IndexedDB cache
│       ├── embeddings.ts   # Transformers.js wrapper (WebGPU / WASM)
│       ├── search.ts       # Vector search: SQL filters + JS dot product
│       └── style.css
├── shared/
│   └── types.ts            # Common TypeScript interfaces
└── README.md
```

---

## License

MIT
