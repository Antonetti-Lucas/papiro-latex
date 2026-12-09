import { describe, expect, it } from 'vitest';
import {
  canReplace, checkDocument, classify, httpCheck, ParagraphCache, type CheckOptions, type LtCheck, type RawMatch,
} from '../src/spell/check';

const raw = String.raw;

/** Flags a few words like LanguageTool would, and remembers every question it was asked. */
function fakeLt() {
  const asked: { text: string; language: string; picky: boolean }[] = [];
  const rule = (id: string, issueType: string, category: string) => ({ id, description: id, issueType, category: { id: category } });
  const check: LtCheck = async (text, language, picky) => {
    asked.push({ text, language, picky });
    const found: RawMatch[] = [];
    const flag = (word: string, make: () => RawMatch['rule'], replacement?: string) => {
      for (const m of text.matchAll(new RegExp(`\\b${word}\\b`, 'g'))) {
        found.push({
          message: `About ${word}`, offset: m.index!, length: word.length,
          replacements: replacement ? [{ value: replacement }] : [], rule: make(),
        });
      }
    };
    flag('tets', () => rule('MORFOLOGIK_RULE_EN_US', 'misspelling', 'TYPOS'), 'test');
    flag('Foo', () => rule('MORFOLOGIK_RULE_EN_US', 'misspelling', 'TYPOS'));
    flag('th', () => rule('MORFOLOGIK_RULE_EN_US', 'misspelling', 'TYPOS'));
    flag('are', () => rule('AGREEMENT', 'grammar', 'GRAMMAR'), 'is');
    flag('very', () => rule('WEAK', 'style', 'STYLE'));
    flag('X', () => rule('A_VS_AN', 'grammar', 'GRAMMAR'));
    return found;
  };
  return { check, asked };
}

const base: CheckOptions = { language: 'en-US', picky: false, style: true, dictionary: [], ignoredRules: [] };

describe('checkDocument', () => {
  it('underlines the right words, inside \\emph and \\section too', async () => {
    const src = raw`\section{A tets title}
Some \emph{tets words} here and a \textbf{very} bold one.`;
    const { check } = fakeLt();
    const { matches } = await checkDocument(src, base, check, new ParagraphCache());
    const words = matches.map((m) => src.slice(m.from, m.to));
    expect(words).toEqual(['tets', 'tets', 'very']);
    expect(matches.map((m) => m.kind)).toEqual(['spelling', 'spelling', 'style']);
    expect(matches[0]!.replacements).toEqual(['test']);
  });

  it('never flags math, citations or labels', async () => {
    const src = raw`The value $tets$ is shown~\cite{tets} in Figure~\ref{tets}\label{tets}. Also \(tets\) and \texttt{tets}.`;
    const { check } = fakeLt();
    const { matches } = await checkDocument(src, base, check, new ParagraphCache());
    expect(matches).toEqual([]);
  });

  it('only asks about paragraphs that changed', async () => {
    const lt = fakeLt();
    const cache = new ParagraphCache();
    const one = 'First paragraph with a tets.\n\nSecond paragraph.\n\nThird paragraph.';
    expect((await checkDocument(one, base, lt.check, cache)).asked).toBe(3);
    expect((await checkDocument(one, base, lt.check, cache)).asked).toBe(0);
    const two = one.replace('Second paragraph.', 'Second paragraph, edited.');
    const result = await checkDocument(two, base, lt.check, cache);
    expect(result.asked).toBe(1);
    expect(lt.asked.at(-1)!.text).toBe('Second paragraph, edited.');
    // The cached findings still land in the right place after text was added above them.
    const moved = 'A new first paragraph.\n\n' + two;
    const after = await checkDocument(moved, base, lt.check, cache);
    expect(after.asked).toBe(1);
    expect(after.matches.map((m) => moved.slice(m.from, m.to))).toEqual(['tets']);
  });

  it('asks once for the same paragraph even when it appears twice', async () => {
    const lt = fakeLt();
    const result = await checkDocument('Same text tets.\n\nSame text tets.', base, lt.check, new ParagraphCache());
    expect(result.asked).toBe(1);
    expect(result.matches).toHaveLength(2);
  });

  it('shares one answer between checks that overlap in time', async () => {
    const lt = fakeLt();
    const cache = new ParagraphCache();
    const slow: LtCheck = async (...args) => {
      await new Promise((resolve) => setTimeout(resolve, 20));
      return lt.check(...args);
    };
    await Promise.all([checkDocument('Alpha tets.', base, slow, cache), checkDocument('Alpha tets.', base, slow, cache)]);
    expect(lt.asked).toHaveLength(1);
  });

  it('does not keep a failed answer', async () => {
    const cache = new ParagraphCache();
    let fail = true;
    const check: LtCheck = async () => {
      if (fail) throw new Error('down');
      return [];
    };
    await expect(checkDocument('Some text.', base, check, cache)).rejects.toThrow('down');
    fail = false;
    expect((await checkDocument('Some text.', base, check, cache)).asked).toBe(1);
  });

  it('drops the oldest answers beyond the limit', async () => {
    const lt = fakeLt();
    const cache = new ParagraphCache(2);
    await checkDocument('One.\n\nTwo.\n\nThree.', base, lt.check, cache);
    expect(cache.size).toBe(2);
    expect((await checkDocument('One.', base, lt.check, cache)).asked).toBe(1);
  });

  it('asks again when the picky setting or the language changes', async () => {
    const lt = fakeLt();
    const cache = new ParagraphCache();
    await checkDocument('Some text.', base, lt.check, cache);
    await checkDocument('Some text.', { ...base, picky: true }, lt.check, cache);
    await checkDocument('Some text.', { ...base, language: 'pt-BR' }, lt.check, cache);
    expect(lt.asked.map((q) => [q.language, q.picky])).toEqual([['en-US', false], ['en-US', true], ['pt-BR', false]]);
  });

  it('checks a paragraph after "% !lang=xx" in that language', async () => {
    const lt = fakeLt();
    const src = 'English text.\n\n% !lang=de-DE\nDeutscher Text.\n\nAuch deutsch.';
    await checkDocument(src, base, lt.check, new ParagraphCache());
    expect(lt.asked.map((q) => [q.text, q.language])).toEqual([
      ['English text.', 'en-US'], ['Deutscher Text.', 'de-DE'], ['Auch deutsch.', 'de-DE'],
    ]);
  });

  it('answers from the cache when only the style switch changes', async () => {
    const lt = fakeLt();
    const cache = new ParagraphCache();
    const src = 'A very odd tets.';
    expect((await checkDocument(src, { ...base, style: true }, lt.check, cache)).matches).toHaveLength(2);
    const quiet = await checkDocument(src, { ...base, style: false }, lt.check, cache);
    expect(quiet.asked).toBe(0);
    expect(quiet.matches.map((m) => m.kind)).toEqual(['spelling']);
  });
});

