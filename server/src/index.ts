import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app';
import { detectTex } from './tex';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const workspace = path.resolve(process.env.LATEXAPP_PROJECTS ?? path.join(root, 'projects'));
const port = Number(process.env.LATEXAPP_PORT ?? 3210);
mkdirSync(workspace, { recursive: true });

const tex = await detectTex();
const app = await buildApp({
  workspace,
  template: path.join(root, 'templates', 'article'),
  tex,
  origins: [5173, port].flatMap((p) => [`http://localhost:${p}`, `http://127.0.0.1:${p}`]),
});

// Loopback only: this server is not meant to be reachable from the network.
await app.listen({ host: '127.0.0.1', port });
console.log(`API on http://127.0.0.1:${port}, projects in ${workspace}`);
console.log(tex.latexmk ? `TeX Live ${tex.year}: ${tex.binDir}` : 'WARNING: latexmk not found');

for (const signal of ['SIGINT', 'SIGTERM'] as const) {
  process.once(signal, () => void app.close().then(() => process.exit(0)));
}
