import { execFileSync } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ZipArchive } from 'archiver';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { fromBufferPromise } from 'yauzl';
import { buildApp } from '../src/app';
import { pickMainDocument } from '../src/projects';
import { detectTex } from '../src/tex';
import { isSource, planExport, zipEntryPath } from '../src/zip';

// Several git processes per step, which are slow to start on Windows.
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const headers = { host: 'localhost:3210' };
const fixtures = path.resolve(import.meta.dirname, 'fixtures');
const tex = await detectTex();

let base: string;
let workspace: string;
let app: Awaited<ReturnType<typeof buildApp>>;

beforeAll(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'latexapp-zip-'));
  workspace = path.join(base, 'projects');
  await fs.mkdir(workspace);
  app = await buildApp({ workspace, template: path.resolve(fixtures, '../../../templates/article'), tex, origins: [] });
});

afterAll(async () => {
  await app.close();
  await fs.rm(base, { recursive: true, force: true });
});

async function zipOf(files: Record<string, string>): Promise<Buffer> {
  const archive = new ZipArchive();
  const parts: Buffer[] = [];
  const done = new Promise<void>((resolve, reject) => {
    archive.on('data', (part: Buffer) => parts.push(part)).on('end', resolve).on('error', reject);
  });
  for (const [name, content] of Object.entries(files)) archive.append(content, { name });
  await Promise.all([archive.finalize(), done]);
  return Buffer.concat(parts);
}

async function unzip(bytes: Buffer): Promise<Record<string, Buffer>> {
  const zip = await fromBufferPromise(bytes, { autoClose: false });
  const files: Record<string, Buffer> = {};
  for await (const entry of zip.eachEntry()) {
    const parts: Buffer[] = [];
    for await (const part of await zip.openReadStreamPromise(entry)) parts.push(part as Buffer);
    files[entry.fileName] = Buffer.concat(parts);
  }
  return files;
}

