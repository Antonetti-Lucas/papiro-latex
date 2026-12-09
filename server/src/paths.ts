import { promises as fs } from 'node:fs';
import path from 'node:path';

export class HttpError extends Error {
  constructor(public statusCode: number, message: string) {
    super(message);
  }
}

export class PathError extends HttpError {
  constructor(message: string) {
    super(400, message);
  }
}

const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)(\..*)?$/i;

export function validateName(name: string): void {
  if (name === '' || name === '.' || name === '..') throw new PathError('Invalid path');
  // ':' covers drive letters and NTFS alternate data streams.
  if (/[<>:"|?*\\/\x00-\x1f]/.test(name)) throw new PathError(`Invalid characters in "${name}"`);
  // Windows silently strips these, so "x." and "x " would alias "x".
  if (/[. ]$/.test(name)) throw new PathError(`Names cannot end with a dot or space: "${name}"`);
  if (RESERVED.test(name)) throw new PathError(`"${name}" is a reserved Windows name`);
}

/** Splits a project-relative path into validated segments. */
export function splitRelative(rel: unknown): string[] {
  if (typeof rel !== 'string' || rel === '') throw new PathError('Missing path');
  if (path.win32.isAbsolute(rel) || path.posix.isAbsolute(rel) || /^[a-z]:/i.test(rel)) {
    throw new PathError('Absolute paths are not allowed');
  }
  const segments = rel.replaceAll('\\', '/').split('/');
  segments.forEach(validateName);
  return segments;
}

function isWithin(root: string, target: string): boolean {
  const relative = path.relative(root, target);
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
}

export interface Resolved {
  abs: string;
  /** Canonical relative path with forward slashes (8.3 aliases expanded). */
  rel: string;
}

/**
 * Resolves `rel` against `root`, rejecting anything that could leave it:
 * "..", absolute paths, and symlinks or junctions at any depth.
 * The target itself does not need to exist.
 */
export async function resolveInside(root: string, rel: unknown): Promise<Resolved> {
  const segments = splitRelative(rel);
  const realRoot = await fs.realpath(root);
  let current = realRoot;

  for (let i = 0; i < segments.length; i++) {
    const next = path.join(current, segments[i]!);
    let stat;
    try {
      stat = await fs.lstat(next);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new PathError('Invalid path');
      current = path.join(current, ...segments.slice(i));
      break;
    }
    if (stat.isSymbolicLink()) throw new PathError('Symbolic links are not allowed');
    current = await fs.realpath(next);
  }

  if (!isWithin(realRoot, current)) throw new PathError('Path escapes the project');
  return { abs: current, rel: path.relative(realRoot, current).split(path.sep).join('/') };
}

/** Like resolveInside, but also keeps the app's own files out of reach. */
export async function resolveUserPath(root: string, rel: unknown): Promise<Resolved> {
  const resolved = await resolveInside(root, rel);
  const segments = resolved.rel.toLowerCase().split('/');
  if (segments[0] === '.latexapp.json' || segments[0] === '.latexapp' || segments[0] === '.build' || segments.includes('.git')) {
    throw new PathError('That path is reserved by the app');
  }
  return resolved;
}
