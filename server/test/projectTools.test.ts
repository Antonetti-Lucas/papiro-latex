import { execFileSync } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp } from '../src/app';
import { detectTex } from '../src/tex';
import { countBuiltin, parseTexcount } from '../src/wordcount';

// Every snapshot is several git processes, which are slow to start on Windows.
vi.setConfig({ testTimeout: 30_000 });
const headers = { host: 'localhost:3210' };

let base: string;
let workspace: string;
let apps: Awaited<ReturnType<typeof buildApp>>[];

const dirOf = (id: string) => path.join(workspace, id);
const git = (id: string, ...args: string[]) => execFileSync('git', ['-C', dirOf(id), ...args], { encoding: 'utf8' }).trim();
const subjects = (id: string) => git(id, 'log', '--format=%s').split('\n');

async function startApp(tex = { binDir: null as string | null, latexmk: null as string | null, year: '2026' }) {
  const app = await buildApp({
    workspace,
    template: path.resolve(import.meta.dirname, '../../templates/article'),
    tex,
    origins: [],
    closeGraceMs: 250,
  });
  await app.ready();
  apps.push(app);
  const call = async <T = unknown>(method: 'GET' | 'POST' | 'PUT', url: string, payload?: object) => {
    const response = await app.inject({ method, url: `/api/projects${url}`, headers, payload });
    if (response.statusCode >= 400) throw new Error(`${response.statusCode} ${response.json().message}`);
    return response.json() as T;
  };
  const write = (id: string, file: string, content: string) => call('PUT', `/${id}/file`, { path: file, content });
  return { app, call, write, create: (id: string) => call('POST', '', { name: id }) };
}

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'latexapp-tools-'));
  workspace = path.join(base, 'projects');
  await fs.mkdir(workspace);
  apps = [];
});

afterEach(async () => {
  for (const app of apps) await app.close();
  await fs.rm(base, { recursive: true, force: true, maxRetries: 5 });
});

describe('project list', () => {
  it('shows the last change of the files, newest first', async () => {
    const t = await startApp();
    await t.create('old');
    await t.create('recent');
    await t.create('middle');
    const at = (id: string, day: number) => fs.utimes(path.join(dirOf(id), 'main.tex'), new Date(2026, 0, day), new Date(2026, 0, day));
    await at('old', 1);
    await at('middle', 5);
    await at('recent', 9);
    const list = await t.call<{ id: string; modifiedAt: number }[]>('GET', '');
    expect(list.map((p) => p.id)).toEqual(['recent', 'middle', 'old']);
    expect(list[0]!.modifiedAt).toBe(new Date(2026, 0, 9).getTime());
  });

  it('is not moved by what the app itself creates in a project', async () => {
    const t = await startApp();
    await t.create('quiet');
    await fs.utimes(path.join(dirOf('quiet'), 'main.tex'), new Date(2026, 0, 2), new Date(2026, 0, 2));
    await fs.mkdir(path.join(dirOf('quiet'), '.build'));
    await fs.writeFile(path.join(dirOf('quiet'), '.latexapp.json'), '{}');
    const [project] = await t.call<{ modifiedAt: number }[]>('GET', '');
    expect(project!.modifiedAt).toBe(new Date(2026, 0, 2).getTime());
  });
});

