import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PathError, resolveInside, resolveUserPath } from '../src/paths';

let base: string;
let root: string;
let outside: string;

beforeAll(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'latexapp-paths-')));
  root = path.join(base, 'project');
  outside = path.join(base, 'outside');
  await fs.mkdir(path.join(root, 'sub'), { recursive: true });
  await fs.mkdir(path.join(root, '.build'));
  await fs.mkdir(outside);
  await fs.writeFile(path.join(root, 'main.tex'), 'x');
  await fs.writeFile(path.join(root, '.latexapp.json'), '{}');
  await fs.writeFile(path.join(outside, 'secret.txt'), 'secret');
  // Junctions need no admin rights on Windows.
  await fs.symlink(outside, path.join(root, 'link'), 'junction');
  await fs.symlink(path.join(base, 'missing'), path.join(root, 'dangling'), 'junction');
});

afterAll(() => fs.rm(base, { recursive: true, force: true }));

describe('resolveInside', () => {
  it.each(['main.tex', 'sub/new.tex', 'sub\\new.tex', 'not/yet/created.tex', '..notes.tex'])('accepts %j', async (rel) => {
    const { abs } = await resolveInside(root, rel);
    expect(abs.startsWith(root + path.sep)).toBe(true);
  });

  it.each([
    '..',
    '../outside/secret.txt',
    '..\\outside\\secret.txt',
    'sub/../../outside/secret.txt',
    'sub/..',
    './main.tex',
    '/etc/passwd',
    '\\Windows\\win.ini',
    'C:\\Windows\\win.ini',
    'C:relative.txt',
    '\\\\server\\share\\x',
    'main.tex:stream',
    'main.tex.',
    '.. /secret.txt',
    'CON',
    'nul.tex',
    'a\0b',
    'sub//x',
    '',
  ])('rejects %j', async (rel) => {
    await expect(resolveInside(root, rel)).rejects.toBeInstanceOf(PathError);
  });

  it.each([undefined, null, 5, ['main.tex']])('rejects non-string %j', async (rel) => {
    await expect(resolveInside(root, rel)).rejects.toBeInstanceOf(PathError);
  });

  it.each(['link', 'link/secret.txt', 'link/new.txt', 'dangling', 'dangling/x'])('rejects links: %j', async (rel) => {
    await expect(resolveInside(root, rel)).rejects.toBeInstanceOf(PathError);
  });
});

describe('resolveUserPath', () => {
  it.each(['.latexapp.json', '.LaTeXApp.json', '.build', '.build/output.pdf', '.BUILD/x', '.git/config', 'sub/.git/hooks/x'])(
    'protects %j',
    async (rel) => {
      await expect(resolveUserPath(root, rel)).rejects.toBeInstanceOf(PathError);
    },
  );

  it('allows a latexmkrc', async () => {
    await expect(resolveUserPath(root, '.latexmkrc')).resolves.toMatchObject({ rel: '.latexmkrc' });
  });
});
