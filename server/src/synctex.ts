import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { HttpError, resolveUserPath } from './paths';
import type { TexInstall } from './tex';

const exec = promisify(execFile);
const EXE = process.platform === 'win32' ? '.exe' : '';

/** Where a point on a PDF page comes from in the source. */
export interface EditResult {
  /** As SyncTeX recorded it: absolute, or relative to the main document's folder. */
  input: string;
  line: number;
  column: number;
}

/** A box on a PDF page, in PDF points from the top-left corner. */
export interface ViewRect {
  page: number;
  x: number;
  y: number;
  width: number;
  height: number;
}

/** The "Key:value" records between "SyncTeX result begin" and "end". */
function records(stdout: string): Record<string, string>[] {
  const lines = stdout.split(/\r?\n/);
  const begin = lines.findIndex((l) => l.startsWith('SyncTeX result begin'));
  if (begin < 0) return [];
  const result: Record<string, string>[] = [];
  let current: Record<string, string> | null = null;
  for (const line of lines.slice(begin + 1)) {
    if (line.startsWith('SyncTeX result end')) break;
    // Keys are case-sensitive: "h" is a box's left edge, "H" its height.
    const match = /^([A-Za-z]+):(.*)$/.exec(line);
    if (!match) continue;
    // "Output:" opens each record in both `edit` and `view` output.
    if (match[1] === 'Output') result.push((current = {}));
    // The value may contain colons (a Windows drive letter), so only the first one splits.
    if (current) current[match[1]!] = match[2]!;
  }
  return result;
}

/** Output of `synctex edit`: the source positions behind a click on the PDF. */
export function parseSynctexEdit(stdout: string): EditResult[] {
  return records(stdout).flatMap((r) => {
    const line = Number(r.Line);
    if (!r.Input?.trim() || !Number.isInteger(line) || line < 1) return [];
    const column = Number(r.Column);
    return [{ input: r.Input.trim(), line, column: Number.isInteger(column) && column >= 0 ? column : 0 }];
  });
}

/**
 * Output of `synctex view`: the boxes of a source line. TeX emits empty
 * placeholders (zero width or height) beside the real text; they are dropped.
 */
export function parseSynctexView(stdout: string): ViewRect[] {
  return records(stdout).flatMap((r) => {
    const [page, x, baseline, width, height] = [r.Page, r.h, r.v, r.W, r.H].map(Number) as [
      number, number, number, number, number,
    ];
    if (![page, x, baseline, width, height].every(Number.isFinite) || page < 1 || width <= 0 || height <= 0) return [];
    // `v` is the baseline, so the box extends upwards from it.
    return [{ page, x, y: Math.max(0, baseline - height), width, height }];
  });
}

/** The compiled PDF that SyncTeX reads; its .synctex.gz sits next to it. */
function outputPdf(dir: string): string {
  const pdf = path.join(dir, '.build', 'output.pdf');
  if (!existsSync(pdf) || !existsSync(path.join(dir, '.build', 'output.synctex.gz'))) {
    throw new HttpError(409, 'Compile the project first');
  }
  return pdf;
}

async function runSynctex(tex: TexInstall, args: string[]): Promise<string> {
  if (!tex.binDir) throw new HttpError(500, 'TeX Live (synctex) was not found');
  const exe = path.join(tex.binDir, `synctex${EXE}`);
  if (!existsSync(exe)) throw new HttpError(500, 'synctex was not found in TeX Live');
  try {
    const { stdout } = await exec(exe, args, { windowsHide: true, timeout: 20_000, maxBuffer: 4 * 1024 * 1024 });
    return stdout;
  } catch {
    throw new HttpError(500, 'synctex failed');
  }
}

/** The source line behind a point on a page of the compiled PDF. */
export async function synctexEdit(
  tex: TexInstall,
  dir: string,
  mainDocument: string,
  point: { page: number; x: number; y: number },
): Promise<{ file: string; line: number; column: number }> {
  const pdf = outputPdf(dir);
  const stdout = await runSynctex(tex, ['edit', '-o', `${point.page}:${point.x}:${point.y}:${pdf}`]);
  // latexmk -cd compiles inside the main document's folder, which relative names refer to.
  const mainDir = path.dirname(path.join(dir, mainDocument));
  for (const result of parseSynctexEdit(stdout)) {
    const abs = path.resolve(mainDir, result.input);
    const rel = path.relative(dir, abs);
    if (rel.startsWith('..') || path.isAbsolute(rel) || !existsSync(abs)) continue;
    try {
      const { rel: file } = await resolveUserPath(dir, rel.split(path.sep).join('/'));
      return { file, line: result.line, column: result.column };
    } catch {
      // Not a file the editor may open; try the next candidate.
    }
  }
  throw new HttpError(404, 'That spot does not come from a file in this project');
}

/** Where a source line ended up in the compiled PDF. */
export async function synctexView(
  tex: TexInstall,
  dir: string,
  source: { file: string; line: number; column: number },
): Promise<{ page: number; rects: ViewRect[] }> {
  const pdf = outputPdf(dir);
  const { abs } = await resolveUserPath(dir, source.file);
  const stdout = await runSynctex(tex, ['view', '-i', `${source.line}:${source.column}:${abs}`, '-o', pdf]);
  const all = parseSynctexView(stdout);
  if (all.length === 0) throw new HttpError(404, 'This line has no place in the PDF');
  // The first box is the best match; others on the same page are the rest of the line.
  const page = all[0]!.page;
  return { page, rects: all.filter((r) => r.page === page).slice(0, 8) };
}
