import { promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildPattern, findMatches, parseOptions, planReplace, replaceMatches, searchProject, type SearchOptions } from '../src/search';

const plain: SearchOptions = { query: '', caseSensitive: false, wholeWord: false, regex: false };
const pattern = (options: Partial<SearchOptions>) => buildPattern({ ...plain, ...options });
const hits = (text: string, options: Partial<SearchOptions>) =>
  findMatches(text, pattern(options)).matches.map((m) => [m.line, m.column, m.length]);

describe('search patterns', () => {
  it('finds plain text, treating regex characters literally', () => {
    expect(hits('a.b a+b axb', { query: 'a.b' })).toEqual([[1, 0, 3]]);
    expect(hits('cost (50%) [x]', { query: '(50%)' })).toEqual([[1, 5, 5]]);
    expect(hits('\\section{A} \\sectionmark', { query: '\\section' })).toEqual([[1, 0, 8], [1, 12, 8]]);
  });

  it('ignores case unless asked not to', () => {
    expect(hits('Word word WORD', { query: 'word' })).toHaveLength(3);
    expect(hits('Word word WORD', { query: 'word', caseSensitive: true })).toEqual([[1, 5, 4]]);
  });

  it('matches whole words only, with accented letters counting as letters', () => {
    expect(hits('cat concat cats cat.', { query: 'cat', wholeWord: true })).toEqual([[1, 0, 3], [1, 16, 3]]);
    expect(hits('ação reação ação', { query: 'ação', wholeWord: true })).toEqual([[1, 0, 4], [1, 12, 4]]);
    expect(hits('snake_case case', { query: 'case', wholeWord: true })).toEqual([[1, 11, 4]]);
  });

  it('supports regular expressions, and whole word around them', () => {
    expect(hits('fig1 fig22 figx', { query: 'fig\\d+', regex: true })).toEqual([[1, 0, 4], [1, 5, 5]]);
    expect(hits('fig1 fig22', { query: 'fig\\d', regex: true, wholeWord: true })).toEqual([[1, 0, 4]]);
    expect(hits('a\nb\nc', { query: '^b$', regex: true })).toEqual([[2, 0, 1]]);
    // An escape that only works outside unicode mode.
    expect(hits('a-b', { query: 'a\\-b', regex: true })).toHaveLength(1);
  });

  it('reports an invalid pattern and an empty search as a 400', () => {
    expect(() => pattern({ query: '(', regex: true })).toThrow(/Not a valid pattern/);
    expect(() => parseOptions({ query: '' })).toThrow('Enter something');
    expect(() => parseOptions({})).toThrow('Enter something');
  });

  it('never lists an empty match', () => {
    expect(findMatches('abc', pattern({ query: 'x*', regex: true })).count).toBe(0);
    expect(replaceMatches('abc', pattern({ query: 'x*', regex: true }), '-', true)).toEqual({ text: 'abc', count: 0 });
  });
});

describe('match details', () => {
  it('gives line, column and a preview with the match inside it', () => {
    const text = 'first\r\n  second line has the target here\r\nthird';
    const [match] = findMatches(text, pattern({ query: 'target' })).matches;
    expect(match).toMatchObject({ line: 2, column: 22, length: 6 });
    expect(match!.preview.slice(match!.previewStart, match!.previewStart + match!.previewLength)).toBe('target');
    expect(match!.preview).toBe('second line has the target here');
  });

  it('shortens long lines around the match', () => {
    const text = `${'x'.repeat(300)} needle ${'y'.repeat(300)}`;
    const [match] = findMatches(text, pattern({ query: 'needle' })).matches;
    expect(match!.preview.length).toBeLessThan(200);
    expect(match!.preview.slice(match!.previewStart, match!.previewStart + 6)).toBe('needle');
  });

  it('counts past the listing limit', () => {
    const result = findMatches('a '.repeat(50), pattern({ query: 'a' }), 10);
    expect(result.count).toBe(50);
    expect(result.matches).toHaveLength(10);
  });
});

describe('replacing', () => {
  it('replaces plain text literally, including "$" in the replacement', () => {
    expect(replaceMatches('a.b a.b', pattern({ query: 'a.b' }), '$1$&', false)).toEqual({ text: '$1$& $1$&', count: 2 });
  });

  it('expands groups in a regex replacement', () => {
    const re = pattern({ query: '(\\w+)@(?<host>\\w+)', regex: true });
    expect(replaceMatches('me@home', re, '$2:$1 $<host> $$ $& $9', true).text).toBe('home:me home $ me@home $9');
  });
});

describe('searching a project', () => {
  let dir: string;
  beforeEach(async () => {
    dir = await fs.mkdtemp(path.join(os.tmpdir(), 'latexapp-search-'));
    await fs.mkdir(path.join(dir, 'capitulos'));
    await fs.writeFile(path.join(dir, 'main.tex'), 'Um termo aqui.\nOutro Termo.\n');
    await fs.writeFile(path.join(dir, 'capitulos', 'um.tex'), 'termo\r\ntermos\r\n');
    await fs.writeFile(path.join(dir, 'capitulos', 'dois.tex'), 'nada\n');
    await fs.writeFile(path.join(dir, 'refs.bib'), '@book{termo, title={termo}}');
    await fs.writeFile(path.join(dir, 'foto.png'), Buffer.from([0x89, 0x50, 0, 0x74, 0x65, 0x72, 0x6d, 0x6f]));
    await fs.writeFile(path.join(dir, 'latin1.tex'), Buffer.from('termo caf\xe9', 'latin1'));
    await fs.writeFile(path.join(dir, '.latexapp.json'), '{"note":"termo"}');
  });
  afterEach(() => fs.rm(dir, { recursive: true, force: true }));

  it('groups matches by file, in path order, skipping binary, non-UTF-8 and app files', async () => {
    const result = await searchProject(dir, { ...plain, query: 'termo' });
    expect(result.files.map((f) => [f.path, f.count])).toEqual([
      ['capitulos/um.tex', 2], ['main.tex', 2], ['refs.bib', 2],
    ]);
    expect(result.total).toBe(6);
    expect(result.truncated).toBe(false);
  });

  it('finds a term across every file of a folder with whole-word and case options', async () => {
    const result = await searchProject(dir, { ...plain, query: 'termo', wholeWord: true, caseSensitive: true });
    expect(result.files.map((f) => [f.path, f.count])).toEqual([['capitulos/um.tex', 1], ['main.tex', 1], ['refs.bib', 2]]);
  });

  it('plans a replacement without touching files, keeping line endings', async () => {
    const plan = await planReplace(dir, { ...plain, query: 'termo', wholeWord: true }, 'palavra');
    expect(plan.total).toBe(5);
    expect(plan.files.find((f) => f.path === 'capitulos/um.tex')!.text).toBe('palavra\r\ntermos\r\n');
    expect(await fs.readFile(path.join(dir, 'capitulos', 'um.tex'), 'utf8')).toBe('termo\r\ntermos\r\n');
  });
});