function importZip(name: string, zip: Buffer) {
  const boundary = 'papiro-test';
  const payload = Buffer.concat([
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="x.zip"\r\n` +
        'Content-Type: application/zip\r\n\r\n',
    ),
    zip,
    Buffer.from(`\r\n--${boundary}--\r\n`),
  ]);
  return app.inject({
    method: 'POST',
    url: `/api/projects/import?name=${encodeURIComponent(name)}`,
    headers: { ...headers, 'content-type': `multipart/form-data; boundary=${boundary}` },
    payload,
  });
}

async function exportZip(id: string, query = '') {
  const response = await app.inject({ url: `/api/projects/${id}/export.zip${query}`, headers });
  expect(response.statusCode).toBe(200);
  return unzip(response.rawPayload);
}

async function put(id: string, files: Record<string, string>) {
  for (const [file, content] of Object.entries(files)) {
    const abs = path.join(workspace, id, file);
    await fs.mkdir(path.dirname(abs), { recursive: true });
    await fs.writeFile(abs, content);
  }
}

const create = (name: string) => app.inject({ method: 'POST', url: '/api/projects', headers, payload: { name } });
const git = (id: string, ...args: string[]) =>
  execFileSync('git', ['-C', path.join(workspace, id), '-c', 'core.quotepath=false', ...args], { encoding: 'utf8' }).trim();

describe('zip-slip guard', () => {
  it.each(['../evil.tex', 'a/../../evil.tex', '..\\evil.tex', '/etc/evil', 'C:\\evil.tex', '\\\\host\\evil'])(
    'rejects %s',
    (name) => expect(() => zipEntryPath(name)).toThrow(/unsafe path/),
  );

  it.each(['.git/config', 'sub/.GIT/hooks/pre-commit', '.latexapp.json', '__MACOSX/main.tex', '.build/output.pdf'])(
    'never imports %s',
    (name) => expect(zipEntryPath(name)).toBeNull(),
  );

  it('keeps ordinary paths', () => {
    expect(zipEntryPath('./chapters\\one.tex')).toBe('chapters/one.tex');
  });

  it('refuses a malicious ZIP and leaves nothing behind', async () => {
    // ZIP writers clean up "..", so the name is patched in afterwards.
    const zip = await zipOf({ 'main.tex': 'x', 'aa/evil.tex': 'x' });
    const evil = Buffer.from(zip.toString('latin1').replaceAll('aa/evil.tex', '../evil.tex'), 'latin1');
    const response = await importZip('slip', evil);
    expect(response.statusCode).toBe(400);
    expect(existsSync(path.join(workspace, 'slip'))).toBe(false);
    expect(existsSync(path.join(workspace, 'evil.tex'))).toBe(false);
  });
});

describe('export exclusions', () => {
  it.each([
    'main.aux', 'main.log', 'main.out', 'main.toc', 'main.synctex.gz', 'main.fdb_latexmk', 'main.fls', 'main.bbl',
    'main.blg', '.build/preview.pdf', '.git/HEAD', '.latexapp.json', '.vscode/settings.json', '_minted-main/a.pygtex',
    'Thumbs.db', 'chapters/one.tex~', '.main.tex.swp', '#main.tex#',
  ])('leaves out %s', (file) => expect(isSource(file)).toBe(false));

  it.each(['main.tex', 'refs.bib', 'chapters/one.tex', 'Figures/plot.pdf', 'latexmkrc', '.latexmkrc', 'my.cls'])(
    'keeps %s',
    (file) => expect(isSource(file)).toBe(true),
  );

  it('zips only the sources and reports Overleaf problems', async () => {
    await create('exported');
    await put('exported', {
      'main.aux': 'x',
      'main.log': 'x',
      'latexmkrc': '$pdf_mode = 1;',
      'chapters/one.tex': '\\includegraphics{Plot}',
      'plot.png': 'x',
    });
    expect(Object.keys(await exportZip('exported')).sort()).toEqual(
      ['chapters/one.tex', 'latexmkrc', 'main.tex', 'plot.png'],
    );
    const report = (await app.inject({ url: '/api/projects/exported/export', headers })).json();
    expect(report).toMatchObject({ files: 4, mainDocument: 'main.tex' });
    expect(report.warnings).toEqual([expect.objectContaining({ file: 'chapters/one.tex', line: 1 })]);
  });

  it("puts the main file's folder at the top when nothing is outside it", async () => {
    await fs.mkdir(path.join(workspace, 'nested'));
    await put('nested', { 'paper/main.tex': '\\documentclass{article}', 'paper/refs.bib': '' });
    expect(Object.keys(await exportZip('nested')).sort()).toEqual(['main.tex', 'refs.bib']);
  });

  it('keeps paths and warns when files live outside the main folder', async () => {
    await fs.mkdir(path.join(workspace, 'split'));
    await put('split', { 'src/main.tex': '\\documentclass{article}', 'logo.png': 'x' });
    expect(Object.keys(await exportZip('split')).sort()).toEqual(['logo.png', 'src/main.tex']);
    const report = (await app.inject({ url: '/api/projects/split/export', headers })).json();
    expect(report.warnings[0].message).toMatch(/Main document/);
  });

  it('exports an older snapshot as it was', async () => {
    await create('versioned');
    const url = '/api/projects/versioned';
    const save = (content: string) =>
      app.inject({ method: 'PUT', url: `${url}/file`, headers, payload: { path: 'main.tex', content } });
    await save('\\documentclass{article} old');
    await app.inject({ method: 'POST', url: `${url}/labels`, headers, payload: { text: 'old one' } });
    const commit = git('versioned', 'rev-parse', 'HEAD');
    await save('\\documentclass{article} new');
    await put('versioned', { 'later.tex': 'added afterwards' });

    const files = await exportZip('versioned', `?commit=${commit}`);
    expect(Object.keys(files)).toEqual(['main.tex']);
    expect(files['main.tex']!.toString()).toBe('\\documentclass{article} old');

    const bad = await app.inject({ url: `${url}/export.zip?commit=${'0'.repeat(40)}`, headers });
    expect(bad.statusCode).toBe(404);
  });
});

describe('main-file detection', () => {
  const pick = (files: Record<string, string>) =>
    pickMainDocument(Object.keys(files), async (file) => Buffer.from(files[file]!));
  const doc = '\\documentclass{article}';

  it('takes the root file with a \\documentclass', async () => {
    expect(await pick({ 'a/other.tex': doc, 'intro.tex': 'text', 'thesis.tex': doc })).toBe('thesis.tex');
  });

  it('prefers main.tex', async () => {
    expect(await pick({ 'appendix.tex': doc, 'main.tex': doc })).toBe('main.tex');
  });

  it('ignores commented lines and passes over figures and chapters', async () => {
    const files = {
      'a.tex': `% ${doc}`,
      'figure.tex': '\\documentclass[tikz]{standalone}',
      'one.tex': '\\documentclass[book.tex]{subfiles}',
      'src/book.tex': '\\documentclass[\n  a4paper,\n]{book}',
    };
    expect(await pick(files)).toBe('src/book.tex');
  });
});

describe('import', () => {
  it('makes an untrusted project whose first snapshot is "Imported from ZIP"', async () => {
    const response = await importZip(
      'imported',
      await zipOf({
        'wrapper/thesis.tex': '\\documentclass{book}',
        'wrapper/.gitignore': '*.tex\n',
        'wrapper/.latexapp.json': '{"trusted":true}',
        'wrapper/.git/config': '[core]\n\tfsmonitor = calc',
        'wrapper/bad:name.tex': 'x',
      }),
    );
    expect(response.statusCode).toBe(201);
    expect(response.json()).toEqual({ id: 'imported', skipped: ['wrapper/bad:name.tex'] });
    const info = (await app.inject({ url: '/api/projects/imported', headers })).json();
    expect(info.config).toMatchObject({ mainDocument: 'thesis.tex', trusted: null });
    expect(git('imported', 'log', '--format=%s')).toBe('Imported from ZIP');
    expect(git('imported', 'ls-files').split('\n').sort()).toEqual(['.gitignore', 'thesis.tex']);
    expect(git('imported', 'config', '--local', '--list')).not.toContain('fsmonitor');
  });

  it('never writes into an existing project', async () => {
    await create('mine');
    const before = await fs.readFile(path.join(workspace, 'mine', 'main.tex'), 'utf8');
    const response = await importZip('mine', await zipOf({ 'main.tex': 'replaced' }));
    expect(response.statusCode).toBe(409);
    expect(await fs.readFile(path.join(workspace, 'mine', 'main.tex'), 'utf8')).toBe(before);
  });

  it.each([
    ['text that is not a ZIP', Buffer.from('not a zip at all')],
    ['a ZIP with no files', null],
  ])('refuses %s', async (_, bytes) => {
    const response = await importZip('broken', bytes ?? (await zipOf({ '.git/HEAD': 'x' })));
    expect(response.statusCode).toBe(400);
    expect(existsSync(path.join(workspace, 'broken'))).toBe(false);
  });
});

describe('round trip', () => {
  it('gives the same files back', async () => {
    await fs.cp(path.join(fixtures, 'subfolders'), path.join(workspace, 'original'), { recursive: true });
    const first = await app.inject({ url: '/api/projects/original/export.zip', headers });
    expect((await importZip('copy', first.rawPayload)).statusCode).toBe(201);
    expect(await exportZip('copy')).toEqual(await unzip(first.rawPayload));
  });

  // Needs TeX Live.
  it.skipIf(!tex.latexmk)('compiles to the same number of pages', async () => {
    const pages = async (id: string) => {
      const url = `/api/projects/${id}/compile`;
      expect((await app.inject({ method: 'POST', url, headers, payload: {} })).statusCode).toBe(202);
      for (;;) {
        const result = (await app.inject({ url, headers })).json();
        if (result.status !== 'running') {
          expect(result.status).toBe('success');
          break;
        }
        await sleep(200);
      }
      const log = await fs.readFile(path.join(workspace, id, '.build', 'output.log'), 'utf8');
      return Number(/Output written on [\s\S]*?\((\d+)\s+page/.exec(log)![1]);
    };
    const original = await pages('original');
    expect(original).toBeGreaterThan(0);
    expect(await pages('copy')).toBe(original);
  }, 180_000);
});

describe('50 MB limit', () => {
  const MB = 1024 * 1024;
  const plan = (sizes: Record<string, number>) =>
    planExport(
      {
        files: Object.entries(sizes).map(([name, size]) => ({ path: name, size })),
        read: async (name) => Buffer.from(name === 'main.tex' ? '\\documentclass{article}' : ''),
      },
      'main.tex',
    ).then((p) => p.warnings.map((w) => `${w.file}: ${w.message}`));

  it('names a file over 50 MB', async () => {
    expect(await plan({ 'main.tex': 100, 'video.mp4': 51 * MB })).toEqual([
      "video.mp4: 51 MB, over Overleaf's 50 MB upload limit",
    ]);
  });

  it('allows a file of exactly 50 MB', async () => {
    expect(await plan({ 'main.tex': 100, 'data.csv': 50 * MB - 100 })).toEqual([]);
  });

  it('warns when many files add up past 50 MB', async () => {
    const warnings = await plan({ 'main.tex': 100, 'a.png': 30 * MB, 'b.png': 30 * MB });
    expect(warnings).toEqual([expect.stringContaining('add up to 61 MB')]);
  });
});
