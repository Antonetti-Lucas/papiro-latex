import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { checkParity, checkSources, type Source } from '../src/parity';

let dir: string;

beforeAll(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), 'latexapp-parity-'));
  await fs.mkdir(path.join(dir, 'figs'));
  await fs.writeFile(path.join(dir, 'figs', 'fig1.png'), '');
  await fs.writeFile(path.join(dir, 'latin1.tex'), Buffer.from([0x63, 0x61, 0x66, 0xe9]));
  await fs.writeFile(
    path.join(dir, 'main.tex'),
    [
      '\\graphicspath{{figs/}}',
      '\\includegraphics[width=2cm]{Fig1}',
      '\\includegraphics{fig1} % \\input{C:/commented}',
      '\\input{figs\\other}',
      '\\input{../shared}',
      '\\setmainfont{Calibri}',
      '\\includegraphics{\\figdir/x}',
    ].join('\n'),
  );
});

afterAll(() => fs.rm(dir, { recursive: true, force: true }));

it('flags what Overleaf would reject, and nothing else', async () => {
  const issues = await checkParity(dir, 'main.tex');
  expect(issues.map((i) => `${i.file}:${i.line}`)).toEqual([
    'latin1.tex:null', 'main.tex:2', 'main.tex:4', 'main.tex:5', 'main.tex:6',
  ]);
});

/** One check at a time, on files held in memory. */
function sourceOf(files: Record<string, string | Buffer>): Source {
  const buffers = new Map(Object.entries(files).map(([name, data]) => [name, Buffer.from(data)]));
  return {
    files: [...buffers].map(([name, data]) => ({ path: name, size: data.length })),
    read: async (name) => buffers.get(name)!,
  };
}
const messages = async (files: Record<string, string | Buffer>) =>
  (await checkSources(sourceOf(files), 'main.tex')).map((i) => i.message);

describe('each Linux-behaviour check', () => {
  it('filename case mismatch', async () => {
    expect(await messages({ 'main.tex': '\\includegraphics{Fig1}', 'fig1.png': '' })).toEqual([
      'Filename case differs: "Fig1" is "fig1.png" on disk',
    ]);
    expect(await messages({ 'main.tex': '\\input{Chapters/One}', 'chapters/one.tex': '' })).toEqual([
      'Filename case differs: "Chapters/One" is "chapters/one.tex" on disk',
    ]);
    expect(await messages({ 'main.tex': '\\bibliography{Refs}', 'refs.bib': '' })).toHaveLength(1);
  });

  it('accepts an exact name', async () => {
    expect(await messages({ 'main.tex': '\\includegraphics{fig1}\\input{one}', 'fig1.png': '', 'one.tex': '' })).toEqual([]);
  });

  it('backslash path separators', async () => {
    expect(await messages({ 'main.tex': '\\input{chapters\\one}', 'chapters/one.tex': '' })).toEqual([
      'Use "/" instead of "\\" in "chapters\\one"',
    ]);
  });

  it.each(['C:/data/fig', '/home/me/fig', '~/fig'])('absolute path %s', async (target) => {
    expect(await messages({ 'main.tex': `\\includegraphics{${target}}` })).toEqual([
      `Absolute path "${target}" will not exist on Overleaf`,
    ]);
  });

  it('".." in a path, for every command that takes a file', async () => {
    for (const command of ['input', 'include', 'includegraphics', 'bibliography', 'addbibresource']) {
      expect(await messages({ 'main.tex': `\\${command}{../shared/x}` })).toEqual([
        '"../shared/x" uses "..", which may not work on Overleaf',
      ]);
    }
  });

  it('checks every key of \\bibliography', async () => {
    expect(await messages({ 'main.tex': '\\bibliography{a,..\\b}', 'a.bib': '' })).toHaveLength(1);
  });

  it('Windows-only fonts with fontspec', async () => {
    const fonts = ['\\setmainfont{Calibri}', '\\setsansfont[Scale=1]{Arial}', '\\newfontfamily\\x{Segoe UI}'];
    for (const line of fonts) expect(await messages({ 'main.tex': line })).toEqual([expect.stringMatching(/Windows font/)]);
    // Fonts that ship with TeX Live are fine.
    expect(await messages({ 'main.tex': '\\setmainfont{TeX Gyre Termes}' })).toEqual([]);
  });

  it('files that are not UTF-8', async () => {
    expect(await messages({ 'main.tex': Buffer.from([0x63, 0x61, 0x66, 0xe9]) })).toEqual([
      'File is not UTF-8; Overleaf expects UTF-8',
    ]);
    expect(await messages({ 'main.tex': 'café', 'refs.bib': Buffer.from([0xff, 0xfe, 0x41]) })).toEqual([
      'File is not UTF-8; Overleaf expects UTF-8',
    ]);
    expect(await messages({ 'main.tex': 'café ☃' })).toEqual([]);
  });

  it('ignores commented-out references', async () => {
    expect(await messages({ 'main.tex': '% \\input{C:/x}\n\\input{a} % \\input{..\\b}', 'a.tex': '' })).toEqual([]);
  });
});