describe('dictionary and ignored rules', () => {
  const src = 'A tets and a Foo here. Foo again.';

  it('stops flagging a word that is in the dictionary, whatever its case', async () => {
    const { check } = fakeLt();
    const options = { ...base, dictionary: ['TETS', 'foo'] };
    expect((await checkDocument(src, options, check, new ParagraphCache())).matches).toEqual([]);
  });

  it('flags the word again once it leaves the dictionary', async () => {
    const { check } = fakeLt();
    const cache = new ParagraphCache();
    expect((await checkDocument(src, { ...base, dictionary: ['tets'] }, check, cache)).matches).toHaveLength(2);
    expect((await checkDocument(src, { ...base, dictionary: [] }, check, cache)).matches).toHaveLength(3);
  });

  it('accepts a possessive of a dictionary word', async () => {
    const check: LtCheck = async (text) => [
      { message: 'x', offset: 0, length: text.length, rule: { id: 'MORFOLOGIK_RULE_EN_US', issueType: 'misspelling', category: { id: 'TYPOS' } } },
    ];
    const options = { ...base, dictionary: ['Papiro'] };
    expect((await checkDocument("Papiro's", options, check, new ParagraphCache())).matches).toEqual([]);
  });

  it('only filters spelling findings by the dictionary, not grammar ones', async () => {
    const { check } = fakeLt();
    const options = { ...base, dictionary: ['are'] };
    const { matches } = await checkDocument('They are here.', options, check, new ParagraphCache());
    expect(matches.map((m) => m.kind)).toEqual(['grammar']);
  });

  it('leaves out ignored rules', async () => {
    const { check } = fakeLt();
    const options = { ...base, ignoredRules: ['MORFOLOGIK_RULE_EN_US'] };
    expect((await checkDocument(src, options, check, new ParagraphCache())).matches).toEqual([]);
  });

  it('gives a finding a key that survives edits elsewhere', async () => {
    const { check } = fakeLt();
    const first = await checkDocument('Intro.\n\nA tets here.', base, check, new ParagraphCache());
    const second = await checkDocument('Intro, changed a lot.\n\nA tets here.', base, check, new ParagraphCache());
    expect(first.matches[0]!.key).toBe(second.matches[0]!.key);
    const other = await checkDocument('Intro.\n\nA tets there.', base, check, new ParagraphCache());
    expect(other.matches[0]!.key).not.toBe(first.matches[0]!.key);
  });
});

