// Runs the API and Vite for development, restarting the API when it changes.
// It asks the API to stop instead of killing it, so Ctrl+C and restarts still
// take their snapshot (on Windows a killed process gets no chance to).
import { spawn, spawnSync } from 'node:child_process';
import { watch } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const server = path.join(root, 'server');
const web = path.join(root, 'web');
const vite = path.join(path.dirname(createRequire(path.join(web, 'x.js')).resolve('vite/package.json')), 'bin/vite.js');

spawnSync(process.execPath, ['scripts/copy-pdfjs-assets.mjs'], { cwd: web, stdio: 'inherit' });

let api;
let stopping = false;
let restarting = false;
const front = spawn(process.execPath, [vite], { cwd: web, stdio: 'inherit' });

function startApi() {
  api = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], {
    cwd: server,
    stdio: ['inherit', 'inherit', 'inherit', 'ipc'],
  });
  api.on('exit', (code) => {
    api = undefined;
    if (restarting) {
      restarting = false;
      startApi();
    } else if (!stopping && code !== 0) {
      console.error('The API stopped. Save a file in server/src to restart it.');
    }
  });
}

function askApiToStop() {
  if (api?.connected) api.send('shutdown', () => {});
}

function stop() {
  if (stopping) return;
  stopping = true;
  restarting = false;
  askApiToStop();
  front.kill();
}

let timer;
watch(path.join(server, 'src'), { recursive: true }, () => {
  clearTimeout(timer);
  timer = setTimeout(() => {
    if (stopping) return;
    if (!api) return startApi();
    restarting = true;
    askApiToStop();
  }, 200);
}).unref();

for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP', 'SIGBREAK']) process.on(signal, stop);
front.on('exit', stop);
startApi();
