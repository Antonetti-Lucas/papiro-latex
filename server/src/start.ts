import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildApp } from './app';
import { detectTex } from './tex';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

/** Starts the API; with `webRoot` it also serves the built front end. */
export async function startServer({ port, webRoot, trash }: { port: number; webRoot?: string; trash?: (dir: string) => Promise<void> }) {
  const workspace = path.resolve(process.env.LATEXAPP_PROJECTS ?? path.join(root, 'projects'));
  mkdirSync(workspace, { recursive: true });

  const tex = await detectTex();
  const app = await buildApp({
    workspace,
    template: path.join(root, 'templates', 'article'),
    tex,
    webRoot,
    trash,
    languagetool: { defaultDir: path.join(root, 'tools', 'languagetool') },
    origins: [5173, port].flatMap((p) => [`http://localhost:${p}`, `http://127.0.0.1:${p}`]),
  });

  // Loopback only: this server is not meant to be reachable from the network.
  await app.listen({ host: '127.0.0.1', port });
  console.log(`API on http://127.0.0.1:${port}, projects in ${workspace}`);
  console.log(tex.latexmk ? `TeX Live ${tex.year}: ${tex.binDir}` : 'WARNING: latexmk not found');
  return app;
}