describe('placeholders', () => {
  it('ignores findings on made-up text and on what is glued to it', async () => {
    const lt = fakeLt();
    const src = raw`We use a $k$-th order method and $x$s were fine. The text tets stays flagged.`;
    const { matches } = await checkDocument(src, base, lt.check, new ParagraphCache());
    expect(matches.map((m) => src.slice(m.from, m.to))).toEqual(['tets']);
  });

  it('ignores a finding about the placeholder itself', async () => {
    const lt = fakeLt();
    const { matches } = await checkDocument(raw`Take a $k$ and go.`, base, lt.check, new ParagraphCache());
    expect(matches).toEqual([]);
  });
});

describe('httpCheck', () => {
  it('sends only what LanguageTool accepts: dashed variant codes when the language is auto', async () => {
    const sent: URLSearchParams[] = [];
    const check = httpCheck(async (route, body) => {
      expect(route).toBe('/v2/check');
      sent.push(body);
      return { matches: [] };
    });
    await check('Some text.', 'auto', false);
    await check('Some text.', 'pt-BR', true);
    expect(sent[0]!.get('language')).toBe('auto');
    // LanguageTool answers 400 to a variant without a dash, such as "es".
    for (const variant of sent[0]!.get('preferredVariants')!.split(',')) expect(variant).toMatch(/^[a-z]{2,3}-[A-Z]{2}$/);
    expect(sent[1]!.get('preferredVariants')).toBeNull();
    expect([sent[0]!.get('level'), sent[1]!.get('level')]).toEqual(['default', 'picky']);
  });
});

describe('classify', () => {
  it.each([
    [{ id: 'MORFOLOGIK_RULE_EN_US', issueType: 'misspelling', category: { id: 'TYPOS' } }, 'spelling'],
    [{ id: 'HUNSPELL', category: { id: 'TYPOS' } }, 'spelling'],
    [{ id: 'MORFOLOGIK_RULE_PT_BR', issueType: 'misspelling' }, 'spelling'],
    [{ id: 'EN_A_VS_AN', issueType: 'misspelling', category: { id: 'MISC' } }, 'grammar'],
    [{ id: 'THIS_NNS', issueType: 'grammar', category: { id: 'GRAMMAR' } }, 'grammar'],
    [{ id: 'WORDY', issueType: 'style', category: { id: 'STYLE' } }, 'style'],
    [{ id: 'REDUNDANT', category: { id: 'REDUNDANCY' } }, 'style'],
    [{ id: 'QUOTES', issueType: 'typographical', category: { id: 'TYPOGRAPHY' } }, 'style'],
    [{ id: 'DOUBLE', issueType: 'duplication', category: { id: 'MISC' } }, 'grammar'],
  ])('%j is %s', (rule, kind) => {
    expect(classify(rule)).toBe(kind);
  });
});

describe('canReplace', () => {
  it.each([
    ['tets', true],
    ['an tets', true],
    ["Caf\\'e", true],
    ['\\c{c}\\~ao', true],
    ['na\\"{i}ve', true],
    ['a} b', false],
    ['a {b', false],
    ['an \\emph{tets}', false],
    ['one % comment\ntwo', false],
    ['costs $5', false],
    ['a \\(b', false],
    ['100\\% sure', true],
  ])('%s -> %s', (slice, expected) => {
    expect(canReplace(slice)).toBe(expected);
  });

  it('offers no suggestions where applying one would break the markup', async () => {
    const check: LtCheck = async (text) => [
      { message: 'x', offset: 0, length: text.length, replacements: [{ value: 'fixed' }], rule: { id: 'R', issueType: 'grammar', category: { id: 'GRAMMAR' } } },
    ];
    const safe = await checkDocument('plain words', base, check, new ParagraphCache());
    expect(safe.matches[0]!.replacements).toEqual(['fixed']);
    // "a \textbf{b} c" covered up to the "b" would leave an unbalanced brace behind.
    const unsafe = await checkDocument(raw`a \textbf{b} c`, base, (async (text) => [
      { message: 'x', offset: 0, length: 3, replacements: [{ value: 'fixed' }], rule: { id: 'R', issueType: 'grammar', category: { id: 'GRAMMAR' } } },
    ]) as LtCheck, new ParagraphCache());
    expect(unsafe.matches[0]!.replacements).toEqual([]);
  });
});
