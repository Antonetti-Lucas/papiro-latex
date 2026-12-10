// Word count, like Overleaf's Menu → Word count: texcount on the main document, following
// \input and \include. Without texcount, the text is counted from the spelling check's
// LaTeX-to-text converter, which only knows the words in text.
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { compileEnv } from './compile';
import { parseProject, type ReadSource } from './outline';
import { convertLatex } from './spell/latexToText';
import type { TexInstall } from './tex';

const exec = promisify(execFile);
const EXE = process.platform === 'win32' ? '.exe' : '';

export interface WordCount {
  method: 'texcount' | 'builtin';
  /** texcount's "Sum count": words in text, headers and captions, and each formula as one word. */
  total: number;
  text: number;
  headers: number;
  captions: number;
  /** The rest are only known to texcount. */
  headings?: number;
  floats?: number;
  mathInline?: number;
  mathDisplay?: number;
  files: number;
}

/** Reads the totals out of `texcount -total -sum`. null when the output is not a count. */
export function parseTexcount(stdout: string): WordCount | null {
  const number = (label: string) => {
    const match = new RegExp(`^${label}:\\s*(\\d+)\\s*$`, 'm').exec(stdout);
    return match ? Number(match[1]) : null;
  };
  const total = number('Sum count');
  const text = number('Words in text');
  const headers = number('Words in headers');
  const captions = number('Words outside text \\(captions, etc\\.\\)');
  if (total === null || text === null || headers === null || captions === null) return null;
  return {
    method: 'texcount',
    total,
    text,
    headers,
    captions,
    headings: number('Number of headers') ?? undefined,
    floats: number('Number of floats/tables/figures') ?? undefined,
    mathInline: number('Number of math inlines') ?? undefined,
    mathDisplay: number('Number of math displayed') ?? undefined,
    files: number('Files') ?? 1,
  };
}

const WORDS = /[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu;

/** Words in running text across the project, when texcount is not there. */
export async function countBuiltin(mainFile: string, read: ReadSource): Promise<WordCount> {
  const { files } = await parseProject(mainFile, read);
  let text = 0;
  for (const file of files) {
    const converted = convertLatex((await read(file)) ?? '');
    // Made-up stand-ins for math and citations are not words.
    const prose = [...converted.text].map((ch, i) => (converted.placeholder[i] ? ' ' : ch)).join('');
    text += prose.match(WORDS)?.length ?? 0;
  }
  return { method: 'builtin', total: text, text, headers: 0, captions: 0, files: files.length };
}

/** Runs texcount in the main document's folder; null if it is missing or gives nothing usable. */
async function runTexcount(tex: TexInstall, mainAbs: string): Promise<WordCount | null> {
  if (!tex.binDir) return null;
  const binary = path.join(tex.binDir, `texcount${EXE}`);
  if (!existsSync(binary)) return null;
  try {
    const { stdout } = await exec(binary, ['-inc', '-total', '-sum', '-nocol', '-utf8', mainAbs], {
      cwd: path.dirname(mainAbs),
      env: compileEnv(tex.binDir),
      timeout: 60_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return parseTexcount(stdout);
  } catch (error) {
    // A non-zero exit can still come with a full count.
    const stdout = (error as { stdout?: unknown }).stdout;
    return typeof stdout === 'string' ? parseTexcount(stdout) : null;
  }
}

export async function countWords(tex: TexInstall, mainAbs: string, mainFile: string, read: ReadSource): Promise<WordCount> {
  return (await runTexcount(tex, mainAbs)) ?? (await countBuiltin(mainFile, read));
}
