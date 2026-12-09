import { createReadStream, existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import Fastify from 'fastify';
import { CompileManager, type CompileEvent, type CompileOptions } from './compile';
import { directorySource, type Source } from './parity';
import { HttpError, resolveUserPath } from './paths';
import { buildIndex } from './projectIndex';
import { createProject, fileTree, listProjects, projectDir, readConfig, updateConfig, type ProjectConfig } from './projects';
import { SessionManager } from './sessions';
import { synctexEdit, synctexView } from './synctex';
import type { TexInstall } from './tex';
import { findTemplate, listTemplates } from './templates';
import { buildZip, importProject, isSource, planExport } from './zip';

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
  /** The template of a project made without choosing one. */
  template: string;
  /** Folder of the templates to choose from; defaults to the folder holding `template`. */
  templatesDir?: string;
  tex: TexInstall;
  /** Browser origins allowed to call the API. */
  origins: string[];
  /** Overrides the snapshot timings; used by tests. */
  idleMs?: number;
  closeGraceMs?: number;
}

type IdParams = { Params: { id: string } };
type PathQuery = IdParams & { Querystring: { path?: string } };
type SlugParams = { Params: { id: string; slug: string } };

/** File bytes as the editor and the history view show them. */
function describeFile(bytes: Buffer) {
  if (bytes.includes(0)) return { kind: 'binary' as const };
  try {
    const content = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
    return { kind: 'text' as const, content };
  } catch {
    // Shown read-only: saving it as UTF-8 would corrupt it.
    return { kind: 'not-utf8' as const, content: bytes.toString('latin1') };
  }
}

