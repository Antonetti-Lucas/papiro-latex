// The outline of a project: its \part, \chapter and \section commands, in reading order,
// following \input, \include and \subfile into the files they pull in.
import path from 'node:path';
import { stripComment } from './projectIndex';

export const LEVELS = ['part', 'chapter', 'section', 'subsection', 'subsubsection'] as const;
export type OutlineKind = (typeof LEVELS)[number];

export interface OutlineEntry {
  kind: OutlineKind;
  /** 0 for \part down to 4 for \subsubsection. */
  level: number;
  title: string;
  /** Project-relative path with forward slashes. */
  file: string;
  /** 1-based. */
  line: number;
  /** \section*{...}: not numbered, but still part of the outline. */
  starred: boolean;
}

/** Gives a file's text, or null when the project has no such file. */
export type ReadSource = (file: string) => Promise<string | null>;

const VERBATIM_BEGIN = /\\begin\s*\{(verbatim\*?|Verbatim\*?|lstlisting|minted|comment)\}/;
const MAX_DEPTH = 24;
const MAX_TITLE = 400;

/**
 * The text with comments and verbatim-like environments blanked out. Offsets and
 * line breaks stay where they were, so a match still gives the right line number.
 */
export function maskSource(text: string): string {
  let open: string | null = null;
  return text
    .split('\n')
    .map((raw) => {
      const line = stripComment(raw).padEnd(raw.length, ' ');
      if (open === null && !line.includes('\\begin')) return line;
      // Whatever the loop below blanks becomes spaces.
      // Split by UTF-16 unit, like the offsets below, so astral characters keep their place.
      const chars = line.split('');
      let from = 0;
      for (;;) {
        if (open === null) {
          const begin = VERBATIM_BEGIN.exec(chars.join('').slice(from));
          if (!begin) break;
          // "%" is not a comment inside these, but nothing here needs what follows it.
          open = begin[1]!;
          from += begin.index;
        }
        const end = `\\end{${open}}`;
        const at = chars.join('').indexOf(end, from);
        if (at < 0) {
          chars.fill(' ', from);
          break;
        }
        chars.fill(' ', from, at + end.length);
        from = at + end.length;
        open = null;
      }
      return chars.join('');
    })
    .join('\n');
}

/** The balanced {...} group that starts at `open`, and where it ends. */
function readGroup(text: string, open: number): { body: string; end: number } {
  let depth = 0;
  for (let i = open; i < text.length && i - open <= MAX_TITLE; i++) {
    const ch = text[i];
    if (ch === '\\') i++;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return { body: text.slice(open + 1, i), end: i + 1 };
  }
  // Never closed: take the rest of the line.
  const eol = text.indexOf('\n', open);
  const end = eol < 0 ? text.length : eol;
  return { body: text.slice(open + 1, end), end };
}

/** A heading as it reads, without labels, footnotes and formatting commands. */
export function cleanTitle(raw: string): string {
  return raw
    .replace(/\\(?:label|footnote|thanks|index|cite[a-z]*)\s*(\[[^\]]*\]\s*)*\{[^{}]*\}/g, '')
    .replace(/\\texorpdfstring\s*\{([^{}]*)\}\s*\{[^{}]*\}/g, '$1')
    .replace(/\\(?:\\|newline)\s*(\[[^\]]*\])?/g, ' ')
    .replace(/\\([&%$#_])/g, '$1')
    .replace(/\\[a-zA-Z]+\*?\s*/g, '')
    .replace(/~/g, ' ')
    .replace(/[{}\\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/**
 * Where an \input{name} points, as a project-relative path: the file as named, with ".tex" added
 * when it has no extension. null for anything that could leave the project.
 */
export function includeCandidates(name: string, fromFile: string, mainFile: string): string[] {
  const wanted = name.trim().replaceAll('\\', '/');
  if (!wanted || wanted.startsWith('/') || /^[a-z]:/i.test(wanted) || wanted.includes('\0')) return [];
  const names = wanted.toLowerCase().endsWith('.tex') ? [wanted] : [`${wanted}.tex`, wanted];
  // LaTeX looks from where it was started (the main document's folder); a subfile's own folder comes next.
  const bases = [...new Set([path.posix.dirname(mainFile), path.posix.dirname(fromFile), '.'])];
  const found: string[] = [];
  for (const base of bases) {
    for (const candidate of names) {
      const joined = path.posix.normalize(path.posix.join(base, candidate));
      if (joined === '..' || joined.startsWith('../') || joined === '.' || found.includes(joined)) continue;
      found.push(joined);
    }
  }
  return found;
}

export interface ProjectOutline {
  entries: OutlineEntry[];
  /** The main document and every file it pulls in, in reading order, each once. */
  files: string[];
}

/** Walks the main document and the files it includes. */
export async function parseProject(mainFile: string, read: ReadSource): Promise<ProjectOutline> {
  const entries: OutlineEntry[] = [];
  const files: string[] = [];
  const stack = new Set<string>();

  const visit = async (file: string, text: string, depth: number) => {
    if (!files.includes(file)) files.push(file);
    const masked = maskSource(text);
    const lineStarts = [0];
    for (let i = masked.indexOf('\n'); i >= 0; i = masked.indexOf('\n', i + 1)) lineStarts.push(i + 1);
    const lineOf = (offset: number) => {
      let low = 0;
      let high = lineStarts.length - 1;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (lineStarts[mid]! <= offset) low = mid;
        else high = mid - 1;
      }
      return low + 1;
    };

    // Headings and includes interleave, so each include's headings land where it is written.
    type Item = { at: number } & ({ heading: OutlineEntry } | { include: string });
    const items: Item[] = [];
    const heading = /\\(part|chapter|section|subsection|subsubsection)(\*?)\s*(?:\[[^\]]*\]\s*)?\{/g;
    for (let m = heading.exec(masked); m; m = heading.exec(masked)) {
      const kind = m[1] as OutlineKind;
      // Read from the masked copy, so a comment inside the title is not part of it.
      const { body, end } = readGroup(masked, m.index + m[0].length - 1);
      const title = cleanTitle(body);
      heading.lastIndex = Math.max(heading.lastIndex, end);
      items.push({
        at: m.index,
        heading: {
          kind,
          level: LEVELS.indexOf(kind),
          title: title || '(untitled)',
          file,
          line: lineOf(m.index),
          starred: m[2] === '*',
        },
      });
    }
    const include = /\\(?:input|include|subfile)\s*\{([^{}]+)\}/g;
    for (let m = include.exec(masked); m; m = include.exec(masked)) items.push({ at: m.index, include: m[1]! });
    items.sort((a, b) => a.at - b.at);

    for (const item of items) {
      if ('heading' in item) {
        entries.push(item.heading);
        continue;
      }
      if (depth >= MAX_DEPTH) continue;
      for (const candidate of includeCandidates(item.include, file, mainFile)) {
        // A file that includes itself, directly or through others, is read once.
        if (stack.has(candidate)) break;
        const source = await read(candidate);
        if (source === null) continue;
        stack.add(candidate);
        await visit(candidate, source, depth + 1);
        stack.delete(candidate);
        break;
      }
    }
  };

  const main = await read(mainFile);
  if (main !== null) {
    stack.add(mainFile);
    await visit(mainFile, main, 0);
  }
  return { entries, files };
}

export async function parseOutline(mainFile: string, read: ReadSource): Promise<OutlineEntry[]> {
  return (await parseProject(mainFile, read)).entries;
}
