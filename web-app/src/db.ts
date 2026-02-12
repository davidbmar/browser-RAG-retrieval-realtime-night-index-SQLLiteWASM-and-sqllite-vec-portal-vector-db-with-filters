/**
 * db.ts — Load SQLite WASM, fetch the database file, cache it in IndexedDB.
 */
import initSqlJs, { type Database as SqlJsDatabase } from 'sql.js';

const IDB_NAME    = 'vector-db-cache';
const IDB_VERSION = 1;
const STORE       = 'files';
const CACHE_KEY   = 'transcripts-db';
const DB_URL      = '/data/transcripts.db';

let db: SqlJsDatabase | null = null;

// ── IndexedDB helpers ────────────────────────────────────────
function openIDB(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(IDB_NAME, IDB_VERSION);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet(key: string): Promise<ArrayBuffer | null> {
  const idb = await openIDB();
  return new Promise((resolve, reject) => {
    const tx  = idb.transaction(STORE, 'readonly');
    const req = tx.objectStore(STORE).get(key);
    req.onsuccess = () => resolve(req.result ?? null);
    req.onerror   = () => reject(req.error);
  });
}

async function idbSet(key: string, val: ArrayBuffer): Promise<void> {
  const idb = await openIDB();
  return new Promise((resolve, reject) => {
    const tx  = idb.transaction(STORE, 'readwrite');
    const req = tx.objectStore(STORE).put(val, key);
    req.onsuccess = () => resolve();
    req.onerror   = () => reject(req.error);
  });
}

// ── Public API ───────────────────────────────────────────────
export async function initDB(
  onStatus?: (msg: string) => void,
): Promise<SqlJsDatabase> {
  onStatus?.('Initializing SQL.js WASM…');
  const SQL = await initSqlJs({ locateFile: () => '/sql-wasm.wasm' });

  onStatus?.('Checking IndexedDB cache…');
  let buf = await idbGet(CACHE_KEY);

  if (!buf) {
    onStatus?.('Fetching transcripts.db…');
    const res = await fetch(DB_URL);
    if (!res.ok) throw new Error(`Fetch failed: ${res.status}`);
    buf = await res.arrayBuffer();
    onStatus?.('Caching in IndexedDB…');
    await idbSet(CACHE_KEY, buf);
  } else {
    onStatus?.('Loaded DB from cache');
  }

  onStatus?.('Opening database…');
  db = new SQL.Database(new Uint8Array(buf));
  return db;
}

export function getDB(): SqlJsDatabase {
  if (!db) throw new Error('DB not initialised');
  return db;
}

/** Force re-download (e.g. after a nightly rebuild). */
export async function invalidateCache(): Promise<void> {
  const idb = await openIDB();
  return new Promise((resolve, reject) => {
    const tx  = idb.transaction(STORE, 'readwrite');
    const req = tx.objectStore(STORE).delete(CACHE_KEY);
    req.onsuccess = () => resolve();
    req.onerror   = () => reject(req.error);
  });
}

// ── Query helpers ────────────────────────────────────────────
export function getDocIds(): string[] {
  if (!db) return [];
  const r = db.exec('SELECT DISTINCT doc_id FROM chunks ORDER BY doc_id');
  return r.length ? r[0].values.map(v => v[0] as string) : [];
}

export function getSpeakers(): string[] {
  if (!db) return [];
  const r = db.exec('SELECT DISTINCT speaker FROM chunks ORDER BY speaker');
  return r.length ? r[0].values.map(v => v[0] as string) : [];
}

export function getTimeRange(): { min: number; max: number } {
  if (!db) return { min: 0, max: 0 };
  const r = db.exec('SELECT MIN(ts_start), MAX(ts_end) FROM chunks');
  if (!r.length) return { min: 0, max: 0 };
  return { min: r[0].values[0][0] as number, max: r[0].values[0][1] as number };
}

export function getChunkCount(): number {
  if (!db) return 0;
  const r = db.exec('SELECT COUNT(*) FROM chunks');
  return r.length ? (r[0].values[0][0] as number) : 0;
}

export function getMetadata(): Record<string, string> {
  if (!db) return {};
  const r = db.exec('SELECT key, value FROM db_metadata');
  if (!r.length) return {};
  const m: Record<string, string> = {};
  for (const row of r[0].values) m[row[0] as string] = row[1] as string;
  return m;
}
