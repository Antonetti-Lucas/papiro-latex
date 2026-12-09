// Checks a LaTeX file: converts it to plain text, sends only paragraphs LanguageTool has not
// seen before, and maps what comes back onto the source.
import { createHash } from 'node:crypto';
import { convertLatex, languageAt, splitParagraphs, toSourceRange } from './latexToText';

/** One finding as LanguageTool's HTTP API reports it (the parts that are used). */
export interface RawMatch {
  message: string;
  shortMessage?: string;
  offset: number;
  length: number;
  replacements?: { value: string }[];
  rule: { id: string; description?: string; issueType?: string; category?: { id?: string } };
}

export type Kind = 'spelling' | 'grammar' | 'style';

export interface SpellMatch {
  /** Offsets in the source text. */
  from: number;
  to: number;
  message: string;
  shortMessage?: string;
  ruleId: string;
  ruleDescription: string;
  kind: Kind;
  replacements: string[];
  /** The flagged words as LanguageTool saw them. */
  word: string;
  /** Stays the same while the text around the finding does; "Ignore once" remembers it. */
  key: string;
}

/** Asks LanguageTool about one paragraph. */
export type LtCheck = (text: string, language: string, picky: boolean) => Promise<RawMatch[]>;

/** Remembers LanguageTool's answer for each paragraph text, so an unchanged one is never asked twice. */
export class ParagraphCache {
  private entries = new Map<string, Promise<RawMatch[]>>();

  constructor(private max = 5000) {}

  get(key: string) {
    const found = this.entries.get(key);
    if (found) {
      // Most recently used goes last; the oldest are dropped first.
      this.entries.delete(key);
      this.entries.set(key, found);
    }
    return found;
  }

  set(key: string, value: Promise<RawMatch[]>) {
    this.entries.set(key, value);
    // A failed answer is not worth keeping.
    value.catch(() => {
      if (this.entries.get(key) === value) this.entries.delete(key);
    });
    while (this.entries.size > this.max) this.entries.delete(this.entries.keys().next().value!);
  }

  get size() {
    return this.entries.size;
  }
}

export interface CheckOptions {
  /** LanguageTool code, or "auto". Paragraphs after a `% !lang=xx` comment use that one instead. */
  language: string;
  picky: boolean;
  style: boolean;
  /** Words that are never flagged as misspelled. */
  dictionary: Iterable<string>;
  /** Rule ids to leave out. */
  ignoredRules: Iterable<string>;
  skipEnvironments?: string[];
}

export interface CheckResult {
  matches: SpellMatch[];
  paragraphs: number;
  /** How many paragraphs had to be sent to LanguageTool. */
  asked: number;
}

const STYLE_CATEGORIES = new Set([
  'STYLE', 'REDUNDANCY', 'PLAIN_ENGLISH', 'CREATIVE_WRITING', 'TYPOGRAPHY', 'COLLOQUIALISMS', 'WIKIPEDIA',
  'REPETITIONS_STYLE', 'SEMANTICS', 'STYLE_CREATIVE', 'REGIONALISMS',
]);
const STYLE_TYPES = new Set(['style', 'register', 'typographical']);

export function classify(rule: RawMatch['rule']): Kind {
  // LanguageTool also tags some grammar rules, such as a/an, as "misspelling"; those are not word lookups.
  if (rule.category?.id === 'TYPOS' || (rule.issueType === 'misspelling' && /MORFOLOGIK|HUNSPELL|SPELLER|SPELLING/.test(rule.id))) {
    return 'spelling';
  }
  if (STYLE_TYPES.has(rule.issueType ?? '') || STYLE_CATEGORIES.has(rule.category?.id ?? '')) return 'style';
  return 'grammar';
}

const hash = (text: string) => createHash('sha1').update(text).digest('hex');

/** Words from the user's dictionaries, ready to compare against flagged ones. */
export function dictionarySet(...lists: Iterable<string>[]): Set<string> {
  const set = new Set<string>();
  for (const list of lists) for (const word of list) set.add(word.toLowerCase());
  return set;
}