describe('renaming a project', () => {
  it('keeps the history, the files and the settings', async () => {
    const t = await startApp();
    await t.create('thesis');
    await t.write('thesis', 'main.tex', 'first version');
    await t.app.inject({ method: 'GET', url: '/api/projects/thesis/history', headers });
    await t.call('POST', '/thesis/rename-project', { name: 'dissertation' });

    expect(existsSync(dirOf('thesis'))).toBe(false);
    expect((await t.call<{ id: string }[]>('GET', '')).map((p) => p.id)).toEqual(['dissertation']);
    expect(await fs.readFile(path.join(dirOf('dissertation'), 'main.tex'), 'utf8')).toBe('first version');
    // The edit that was not in a snapshot yet is recorded before the move.
    expect(subjects('dissertation')).toEqual([expect.stringMatching(/^Auto: main\.tex/), expect.stringMatching(/^Start of history/)]);
    const info = await t.call<{ config: { trusted: boolean } }>('GET', '/dissertation');
    expect(info.config.trusted).toBe(true);
    const history = await t.call<{ snapshots: unknown[] }>('GET', '/dissertation/history');
    expect(history.snapshots).toHaveLength(2);
  });

  it('refuses a name that is taken, invalid or hidden, and changes nothing', async () => {
    const t = await startApp();
    await t.create('a');
    await t.create('b');
    for (const name of ['b', 'B', '..', 'x/y', '.hidden', 'bad:name', '']) {
      await expect(t.call('POST', '/a/rename-project', { name })).rejects.toThrow(/^(400|409)/);
    }
    await expect(t.call('POST', '/missing/rename-project', { name: 'c' })).rejects.toThrow('404');
    expect(existsSync(dirOf('a'))).toBe(true);
  });

  it('allows a change of case only', async () => {
    const t = await startApp();
    await t.create('thesis');
    await t.call('POST', '/thesis/rename-project', { name: 'Thesis' });
    expect((await fs.readdir(workspace)).filter((n) => !n.startsWith('.'))).toEqual(['Thesis']);
  });

  it('clears the build, whose paths name the old folder', async () => {
    const t = await startApp();
    await t.create('a');
    await fs.mkdir(path.join(dirOf('a'), '.build'));
    await fs.writeFile(path.join(dirOf('a'), '.build', 'preview.pdf'), 'x');
    await t.call('POST', '/a/rename-project', { name: 'b' });
    expect(existsSync(path.join(dirOf('b'), '.build'))).toBe(false);
  });
});

describe('copying a project', () => {
  it('copies the files and settings, and starts a fresh history', async () => {
    const t = await startApp();
    await t.create('thesis');
    await t.write('thesis', 'main.tex', 'one');
    await t.call('GET', '/thesis/history');
    await t.write('thesis', 'main.tex', 'two');
    await fs.mkdir(path.join(dirOf('thesis'), '.build'));
    await fs.writeFile(path.join(dirOf('thesis'), '.build', 'preview.pdf'), 'x');
    await fs.writeFile(path.join(dirOf('thesis'), 'main.bib'), 'bib');

    await t.call('POST', '/thesis/copy', { name: 'thesis copy' });

    expect(await fs.readFile(path.join(dirOf('thesis copy'), 'main.tex'), 'utf8')).toBe('two');
    expect(await fs.readFile(path.join(dirOf('thesis copy'), 'main.bib'), 'utf8')).toBe('bib');
    expect(existsSync(path.join(dirOf('thesis copy'), '.build'))).toBe(false);
    // One snapshot, naming the original: none of the original's snapshots came along.
    expect(subjects('thesis copy')).toEqual(['Copied from thesis']);
    expect(git('thesis copy', 'show', '--name-only', '--format=', 'HEAD')).toContain('main.tex');
    const info = await t.call<{ config: { mainDocument: string; trusted: boolean } }>('GET', '/thesis%20copy');
    expect(info.config).toMatchObject({ mainDocument: 'main.tex', trusted: true });
    // The original is untouched, history included.
    expect(await fs.readFile(path.join(dirOf('thesis'), 'main.tex'), 'utf8')).toBe('two');
    expect(subjects('thesis').length).toBeGreaterThanOrEqual(1);
    expect(subjects('thesis')).not.toContain('Copied from thesis');
  });

  it('is separate from the original afterwards', async () => {
    const t = await startApp();
    await t.create('a');
    await t.call('POST', '/a/copy', { name: 'b' });
    await t.write('b', 'main.tex', 'changed in the copy');
    expect(await fs.readFile(path.join(dirOf('a'), 'main.tex'), 'utf8')).not.toBe('changed in the copy');
  });

  it('refuses a name that is taken or invalid, and leaves no folder behind', async () => {
    const t = await startApp();
    await t.create('a');
    await t.create('b');
    await expect(t.call('POST', '/a/copy', { name: 'b' })).rejects.toThrow('409');
    await expect(t.call('POST', '/a/copy', { name: '../c' })).rejects.toThrow('400');
    await expect(t.call('POST', '/missing/copy', { name: 'c' })).rejects.toThrow('404');
    expect((await fs.readdir(workspace)).filter((n) => !n.startsWith('.')).sort()).toEqual(['a', 'b']);
  });
});

