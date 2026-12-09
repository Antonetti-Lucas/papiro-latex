import { createReadStream, existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import { CompileManager, type CompileEvent, type CompileOptions } from './compile';
import { HttpError, resolveUserPath } from './paths';
import { createProject, fileTree, listProjects, projectDir, readConfig, updateConfig } from './projects';
import type { TexInstall } from './tex';

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);
const UPLOAD_TYPES = /(\.(png|jpe?g|gif|pdf|eps|svg|bib|bst|tex|sty|cls|txt|csv|tsv|dat|otf|ttf)|^\.?latexmkrc)$/i;
const MIME: Record<string, string> = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif',
  '.svg': 'image/svg+xml', '.pdf': 'application/pdf',
};

// The page may only load what this machine serves, so the app stays offline.
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "worker-src 'self' blob:",
  "connect-src 'self'",
].join('; ');

export interface AppOptions {
  /** Folder with the built front end; omitted when Vite serves it. */
  webRoot?: string;
  workspace: string;
  template: string;
  tex: TexInstall;
  /** Browser origins allowed to call the API. */
  origins: string[];
}

type IdParams = { Params: { id: string } };
type PathQuery = IdParams & { Querystring: { path?: string } };

export async function buildApp({ workspace, template, tex, origins, webRoot }: AppOptions) {
  const app = Fastify({ bodyLimit: 20 * 1024 * 1024 });
  const sockets = new Set<{ send(data: string): void }>();
  const compiler = new CompileManager(tex, (event: CompileEvent) => {
    for (const socket of sockets) socket.send(JSON.stringify(event));
  });

  // Other web pages must not be able to drive a server that compiles TeX.
  // Host blocks DNS rebinding; Origin blocks cross-site requests and sockets.
  app.addHook('onRequest', async (request) => {
    const host = (request.headers.host ?? '').replace(/:\d+$/, '');
    const origin = request.headers.origin;
    if (!LOCAL_HOSTS.has(host) || (origin !== undefined && !origins.includes(origin))) {
      throw new HttpError(403, 'Forbidden');
    }
  });
  app.addHook('onClose', () => compiler.stopAll());

  await app.register(multipart, { limits: { fileSize: 100 * 1024 * 1024 } });
  await app.register(websocket);
  if (webRoot) {
    await app.register(fastifyStatic, {
      root: webRoot,
      setHeaders: (reply) => void reply.header('Content-Security-Policy', CSP),
    });
  }
  app.get('/ws', { websocket: true }, (socket) => {
    sockets.add(socket);
    socket.on('close', () => sockets.delete(socket));
  });

  const dirOf = (id: string) => projectDir(workspace, id);
  const entry = async (id: string, rel: unknown) => resolveUserPath(await dirOf(id), rel);

  app.get('/api/projects', () => listProjects(workspace));

  app.post<{ Body: { name?: string } }>('/api/projects', async (request, reply) => {
    const id = await createProject(workspace, request.body?.name, template, tex.year);
    return reply.code(201).send({ id });
  });

  app.get<IdParams>('/api/projects/:id', async (request) => {
    const config = await readConfig(await dirOf(request.params.id), tex.year);
    return { id: request.params.id, config, texYear: tex.year, texAvailable: tex.latexmk !== null };
  });

  app.patch<IdParams & { Body: Record<string, unknown> }>('/api/projects/:id', async (request) =>
    updateConfig(await dirOf(request.params.id), request.body ?? {}, tex.year),
  );

  app.get<IdParams>('/api/projects/:id/tree', async (request) => fileTree(await dirOf(request.params.id)));

  app.get<PathQuery>('/api/projects/:id/file', async (request) => {
    const { abs } = await entry(request.params.id, request.query.path);
    const bytes = await fs.readFile(abs);
    if (bytes.includes(0)) return { kind: 'binary' };
    try {
      return { kind: 'text', content: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
    } catch {
      // Shown read-only: saving it as UTF-8 would corrupt it.
      return { kind: 'not-utf8', content: bytes.toString('latin1') };
    }
  });

  app.get<PathQuery>('/api/projects/:id/raw', async (request, reply) => {
    const { abs } = await entry(request.params.id, request.query.path);
    if (!(await fs.stat(abs)).isFile()) throw new HttpError(400, 'Not a file');
    return reply
      .type(MIME[path.extname(abs).toLowerCase()] ?? 'application/octet-stream')
      .header('X-Content-Type-Options', 'nosniff')
      .header('Content-Security-Policy', 'sandbox')
      .send(createReadStream(abs));
  });

  app.put<IdParams & { Body: { path?: string; content?: string } }>('/api/projects/:id/file', async (request) => {
    const { abs } = await entry(request.params.id, request.body?.path);
    if (typeof request.body.content !== 'string') throw new HttpError(400, 'Missing content');
    await fs.writeFile(abs, request.body.content, 'utf8');
    return { ok: true };
  });

  app.post<IdParams & { Body: { path?: string; type?: string } }>('/api/projects/:id/entry', async (request, reply) => {
    const { abs, rel } = await entry(request.params.id, request.body?.path);
    if (existsSync(abs)) throw new HttpError(409, 'That name already exists');
    if (request.body.type === 'dir') await fs.mkdir(abs, { recursive: true });
    else {
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, '', { flag: 'wx' });
    }
    return reply.code(201).send({ path: rel });
  });

  app.post<IdParams & { Body: { from?: string; to?: string } }>('/api/projects/:id/rename', async (request) => {
    const dir = await dirOf(request.params.id);
    const from = await resolveUserPath(dir, request.body?.from);
    const to = await resolveUserPath(dir, request.body?.to);
    const caseOnly = String(request.body.from).toLowerCase() === String(request.body.to).toLowerCase();
    if (!caseOnly && existsSync(to.abs)) throw new HttpError(409, 'That name already exists');
    // resolve() reports the on-disk case, so a case-only rename uses the requested name.
    const target = caseOnly ? path.join(path.dirname(from.abs), path.basename(String(request.body.to))) : to.abs;
    await fs.mkdir(path.dirname(target), { recursive: true });
    await fs.rename(from.abs, target);

    const config = await readConfig(dir, tex.year);
    if (config.mainDocument === from.rel || config.mainDocument.startsWith(`${from.rel}/`)) {
      const renamed = path.relative(await fs.realpath(dir), target).split(path.sep).join('/');
      const mainDocument = renamed + config.mainDocument.slice(from.rel.length);
      if (mainDocument.toLowerCase().endsWith('.tex')) await updateConfig(dir, { mainDocument }, tex.year);
    }
    return { ok: true };
  });

  app.delete<PathQuery>('/api/projects/:id/entry', async (request) => {
    const { abs } = await entry(request.params.id, request.query.path);
    await fs.rm(abs, { recursive: true });
    return { ok: true };
  });

  app.post<IdParams & { Querystring: { dir?: string; overwrite?: string } }>(
    '/api/projects/:id/upload',
    async (request) => {
      const dir = await dirOf(request.params.id);
      const file = await request.file();
      if (!file) throw new HttpError(400, 'No file');
      const name = path.basename(file.filename);
      if (!UPLOAD_TYPES.test(name)) throw new HttpError(415, `"${name}" is not a supported file type`);
      const folder = request.query.dir ? `${request.query.dir}/` : '';
      const { abs, rel } = await resolveUserPath(dir, folder + name);
      if (request.query.overwrite !== '1' && existsSync(abs)) throw new HttpError(409, `"${name}" already exists`);
      await fs.writeFile(abs, await file.toBuffer());
      return { path: rel };
    },
  );

  app.post<IdParams & { Body: CompileOptions }>('/api/projects/:id/compile', async (request, reply) => {
    const dir = await dirOf(request.params.id);
    const config = await readConfig(dir, tex.year);
    const compileId = await compiler.start(request.params.id, dir, config, request.body ?? {});
    return reply.code(202).send({ compileId });
  });

  app.delete<IdParams>('/api/projects/:id/compile', async (request) => {
    await dirOf(request.params.id);
    await compiler.stop(request.params.id);
    return { ok: true };
  });

  app.get<IdParams>('/api/projects/:id/compile', async (request) => {
    const dir = await dirOf(request.params.id);
    return compiler.result(request.params.id) ?? { status: 'idle', hasPdf: compiler.hasPdf(dir), errors: [], warnings: [] };
  });

  app.get<IdParams & { Querystring: { download?: string } }>('/api/projects/:id/pdf', async (request, reply) => {
    const pdf = path.join(await dirOf(request.params.id), '.build', 'preview.pdf');
    if (!existsSync(pdf)) throw new HttpError(404, 'No PDF yet');
    if (request.query.download === '1') {
      reply.header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(request.params.id)}.pdf`);
    }
    return reply.type('application/pdf').header('Cache-Control', 'no-store').send(await fs.readFile(pdf));
  });

  app.get<IdParams>('/api/projects/:id/log', async (request, reply) => {
    const log = path.join(await dirOf(request.params.id), '.build', 'output.log');
    if (!existsSync(log)) throw new HttpError(404, 'No log yet');
    return reply.type('text/plain; charset=utf-8').send(await fs.readFile(log));
  });

  return app;
}
