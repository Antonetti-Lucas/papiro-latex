import { execFileSync } from 'node:child_process';
import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { buildApp, type AppOptions } from '../src/app';
import type { Snapshot } from '../src/history';

const GRACE = 250;
// Every snapshot is several git processes, which are slow to start on Windows.
vi.setConfig({ testTimeout: 30_000 });
const headers = { host: 'localhost:3210' };

let base: string;
let workspace: string;
let apps: Awaited<ReturnType<typeof buildApp>>[];

const git = (dir: string, ...args: string[]) => execFileSync('git', ['-C', dir, ...args], { encoding: 'utf8' }).trim();
const dirOf = (id: string) => path.join(workspace, id);
const subjects = (id = 'demo') => git(dirOf(id), 'log', '--format=%s').split('\n');
const read = (file: string, id = 'demo') => fs.readFile(path.join(dirOf(id), file), 'utf8');

async function startApp(options: Partial<AppOptions> = {}) {
  const app = await buildApp({
    workspace,
    template: path.resolve(import.meta.dirname, '../../templates/article'),
    tex: { binDir: null, latexmk: null, year: '2026' },
    origins: [],
    closeGraceMs: GRACE,
    ...options,
  });
  await app.ready();
  apps.push(app);

  const call = async <T = unknown>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', url: string, payload?: object) => {
    const response = await app.inject({ method, url: `/api/projects${url}`, headers, payload });
    if (response.statusCode >= 400) throw new Error(`${response.statusCode} ${response.body}`);
    return response.json() as T;
  };
  return {
    app,
    call,
    create: (id: string) => call('POST', '', { name: id }),
    write: (content: string, file = 'main.tex', id = 'demo') => call('PUT', `/${id}/file`, { path: file, content }),
    open: (id = 'demo') => app.injectWS(`/ws?project=${id}`, { headers }),
    log: (query = '', id = 'demo') => call<{ snapshots: Snapshot[] }>('GET', `/${id}/history${query}`),
    restore: (body: object) => call<{ before: string; changed: boolean }>('POST', '/demo/history/restore', body),
  };
}

const settled = (count: number, id = 'demo') =>
  vi.waitFor(() => expect(subjects(id)).toHaveLength(count), { timeout: 5000, interval: 50 });
/** Long enough for any pending snapshot to have happened. */
const quiet = () => sleep(GRACE + 600);

beforeEach(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'latexapp-history-'));
  workspace = path.join(base, 'projects');
  await fs.mkdir(workspace);
  apps = [];
});

afterEach(async () => {
  for (const app of apps) await app.close();
  await fs.rm(base, { recursive: true, force: true, maxRetries: 5 });
});