export async function buildApp({ workspace, template, templatesDir, tex, origins, webRoot, idleMs, closeGraceMs }: AppOptions) {
  const templates = templatesDir ?? path.dirname(template);
  const app = Fastify({ bodyLimit: 20 * 1024 * 1024 });
  const sockets = new Set<{ send(data: string): void }>();
  const broadcast = (event: CompileEvent | { type: 'history:changed'; projectId: string }) => {
    for (const socket of sockets) socket.send(JSON.stringify(event));
  };
  const compiler = new CompileManager(tex, broadcast);
  const history = new SessionManager({
    workspace,
    idleMs,
    closeGraceMs,
    isTrusted: async (dir) => (await readConfig(dir, tex.year)).trusted === true,
    onSnapshot: (projectId) => broadcast({ type: 'history:changed', projectId }),
  });
  await history.recover();

  // Other web pages must not be able to drive a server that compiles TeX.
  // Host blocks DNS rebinding; Origin blocks cross-site requests and sockets.
  app.addHook('onRequest', async (request) => {
    const host = (request.headers.host ?? '').replace(/:\d+$/, '');
    const origin = request.headers.origin;
    if (!LOCAL_HOSTS.has(host) || (origin !== undefined && !origins.includes(origin))) {
      throw new HttpError(403, 'Forbidden');
    }
  });
  // Registered ahead of the websocket plugin: closing waits for every window to
  // answer, and the last snapshot must not wait on one that is frozen.
  app.addHook('preClose', () => history.shutdown());
  app.addHook('onClose', () => compiler.stopAll());

  await app.register(multipart, { limits: { fileSize: 100 * 1024 * 1024 } });
  await app.register(websocket);
  if (webRoot) {
    await app.register(fastifyStatic, {
      root: webRoot,
      setHeaders: (reply) => void reply.header('Content-Security-Policy', CSP),
    });
  }
  // A socket opened for a project is how the server knows a window shows it.
  app.get<{ Querystring: { project?: string } }>('/ws', { websocket: true }, (socket, request) => {
    const project = request.query.project;
    sockets.add(socket);
    socket.on('close', () => {
      sockets.delete(socket);
      if (project) history.leave(project, socket);
    });
    if (!project) return;
    socket.on('message', (data) => {
      try {
        history.setIdle(project, Number(JSON.parse(String(data)).idleMinutes) * 60_000);
      } catch {
        // Not a message this server knows.
      }
    });
    void history.open(project, socket);
  });

  const dirOf = (id: string) => projectDir(workspace, id);
  const entry = async (id: string, rel: unknown) => resolveUserPath(await dirOf(id), rel);
  /** For routes that change files: history first records what was there. */
  const editing = async (id: string) => {
    const dir = await dirOf(id);
    await history.touch(id);
    return dir;
  };

  app.get('/api/projects', () => listProjects(workspace));

  app.get('/api/templates', async () => {
    const all = await listTemplates(templates);
    return all.map(({ id, title, description }) => ({ id, title, description }));
  });

  app.post<{ Body: { name?: string; template?: string } }>('/api/projects', async (request, reply) => {
    const chosen = request.body?.template;
    const from = chosen === undefined ? null : await findTemplate(templates, chosen);
    const id = await createProject(workspace, request.body?.name, from?.path ?? template, tex.year, from?.info);
    // The first snapshot: the project exactly as the template made it.
    await history.baseline(id);
    return reply.code(201).send({ id });
  });

  app.post<{ Querystring: { name?: string } }>('/api/projects/import', async (request, reply) => {
    const file = await request.file();
    if (!file) throw new HttpError(400, 'No file');
    const name = request.query.name ?? path.basename(file.filename).replace(/\.zip$/i, '');
    const { id, files, skipped } = await importProject(workspace, name, await file.toBuffer(), tex.year);
    await history.imported(id, files.filter(isSource));
    return reply.code(201).send({ id, skipped });
  });

  app.get<IdParams>('/api/projects/:id', async (request) => {
    const config = await readConfig(await dirOf(request.params.id), tex.year);
    return { id: request.params.id, config, texYear: tex.year, texAvailable: tex.latexmk !== null };
  });

  app.patch<IdParams & { Body: Record<string, unknown> }>('/api/projects/:id', async (request) => {
    const config = await updateConfig(await dirOf(request.params.id), request.body ?? {}, tex.year);
    // Trusting a project can be what turns its history on.
    if (request.body?.trusted === true) await history.baseline(request.params.id);
    return config;
  });

  // Labels and citation keys for autocomplete, read from the files on disk.
  app.get<IdParams>('/api/projects/:id/index', async (request) => buildIndex(await dirOf(request.params.id)));

  app.get<IdParams & { Querystring: { page?: string; x?: string; y?: string } }>(
    '/api/projects/:id/synctex/edit',
    async (request) => {
      const dir = await dirOf(request.params.id);
      const { page, x, y } = Object.fromEntries(Object.entries(request.query).map(([k, v]) => [k, Number(v)]));
      if (![page, x, y].every((n) => Number.isFinite(n)) || page! < 1) throw new HttpError(400, 'Invalid position');
      const config = await readConfig(dir, tex.year);
      return synctexEdit(tex, dir, config.mainDocument, { page: page!, x: x!, y: y! });
    },
  );

  app.get<IdParams & { Querystring: { file?: string; line?: string; column?: string } }>(
    '/api/projects/:id/synctex/view',
    async (request) => {
      const dir = await dirOf(request.params.id);
      const line = Number(request.query.line);
      const column = Number(request.query.column ?? 0);
      if (!Number.isInteger(line) || line < 1 || !Number.isInteger(column) || column < 0) {
        throw new HttpError(400, 'Invalid position');
      }
      return synctexView(tex, dir, { file: String(request.query.file), line, column });
    },
  );

  app.get<IdParams>('/api/projects/:id/tree', async (request) => fileTree(await dirOf(request.params.id)));

  app.get<PathQuery>('/api/projects/:id/file', async (request) => {
    const { abs } = await entry(request.params.id, request.query.path);
    return describeFile(await fs.readFile(abs));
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
    await history.touch(request.params.id);
    await fs.writeFile(abs, request.body.content, 'utf8');
    return { ok: true };
  });

  app.post<IdParams & { Body: { path?: string; type?: string } }>('/api/projects/:id/entry', async (request, reply) => {
    const { abs, rel } = await entry(request.params.id, request.body?.path);
    if (existsSync(abs)) throw new HttpError(409, 'That name already exists');
    await history.touch(request.params.id);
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
    await history.touch(request.params.id);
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
    await history.touch(request.params.id);
    await fs.rm(abs, { recursive: true });
    return { ok: true };
  });

  app.post<IdParams & { Querystring: { dir?: string; overwrite?: string } }>(
    '/api/projects/:id/upload',
    async (request) => {
      const dir = await editing(request.params.id);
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

  app.get<PathQuery>('/api/projects/:id/history', async (request) => {
    await dirOf(request.params.id);
    try {
      const snapshots = await history.use(request.params.id, (repo) => repo.log(request.query.path));
      return { available: true, snapshots };
    } catch (error) {
      if (error instanceof HttpError && error.statusCode === 409) return { available: false, reason: error.message };
      throw error;
    }
  });

  // One file in a snapshot, and as it was just before that snapshot.
  app.get<IdParams & { Querystring: { commit?: string; path?: string; oldPath?: string; parent?: string } }>(
    '/api/projects/:id/history/file',
    async (request) => {
      const { commit = '', parent, path: file, oldPath } = request.query;
      await dirOf(request.params.id);
      return history.use(request.params.id, async (repo) => {
        const after = await repo.read(commit, file);
        const before = parent ? await repo.read(parent, oldPath ?? file) : null;
        return { before: before && describeFile(before), after: after && describeFile(after) };
      });
    },
  );

  app.post<IdParams & { Body: { commit?: string; from?: string; to?: string } }>(
    '/api/projects/:id/history/restore',
    async (request) => {
      const { commit = '', from, to } = request.body ?? {};
      await dirOf(request.params.id);
      const result = await history.use(request.params.id, (repo) =>
        to === undefined ? repo.restoreProject(commit) : repo.restoreFile(commit, from ?? to, to),
      );
      broadcast({ type: 'history:changed', projectId: request.params.id });
      return result;
    },
  );

  /** Hands over the current files, or those of a snapshot, for exporting. */
  const exporting = async <T>(
    id: string,
    commit: string | undefined,
    task: (source: Source, config: ProjectConfig, time: number | null) => Promise<T>,
  ): Promise<T> => {
    const dir = await dirOf(id);
    // History does not hold settings, so snapshots use today's.
    const config = await readConfig(dir, tex.year);
    if (commit === undefined) return task(await directorySource(dir), config, null);
    return history.use(id, async (repo) => {
      const { time, files } = await repo.files(commit);
      return task({ files, read: (file) => repo.blob(commit, file) }, config, time);
    });
  };

  type ExportQuery = IdParams & { Querystring: { commit?: string } };

  // What the user should know before uploading to Overleaf.
  app.get<ExportQuery>('/api/projects/:id/export', async (request) => {
    const { id } = request.params;
    return exporting(id, request.query.commit, async (source, config) => {
      const { entries, mainDocument, warnings } = await planExport(source, config.mainDocument);
      return { files: entries.length, mainDocument, warnings, hasPdf: compiler.hasPdf(await dirOf(id)) };
    });
  });

  app.get<ExportQuery>('/api/projects/:id/export.zip', async (request, reply) => {
    const { id } = request.params;
    const { zip, time } = await exporting(id, request.query.commit, async (source, config, time) => ({
      zip: await buildZip(source, await planExport(source, config.mainDocument)),
      time,
    }));
    const stamp = time === null ? '' : `-${new Date(time).toLocaleString('sv-SE').slice(0, 16).replace(' ', '-').replace(':', '')}`;
    return reply
      .type('application/zip')
      .header('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(`${id}${stamp}.zip`)}`)
      .header('Cache-Control', 'no-store')
      .send(zip);
  });

  const changeLabels = async <T>(id: string, change: Parameters<typeof history.use<T>>[1]) => {
    await dirOf(id);
    const result = await history.use(id, change);
    broadcast({ type: 'history:changed', projectId: id });
    return result;
  };

  app.post<IdParams & { Body: { text?: string; commit?: string } }>('/api/projects/:id/labels', async (request, reply) => {
    const label = await changeLabels(request.params.id, (repo) => repo.addLabel(request.body?.text, request.body?.commit));
    return reply.code(201).send(label);
  });

  app.patch<SlugParams & { Body: { text?: string } }>('/api/projects/:id/labels/:slug', async (request) =>
    changeLabels(request.params.id, (repo) => repo.renameLabel(request.params.slug, request.body?.text)),
  );

  app.delete<SlugParams>('/api/projects/:id/labels/:slug', async (request) => {
    await changeLabels(request.params.id, (repo) => repo.deleteLabel(request.params.slug));
    return { ok: true };
  });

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
    return compiler.result(request.params.id) ?? { status: 'idle', hasPdf: compiler.hasPdf(dir), errors: [], warnings: [], entries: [] };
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
