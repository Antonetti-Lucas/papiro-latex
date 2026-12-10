import { describe, expect, it } from 'vitest';
import { cleanTitle, includeCandidates, maskSource, parseOutline, parseProject } from '../src/outline';

const project = (files: Record<string, string>) => async (file: string) => files[file] ?? null;
const summary = async (main: string, files: Record<string, string>) =>
  (await parseOutline(main, project(files))).map((e) => `${e.file}:${e.line} ${e.kind}${e.starred ? '*' : ''} ${e.title}`);

describe('outline parser', () => {
  it('lists the five levels with their line numbers', async () => {
    const main = [
      '\\documentclass{book}',
      '\\begin{document}',
      '\\part{One}',
      '\\chapter{Intro}',
      'text',
      '\\section{Why}',
      '\\subsection{Because}',
      '\\subsubsection{Really}',
      '\\end{document}',
    ].join('\n');
    const entries = await parseOutline('main.tex', project({ 'main.tex': main }));
    expect(entries.map((e) => [e.level, e.line, e.title])).toEqual([
      [0, 3, 'One'], [1, 4, 'Intro'], [2, 6, 'Why'], [3, 7, 'Because'], [4, 8, 'Really'],
    ]);
  });

  it('keeps starred sections, and ignores the short title in brackets', async () => {
    const found = await parseOutline(
      'main.tex',
      project({ 'main.tex': '\\chapter*{Preface}\n\\section[Short]{The long title}\n\\section*[x]{Plain}' }),
    );
    expect(found.map((e) => [e.title, e.starred])).toEqual([['Preface', true], ['The long title', false], ['Plain', true]]);
  });

  it('follows \\input and \\include where they are written, through several levels', async () => {
    const files = {
      'main.tex': '\\section{A}\n\\input{chapters/one}\n\\section{D}\n\\include{chapters/two.tex}\n\\section{F}',
      'chapters/one.tex': '\\section{B}\n\\input{chapters/deep}',
      'chapters/deep.tex': '\\subsection{C}',
      'chapters/two.tex': '\\section{E}',
    };
    expect(await summary('main.tex', files)).toEqual([
      'main.tex:1 section A',
      'chapters/one.tex:1 section B',
      'chapters/deep.tex:1 subsection C',
      'main.tex:3 section D',
      'chapters/two.tex:1 section E',
      'main.tex:5 section F',
    ]);
    expect((await parseProject('main.tex', project(files))).files).toEqual([
      'main.tex', 'chapters/one.tex', 'chapters/deep.tex', 'chapters/two.tex',
    ]);
  });

  it('resolves includes from the main document folder, then the including file', async () => {
    const files = {
      'thesis/main.tex': '\\input{ch/a}',
      'thesis/ch/a.tex': '\\section{A}\n\\input{b}',
      'thesis/ch/b.tex': '\\section{B}',
    };
    expect(await summary('thesis/main.tex', files)).toEqual(['thesis/ch/a.tex:1 section A', 'thesis/ch/b.tex:1 section B']);
  });

  it('stops at files that include themselves, and skips ones that do not exist', async () => {
    const files = {
      'main.tex': '\\input{a}\n\\input{missing}\n\\section{M}',
      'a.tex': '\\section{A}\n\\input{b}',
      'b.tex': '\\section{B}\n\\input{a}\n\\input{main}',
    };
    expect(await summary('main.tex', files)).toEqual(['a.tex:1 section A', 'b.tex:1 section B', 'main.tex:3 section M']);
  });

  it('is empty when the main document does not exist', async () => {
    expect(await parseOutline('main.tex', project({}))).toEqual([]);
  });

  it('ignores comments, verbatim code and escaped percent signs', async () => {
    const text = [
      '% \\section{commented out}',
      '\\section{Real} % \\section{trailing comment}',
      '\\begin{verbatim}',
      '\\section{in verbatim}',
      '\\end{verbatim}',
      '\\begin{lstlisting}\\section{inline listing}\\end{lstlisting} \\section{After}',
      '\\section{100\\% sure}',
      '% \\input{hidden}',
    ].join('\n');
    expect(await summary('main.tex', { 'main.tex': text, 'hidden.tex': '\\section{never}' })).toEqual([
      'main.tex:2 section Real',
      'main.tex:6 section After',
      'main.tex:7 section 100% sure',
    ]);
  });

  it('reads titles with nested braces, line breaks and formatting', async () => {
    const text = '\\section{The \\textbf{bold} and \\emph{{nested}}\n  title\\label{sec:x}}\n\\section{Next}';
    expect(await summary('main.tex', { 'main.tex': text })).toEqual([
      'main.tex:1 section The bold and nested title',
      'main.tex:3 section Next',
    ]);
  });

  it('does not take other commands for headings', async () => {
    const text = '\\sectionmark{x}\n\\subsectionfoo{y}\n\\newcommand{\\mysec}{\\section}\n\\paragraph{Para}';
    expect(await summary('main.tex', { 'main.tex': text })).toEqual([]);
  });

  it('keeps a file name from leaving the project', () => {
    for (const name of ['../secret', '/etc/passwd', 'C:\\secret', '..\\..\\x']) {
      expect(includeCandidates(name, 'main.tex', 'main.tex').filter((c) => c.startsWith('..') || c.startsWith('/'))).toEqual([]);
    }
    expect(includeCandidates('a\\b', 'main.tex', 'main.tex')).toContain('a/b.tex');
  });
});

describe('outline helpers', () => {
  it('cleans titles', () => {
    expect(cleanTitle('A \\texorpdfstring{$x$}{x} title\\footnote{note}')).toBe('A $x$ title');
    expect(cleanTitle('Fish \\& chips~and\\\\ more')).toBe('Fish & chips and more');
  });

  it('masks comments and verbatim but keeps every offset', () => {
    const text = 'a % b\n\\begin{verbatim}\nx\n\\end{verbatim} c\n';
    const masked = maskSource(text);
    expect(masked).toHaveLength(text.length);
    expect(masked.split('\n').length).toBe(text.split('\n').length);
    expect(masked.replace(/\s+/g, ' ').trim()).toBe('a c');
  });
});
