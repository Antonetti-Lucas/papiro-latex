import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { checkParity } from '../src/parity';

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
