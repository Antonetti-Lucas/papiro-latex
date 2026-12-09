// What the spelling check remembers: app-wide settings (with the global dictionary) next to
// the projects, and a dictionary of its own inside each project.
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { HttpError } from '../paths';

export interface SpellSettings {
  /** Folder (or jar) of an existing LanguageTool install; empty means tools/languagetool. */
  languagetoolPath: string;
  /** A java executable; empty means JAVA_HOME or the PATH. */
  javaPath: string;
  /** LanguageTool's "picky" rules. */
  picky: boolean;
  /** Style suggestions (wordiness, repetition and so on). */
  style: boolean;
  /** Words that are never flagged, in every project. */
  dictionary: string[];
}

export const DEFAULT_SPELL_SETTINGS: SpellSettings = {
  languagetoolPath: '',
  javaPath: '',
  picky: false,
  style: false,
  dictionary: [],
};

const MAX_WORDS = 20_000;

/** Trims, drops blanks and duplicates (ignoring case) and sorts. Rejects anything that is not a word list. */
export function normalizeWords(words: unknown): string[] {
  if (!Array.isArray(words)) throw new HttpError(400, 'Expected a list of words');
  const seen = new Map<string, string>();
  for (const entry of words) {
    if (typeof entry !== 'string') throw new HttpError(400, 'Expected a list of words');
    const word = entry.trim();
    if (!word) continue;
    if (word.length > 80 || /[\r\n\t]/.test(word)) throw new HttpError(400, `"${word.slice(0, 20)}…" is not a word`);
    seen.set(word.toLowerCase(), seen.get(word.toLowerCase()) ?? word);
  }
  if (seen.size > MAX_WORDS) throw new HttpError(400, 'Too many words in the dictionary');
  return [...seen.values()].sort((a, b) => a.localeCompare(b));
}

export class SpellSettingsStore {
  private cache: SpellSettings | null = null;
  private writing: Promise<unknown> = Promise.resolve();

  constructor(private file: string) {}

  async get(): Promise<SpellSettings> {
    if (this.cache) return this.cache;
    let stored: Partial<SpellSettings> = {};
    try {
      stored = JSON.parse(await fs.readFile(this.file, 'utf8')) as Partial<SpellSettings>;
    } catch {
      // Not saved yet, or unreadable: start from the defaults.
    }
    this.cache = {
      languagetoolPath: typeof stored.languagetoolPath === 'string' ? stored.languagetoolPath : '',
      javaPath: typeof stored.javaPath === 'string' ? stored.javaPath : '',
      picky: stored.picky === true,
      style: stored.style === true,
      dictionary: Array.isArray(stored.dictionary) ? normalizeWords(stored.dictionary.filter((w) => typeof w === 'string')) : [],
    };
    return this.cache;
  }

  async update(patch: Record<string, unknown>): Promise<SpellSettings> {
    const next = { ...(await this.get()) };
    for (const key of ['languagetoolPath', 'javaPath'] as const) {
      const value = patch[key];
      if (value === undefined) continue;
      if (typeof value !== 'string' || value.length > 500 || /[\r\n\0]/.test(value)) throw new HttpError(400, 'Invalid path');
      next[key] = value.trim();
    }
    // Only a Java launcher may be run from here.
    if (next.javaPath && !/^javaw?(\.exe)?$/i.test(path.basename(next.javaPath))) {
      throw new HttpError(400, 'The Java path must point to the java program');
    }
    for (const key of ['picky', 'style'] as const) if (patch[key] !== undefined) next[key] = patch[key] === true;
    if (patch.dictionary !== undefined) next.dictionary = normalizeWords(patch.dictionary);
    // Queued, so two quick changes cannot write over each other.
    const write = this.writing.catch(() => {}).then(() => fs.writeFile(this.file, `${JSON.stringify(next, null, 2)}\n`));
    this.writing = write;
    await write;
    this.cache = next;
    return next;
  }
}

const dictionaryFile = (projectDir: string) => path.join(projectDir, '.latexapp', 'dictionary.txt');

export async function readProjectDictionary(projectDir: string): Promise<string[]> {
  try {
    const text = await fs.readFile(dictionaryFile(projectDir), 'utf8');
    return normalizeWords(text.split(/\r?\n/));
  } catch {
    return [];
  }
}

export async function writeProjectDictionary(projectDir: string, words: unknown): Promise<string[]> {
  const list = normalizeWords(words);
  await fs.mkdir(path.dirname(dictionaryFile(projectDir)), { recursive: true });
  await fs.writeFile(dictionaryFile(projectDir), list.length ? `${list.join('\n')}\n` : '');
  return list;
}