describe('snapshot triggers', () => {
  it('takes one snapshot per session, when the project is closed', async () => {
    const t = await startApp();
    await t.create('demo');
    expect(subjects()).toHaveLength(1);

    for (const session of [1, 2, 3]) {
      const window = await t.open();
      await t.write(`session ${session}, first save`);
      await t.write(`session ${session}, second save`);
      await t.write('@book{x}', 'refs.bib');
      expect(subjects()).toHaveLength(session);
      window.terminate();
      await settled(session + 1);
    }
    expect(subjects()[0]).toBe('Auto: main.tex');
    expect(subjects()[2]).toBe('Auto: main.tex, refs.bib');
  });

  it('makes no empty commits', async () => {
    const t = await startApp({ idleMs: 200 });
    await t.create('demo');
    const template = await read('main.tex');

    (await t.open()).terminate();
    await quiet();
    const window = await t.open();
    await t.write(template);
    await t.call('PATCH', '/demo', { compiler: 'xelatex' });
    await quiet();
    window.terminate();
    await quiet();
    await t.app.close();

    expect(subjects()).toHaveLength(1);
  });

  it('keeps the session going across a reload or a second window', async () => {
    const t = await startApp();
    await t.create('demo');
    const first = await t.open();
    const second = await t.open();
    await t.write('edited');
    first.terminate();
    await quiet();
    expect(subjects()).toHaveLength(1);

    second.terminate();
    const reloaded = await t.open();
    await quiet();
    expect(subjects()).toHaveLength(1);
    reloaded.terminate();
    await settled(2);
  });

  it('snapshots the project you switch away from', async () => {
    const t = await startApp();
    await t.create('demo');
    await t.create('other');
    const demo = await t.open('demo');
    await t.write('edited in demo');
    demo.terminate();
    await t.open('other');
    await settled(2, 'demo');
    expect(subjects('other')).toHaveLength(1);
  });

  it('snapshots after a quiet spell, but not while typing', async () => {
    const t = await startApp({ idleMs: 1000 });
    await t.create('demo');
    const window = await t.open();
    for (let i = 0; i < 6; i++) {
      await t.write(`keystroke ${i}`);
      await sleep(250);
    }
    expect(subjects()).toHaveLength(1);
    await settled(2);

    await sleep(1300);
    window.terminate();
    await quiet();
    expect(subjects()).toHaveLength(2);
  });

  it('snapshots every open project on shutdown', async () => {
    const t = await startApp({ closeGraceMs: 60_000 });
    await t.create('demo');
    await t.create('other');
    await t.open('demo');
    await t.write('unsaved in history');
    // Closed just before quitting, so its grace period has not run out.
    const other = await t.open('other');
    await t.write('also unsaved', 'main.tex', 'other');
    other.terminate();
    await t.app.close();

    expect(subjects('demo')).toHaveLength(2);
    expect(subjects('other')).toHaveLength(2);
  });

  it('moves a deleted project to the Recycle Bin, and nothing brings it back', async () => {
    // Stands in for the Recycle Bin: the folder is moved out of the workspace, not removed.
    const bin = path.join(base, 'bin');
    await fs.mkdir(bin);
    const trashed: string[] = [];
    const trash = async (dir: string) => {
      trashed.push(dir);
      await fs.rename(dir, path.join(bin, path.basename(dir)));
    };
    const t = await startApp({ closeGraceMs: 60_000, trash });
    await t.create('demo');
    await t.create('other');
    const socket = await t.open('demo');
    await t.write('edited, not yet in a snapshot');
    await t.call('DELETE', '/demo');

    expect(await t.call<{ id: string }[]>('GET', '')).toEqual([expect.objectContaining({ id: 'other' })]);
    await expect(fs.stat(dirOf('demo'))).rejects.toThrow();
    await expect(t.call('GET', '/demo')).rejects.toThrow('404');
    await expect(t.call('DELETE', '/demo')).rejects.toThrow('404');
    expect(trashed).toEqual([dirOf('demo')]);
    socket.terminate();
    await t.app.close();
    // The shutdown snapshot must not have recreated the folder; the other project is untouched.
    await expect(fs.stat(dirOf('demo'))).rejects.toThrow();
    expect(subjects('other')).toHaveLength(1);
    // What went to the bin is the project as it was, history included.
    expect(await fs.readFile(path.join(bin, 'demo', 'main.tex'), 'utf8')).toBe('edited, not yet in a snapshot');
    await expect(fs.stat(path.join(bin, 'demo', '.git'))).resolves.toBeTruthy();
  });

  it('catches up at startup after a force quit', async () => {
    const t = await startApp({ closeGraceMs: 60_000 });
    await t.create('demo');
    await t.write('never committed');
    // A second server stands in for the next launch; the first never shut down.
    await startApp();
    expect(subjects()).toHaveLength(2);
  });

  it('starts a history for an existing folder before its first edit', async () => {
    await fs.mkdir(dirOf('demo'));
    await fs.writeFile(path.join(dirOf('demo'), 'main.tex'), 'copied in\r\n');
    const t = await startApp();
    await t.write('changed');
    await t.app.close();

    expect(subjects()).toEqual(['Auto: main.tex', 'Start of history: main.tex']);
    expect(execFileSync('git', ['-C', dirOf('demo'), 'show', 'HEAD~1:main.tex'], { encoding: 'utf8' }))
      .toBe('copied in\r\n');
  });

  it('keeps its repository apart from an enclosing one', async () => {
    git(base, 'init', '--quiet');
    const t = await startApp();
    await t.create('demo');
    await t.write('edited');
    await t.app.close();

    expect(subjects()).toHaveLength(2);
    expect(git(base, 'rev-list', '--all', '--count')).toBe('0');
    expect(git(dirOf('demo'), 'ls-files')).toBe('main.tex');
  });

  it('leaves an untrusted repository alone if it could run programs', async () => {
    await fs.mkdir(dirOf('demo'));
    git(dirOf('demo'), 'init', '--quiet');
    git(dirOf('demo'), 'config', 'filter.evil.clean', 'calc.exe');
    const t = await startApp();
    expect(await t.call('GET', '/demo/history')).toMatchObject({ available: false });
    await t.write('still saves');
    expect(await read('main.tex')).toBe('still saves');
    expect(git(dirOf('demo'), 'rev-list', '--all', '--count')).toBe('0');
  });
});

