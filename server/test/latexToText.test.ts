import { describe, expect, it } from 'vitest';
import {
  convertLatex, detectLanguage, languageAt, languageFromName, splitParagraphs, toSourceRange, type Converted,
} from '../src/spell/latexToText';

const raw = String.raw;

/** The source text behind the first occurrence of `word` in the plain text. */
function sourceOf(src: string, converted: Converted, word: string, from = 0) {
  const at = converted.text.indexOf(word, from);
  expect(at, `"${word}" is in the plain text`).toBeGreaterThanOrEqual(0);
  const range = toSourceRange(converted, at, at + word.length);
  return src.slice(range.from, range.to);
}

describe('convertLatex: what is kept', () => {
  it('keeps the words of text commands and maps each word back to the source', () => {
    const src = raw`\section{An intro}
This is \emph{very \textbf{bold}} text.`;
    const c = convertLatex(src);
    expect(c.text).toBe('An intro\n\nThis is very bold text.');
    for (const word of ['An intro', 'This', 'very', 'bold', 'text']) expect(sourceOf(src, c, word)).toBe(word);
  });

  it('handles nested commands', () => {
    const src = raw`\textbf{a \emph{b \textit{c}} d} e`;
    const c = convertLatex(src);
    expect(c.text).toBe('a b c d e');
    expect(sourceOf(src, c, 'c')).toBe('c');
    expect(sourceOf(src, c, 'd')).toBe('d');
  });

  it('joins the lines of a multi-line argument into one paragraph', () => {
    const src = raw`\caption{A long
    caption that
    spans lines}`;
    const c = convertLatex(src);
    expect(c.text).toBe('A long caption that spans lines');
    expect(sourceOf(src, c, 'spans')).toBe('spans');
    expect(sourceOf(src, c, 'long caption')).toBe('long\n    caption');
  });

  it('keeps the text of unknown commands and drops their optional arguments', () => {
    const src = raw`\foo[opt]{kept text} and \bar next`;
    expect(convertLatex(src).text).toBe('kept text and next');
  });

  it('keeps the text argument of \\textcolor and \\href but not the first one', () => {
    const c = convertLatex(raw`\textcolor{red}{warm} and \href{https://x.org}{a link}`);
    expect(c.text).toBe('warm and a link');
  });

  it('turns list items into paragraphs and drops an item label', () => {
    const src = raw`\begin{itemize}
  \item First item
  \item[(a)] Second
\end{itemize}`;
    expect(convertLatex(src).text).toBe('First item\n\nSecond');
  });

  it('drops the options of \\begin and keeps what is inside', () => {
    const c = convertLatex(raw`\begin{figure}[ht]\centering\caption{Result}\end{figure}`);
    expect(c.text).toBe('Result');
  });

  it('writes accents and escapes as the characters they stand for', () => {
    const src = raw`Caf\'e, na\"{i}ve, \c{c}\~ao, stra\ss e, \'\i ndice, 100\% of R\&D costs \$5 a\_b`;
    const c = convertLatex(src);
    expect(c.text).toBe('Café, naïve, ção, straße, índice, 100% of R&D costs $5 a_b');
    expect(sourceOf(src, c, 'Café')).toBe(raw`Caf\'e`);
    expect(sourceOf(src, c, 'naïve')).toBe(raw`na\"{i}ve`);
    expect(sourceOf(src, c, 'ção')).toBe(raw`\c{c}\~ao`);
    expect(sourceOf(src, c, 'índice')).toBe(raw`\'\i ndice`);
  });

  it('writes dashes, quotes and \\LaTeX as text', () => {
    const c = convertLatex("``Quoted'' --- yes -- fine, \\LaTeX{} and \\ldots");
    expect(c.text).toBe('“Quoted” — yes – fine, LaTeX and …');
  });

  it('keeps a title from the preamble and nothing else there', () => {
    const src = raw`\documentclass{article}
\usepackage[utf8]{inputenc}
\newcommand{\foo}{some words}
\title{A Fine Title}
\author{Somebody Unspelled}
\begin{document}
\maketitle
Body text.
\end{document}
After the end.`;
    const c = convertLatex(src);
    expect(c.text).toBe('A Fine Title\n\nBody text.');
    expect(sourceOf(src, c, 'Body')).toBe('Body');
  });

  it('treats a file without \\begin{document} as all body', () => {
    expect(convertLatex(raw`\chapter{One}Some text here.`).text).toBe('One\n\nSome text here.');
  });
});

