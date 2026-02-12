// postinstall: copy sql.js WASM binary to public/ so it can be served as a static asset
import { cpSync, mkdirSync } from 'fs';
import { resolve, dirname } from 'path';
import { fileURLToPath } from 'url';

const __dirname = dirname(fileURLToPath(import.meta.url));
const src = resolve(__dirname, '../node_modules/sql.js/dist/sql-wasm.wasm');
const dst = resolve(__dirname, '../public/sql-wasm.wasm');

try {
  mkdirSync(dirname(dst), { recursive: true });
  cpSync(src, dst);
  console.log('✓ Copied sql-wasm.wasm → public/');
} catch (e) {
  console.warn('⚠ Could not copy sql-wasm.wasm:', e.message);
}
