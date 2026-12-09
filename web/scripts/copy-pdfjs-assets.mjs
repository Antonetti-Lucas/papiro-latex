// pdf.js loads these at runtime; serving our own copies keeps the app offline.
import { cpSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const source = path.dirname(createRequire(import.meta.url).resolve('pdfjs-dist/package.json'));
const target = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public/pdfjs');

rmSync(target, { recursive: true, force: true });
for (const folder of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) {
  cpSync(path.join(source, folder), path.join(target, folder), { recursive: true });
}
