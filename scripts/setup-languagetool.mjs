// One-time setup for the offline spelling and grammar check.
// Downloads the official LanguageTool stable release (about 250 MB unpacked, no n-gram data)
// into tools/languagetool/. Run it only when you want the check: npm run setup:languagetool
//
//   node scripts/setup-languagetool.mjs            download from languagetool.org, then unpack
//   node scripts/setup-languagetool.mjs --from f.zip   unpack a zip you already have
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

const URL_STABLE = 'https://languagetool.org/download/LanguageTool-stable.zip';
const root = path.resolve(import.meta.dirname, '..');
const target = path.join(root, 'tools', 'languagetool');
const yauzl = createRequire(path.join(root, 'server', 'x.js'))('yauzl');

const from = process.argv.includes('--from') ? process.argv[process.argv.indexOf('--from') + 1] : null;

async function download() {
  const folder = mkdtempSync(path.join(os.tmpdir(), 'papiro-lt-'));
  const file = path.join(folder, 'LanguageTool-stable.zip');
  console.log(`Downloading ${URL_STABLE}`);
  const response = await fetch(URL_STABLE);
  if (!response.ok || !response.body) throw new Error(`Download failed: HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), createWriteStream(file));
  return { file, cleanup: () => rmSync(folder, { recursive: true, force: true }) };
}

function unpack(zipFile) {
  mkdirSync(target, { recursive: true });
  const realTarget = path.resolve(target);
  return new Promise((resolve, reject) => {
    yauzl.open(zipFile, { lazyEntries: true }, (error, zip) => {
      if (error) return reject(error);
      let count = 0;
      zip.on('error', reject);
      zip.on('end', () => resolve(count));
      zip.on('entry', (entry) => {
        const out = path.resolve(realTarget, entry.fileName);
        // Zip-slip guard: nothing may land outside tools/languagetool.
        if (out !== realTarget && !out.startsWith(realTarget + path.sep)) return reject(new Error(`Unsafe path in zip: ${entry.fileName}`));
        if (entry.fileName.endsWith('/')) {
          mkdirSync(out, { recursive: true });
          return zip.readEntry();
        }
        mkdirSync(path.dirname(out), { recursive: true });
        zip.openReadStream(entry, (failure, stream) => {
          if (failure) return reject(failure);
          pipeline(stream, createWriteStream(out)).then(() => {
            count++;
            zip.readEntry();
          }, reject);
        });
      });
      zip.readEntry();
    });
  });
}

let cleanup = () => {};
try {
  let file = from;
  if (!file) ({ file, cleanup } = await download());
  else if (!existsSync(file)) throw new Error(`No such file: ${file}`);
  console.log(`Unpacking into ${target}`);
  const count = await unpack(file);
  console.log(`Done: ${count} files. Start the app and switch on "Spelling and grammar" in the editor toolbar.`);
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  cleanup();
}