describe('restore', () => {
  async function twoVersions() {
    const t = await startApp({ closeGraceMs: 60_000 });
    await t.create('demo');
    await t.write('version one');
    await t.write('kept', 'notes.txt');
    await t.call('POST', '/demo/labels', { text: 'Sent to advisor' });
    await t.write('version two');
    await t.write('added later', 'extra.tex');
    const old = (await t.log()).snapshots[0]!;
    return { t, old };
  }

  it('restores one file and undoes the restore', async () => {
    const { t, old } = await twoVersions();
    const restored = await t.restore({ commit: old.hash, to: 'main.tex' });
    expect(await read('main.tex')).toBe('version one');
    expect(await read('extra.tex')).toBe('added later');

    await t.restore({ commit: restored.before, to: 'main.tex' });
    expect(await read('main.tex')).toBe('version two');

    // Start, label, safety snapshot, restore, undo: nothing was rewritten.
    expect(subjects()).toHaveLength(5);
    expect(git(dirOf('demo'), 'merge-base', old.hash, 'HEAD')).toBe(old.hash);
  });

  it('restores the whole project and undoes the restore', async () => {
    const { t, old } = await twoVersions();
    await fs.mkdir(path.join(dirOf('demo'), '.build'));
    await fs.writeFile(path.join(dirOf('demo'), '.build', 'preview.pdf'), 'pdf');
    const restored = await t.restore({ commit: old.hash });
    expect(await read('main.tex')).toBe('version one');
    await expect(read('extra.tex')).rejects.toThrow('ENOENT');
    expect(await read('.build/preview.pdf')).toBe('pdf');
    expect(JSON.parse(await read('.latexapp.json')).trusted).toBe(true);

    await t.restore({ commit: restored.before });
    expect(await read('main.tex')).toBe('version two');
    expect(await read('extra.tex')).toBe('added later');
  });

  it('brings back a deleted file, and undo deletes it again', async () => {
    const { t, old } = await twoVersions();
    await t.call('DELETE', '/demo/entry?path=notes.txt');
    const restored = await t.restore({ commit: old.hash, to: 'notes.txt' });
    expect(await read('notes.txt')).toBe('kept');
    await t.restore({ commit: restored.before, to: 'notes.txt' });
    await expect(read('notes.txt')).rejects.toThrow('ENOENT');
  });

  it('follows a file through a rename', async () => {
    const { t, old } = await twoVersions();
    await t.call('POST', '/demo/labels', { text: 'before renaming' });
    await t.call('POST', '/demo/rename', { from: 'main.tex', to: 'thesis.tex' });
    await t.call('POST', '/demo/labels', { text: 'renamed' });

    const history = (await t.log('?path=thesis.tex')).snapshots;
    const first = history.find((s) => s.hash === old.hash)!;
    expect(first.files).toEqual([{ status: 'M', path: 'main.tex' }]);

    await t.restore({ commit: old.hash, from: 'main.tex', to: 'thesis.tex' });
    expect(await read('thesis.tex')).toBe('version one');
  });

  it.each(['.git/config', '.latexapp.json', '../outside.tex'])('refuses to restore over %s', async (file) => {
    const { t, old } = await twoVersions();
    await expect(t.restore({ commit: old.hash, from: 'main.tex', to: file })).rejects.toThrow('400');
  });
});

describe('labels', () => {
  it('are tags that can be renamed and deleted without losing the snapshot', async () => {
    const t = await startApp();
    await t.create('demo');
    const { hash } = (await t.log()).snapshots[0]!;
    await t.call('POST', '/demo/labels', { text: 'Sent to advisor', commit: hash });
    await t.call('POST', '/demo/labels', { text: 'Sent to advisor', commit: hash });
    expect(git(dirOf('demo'), 'tag')).toBe('label/sent-to-advisor\nlabel/sent-to-advisor-2');
    expect(subjects()).toHaveLength(1);

    await t.call('PATCH', '/demo/labels/sent-to-advisor-2', { text: '# Versão final' });
    await t.call('DELETE', '/demo/labels/sent-to-advisor');
    expect((await t.log()).snapshots[0]!.labels).toEqual([{ slug: 'versao-final', text: '# Versão final' }]);
    await t.call('DELETE', '/demo/labels/versao-final');
    expect(subjects()).toHaveLength(1);
  });
});
