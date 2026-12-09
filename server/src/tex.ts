import { execFile } from 'node:child_process';
import { existsSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';

const exec = promisify(execFile);
const EXE = process.platform === 'win32' ? '.exe' : '';

export interface TexInstall {
  binDir: string | null;
  latexmk: string | null;
  year: string;
}

/** Finds TeX Live without relying on the current directory or a fresh PATH. */
function findBinDir(): string | null {
  const candidates = [process.env.LATEXAPP_TEXBIN ?? '', ...(process.env.PATH ?? '').split(path.delimiter)];
  if (process.platform === 'win32') {
    for (const root of ['C:\\texlive', 'D:\\texlive']) {
      if (!existsSync(root)) continue;
      const years = readdirSync(root).filter((d) => /^\d{4}$/.test(d)).sort().reverse();
      candidates.push(...years.map((y) => path.join(root, y, 'bin', 'windows')));
    }
  }
  return candidates.find((dir) => path.isAbsolute(dir) && existsSync(path.join(dir, `latexmk${EXE}`))) ?? null;
}

export async function detectTex(): Promise<TexInstall> {
  const binDir = findBinDir();
  if (!binDir) return { binDir: null, latexmk: null, year: String(new Date().getFullYear()) };
  let year = String(new Date().getFullYear());
  try {
    const { stdout } = await exec(path.join(binDir, `tex${EXE}`), ['--version'], { windowsHide: true });
    year = /TeX Live (\d{4})/.exec(stdout)?.[1] ?? year;
  } catch {
    // Keep the fallback year.
  }
  return { binDir, latexmk: path.join(binDir, `latexmk${EXE}`), year };
}
