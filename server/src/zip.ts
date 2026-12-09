// Overleaf ZIPs: what goes into an export, and unpacking one safely.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { ZipArchive } from 'archiver';
import { fromBufferPromise, type Entry } from 'yauzl';
import type { LogError } from './logParser';
import { checkSources, type Source } from './parity';
import { HttpError, PathError, validateName } from './paths';
import { detectMainDocument, newProjectDir, pickMainDocument, writeConfig } from './projects';

const OVERLEAF_LIMIT = 50 * 1024 * 1024;
const MAX_ENTRIES = 10_000;
const MAX_UNPACKED = 1024 ** 3;

const INTERMEDIATE =
  /\.(aux|log|out|toc|lof|lot|nav|snm|vrb|bcf|run\.xml|xdv|fdb_latexmk|fls|bbl|blg|synctex(\.gz|\(busy\))?)$/i;
const JUNK = /^(thumbs\.db|desktop\.ini|#.*#|.*(~|\.sw[op]|\.bak|\.tmp))$/i;

/** Whether a project file belongs in the ZIP that goes to Overleaf. */
export function isSource(rel: string): boolean {
  const folders = rel.split('/');
  const name = folders.pop()!;
  // Dot names cover .git, .build, .latexapp.json and most editors' settings.
  if (folders.some((f) => f.startsWith('.') || f === '__MACOSX' || f.startsWith('_minted'))) return false;
  if (name.startsWith('.') && name !== '.latexmkrc') return false;
  return !JUNK.test(name) && !INTERMEDIATE.test(name);
}

export interface ExportPlan {
  entries: { path: string; name: string }[];
  /** The main document as it is named inside the ZIP. */
  mainDocument: string;
  /** Things that would go wrong on Overleaf. */
  warnings: LogError[];
}

const megabytes = (bytes: number) => `${Math.ceil(bytes / (1024 * 1024))} MB`;

export async function planExport(source: Source, mainDocument: string): Promise<ExportPlan> {
  const files = source.files.filter((f) => isSource(f.path));
  const paths = files.map((f) => f.path);
  const main = paths.includes(mainDocument) ? mainDocument : await pickMainDocument(paths, source.read);
  // Overleaf wants the main file at the top. Its folder can become the top only
  // if nothing lives outside it; otherwise moving files would break their paths.
  const folder = path.posix.dirname(main);
  const prefix = folder !== '.' && paths.every((p) => p.startsWith(`${folder}/`)) ? `${folder}/` : '';
  const inZip = main.slice(prefix.length);

  const warnings: LogError[] = [];
  const add = (file: string | null, message: string) => warnings.push({ file, line: null, message });
  if (!paths.includes(main)) add(null, 'There is no .tex file to compile');
  else if (inZip.includes('/')) {
    add(main, "The main document is in a folder; set it as Main document in Overleaf's Menu or Overleaf may not find it");
  }
  const large = files.filter((f) => f.size > OVERLEAF_LIMIT);
  for (const file of large) add(file.path, `${megabytes(file.size)}, over Overleaf's 50 MB upload limit`);
  const total = files.reduce((sum, f) => sum + f.size, 0);
  if (!large.length && total > OVERLEAF_LIMIT) {
    add(null, `The files add up to ${megabytes(total)}, so the ZIP may be over Overleaf's 50 MB upload limit`);
  }
  warnings.push(...(await checkSources({ files, read: source.read }, main)));

  return { entries: paths.map((p) => ({ path: p, name: p.slice(prefix.length) })), mainDocument: inZip, warnings };
}

export async function buildZip(source: Source, plan: ExportPlan): Promise<Buffer> {
  const archive = new ZipArchive();
  const parts: Buffer[] = [];
  const done = new Promise<void>((resolve, reject) => {
    archive.on('data', (part: Buffer) => parts.push(part));
    archive.on('end', resolve);
    archive.on('error', reject);
  });
  for (const entry of plan.entries) archive.append(await source.read(entry.path), { name: entry.name });
  await Promise.all([archive.finalize(), done]);
  return Buffer.concat(parts);
}

/**
 * The project path for a ZIP entry, or null for things that are never imported.
 * Throws for a name that points outside the project (zip-slip).
 */
export function zipEntryPath(name: string): string | null {
  const normal = name.replaceAll('\\', '/');
  const parts = normal.split('/').filter((part) => part !== '' && part !== '.');
  if (normal.startsWith('/') || /^[a-z]:/i.test(normal) || parts.includes('..')) {
    throw new PathError(`The ZIP has an unsafe path: "${name}"`);
  }
  const lower = parts.map((part) => part.toLowerCase());
  // A .git could name programs to run, and the settings file could claim trust.
  if (lower.some((part) => ['.git', '.build', '__macosx'].includes(part))) return null;
  if (['.latexapp.json', '.ds_store', 'thumbs.db'].includes(lower.at(-1) ?? '')) return null;
  return parts.join('/') || null;
}

function storable(rel: string): boolean {
  try {
    rel.split('/').forEach(validateName);
    return true;
  } catch {
    return false;
  }
}

const isLink = (entry: Entry) => ((entry.externalFileAttributes >>> 16) & 0o170000) === 0o120000;

/** Writes a ZIP into an empty folder. */
async function extractZip(bytes: Buffer, target: string) {
  const zip = await fromBufferPromise(bytes, { autoClose: false });
  const found: { rel: string; entry: Entry }[] = [];
  const skipped: string[] = [];
  let unpacked = 0;
  // Every name is checked before the first byte is written.
  for await (const entry of zip.eachEntry()) {
    const rel = zipEntryPath(entry.fileName);
    if (!rel || entry.fileName.endsWith('/')) continue;
    unpacked += entry.uncompressedSize;
    if (found.length >= MAX_ENTRIES || unpacked > MAX_UNPACKED) throw new HttpError(413, 'The ZIP is too large');
    if (!storable(rel) || isLink(entry)) skipped.push(rel);
    else found.push({ rel, entry });
  }

  // A ZIP made by zipping a folder holds everything one level down.
  const top = `${found[0]?.rel.split('/')[0]}/`;
  const wrapped = found.every(({ rel }) => rel.startsWith(top));

  const files: string[] = [];
  for (const { rel, entry } of found) {
    const file = wrapped ? rel.slice(top.length) : rel;
    const parts: Buffer[] = [];
    for await (const part of await zip.openReadStreamPromise(entry)) parts.push(part as Buffer);
    try {
      const abs = path.join(target, file);
      await fs.mkdir(path.dirname(abs), { recursive: true });
      await fs.writeFile(abs, Buffer.concat(parts), { flag: 'wx' });
      files.push(file);
    } catch (error) {
      // Two names that differ only in case are one file on Windows.
      if (!['EEXIST', 'ENOTDIR', 'EISDIR'].includes((error as NodeJS.ErrnoException).code ?? '')) throw error;
      skipped.push(file);
    }
  }
  return { files, skipped };
}

/** Creates a new project from a ZIP; never writes into an existing one. */
export async function importProject(workspace: string, name: unknown, bytes: Buffer, texYear: string) {
  const { id, abs } = await newProjectDir(workspace, name);
  try {
    const result = await extractZip(bytes, abs).catch((error) => {
      // Disk errors name a system call; anything else means the ZIP itself is bad.
      if (error instanceof HttpError || error.syscall) throw error;
      throw new HttpError(400, `This ZIP cannot be read: ${error.message}`);
    });
    if (!result.files.length) throw new HttpError(400, 'The ZIP has no files to import');
    await writeConfig(abs, {
      compiler: 'pdflatex',
      mainDocument: await detectMainDocument(abs),
      texliveVersion: texYear,
      // Downloaded code: the user is asked before it may run programs.
      trusted: null,
      spellcheck: false,
      language: 'auto',
      ignoredRules: [],
    });
    return { id, ...result };
  } catch (error) {
    // Only removes the folder made just above.
    await fs.rm(abs, { recursive: true, force: true });
    throw error;
  }
}
