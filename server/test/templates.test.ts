import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { detectTex } from '../src/tex';

const templates = path.resolve(import.meta.dirname, '../../templates');
const headers = { host: 'localhost:3210' };
const IDS = ['article', 'beamer', 'cv', 'ieeetran', 'thesis'];

let base: string;
let app: Awaited<ReturnType<typeof buildApp>>;
let hasTex = false;

beforeAll(async () => {
  const tex = await detectTex();
  hasTex = tex.latexmk !== null;
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'latexapp-tpl-'));
  await fs.mkdir(path.join(base, 'projects'));
  app = await buildApp({
    workspace: path.join(base, 'projects'),
    template: path.join(templates, 'article'),
    tex,
    origins: [],
  });
});

afterAll(async () => {
  await app.close();
  await fs.rm(base, { recursive: true, force: true });
});

const post = (url: string, payload: unknown) => app.inject({ method: 'POST', url, headers, payload: payload as object });
const get = (url: string) => app.inject({ url, headers });

async function compile(id: string) {
  expect((await post(`/api/projects/${id}/compile`, {})).statusCode).toBe(202);
  for (let i = 0; i < 600; i++) {
    const status = (await get(`/api/projects/${id}/compile`)).json();
    if (status.status !== 'running') return status;
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error('The compile did not finish');
}

describe('templates', () => {
  it('lists every template with a title', async () => {
    const list = (await get('/api/templates')).json() as { id: string; title: string; description: string }[];
    expect(list.map((t) => t.id).sort()).toEqual(IDS);
    for (const t of list) {
      expect(t.title).not.toBe('');
      expect(t.description).not.toBe('');
    }
  });

  it('creates a project from a template, without the template description file', async () => {
    expect((await post('/api/projects', { name: 'from-thesis', template: 'thesis' })).statusCode).toBe(201);
    const dir = path.join(base, 'projects', 'from-thesis');
    expect(existsSync(path.join(dir, 'chapters', 'introduction.tex'))).toBe(true);
    expect(existsSync(path.join(dir, 'refs.bib'))).toBe(true);
    expect(existsSync(path.join(dir, 'template.json'))).toBe(false);
    const info = (await get('/api/projects/from-thesis')).json();
    expect(info.config).toMatchObject({ mainDocument: 'main.tex', compiler: 'pdflatex', trusted: true });
  });

  it('takes a first history snapshot of the new project', async () => {
    const history = (await get('/api/projects/from-thesis/history')).json();
    expect(history.available).toBe(true);
    expect(history.snapshots).toHaveLength(1);
    const paths = history.snapshots[0].files.map((f: { path: string }) => f.path);
    expect(paths).toContain('main.tex');
    expect(paths).toContain('chapters/background.tex');
    expect(paths).not.toContain('template.json');
  });

  it('still makes the plain article when no template is named', async () => {
    expect((await post('/api/projects', { name: 'plain' })).statusCode).toBe(201);
    expect(existsSync(path.join(base, 'projects', 'plain', 'main.tex'))).toBe(true);
  });

  it.each(['nope', '..', '../article', 'a/b', ''])('refuses the template name %j', async (template) => {
    const response = await post('/api/projects', { name: `bad-${Math.random().toString(36).slice(2)}`, template });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
    expect(response.statusCode).toBeLessThan(500);
  });

  it('does not leave a half-made project behind when the template is refused', async () => {
    const before = (await get('/api/projects')).json().length;
    await post('/api/projects', { name: 'ghost', template: 'missing' });
    expect((await get('/api/projects')).json()).toHaveLength(before);
  });

  it.each(IDS)('%s compiles offline with the local TeX Live', async (id) => {
    if (!hasTex) return;
    const name = `compile-${id}`;
    expect((await post('/api/projects', { name, template: id })).statusCode).toBe(201);
    const result = await compile(name);
    expect(result.errors).toEqual([]);
    expect(result.status).toBe('success');
    expect(result.hasPdf).toBe(true);
    // No unresolved references or citations after latexmk's reruns.
    expect(result.entries.filter((e: { message: string }) => /undefined|Citation/.test(e.message))).toEqual([]);
  }, 180_000);
});

describe('project index and SyncTeX', () => {
  it('indexes labels and citation keys of a project', async () => {
    const index = (await get('/api/projects/from-thesis/index')).json();
    expect(index.labels.map((l: { key: string }) => l.key)).toEqual(
      expect.arrayContaining(['chap:introduction', 'eq:gauss', 'fig:placeholder', 'tab:results']),
    );
    expect(index.labels.find((l: { key: string }) => l.key === 'eq:gauss')).toMatchObject({
      file: 'chapters/background.tex',
    });
    expect(index.citations.map((c: { key: string }) => c.key)).toEqual(['knuth1984', 'lamport1994']);
    expect(index.citations[0]).toMatchObject({ type: 'book', author: 'Donald E. Knuth', year: '1984' });
  });

  it('follows a source line to the PDF and a click back to the line', async () => {
    if (!hasTex) return;
    // compile-thesis was built above; its labels sit in chapters/background.tex.
    const view = await get('/api/projects/compile-thesis/synctex/view?file=chapters/background.tex&line=4&column=0');
    expect(view.statusCode).toBe(200);
    const { page, rects } = view.json();
    expect(page).toBeGreaterThan(1);
    expect(rects[0]).toMatchObject({ page });
    const { x, y, width, height } = rects[0];

    const edit = await get(`/api/projects/compile-thesis/synctex/edit?page=${page}&x=${x + width / 2}&y=${y + height / 2}`);
    expect(edit.statusCode).toBe(200);
    expect(edit.json().file).toBe('chapters/background.tex');
    expect(edit.json().line).toBe(4);
  });

  it('says so when a click does not come from the project', async () => {
    if (!hasTex) return;
    const edit = await get('/api/projects/compile-thesis/synctex/edit?page=1&x=0&y=0');
    expect([200, 404]).toContain(edit.statusCode);
  });

  it('refuses SyncTeX questions that name files outside the project', async () => {
    const view = await get('/api/projects/from-thesis/synctex/view?file=..%2Fsecret.tex&line=1&column=0');
    expect(view.statusCode).toBeGreaterThanOrEqual(400);
    expect((await get('/api/projects/from-thesis/synctex/edit?page=x&x=1&y=1')).statusCode).toBe(400);
  });

  it('asks for a compile first when there is no PDF yet', async () => {
    const view = await get('/api/projects/plain/synctex/view?file=main.tex&line=1&column=0');
    expect(view.statusCode).toBe(409);
  });
});