describe('outline endpoint', () => {
  it('follows the main document through its includes', async () => {
    const t = await startApp();
    await t.create('book');
    await t.write('book', 'main.tex', '\\documentclass{book}\n\\begin{document}\n\\input{chapters/one}\n\\chapter*{End}\n\\end{document}');
    await t.call('POST', '/book/entry', { path: 'chapters/one.tex', type: 'file' });
    await t.write('book', 'chapters/one.tex', '\\chapter{One}\n\\section{First}');
    const outline = await t.call<{ file: string; line: number; title: string }[]>('GET', '/book/outline');
    expect(outline.map((e) => `${e.file}:${e.line} ${e.title}`)).toEqual([
      'chapters/one.tex:1 One', 'chapters/one.tex:2 First', 'main.tex:4 End',
    ]);
  });
});

describe('search and replace endpoints', () => {
  it('finds a term across a folder, then replaces it so that History can undo it', async () => {
    const t = await startApp();
    await t.create('thesis');
    await t.call('POST', '/thesis/entry', { path: 'capitulos/um.tex', type: 'file' });
    await t.call('POST', '/thesis/entry', { path: 'capitulos/dois.tex', type: 'file' });
    await t.write('thesis', 'capitulos/um.tex', 'a rede neural\numa rede\n');
    await t.write('thesis', 'capitulos/dois.tex', 'Rede de dados\nnada\n');
    await t.write('thesis', 'main.tex', 'sem nada');

    const found = await t.call<{ total: number; files: { path: string; count: number }[] }>('POST', '/thesis/search', { query: 'rede' });
    expect(found.files.map((f) => [f.path, f.count])).toEqual([['capitulos/dois.tex', 1], ['capitulos/um.tex', 2]]);

    const before = (await t.call<{ snapshots: { hash: string }[] }>('GET', '/thesis/history')).snapshots.length;
    const done = await t.call<{ total: number }>('POST', '/thesis/replace', { query: 'rede', replacement: 'malha' });
    expect(done.total).toBe(3);
    expect(await fs.readFile(path.join(dirOf('thesis'), 'capitulos', 'um.tex'), 'utf8')).toBe('a malha neural\numa malha\n');
    expect(await fs.readFile(path.join(dirOf('thesis'), 'main.tex'), 'utf8')).toBe('sem nada');

    // A snapshot of the files as they were comes first, and the replacement is a snapshot of its own.
    const log = (await t.call<{ snapshots: { hash: string; message: string }[] }>('GET', '/thesis/history')).snapshots;
    expect(log.length).toBeGreaterThan(before);
    expect(log[0]!.message).toMatch(/^Replace all: /);
    const safety = log.find((s) => s.message.startsWith('Before replace'))!;
    expect(safety).toBeTruthy();

    await t.call('POST', '/thesis/history/restore', { commit: safety.hash });
    expect(await fs.readFile(path.join(dirOf('thesis'), 'capitulos', 'um.tex'), 'utf8')).toBe('a rede neural\numa rede\n');
    expect(await fs.readFile(path.join(dirOf('thesis'), 'capitulos', 'dois.tex'), 'utf8')).toBe('Rede de dados\nnada\n');
  });

  it('refuses a bad pattern and an unsafe request without changing files', async () => {
    const t = await startApp();
    await t.create('p');
    await t.write('p', 'main.tex', 'abc');
    await expect(t.call('POST', '/p/search', { query: '(', regex: true })).rejects.toThrow('400');
    await expect(t.call('POST', '/p/replace', { query: '(', regex: true, replacement: 'x' })).rejects.toThrow('400');
    await expect(t.call('POST', '/p/replace', { query: 'abc' })).rejects.toThrow('400');
    expect(await fs.readFile(path.join(dirOf('p'), 'main.tex'), 'utf8')).toBe('abc');
  });

  it('does not replace when the history cannot be saved first', async () => {
    const t = await startApp();
    await t.create('p');
    await t.write('p', 'main.tex', 'abc');
    // A ".git" that is a file is how a project could point git somewhere else.
    await fs.rm(path.join(dirOf('p'), '.git'), { recursive: true, force: true });
    await fs.writeFile(path.join(dirOf('p'), '.git'), 'gitdir: elsewhere');
    await expect(t.call('POST', '/p/replace', { query: 'abc', replacement: 'x' })).rejects.toThrow('409');
    expect(await fs.readFile(path.join(dirOf('p'), 'main.tex'), 'utf8')).toBe('abc');
  });
});

