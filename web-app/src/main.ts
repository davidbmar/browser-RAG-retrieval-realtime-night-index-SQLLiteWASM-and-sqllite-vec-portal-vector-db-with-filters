/**
 * main.ts — Entry point.  Wires up DB → embeddings → search → UI.
 */
import './style.css';
import { initDB, getDB, getDocIds, getSpeakers, getTimeRange, getChunkCount, getMetadata, invalidateCache } from './db';
import { initEmbeddings, embed } from './embeddings';
import { search, loadEmbeddings, type SearchFilters, type SearchResult } from './search';

// ── DOM refs ─────────────────────────────────────────────────
const $status        = document.getElementById('status')!;
const $query         = document.getElementById('query')      as HTMLInputElement;
const $searchBtn     = document.getElementById('search-btn') as HTMLButtonElement;
const $filterDoc     = document.getElementById('filter-doc')     as HTMLSelectElement;
const $filterSpeaker = document.getElementById('filter-speaker') as HTMLSelectElement;
const $filterTime    = document.getElementById('filter-time')    as HTMLSelectElement;
const $topK          = document.getElementById('top-k')          as HTMLSelectElement;
const $results       = document.getElementById('results')!;
const $dbInfo        = document.getElementById('db-info')!;

// ── Helpers ──────────────────────────────────────────────────
function setStatus(msg: string, type: 'loading' | 'ready' | 'error' = 'loading') {
  $status.textContent = msg;
  $status.className   = `status ${type}`;
}

function fmtTime(sec: number): string {
  const m = Math.floor(sec / 60);
  const s = Math.floor(sec % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

function populateSelect(el: HTMLSelectElement, values: string[]) {
  for (const v of values) {
    const opt = document.createElement('option');
    opt.value = opt.textContent = v;
    el.appendChild(opt);
  }
}

function renderResults(results: SearchResult[], ms: number) {
  if (!results.length) {
    $results.innerHTML = '<p class="empty">No results found.</p>';
    return;
  }
  const hdr = `<div class="results-header">${results.length} result${results.length > 1 ? 's' : ''} in ${ms.toFixed(1)} ms</div>`;
  const cards = results.map(r => `
    <div class="result-card">
      <div class="result-meta">
        <span class="score">${r.score.toFixed(4)}</span>
        <span>${r.doc_id}</span>
        <span>${r.speaker}</span>
        <span>${fmtTime(r.ts_start)} – ${fmtTime(r.ts_end)}</span>
      </div>
      <div class="result-text">${escHtml(r.text)}</div>
    </div>`).join('');
  $results.innerHTML = hdr + cards;
}

function escHtml(s: string): string {
  return s.replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;');
}

// ── Search handler ───────────────────────────────────────────
async function handleSearch() {
  const q = $query.value.trim();
  if (!q) return;

  $searchBtn.disabled    = true;
  $searchBtn.textContent = 'Searching…';

  try {
    const db = getDB();

    // Embed query
    const t0  = performance.now();
    const qvec = await embed(q);
    const tEmbed = performance.now() - t0;

    // Filters
    const filters: SearchFilters = {};
    if ($filterDoc.value)     filters.doc_id  = $filterDoc.value;
    if ($filterSpeaker.value) filters.speaker = $filterSpeaker.value;
    if ($filterTime.value) {
      const range = getTimeRange();
      const window = parseInt($filterTime.value);
      filters.ts_start = range.max - window;
      filters.ts_end   = range.max;
    }

    const topK = parseInt($topK.value);

    // Vector search
    const t1 = performance.now();
    const results = search(db, qvec, filters, topK);
    const tSearch = performance.now() - t1;

    setStatus(
      `Embed ${tEmbed.toFixed(0)} ms · Search ${tSearch.toFixed(1)} ms · ${getChunkCount()} chunks`,
      'ready',
    );
    renderResults(results, tSearch);
  } catch (err) {
    setStatus(`Error: ${err}`, 'error');
    console.error(err);
  } finally {
    $searchBtn.disabled    = false;
    $searchBtn.textContent = 'Search';
  }
}

// ── Init ─────────────────────────────────────────────────────
async function init() {
  try {
    // 1. SQLite
    const db = await initDB(msg => setStatus(msg));

    // 2. Embeddings into memory
    setStatus('Loading embeddings into memory…');
    const n = loadEmbeddings(db);

    // 3. Populate filter drop-downs
    populateSelect($filterDoc,     getDocIds());
    populateSelect($filterSpeaker, getSpeakers());

    // 4. DB info footer
    const meta = getMetadata();
    $dbInfo.textContent = `Model: ${meta.embedding_model ?? '?'} · Dim: ${meta.embedding_dim ?? '?'} · Chunks: ${n} · Built: ${meta.created_at ?? '?'}`;

    // 5. Load embedding model
    setStatus(`Loading model: ${meta.embedding_model ?? 'Xenova/all-MiniLM-L6-v2'}…`);
    await initEmbeddings(meta.embedding_model, (pct, msg) => {
      setStatus(`${msg} (${pct.toFixed(0)}%)`);
    });

    // Ready!
    $searchBtn.disabled = false;
    setStatus(`Ready · ${n} chunks loaded`, 'ready');
  } catch (err) {
    setStatus(`Init error: ${err}`, 'error');
    console.error(err);
  }
}

// ── Events ───────────────────────────────────────────────────
$searchBtn.addEventListener('click', handleSearch);
$query.addEventListener('keydown', e => { if (e.key === 'Enter') handleSearch(); });

// Ctrl/Cmd-Shift-R = force re-download DB
window.addEventListener('keydown', async (e) => {
  if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key === 'R') {
    e.preventDefault();
    await invalidateCache();
    location.reload();
  }
});

init();