describe('convertLatex: what is dropped', () => {
  it('drops math and leaves a placeholder so the sentence still reads', () => {
    const src = raw`Let $x^2+y$ be real and \(z\) too. Then \[ a = b \] holds.`;
    const c = convertLatex(src);
    expect(c.text).toBe('Let X be real and X too. Then X holds.');
    const x = c.text.indexOf('X');
    expect(c.placeholder[x]).toBe(true);
    expect(c.placeholder[c.text.indexOf('Let')]).toBe(false);
    expect(sourceOf(src, c, 'X')).toBe('$x^2+y$');
    expect(c.text).not.toContain('x^2');
  });

  it('drops math environments, verbatim, TikZ and tables', () => {
    const c = convertLatex(raw`Before.
\begin{equation}
  E = mc^2
\end{equation}
\begin{verbatim}
this is not prose, tets
\end{verbatim}
\begin{tikzpicture}\node {Hidden};\end{tikzpicture}
\begin{tabular}{ll} cell & cell \\ \end{tabular}
After.`);
    expect(c.text).toBe('Before. X\n\nAfter.');
  });

  it('does not end a sentence at a blank line next to display math', () => {
    const c = convertLatex('We have\n\n\\begin{equation}\na = b\n\\end{equation}\n\nwhere $k$ is fine.');
    expect(c.text).toBe('We have X where X is fine.');
  });

  it('drops comments, and the line break after one', () => {
    const src = 'Hello % hidden tets\nworld\n% a whole line\nagain';
    const c = convertLatex(src);
    expect(c.text).toBe('Hello world again');
    expect(sourceOf(src, c, 'world')).toBe('world');
    expect(c.text).not.toContain('hidden');
    // A percent sign that is escaped is text.
    expect(convertLatex(raw`50\% % gone`).text).toBe('50%');
  });

  it('replaces citations and references with placeholders and drops labels', () => {
    const src = raw`see~\cite[p.~3]{a,b} and Figure~\ref{fig:x}\label{y}. Also \eqref{eq:1}.`;
    const c = convertLatex(src);
    expect(c.text).toBe('see [1] and Figure 1. Also 1.');
    expect(c.text).not.toContain('fig:x');
    expect(c.placeholder[c.text.indexOf('[1]')]).toBe(true);
  });

  it('drops \\includegraphics, \\input, \\usepackage and spacing commands with their arguments', () => {
    const c = convertLatex(raw`A\includegraphics[width=3cm]{pic.png} B\input{other} C\vspace{2cm} D\hspace*{1cm}E`);
    expect(c.text).toBe('A B C DE');
  });

  it('turns \\texttt, \\url and \\verb into placeholders', () => {
    const c = convertLatex(raw`Call \texttt{foo_bar} or \verb|x_y| at \url{http://a.b}.`);
    expect(c.text).toBe('Call X or X at X.');
  });

  it('skips environments from the configurable list', () => {
    const src = raw`Keep. \begin{myenv}drop this\end{myenv} Keep too.`;
    expect(convertLatex(src).text).toContain('drop this');
    expect(convertLatex(src, { skipEnvironments: ['myenv'] }).text).not.toContain('drop this');
  });

  it('does not run away on an unterminated $ or brace', () => {
    expect(convertLatex('Costs $5 for the first one').text).toContain('Costs');
    expect(convertLatex(raw`An \emph{open brace and more text`).text).toContain('more text');
  });
});

describe('convertLatex: footnotes and paragraphs', () => {
  it('moves a footnote after its paragraph, so the sentence runs on', () => {
    const src = raw`The cat\footnote{A note, with erors.} sat down.

Next paragraph.`;
    const c = convertLatex(src);
    expect(c.text).toBe('The cat sat down.\n\nA note, with erors.\n\nNext paragraph.');
    expect(sourceOf(src, c, 'erors')).toBe('erors');
  });

  it('splits paragraphs at blank lines but not at single line breaks', () => {
    const c = convertLatex('one\ntwo\n\n\nthree');
    expect(c.text).toBe('one two\n\nthree');
  });

  it('starts a new paragraph at a section and after it', () => {
    expect(convertLatex(raw`Intro text.\section{Next}More text.`).text).toBe('Intro text.\n\nNext\n\nMore text.');
  });

  it('keeps every character mapped to the source, in order', () => {
    const src = raw`\documentclass{article}
\begin{document}
\section{Intro} % c
Some \emph{text} with $m$ath, a cite~\cite{k} and caf\'e.

\begin{itemize}\item One \item Two\end{itemize}
\end{document}`;
    const c = convertLatex(src);
    expect(c.map).toHaveLength(c.text.length);
    expect(c.ends).toHaveLength(c.text.length);
    let last = 0;
    for (let i = 0; i < c.text.length; i++) {
      expect(c.map[i]).toBeGreaterThanOrEqual(last);
      expect(c.ends[i]).toBeGreaterThan(c.map[i]!);
      last = c.map[i]!;
      // A plain character is the very character in the source.
      if (!c.placeholder[i] && c.ends[i]! - c.map[i]! === 1 && /\S/.test(c.text[i]!)) expect(src[c.map[i]!]).toBe(c.text[i]);
    }
  });
});