/** Applies the dictionary, ignored rules and the style switch to the raw findings of one paragraph. */
export function filterMatch(
  match: Pick<RawMatch, 'rule'>,
  word: string,
  options: { dictionary: Set<string>; ignoredRules: Set<string>; style: boolean },
): Kind | null {
  if (options.ignoredRules.has(match.rule.id)) return null;
  const kind = classify(match.rule);
  if (kind === 'style' && !options.style) return null;
  if (kind === 'spelling') {
    const lower = word.toLowerCase();
    // "Word's" and "word." count as the word.
    if (options.dictionary.has(lower) || options.dictionary.has(lower.replace(/['’]s$/, ''))) return null;
  }
  return kind;
}

/**
 * Whether the source behind a finding can be swapped for plain text without breaking the document:
 * braces must balance, and there must be no comment, math or command (accents aside) inside it.
 */
export function canReplace(slice: string): boolean {
  let depth = 0;
  for (let i = 0; i < slice.length; i++) {
    const c = slice[i];
    if (c === '\\') {
      const next = slice[i + 1] ?? '';
      if (/[A-Za-z]/.test(next) && !/^[cvuHkrbd]\{/.test(slice.slice(i + 1, i + 3))) return false;
      if (next === '(' || next === ')' || next === '[' || next === ']') return false;
      i++;
    } else if (c === '%' || c === '$') return false;
    else if (c === '{') depth++;
    else if (c === '}' && --depth < 0) return false;
  }
  return depth === 0;
}

const CONCURRENCY = 4;

export async function checkDocument(
  source: string,
  options: CheckOptions,
  lt: LtCheck,
  cache: ParagraphCache,
): Promise<CheckResult> {
  const converted = convertLatex(source, { skipEnvironments: options.skipEnvironments });
  const paragraphs = splitParagraphs(converted);
  const filters = {
    dictionary: dictionarySet(options.dictionary),
    ignoredRules: new Set(options.ignoredRules),
    style: options.style,
  };

  const jobs = paragraphs.map((paragraph) => {
    const language = languageAt(converted.langMarks, converted.map[paragraph.start]!, options.language);
    return { paragraph, language, key: hash(`${language}\0${options.picky ? 'picky' : 'default'}\0${paragraph.text}`) };
  });

  let asked = 0;
  const answers = new Array<RawMatch[]>(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const index = next++;
      const job = jobs[index]!;
      let pending = cache.get(job.key);
      if (!pending) {
        asked++;
        pending = lt(job.paragraph.text, job.language, options.picky);
        cache.set(job.key, pending);
      }
      answers[index] = await pending;
    }
  };
  await Promise.all(Array.from({ length: Math.min(CONCURRENCY, jobs.length) }, worker));

  const matches: SpellMatch[] = [];
  jobs.forEach(({ paragraph }, index) => {
    for (const raw of answers[index]!) {
      if (raw.length <= 0 || raw.offset < 0 || raw.offset + raw.length > paragraph.text.length) continue;
      const from = paragraph.start + raw.offset;
      const to = from + raw.length;
      // A finding that touches made-up text ("X" for math, "[1]" for a citation) is about the
      // placeholder, not about what the author wrote.
      if (converted.placeholder.slice(from, to).some(Boolean)) continue;
      // The same goes for what is glued to one: the "th" of "$k$-th" or the "s" of "$x$s".
      const joint = (at: number) => /[-–'’]/.test(converted.text[at] ?? '') && converted.placeholder[at + (at < from ? -1 : 1)];
      if (converted.placeholder[from - 1] || converted.placeholder[to] || joint(from - 1) || joint(to)) continue;
      const word = paragraph.text.slice(raw.offset, raw.offset + raw.length);
      const kind = filterMatch(raw, word, filters);
      if (!kind) continue;
      const context = paragraph.text.slice(Math.max(0, raw.offset - 24), raw.offset + raw.length + 24);
      const range = toSourceRange(converted, from, to);
      matches.push({
        ...range,
        message: raw.message,
        ...(raw.shortMessage ? { shortMessage: raw.shortMessage } : {}),
        ruleId: raw.rule.id,
        ruleDescription: raw.rule.description ?? '',
        kind,
        // Suggestions are only offered where applying one cannot leave broken LaTeX behind.
        replacements: canReplace(source.slice(range.from, range.to))
          ? (raw.replacements ?? []).slice(0, 8).map((r) => r.value)
          : [],
        word,
        key: hash(`${raw.rule.id}|${context}`).slice(0, 12),
      });
    }
  });
  matches.sort((a, b) => a.from - b.from || a.to - b.to);
  return { matches, paragraphs: paragraphs.length, asked };
}

/** A LtCheck backed by LanguageTool's HTTP API. */
export function httpCheck(post: (route: string, body: URLSearchParams) => Promise<unknown>): LtCheck {
  return async (text, language, picky) => {
    const body = new URLSearchParams({ text, language, level: picky ? 'picky' : 'default' });
    // With no language set, LanguageTool guesses; these decide between close variants.
    if (language === 'auto') body.set('preferredVariants', 'en-US,pt-BR,de-DE,nl-NL');
    const answer = (await post('/v2/check', body)) as { matches?: RawMatch[] };
    return answer.matches ?? [];
  };
}
