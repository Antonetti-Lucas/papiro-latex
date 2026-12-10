// Search and replace across the text files of a project.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { HttpError } from './paths';
import { fileTree, flattenFiles } from './projects';

export interface SearchOptions {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export interface SearchMatch {
  /** 1-based line of the match's start. */
  line: number;
  /** 0-based column of the match's start in that line. */
  column: number;
  /** Length on that line (a match across lines stops at the line's end). */
  length: number;
  /** The line, trimmed to a readable width. */
  preview: string;
  /** Where the match starts and how long it is inside `preview`. */
  previewStart: number;
  previewLength: number;
}

export interface FileMatches {
  path: string;
  count: number;
  matches: SearchMatch[];
}

export interface SearchResult {
  files: FileMatches[];
  total: number;
  /** Matches beyond the limit are counted but not listed. */
  truncated: boolean;
}

const MAX_FILE_BYTES = 2 * 1024 * 1024;
const MAX_LISTED = 1000;
const PREVIEW_BEFORE = 50;
const PREVIEW_AFTER = 110;
const WORD = String.raw`[\p{L}\p{N}_]`;

export function parseOptions(body: Record<string, unknown> | undefined): SearchOptions {
  const query = body?.query;
  if (typeof query !== 'string' || query === '') throw new HttpError(400, 'Enter something to search for');
  if (query.length > 500) throw new HttpError(400, 'The search is too long');
  return {
    query,
    caseSensitive: body?.caseSensitive === true,
    wholeWord: body?.wholeWord === true,
    regex: body?.regex === true,
  };
}

/** The pattern for a search: plain text is escaped, and "whole word" wraps either kind. */
export function buildPattern({ query, caseSensitive, wholeWord, regex }: SearchOptions): RegExp {
  const source = regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const wrapped = wholeWord ? `(?<!${WORD})(?:${source})(?!${WORD})` : source;
  const flags = `gm${caseSensitive ? '' : 'i'}`;
  try {
    // Unicode mode so that letters with accents count as letters.
    return new RegExp(wrapped, `${flags}u`);
  } catch (error) {
    if (regex && !wholeWord) {
      // Unicode mode is stricter about escapes; a pattern that only works without it is still fine.
      try {
        return new RegExp(wrapped, flags);
      } catch {
        // Reported below.
      }
    }
    throw new HttpError(400, `Not a valid pattern: ${(error as Error).message.replace(/^Invalid regular expression: /, '')}`);
  }
}

/** Every non-empty match in `text`, with its line and a preview. */
export function findMatches(text: string, pattern: RegExp, limit = Infinity): { matches: SearchMatch[]; count: number } {
  const matches: SearchMatch[] = [];
  let count = 0;
  let line = 1;
  let lineStart = 0;
  let scanned = 0;
  for (const match of text.matchAll(pattern)) {
    if (match[0] === '') continue;
    count++;
    if (matches.length >= limit) continue;
    const at = match.index!;
    // Matches come in order, so the line count only ever moves forward.
    for (let nl = text.indexOf('\n', scanned); nl >= 0 && nl < at; nl = text.indexOf('\n', scanned)) {
      line++;
      lineStart = nl + 1;
      scanned = nl + 1;
    }
    const eol = text.indexOf('\n', at);
    const lineEnd = eol < 0 ? text.length : eol;
    const lineText = text.slice(lineStart, lineEnd).replace(/\r$/, '');
    const column = at - lineStart;
    const length = Math.min(match[0].length, Math.max(lineText.length - column, 0));

    const indent = /^\s*/.exec(lineText)![0].length;
    const from = Math.max(indent <= column ? indent : 0, column - PREVIEW_BEFORE);
    const to = Math.min(lineText.length, column + length + PREVIEW_AFTER);
    matches.push({
      line,
      column,
      length,
      preview: `${from > indent ? '…' : ''}${lineText.slice(from, to)}${to < lineText.length ? '…' : ''}`,
      previewStart: column - from + (from > indent ? 1 : 0),
      previewLength: Math.min(length, to - column),
    });
  }
  return { matches, count };
}

/** `$1`, `$&`, `$$` and friends in a regex replacement, like String.replace. */
function expand(template: string, args: unknown[]): string {
  const groups = typeof args[args.length - 1] === 'object' ? (args.pop() as Record<string, string>) : undefined;
  const whole = args.pop() as string;
  const offset = args.pop() as number;
  const [matched, ...captures] = args as string[];
  return template.replace(/\$(\$|&|`|'|<([^>]*)>|\d{1,2})/g, (token, kind: string, name?: string) => {
    if (kind === '$') return '$';
    if (kind === '&') return matched!;
    if (kind === '`') return whole.slice(0, offset);
    if (kind === "'") return whole.slice(offset + matched!.length);
    if (name !== undefined) return groups ? (groups[name] ?? '') : token;
    const two = Number(kind);
    if (two >= 1 && two <= captures.length) return captures[two - 1] ?? '';
    const one = Number(kind[0]);
    // "$12" with one group is group 1 followed by a "2".
    if (kind.length === 2 && one >= 1 && one <= captures.length) return (captures[one - 1] ?? '') + kind[1];
    return token;
  });
}

export function replaceMatches(text: string, pattern: RegExp, replacement: string, regex: boolean): { text: string; count: number } {
  let count = 0;
  const result = text.replace(pattern, (...args: unknown[]) => {
    const matched = args[0] as string;
    // Empty matches are never listed in a search, so they are never replaced.
    if (matched === '') return matched;
    count++;
    return regex ? expand(replacement, args) : replacement;
  });
  return { text: result, count };
}

/** Text files of the project, as strings; binary and non-UTF-8 files are left out. */
async function* textFiles(dir: string): AsyncGenerator<{ path: string; text: string }> {
  const files = flattenFiles(await fileTree(dir)).sort((a, b) => a.localeCompare(b));
  for (const file of files) {
    const abs = path.join(dir, file);
    const stat = await fs.stat(abs).catch(() => null);
    if (!stat?.isFile() || stat.size > MAX_FILE_BYTES) continue;
    const bytes = await fs.readFile(abs).catch(() => null);
    if (!bytes || bytes.includes(0)) continue;
    try {
      yield { path: file, text: new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes) };
    } catch {
      // Not UTF-8: the editor will not change it, so neither does this.
    }
  }
}

export async function searchProject(dir: string, options: SearchOptions): Promise<SearchResult> {
  const pattern = buildPattern(options);
  const files: FileMatches[] = [];
  let total = 0;
  let listed = 0;
  for await (const file of textFiles(dir)) {
    const { matches, count } = findMatches(file.text, pattern, MAX_LISTED - listed);
    if (count === 0) continue;
    files.push({ path: file.path, count, matches });
    total += count;
    listed += matches.length;
  }
  return { files, total, truncated: listed < total };
}

export interface ReplacePlan {
  files: { path: string; count: number; text: string }[];
  total: number;
}

/** What replacing would write; nothing is changed here. */
export async function planReplace(dir: string, options: SearchOptions, replacement: string): Promise<ReplacePlan> {
  const pattern = buildPattern(options);
  const plan: ReplacePlan = { files: [], total: 0 };
  for await (const file of textFiles(dir)) {
    const { text, count } = replaceMatches(file.text, pattern, replacement, options.regex);
    if (count === 0 || text === file.text) continue;
    plan.files.push({ path: file.path, count, text });
    plan.total += count;
  }
  return plan;
}