describe('splitParagraphs', () => {
  it('returns each paragraph with its place in the text', () => {
    const c = convertLatex('First one.\n\nSecond one.');
    const paragraphs = splitParagraphs(c);
    expect(paragraphs.map((p) => p.text)).toEqual(['First one.', 'Second one.']);
    for (const p of paragraphs) expect(c.text.slice(p.start, p.end)).toBe(p.text);
  });

  it('skips paragraphs with no letters or only made-up text', () => {
    const c = convertLatex('Real words.\n\n$x$\n\n\\begin{equation}a\\end{equation}\n\n1234\n\n[\\cite{a}]');
    expect(splitParagraphs(c).map((p) => p.text)).toEqual(['Real words.']);
  });

  it('gives the same paragraph text for an unchanged paragraph, wherever it sits', () => {
    const a = splitParagraphs(convertLatex('Alpha.\n\nBeta text.\n\nGamma.'));
    const b = splitParagraphs(convertLatex('Alpha.\n\nBeta text, changed.\n\nGamma.'));
    expect(a[0]!.text).toBe(b[0]!.text);
    expect(a[1]!.text).not.toBe(b[1]!.text);
    expect(a[2]!.text).toBe(b[2]!.text);
  });
});

describe('language', () => {
  it.each([
    [raw`\usepackage[brazilian]{babel}`, 'pt-BR'],
    [raw`\usepackage[english,brazilian]{babel}`, 'pt-BR'],
    [raw`\usepackage[brazilian,english]{babel}`, 'en-US'],
    [raw`\usepackage[main=english,german]{babel}`, 'en-US'],
    [raw`\usepackage[ngerman]{babel}`, 'de-DE'],
    [raw`\usepackage[british]{babel}`, 'en-GB'],
    [raw`\usepackage[T1]{fontenc}\usepackage[french]{babel}`, 'fr'],
    [raw`\usepackage{polyglossia}\setmainlanguage{spanish}`, 'es'],
    [raw`\setmainlanguage[variant=british]{english}`, 'en-GB'],
    [raw`\setdefaultlanguage{portuguese}`, 'pt-PT'],
    [raw`% \usepackage[german]{babel}` + '\n' + raw`\usepackage[french]{babel}`, 'fr'],
  ])('detects %s as %s', (source, expected) => {
    expect(detectLanguage(source)).toBe(expected);
  });

  it('finds nothing when no language package is loaded', () => {
    expect(detectLanguage(raw`\usepackage[utf8]{inputenc}\usepackage{babel}`)).toBeUndefined();
    expect(detectLanguage(raw`% \usepackage[german]{babel}`)).toBeUndefined();
    expect(detectLanguage('Just text')).toBeUndefined();
  });

  it('names languages by code too', () => {
    expect(languageFromName('pt_BR')).toBe('pt-BR');
    expect(languageFromName('Brazilian')).toBe('pt-BR');
    expect(languageFromName('klingon')).toBeUndefined();
  });

  it('switches language from a "% !lang=xx" comment onward', () => {
    const src = 'English text.\n\n% !lang=de-DE\nDeutscher Text.\n\n%!lang=fr\nTexte français.';
    const c = convertLatex(src);
    expect(c.langMarks.map((m) => m.lang)).toEqual(['de-DE', 'fr']);
    const paragraphs = splitParagraphs(c);
    const langs = paragraphs.map((p) => languageAt(c.langMarks, c.map[p.start]!, 'en-US'));
    expect(paragraphs.map((p) => p.text)).toEqual(['English text.', 'Deutscher Text.', 'Texte français.']);
    expect(langs).toEqual(['en-US', 'de-DE', 'fr']);
  });

  it('starts a new paragraph at the comment, even in the middle of one', () => {
    const c = convertLatex('First part\n% !lang=es\nsegunda parte');
    expect(splitParagraphs(c).map((p) => p.text)).toEqual(['First part', 'segunda parte']);
  });
});
