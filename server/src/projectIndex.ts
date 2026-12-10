import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileTree, flattenFiles } from './projects';

export interface LabelEntry {
  key: string;
  file: string;
  line: number;
}

export interface CitationEntry {
  key: string;
  /** "article", "book", ... in lower case. */
  type: string;
  file: string;
  title?: string;
  author?: string;
  year?: string;
}

export interface ProjectIndex {
  labels: LabelEntry[];
  citations: CitationEntry[];
}

/** Drops a "% comment" while keeping "\%" and the "%" after "\\". */
export function stripComment(line: string): string {
  for (let i = 0; i < line.length; i++) {
    if (line[i] === '\\') i++;
    else if (line[i] === '%') return line.slice(0, i);
  }
  return line;
}

/** Every \label{key} in a document, with its line number. */
export function scanLabels(text: string, file: string): LabelEntry[] {
  const labels: LabelEntry[] = [];
  text.split(/\r?\n/).forEach((raw, index) => {
    const line = stripComment(raw);
    for (const match of line.matchAll(/\\label\s*\{([^{}]*)\}/g)) {
      const key = match[1]!.trim();
      if (key) labels.push({ key, file, line: index + 1 });
    }
  });
  return labels;
}

/** An entry starts its line, so an "@" after a "%" or inside a value is not one. */
const NEXT_ENTRY = /^[ \t]*@[A-Za-z]+\s*[{(]/;
const NOT_ENTRIES = new Set(['comment', 'string', 'preamble']);

/** Text of a BibTeX value with braces, accents' backslashes and extra spaces removed. */
function tidy(value: string): string {
  return value.replace(/\\[a-zA-Z]+\s*|\\(.)/g, '$1').replace(/[{}]/g, '').replace(/\s+/g, ' ').trim();
}

/** Reads one field value starting at `i`: "{...}", "..." or a bare word, joined by "#". */
function readValue(text: string, start: number): { value: string; end: number } {
  let i = start;
  let value = '';
  for (;;) {
    while (/\s/.test(text[i] ?? '')) i++;
    const ch = text[i];
    if (ch === '{') {
      let depth = 0;
      const from = i + 1;
      for (; i < text.length; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === '{') depth++;
        else if (text[i] === '}' && --depth === 0) break;
        else if (text[i] === '\n' && NEXT_ENTRY.test(text.slice(i + 1, i + 60))) break;
      }
      value += text.slice(from, i);
      // Stopped at a new entry (the brace was never closed): leave that for the caller.
      if (text[i] !== '}') return { value, end: i };
      i++;
    } else if (ch === '"') {
      const from = ++i;
      let depth = 0;
      for (; i < text.length; i++) {
        if (text[i] === '\\') i++;
        else if (text[i] === '{') depth++;
        else if (text[i] === '}') depth--;
        else if (text[i] === '"' && depth === 0) break;
        else if (text[i] === '\n' && NEXT_ENTRY.test(text.slice(i + 1, i + 60))) break;
      }
      value += text.slice(from, i);
      if (text[i] !== '"') return { value, end: i };
      i++;
    } else {
      const bare = /^[^\s,{}()="#]+/.exec(text.slice(i, i + 200));
      if (!bare) break;
      value += bare[0];
      i += bare[0].length;
    }
    while (/\s/.test(text[i] ?? '')) i++;
    if (text[i] !== '#') break;
    i++;
  }
  return { value, end: i };
}

/** The entries of a .bib file: citation key, type and the fields shown in suggestions. */
export function parseBibEntries(text: string, file = ''): CitationEntry[] {
  const entries: CitationEntry[] = [];
  const start = /^[ \t]*@\s*([A-Za-z]+)\s*([{(])/gm;
  let match: RegExpExecArray | null;
  while ((match = start.exec(text))) {
    const type = match[1]!.toLowerCase();
    if (NOT_ENTRIES.has(type)) continue;
    const close = match[2] === '{' ? '}' : ')';
    let i = start.lastIndex;
    const key = /^\s*([^\s,{}()=]+)\s*,/.exec(text.slice(i, i + 300));
    if (!key) continue;
    i += key[0].length;

    const fields: Record<string, string> = {};
    // Fields run until the entry's closing delimiter; a missing one ends at the next "@".
    while (i < text.length) {
      while (/[\s,]/.test(text[i] ?? '')) i++;
      if (i >= text.length || text[i] === close || text[i] === '@') break;
      const name = /^([A-Za-z][A-Za-z0-9_:-]*)\s*=/.exec(text.slice(i, i + 80));
      if (!name) {
        // Something unreadable: skip to the next line instead of looping.
        const eol = text.indexOf('\n', i);
        i = eol < 0 ? text.length : eol + 1;
        continue;
      }
      const { value, end } = readValue(text, i + name[0].length);
      fields[name[1]!.toLowerCase()] = value;
      i = end;
    }
    start.lastIndex = Math.max(start.lastIndex, i);

    const entry: CitationEntry = { key: key[1]!, type, file };
    if (fields.title) entry.title = tidy(fields.title).slice(0, 160);
    if (fields.author ?? fields.editor) entry.author = tidy((fields.author ?? fields.editor)!).slice(0, 160);
    const year = /\d{4}/.exec(fields.year ?? fields.date ?? '');
    if (year) entry.year = year[0];
    entries.push(entry);
  }
  return entries;
}

/** Convenience for tests and callers that only need the keys. */
export function parseBibKeys(text: string): string[] {
  return parseBibEntries(text).map((e) => e.key);
}

const MAX_BYTES = 4 * 1024 * 1024;

/** Labels from every .tex file and citation keys from every .bib file of a project. */
export async function buildIndex(dir: string): Promise<ProjectIndex> {
  const files = flattenFiles(await fileTree(dir));
  const index: ProjectIndex = { labels: [], citations: [] };
  await Promise.all(
    files.map(async (file) => {
      const ext = path.extname(file).toLowerCase();
      if (ext !== '.tex' && ext !== '.bib') return;
      const abs = path.join(dir, file);
      const stat = await fs.stat(abs).catch(() => null);
      if (!stat || stat.size > MAX_BYTES) return;
      const text = await fs.readFile(abs, 'utf8').catch(() => '');
      if (ext === '.tex') index.labels.push(...scanLabels(text, file));
      else index.citations.push(...parseBibEntries(text, file));
    }),
  );
  // Reading ran in parallel, so put the results in a stable order.
  index.labels.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  index.citations.sort((a, b) => a.key.localeCompare(b.key));
  return index;
}