describe('word count', () => {
  const output = `Total
Sum count: 12
Words in text: 8
Words in headers: 3
Words outside text (captions, etc.): 1
Number of headers: 2
Number of floats/tables/figures: 1
Number of math inlines: 4
Number of math displayed: 2
Files: 3
`;

  it('reads the totals texcount prints', () => {
    expect(parseTexcount(output)).toEqual({
      method: 'texcount', total: 12, text: 8, headers: 3, captions: 1, headings: 2, floats: 1, mathInline: 4, mathDisplay: 2, files: 3,
    });
    expect(parseTexcount('File not found: x.tex')).toBeNull();
  });

  it('falls back to counting words in text, across included files', async () => {
    const files: Record<string, string> = {
      'main.tex': '\\documentclass{article}\n\\begin{document}\nOne two $x^2$ three.\n\\input{a}\n% four five\n\\end{document}',
      'a.tex': '\\section{Six seven}\nEight \\cite{key} nine.',
    };
    const count = await countBuiltin('main.tex', async (file) => files[file] ?? null);
    expect(count).toMatchObject({ method: 'builtin', files: 2 });
    // The math and the citation are stand-ins, not words; the comment does not count.
    expect(count.text).toBe(7);
  });

  it('uses the fallback when texcount is not installed', async () => {
    const t = await startApp();
    await t.create('p');
    await t.write('p', 'main.tex', '\\documentclass{article}\n\\begin{document}\nHello big world.\n\\end{document}');
    expect(await t.call('GET', '/p/wordcount')).toMatchObject({ method: 'builtin', text: 3 });
    await fs.rm(path.join(dirOf('p'), 'main.tex'));
    await expect(t.call('GET', '/p/wordcount')).rejects.toThrow('404');
  });

  it('matches texcount run by hand on a multi-file project', async () => {
    const tex = await detectTex();
    const binary = tex.binDir && path.join(tex.binDir, `texcount${process.platform === 'win32' ? '.exe' : ''}`);
    if (!binary || !existsSync(binary)) return; // No TeX Live here: the other tests cover the parsing.
    const t = await startApp(tex);
    await t.create('p');
    await t.call('POST', '/p/entry', { path: 'chapters/one.tex', type: 'file' });
    await t.write('p', 'chapters/one.tex', '\\chapter{Um}\nPalavras de um capítulo $a+b$ com mais texto.\n\\begin{figure}\\caption{Legenda aqui}\\end{figure}');
    await t.write(
      'p',
      'main.tex',
      '\\documentclass{book}\n\\begin{document}\n\\section{Título}\nUma frase simples.\n\\[ x = 1 \\]\n\\include{chapters/one}\n\\end{document}',
    );
    const mine = await t.call<{ method: string; total: number; text: number; headers: number; captions: number }>('GET', '/p/wordcount');
    const byHand = execFileSync(binary, ['-inc', '-total', '-sum', '-nocol', '-utf8', path.join(dirOf('p'), 'main.tex')], {
      encoding: 'utf8',
      cwd: dirOf('p'),
      env: { ...process.env, PATH: `${tex.binDir}${path.delimiter}${process.env.PATH}` },
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    expect(mine.method).toBe('texcount');
    expect(mine).toMatchObject(parseTexcount(byHand)!);
    // texcount's sum also counts each formula as one word: one inline and one displayed here.
    expect(mine.total).toBe(mine.text + mine.headers + mine.captions + 2);
    expect(mine.total).toBeGreaterThan(8);
  });
});
