import { describe, expect, it } from 'vitest';
import { parseBibEntries, parseBibKeys, scanLabels } from '../src/projectIndex';

describe('scanLabels', () => {
  it('finds labels with their line numbers', () => {
    const text = [
      '\\section{Intro}\\label{sec:intro}',
      'Text.',
      '\\begin{equation}',
      '  a=b \\label{eq:ab}',
      '\\end{equation}',
    ].join('\n');
    expect(scanLabels(text, 'main.tex')).toEqual([
      { key: 'sec:intro', file: 'main.tex', line: 1 },
      { key: 'eq:ab', file: 'main.tex', line: 4 },
    ]);
  });

  it('finds several labels on one line and tolerates spaces', () => {
    expect(scanLabels('\\label{a} and \\label {b}\n', 'x.tex').map((l) => l.key)).toEqual(['a', 'b']);
  });

  it('ignores commented-out labels but not an escaped percent', () => {
    const text = '% \\label{old}\n50\\% done \\label{kept} % \\label{gone}\n\\\\% \\label{after-break}\n';
    expect(scanLabels(text, 'x.tex').map((l) => l.key)).toEqual(['kept']);
  });

  it('skips empty keys and handles CRLF', () => {
    expect(scanLabels('\\label{}\r\n\\label{ok}\r\n', 'x.tex')).toEqual([{ key: 'ok', file: 'x.tex', line: 2 }]);
  });

  it('does not take other commands that start with label', () => {
    expect(scanLabels('\\labelwidth=3cm \\labelitemi{x}', 'x.tex')).toEqual([]);
  });
});

const BIB = `
% a comment with @fake{notakey, title={x}}
@string{jour = "Journal of Things"}
@preamble{"\\newcommand{\\noop}[1]{}"}
@comment{ignored}

@article{smith2020,
  author  = {Smith, Jane and Doe, John},
  title   = {A {Great} Result: {S}ome \\emph{Details}},
  journal = jour,
  year    = 2020,
  note    = "quoted {braces} \\"inside\\""
}

@Book(knuth1984,
  author = "Knuth, Donald",
  title  = {The {TeXbook}},
  date   = {1984-01-01},
)

@inproceedings{no-fields,}

@misc{broken-entry,
  title = {Unclosed
@article{after-broken, title = {Fine}, year = {1999}}
`;

describe('parseBibEntries', () => {
  const entries = parseBibEntries(BIB, 'refs.bib');
  const byKey = Object.fromEntries(entries.map((e) => [e.key, e]));

  it('finds every real entry and skips @string, @preamble and @comment', () => {
    expect(entries.map((e) => e.key)).toEqual(['smith2020', 'knuth1984', 'no-fields', 'broken-entry', 'after-broken']);
  });

  it('does not read entries out of comments in other entries', () => {
    expect(byKey.notakey).toBeUndefined();
  });

  it('reads type, file, title, authors and year', () => {
    expect(byKey.smith2020).toEqual({
      key: 'smith2020',
      type: 'article',
      file: 'refs.bib',
      title: 'A Great Result: Some Details',
      author: 'Smith, Jane and Doe, John',
      year: '2020',
    });
  });

  it('accepts parentheses, quotes, mixed case types and a date field', () => {
    expect(byKey.knuth1984).toMatchObject({ type: 'book', author: 'Knuth, Donald', title: 'The TeXbook', year: '1984' });
  });

  it('recovers after an entry that was never closed', () => {
    expect(byKey['after-broken']).toMatchObject({ title: 'Fine', year: '1999' });
  });

  it('keeps entries that have no fields', () => {
    expect(byKey['no-fields']).toMatchObject({ type: 'inproceedings' });
    expect(byKey['no-fields']!.title).toBeUndefined();
  });
});

describe('parseBibKeys', () => {
  it('lists the keys only', () => {
    expect(parseBibKeys('@article{a, title={x}}\n@book{b:c-d, year=2000}')).toEqual(['a', 'b:c-d']);
  });

  it('returns nothing for text without entries', () => {
    expect(parseBibKeys('')).toEqual([]);
    expect(parseBibKeys('just some words with an @ sign')).toEqual([]);
  });
});
