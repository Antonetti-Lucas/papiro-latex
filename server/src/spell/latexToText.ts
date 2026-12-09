// Turns LaTeX source into plain text for the grammar checker, keeping a map from every
// character of the text back to the source, so a finding can be underlined in the editor.
//
// Kept: the words inside text commands (\section, \emph, \textbf, \caption, \item ...).
// Dropped: comments, the preamble, \cite/\ref/\label arguments, math, verbatim, TikZ and so on.
// Dropped inline content leaves a short placeholder ("X", "[1]") so sentences still read naturally.

export interface Converted {
  /** Plain text. Paragraphs are separated by a blank line ("\n\n"). */
  text: string;
  /** map[i]: where in the source text[i] starts. */
  map: number[];
  /** ends[i]: just past the last source character that text[i] stands for. */
  ends: number[];
  /** placeholder[i]: text[i] was made up for dropped source (math, a citation ...). */
  placeholder: boolean[];
  /** `% !lang=xx` comments, in source order. */
  langMarks: { at: number; lang: string }[];
}

export interface ConvertOptions {
  /** Environments whose content is dropped, in addition to the built-in list. */
  skipEnvironments?: string[];
}

/** Environments that hold math: they leave a placeholder inside the sentence. */
const MATH_ENVIRONMENTS = new Set([
  'equation', 'align', 'alignat', 'flalign', 'gather', 'multline', 'eqnarray', 'displaymath', 'math', 'split',
  'dmath', 'dgroup', 'cases', 'matrix', 'pmatrix', 'bmatrix', 'vmatrix', 'Vmatrix', 'Bmatrix', 'smallmatrix',
]);

/** Environments whose content is not prose: dropped, without a placeholder. */
const SKIPPED_ENVIRONMENTS = new Set([
  'verbatim', 'Verbatim', 'BVerbatim', 'LVerbatim', 'lstlisting', 'minted', 'tikzpicture', 'pgfpicture', 'circuitikz',
  'axis', 'forest', 'chemfig', 'tabular', 'tabularx', 'tabulary', 'longtable', 'array', 'tabu', 'algorithm',
  'algorithmic', 'algorithm2e', 'thebibliography', 'filecontents', 'comment', 'lstlisting', 'asy', 'luacode',
  'pycode', 'sagesilent', 'sageblock', 'sageverbatim', 'sympycode', 'minted',
]);

/** Environments that take mandatory arguments right after \begin{name}; dropped. */
const ENVIRONMENT_ARGUMENTS: Record<string, number> = { minipage: 1, multicols: 1, adjustbox: 1, wrapfigure: 2, tcolorbox: 0 };

/** Commands whose arguments are dropped entirely: [mandatory arguments]. */
const DROPPED: Record<string, number> = {
  label: 1, includegraphics: 1, input: 1, include: 1, includeonly: 1, subfile: 1, usepackage: 1, RequirePackage: 1,
  documentclass: 1, bibliography: 1, bibliographystyle: 1, addbibresource: 1, newcommand: 2, renewcommand: 2,
  providecommand: 2, DeclareMathOperator: 2, newenvironment: 3, renewenvironment: 3, newtheorem: 2, setlength: 2,
  addtolength: 2, setcounter: 2, addtocounter: 2, pagestyle: 1, thispagestyle: 1, pagenumbering: 1, vspace: 1,
  hspace: 1, graphicspath: 1, hypersetup: 1, geometry: 1, index: 1, color: 1, definecolor: 3, bibitem: 1, todo: 1,
  thanks: 1, marginpar: 1, theoremstyle: 1, numberwithin: 2, newcolumntype: 2, newglossaryentry: 2, newacronym: 3,
  nocite: 1, usetikzlibrary: 1, usetheme: 1, usecolortheme: 1, setbeamertemplate: 2, setbeamercolor: 2,
  titlegraphic: 1, glsadd: 1, phantomsection: 0, addcontentsline: 3, tableofcontents: 0, listoffigures: 0,
  listoftables: 0, printbibliography: 0, printindex: 0, maketitle: 0, newline: 0, hline: 0, cline: 1, toprule: 0,
  midrule: 0, bottomrule: 0, centering: 0, raggedright: 0, raggedleft: 0, newpage: 0, clearpage: 0, cleardoublepage: 0,
  hfill: 0, vfill: 0, bigskip: 0, medskip: 0, smallskip: 0, noindent: 0, indent: 0, appendix: 0, frontmatter: 0,
  mainmatter: 0, backmatter: 0, sloppy: 0, fussy: 0, selectlanguage: 1, setmainlanguage: 1, setotherlanguage: 1,
  setdefaultlanguage: 1, babelprovide: 1, pdfbookmark: 2, hyphenation: 1, linebreak: 0, nolinebreak: 0,
  pagebreak: 0, nopagebreak: 0,
};

/** Commands replaced by a placeholder; their arguments are dropped. [placeholder, mandatory arguments] */
const PLACEHOLDERS: Record<string, [string, number]> = {
  cite: ['[1]', 1], citep: ['[1]', 1], citet: ['[1]', 1], citealp: ['[1]', 1], citealt: ['[1]', 1],
  citeauthor: ['Author', 1], citeyear: ['2000', 1], parencite: ['[1]', 1], textcite: ['[1]', 1],
  autocite: ['[1]', 1], smartcite: ['[1]', 1], footcite: ['[1]', 1], cites: ['[1]', 1],
  ref: ['1', 1], eqref: ['1', 1], pageref: ['1', 1], autoref: ['1', 1], cref: ['1', 1], Cref: ['1', 1],
  vref: ['1', 1], nameref: ['Name', 1], subref: ['1', 1], labelcref: ['1', 1],
  url: ['X', 1], path: ['X', 1], lstinline: ['X', 1], code: ['X', 1], texttt: ['X', 1], mintinline: ['X', 2],
  gls: ['X', 1], Gls: ['X', 1], glspl: ['X', 1], Glspl: ['X', 1], acrshort: ['X', 1], acrlong: ['X', 1],
  acrfull: ['X', 1], ac: ['X', 1], Ac: ['X', 1], acs: ['X', 1], acl: ['X', 1], acp: ['X', 1],
  num: ['1', 1], SI: ['1', 2], si: ['X', 1], qty: ['1', 2], ang: ['1', 1], unit: ['X', 1],
  foreignlanguage: ['X', 2], today: ['X', 0],
};

/** Commands that drop their first mandatory argument and keep the text that follows. */
const KEEP_AFTER_FIRST: Record<string, number> = {
  textcolor: 1, colorbox: 1, href: 1, hyperlink: 1, hypertarget: 1, hyperref: 0, fcolorbox: 2,
};

/** Commands that start and end a paragraph around their text argument. */
const HEADINGS = new Set([
  'section', 'subsection', 'subsubsection', 'chapter', 'part', 'paragraph', 'subparagraph', 'caption', 'title',
  'subtitle', 'frametitle', 'framesubtitle', 'subcaption', 'captionof',
]);

/** Commands that produce text directly. */
const TEXT_COMMANDS: Record<string, string> = {
  LaTeX: 'LaTeX', TeX: 'TeX', LaTeXe: 'LaTeX2e', XeTeX: 'XeTeX', BibTeX: 'BibTeX',
  ldots: '…', dots: '…', textellipsis: '…', cdots: '…', textbackslash: '\\', textbar: '|', textbullet: '•',
  ss: 'ß', o: 'ø', O: 'Ø', ae: 'æ', AE: 'Æ', oe: 'œ', OE: 'Œ', aa: 'å', AA: 'Å', l: 'ł', L: 'Ł', i: 'ı', j: 'ȷ',
  copyright: '©', S: '§', P: '¶', pounds: '£', textendash: '–', textemdash: '—', textquoteleft: '‘',
  textquoteright: '’', textquotedblleft: '“', textquotedblright: '”', euro: '€', texteuro: '€', degree: '°',
  textdegree: '°', textregistered: '®', texttrademark: '™', ldotsx: '…', guillemotleft: '«', guillemotright: '»',
  flqq: '«', frqq: '»', glqq: '„', grqq: '“',
};

const ACCENTS: Record<string, string> = {
  "'": '́', '`': '̀', '^': '̂', '"': '̈', '~': '̃', '=': '̄', '.': '̇',
  u: '̆', v: '̌', H: '̋', c: '̧', k: '̨', r: '̊', b: '̱', d: '̣',
};
/** Control words that are letters: TeX ignores the space after them. */
const LETTER_COMMANDS = new Set(['ss', 'o', 'O', 'ae', 'AE', 'oe', 'OE', 'aa', 'AA', 'l', 'L', 'i', 'j']);
const ACCENT_LETTER_COMMANDS =new Set(['u', 'v', 'H', 'c', 'k', 'r', 'b', 'd']);

const isLetter = (c: string | undefined) => c !== undefined && /[A-Za-z@]/.test(c);

/** Collects the plain text and its offsets, holding back spaces until text follows them. */
class Out {
  text = '';
  map: number[] = [];
  ends: number[] = [];
  placeholder: boolean[] = [];
  private gap: '' | ' ' | '\n\n' = '';
  private gapStart = 0;
  private gapEnd = 0;
  /** The gap is a blank line, which does not end a sentence next to display math. */
  private gapSoft = false;
  private afterDisplay = false;

  private flush() {
    if (this.gap && this.text) {
      for (const ch of this.gap) this.add(ch, this.gapStart, this.gapEnd, false);
    }
    this.gap = '';
    this.gapSoft = false;
  }

  private add(ch: string, start: number, end: number, placeholder: boolean) {
    this.text += ch;
    this.map.push(start);
    this.ends.push(end);
    this.placeholder.push(placeholder);
  }

  /** Real text; every character of it stands for the whole source range. */
  char(text: string, start: number, end: number) {
    this.flush();
    this.afterDisplay = false;
    for (const ch of text) this.add(ch, start, end, false);
  }

  /** Text that stands for dropped source. */
  fake(text: string, start: number, end: number, display = false) {
    if (display && this.gap === '\n\n' && this.gapSoft) this.gap = ' ';
    this.flush();
    for (const ch of text) this.add(ch, start, end, true);
    this.afterDisplay = display;
  }

  space(start: number, end: number) {
    if (this.gap === '') {
      this.gap = ' ';
      this.gapStart = start;
    }
    this.gapEnd = end;
  }

  /** A paragraph break; `soft` ones are blank lines in the source. */
  para(start: number, end: number, soft = false) {
    if (soft && this.afterDisplay) return this.space(start, end);
    if (this.gap !== '\n\n') {
      if (this.gap === '') this.gapStart = start;
      this.gap = '\n\n';
      this.gapSoft = soft;
    } else if (!soft) this.gapSoft = false;
    this.gapEnd = end;
  }
}

function skipSpaces(src: string, i: number, end: number, newlines = true) {
  let at = i;
  let newline = false;
  while (at < end) {
    const c = src[at];
    if (c === ' ' || c === '\t' || c === '\r') at++;
    else if (c === '\n' && newlines && !newline) {
      newline = true;
      at++;
    } else break;
  }
  return at;
}

/** Index just past the group that opens at `i`, or -1 when it never closes. */
function skipGroup(src: string, i: number, end: number, open: string, close: string): number {
  let depth = 0;
  for (let at = i; at < end; at++) {
    const c = src[at];
    if (c === '\\') at++;
    else if (c === '%') {
      while (at < end && src[at] !== '\n') at++;
    } else if (c === open) depth++;
    else if (c === close && --depth === 0) return at + 1;
  }
  return -1;
}

/** The `\end{name}` that closes the environment whose content starts at `from`. */
function findEnd(src: string, from: number, name: string, end: number): number {
  const begin = `\\begin{${name}}`;
  const close = `\\end{${name}}`;
  let depth = 1;
  let at = from;
  while (at < end) {
    const nextClose = src.indexOf(close, at);
    if (nextClose < 0 || nextClose >= end) return -1;
    const nextBegin = src.indexOf(begin, at);
    if (nextBegin >= 0 && nextBegin < nextClose) {
      depth++;
      at = nextBegin + begin.length;
    } else if (--depth === 0) return nextClose;
    else at = nextClose + close.length;
  }
  return -1;
}

const LANG_COMMENT = /^%\s*!\s*(?:lang|tex\s+spellcheck)\s*=\s*([A-Za-z]{2,3}(?:[-_][A-Za-z0-9]{2,4})?)\b/i;

export function convertLatex(src: string, options: ConvertOptions = {}): Converted {
  const out = new Out();
  const langMarks: Converted['langMarks'] = [];
  const skipped = new Set([...SKIPPED_ENVIRONMENTS, ...(options.skipEnvironments ?? [])]);
  let deferred: [number, number][] = [];

  // Text before \begin{document} is the preamble: only the title is prose there.
  const begin = /^[^%\n]*?\\begin\{document\}/m.exec(src);
  const bodyStart = begin ? begin.index + begin[0].length : 0;
  const docEnd = /^[^%\n]*?\\end\{document\}/m.exec(src);
  const bodyEnd = docEnd && docEnd.index >= bodyStart ? docEnd.index : src.length;

  /** The line that follows the line break at `at` has nothing on it. */
  const blankLineAfter = (at: number, to: number) => {
    const lineEnd = src.indexOf('\n', at + 1);
    return src.slice(at + 1, lineEnd < 0 || lineEnd > to ? to : lineEnd).trim() === '';
  };

  /** Where the paragraph ends: footnotes held back so far go after it. */
  const paragraphBreak = (start: number, end: number, soft = false) => {
    out.para(start, end, soft);
    if (!deferred.length) return;
    const notes = deferred;
    deferred = [];
    for (const [from, to] of notes) {
      scan(from, to);
      out.para(to, to);
    }
  };

  /** Skips the optional and `count` mandatory arguments of a command. */
  const skipArguments = (from: number, to: number, count: number, tokenFirst = false) => {
    if (count === 0) return from;
    let at = from;
    let left = count;
    while (left > 0) {
      const next = skipSpaces(src, at, to);
      if (src[next] === '[') {
        const after = skipGroup(src, next, to, '[', ']');
        if (after < 0) break;
        at = after;
      } else if (src[next] === '{') {
        const after = skipGroup(src, next, to, '{', '}');
        if (after < 0) break;
        at = after;
        left--;
      } else if (tokenFirst && left === count && src[next] === '\\' && isLetter(src[next + 1])) {
        // A command name that is not in braces, as in \newcommand\name.
        let stop = next + 1;
        while (isLetter(src[stop])) stop++;
        at = stop;
        left--;
      } else break;
    }
    return at;
  };

  function scan(from: number, to: number) {
    let i = from;
    while (i < to) {
      const c = src[i]!;

      if (c === '%') {
        const lineEnd = src.indexOf('\n', i);
        const end = lineEnd < 0 || lineEnd > to ? to : lineEnd;
        const lang = LANG_COMMENT.exec(src.slice(i, end));
        if (lang) {
          langMarks.push({ at: i, lang: lang[1]!.replace('_', '-') });
          paragraphBreak(i, end);
        }
        // The line break after a comment is swallowed as well.
        i = end < to ? end + 1 : end;
        continue;
      }

      if (c === '\n' || c === ' ' || c === '\t' || c === '\r') {
        if (c === '\n') {
          const lineStart = src.lastIndexOf('\n', i - 1) + 1;
          if (src.slice(lineStart, i).trim() === '') paragraphBreak(i, i + 1, true);
          else out.space(i, i + 1);
        } else out.space(i, i + 1);
        i++;
        continue;
      }

      if (c === '$') {
        const display = src[i + 1] === '$';
        const open = display ? 2 : 1;
        let at = i + open;
        let close = -1;
        while (at < to) {
          if (src[at] === '\\') at += 2;
          else if (src[at] === '$') {
            close = at;
            break;
          } else if (src[at] === '\n' && blankLineAfter(at, to)) break;
          else at++;
        }
        if (close < 0 || (display && src[close + 1] !== '$')) {
          i++;
          continue;
        }
        const after = close + open;
        out.fake('X', i, after, display);
        i = after;
        continue;
      }

      if (c === '{' || c === '}' || c === '&' || c === '^' || c === '_' || c === '#') {
        i++;
        continue;
      }
      if (c === '~') {
        out.space(i, i + 1);
        i++;
        continue;
      }
      if (c === '-' && src[i + 1] === '-') {
        const length = src[i + 2] === '-' ? 3 : 2;
        out.char(length === 3 ? '—' : '–', i, i + length);
        i += length;
        continue;
      }
      if ((c === '`' || c === "'") && src[i + 1] === c) {
        out.char(c === '`' ? '“' : '”', i, i + 2);
        i += 2;
        continue;
      }
      if (c === '`') {
        out.char('‘', i, i + 1);
        i++;
        continue;
      }

      if (c !== '\\') {
        out.char(c, i, i + 1);
        i++;
        continue;
      }

      // A backslash: a control symbol or a command.
      const next = src[i + 1];
      if (next === undefined) {
        i++;
        continue;
      }
      if (!isLetter(next)) {
        i = controlSymbol(i, to);
        continue;
      }
      let nameEnd = i + 1;
      while (isLetter(src[nameEnd])) nameEnd++;
      const name = src.slice(i + 1, nameEnd);
      let after = nameEnd;
      if (src[after] === '*') after++;
      i = command(name, i, after, to);
    }
  }

  /** `\%`, `\\`, `\(`, accents and the like; returns where to go on. */
  function controlSymbol(i: number, to: number): number {
    const next = src[i + 1]!;
    if ('%&$#_{}'.includes(next)) {
      out.char(next, i, i + 2);
      return i + 2;
    }
    if (next === '\\') {
      out.space(i, i + 2);
      let at = i + 2;
      if (src[at] === '*') at++;
      if (src[at] === '[') {
        const after = skipGroup(src, at, to, '[', ']');
        if (after > 0) at = after;
      }
      return at;
    }
    if (next === ' ' || next === ',' || next === ';' || next === ':' || next === '>' || next === '<' || next === '\n') {
      out.space(i, i + 2);
      return i + 2;
    }
    if (next === '(' || next === '[') {
      const close = src.indexOf(next === '(' ? '\\)' : '\\]', i + 2);
      if (close < 0 || close >= to) return i + 2;
      out.fake('X', i, close + 2, next === '[');
      return close + 2;
    }
    if (next in ACCENTS && "'`^\"~=.".includes(next)) {
      const result = accented(next, i + 2, to, i);
      if (result >= 0) return result;
    }
    return i + 2;
  }

  /** Emits a letter with an accent mark; returns the next index, or -1 when no letter follows. */
  function accented(symbol: string, from: number, to: number, start: number): number {
    let at = from;
    if (ACCENT_LETTER_COMMANDS.has(symbol)) at = skipSpaces(src, at, to, false);
    let letter: string | undefined;
    let stop = at;
    if (src[at] === '{') {
      const after = skipGroup(src, at, to, '{', '}');
      const inner = after > 0 ? src.slice(at + 1, after - 1).trim() : '';
      if (after > 0 && (inner.length === 1 || /^\\[ij]$/.test(inner))) {
        letter = inner.startsWith('\\') ? inner[1] : inner;
        stop = after;
      }
    } else if (src[at] === '\\' && (src[at + 1] === 'i' || src[at + 1] === 'j') && !isLetter(src[at + 2])) {
      letter = src[at + 1];
      stop = at + 2;
      // TeX skips the spaces after a control word.
      if (src[stop] === ' ') stop++;
    } else if (at < to && /[A-Za-z]/.test(src[at]!)) {
      letter = src[at];
      stop = at + 1;
    }
    if (letter === undefined) return -1;
    const composed = (letter + ACCENTS[symbol]).normalize('NFC');
    out.char(composed.length === 1 ? composed : letter, start, stop);
    return stop;
  }

  /** Handles `\name`; `after` is just past the name and a star. Returns where to go on. */
  function command(name: string, start: number, after: number, to: number): number {
    if (name === 'begin' || name === 'end') return environment(name, start, after, to);

    if (name.length === 1 && ACCENT_LETTER_COMMANDS.has(name)) {
      const next = accented(name, after, to, start);
      if (next >= 0) return next;
    }

    if (name === 'verb' || name === 'lstinline' || name === 'mintinline') {
      // \verb|text| ends at the same character that opens it.
      const delimiter = src[after];
      if (name === 'verb' && delimiter && delimiter !== '{') {
        const close = src.indexOf(delimiter, after + 1);
        if (close > 0 && close < to) {
          out.fake('X', start, close + 1);
          return close + 1;
        }
      }
    }

    if (name === 'footnote' || name === 'footnotetext' || name === 'endnote') {
      const at = skipSpaces(src, skipOptional(after, to), to);
      const close = src[at] === '{' ? skipGroup(src, at, to, '{', '}') : -1;
      if (close < 0) return after;
      deferred.push([at + 1, close - 1]);
      return close;
    }

    if (name === 'item') {
      paragraphBreak(start, after);
      return skipOptional(after, to);
    }

    if (name === 'par') {
      paragraphBreak(start, after);
      return after;
    }

    if (HEADINGS.has(name)) {
      paragraphBreak(start, after);
      let at = skipOptional(after, to);
      if (name === 'captionof') at = skipArguments(at, to, 1);
      const open = skipSpaces(src, at, to);
      const close = src[open] === '{' ? skipGroup(src, open, to, '{', '}') : -1;
      if (close < 0) return at;
      scan(open + 1, close - 1);
      paragraphBreak(close, close);
      return close;
    }

    if (name in KEEP_AFTER_FIRST) {
      const dropped = KEEP_AFTER_FIRST[name]!;
      return dropped === 0 ? skipOptional(after, to) : skipArguments(after, to, dropped);
    }

    const placeholder = PLACEHOLDERS[name];
    if (placeholder) {
      const [text, count] = placeholder;
      const end = skipArguments(after, to, count);
      out.fake(text, start, end);
      return end;
    }

    if (name in DROPPED) {
      return skipArguments(after, to, DROPPED[name]!, name === 'newcommand' || name === 'renewcommand' || name === 'providecommand');
    }

    if (name === 'def' || name === 'let' || name === 'edef' || name === 'gdef') {
      // \def\name#1{body}: everything up to and including the body.
      const open = src.indexOf('{', after);
      if (open < 0 || open >= to) return after;
      const close = skipGroup(src, open, to, '{', '}');
      return close < 0 ? after : close;
    }

    if (name in TEXT_COMMANDS) {
      const text = TEXT_COMMANDS[name]!;
      // Letters such as \ss swallow the space after them, as in TeX; \LaTeX and \ldots keep it, so the text reads on.
      const end = LETTER_COMMANDS.has(name) && src[after] === ' ' ? after + 1 : after;
      out.char(text, start, end);
      // \LaTeX{} has empty braces to skip.
      if (src[end] === '{' && src[end + 1] === '}') return end + 2;
      return end;
    }

    if (name === 'enquote' || name === 'mkbibquote') {
      const open = skipSpaces(src, after, to, false);
      const close = src[open] === '{' ? skipGroup(src, open, to, '{', '}') : -1;
      if (close < 0) return after;
      out.char('“', start, open + 1);
      scan(open + 1, close - 1);
      out.char('”', close - 1, close);
      return close;
    }

    // Anything else: the command name is skipped and its text arguments are kept.
    // An optional argument right after the name is settings, not text.
    return skipOptional(after, to, false);
  }

  function skipOptional(from: number, to: number, allowSpace = true) {
    const at = allowSpace ? skipSpaces(src, from, to, false) : from;
    if (src[at] !== '[') return from;
    const close = skipGroup(src, at, to, '[', ']');
    return close < 0 ? from : close;
  }

  function environment(kind: 'begin' | 'end', start: number, after: number, to: number): number {
    const open = skipSpaces(src, after, to, false);
    const close = src[open] === '{' ? skipGroup(src, open, to, '{', '}') : -1;
    if (close < 0) return after;
    const name = src.slice(open + 1, close - 1).trim();
    const base = name.replace(/\*$/, '');
    if (kind === 'end') {
      if (!MATH_ENVIRONMENTS.has(base)) paragraphBreak(start, close);
      return close;
    }
    if (MATH_ENVIRONMENTS.has(base) || skipped.has(name) || skipped.has(base)) {
      const stop = findEnd(src, close, name, to);
      const end = stop < 0 ? to : stop + `\\end{${name}}`.length;
      if (MATH_ENVIRONMENTS.has(base)) out.fake('X', start, end, true);
      else paragraphBreak(start, end);
      return end;
    }
    paragraphBreak(start, close);
    const count = ENVIRONMENT_ARGUMENTS[base] ?? 0;
    return count ? skipArguments(close, to, count) : skipOptional(close, to, false);
  }

  // The preamble is only searched for \title.
  if (begin) {
    let at = 0;
    while (at < bodyStart) {
      const found = /\\(title|subtitle)\b\*?/.exec(src.slice(at, bodyStart));
      if (!found) break;
      const nameStart = at + found.index;
      const open = skipSpaces(src, nameStart + found[0].length, bodyStart);
      const close = src[open] === '{' ? skipGroup(src, open, bodyStart, '{', '}') : -1;
      // A \title that sits on a comment line is not one.
      const lineStart = src.lastIndexOf('\n', nameStart) + 1;
      if (close > 0 && !src.slice(lineStart, nameStart).includes('%')) {
        paragraphBreak(nameStart, nameStart);
        scan(open + 1, close - 1);
        paragraphBreak(close, close);
        at = close;
      } else at = nameStart + found[0].length;
    }
  }
  // `% !lang` lines in the preamble still count.
  if (begin) {
    for (const match of src.slice(0, bodyStart).matchAll(/^[ \t]*(%.*)$/gm)) {
      const lang = LANG_COMMENT.exec(match[1]!);
      if (lang) langMarks.push({ at: match.index!, lang: lang[1]!.replace('_', '-') });
    }
  }

  scan(bodyStart, bodyEnd);
  paragraphBreak(bodyEnd, bodyEnd);
  langMarks.sort((a, b) => a.at - b.at);

  return { text: out.text, map: out.map, ends: out.ends, placeholder: out.placeholder, langMarks };
}

export interface Paragraph {
  /** Where the paragraph starts and ends in `Converted.text`. */
  start: number;
  end: number;
  text: string;
}

/** Splits the plain text at blank lines. Paragraphs with no letters in them are left out. */
export function splitParagraphs(converted: Pick<Converted, 'text' | 'placeholder'>): Paragraph[] {
  const { text, placeholder } = converted;
  const paragraphs: Paragraph[] = [];
  let start = 0;
  const flush = (end: number) => {
    const piece = text.slice(start, end);
    if (!/\p{L}/u.test(piece)) return;
    // Nothing but made-up text is nothing to check.
    if (![...piece].some((_, k) => /\p{L}/u.test(piece[k]!) && !placeholder[start + k])) return;
    paragraphs.push({ start, end, text: piece });
  };
  for (let at = text.indexOf('\n\n'); at >= 0; at = text.indexOf('\n\n', start)) {
    flush(at);
    start = at + 2;
    while (text[start] === '\n') start++;
  }
  flush(text.length);
  return paragraphs;
}

/** The source range behind `text[from, to)`. */
export function toSourceRange(converted: Pick<Converted, 'map' | 'ends'>, from: number, to: number) {
  const last = Math.max(from, to - 1);
  return { from: converted.map[from]!, to: Math.max(converted.ends[last]!, converted.map[from]! + 1) };
}

const LANGUAGE_NAMES: Record<string, string> = {
  english: 'en-US', american: 'en-US', usenglish: 'en-US', british: 'en-GB', ukenglish: 'en-GB',
  australian: 'en-AU', canadian: 'en-CA', newzealand: 'en-NZ', brazilian: 'pt-BR', brazil: 'pt-BR',
  portuguese: 'pt-PT', portugues: 'pt-PT', german: 'de-DE', ngerman: 'de-DE', germanb: 'de-DE',
  austrian: 'de-AT', naustrian: 'de-AT', swissgerman: 'de-CH', nswissgerman: 'de-CH', french: 'fr',
  francais: 'fr', frenchb: 'fr', acadian: 'fr', canadien: 'fr', spanish: 'es', catalan: 'ca', italian: 'it',
  dutch: 'nl', polish: 'pl-PL', russian: 'ru-RU', ukrainian: 'uk-UA', swedish: 'sv', danish: 'da',
  norsk: 'nb', norwegian: 'nb', nynorsk: 'nn', greek: 'el-GR', galician: 'gl-ES', esperanto: 'eo',
  romanian: 'ro-RO', slovak: 'sk-SK', slovene: 'sl-SI', slovenian: 'sl-SI', irish: 'ga-IE', persian: 'fa',
  arabic: 'ar', japanese: 'ja-JP', chinese: 'zh-CN', breton: 'br-FR', asturian: 'ast-ES',
};

/** Maps a babel/polyglossia language name, or a code such as `pt_BR`, to a LanguageTool code. */
export function languageFromName(name: string): string | undefined {
  const trimmed = name.trim();
  const known = LANGUAGE_NAMES[trimmed.toLowerCase()];
  if (known) return known;
  return /^[a-z]{2,3}([-_][A-Za-z]{2})?$/.test(trimmed) ? trimmed.replace('_', '-') : undefined;
}

/**
 * The document language that `\usepackage[...]{babel}` or polyglossia sets in the preamble:
 * the last language in babel's list is the main one. Undefined when neither is used.
 */
export function detectLanguage(source: string): string | undefined {
  const text = source.replace(/(^|[^\\])%.*$/gm, '$1');
  const polyglossia = /\\set(?:main|default)language\s*(?:\[([^\]]*)\])?\s*\{([^}]+)\}/.exec(text);
  if (polyglossia) {
    const variant = /variant\s*=\s*([A-Za-z]+)/.exec(polyglossia[1] ?? '')?.[1];
    return (variant && languageFromName(variant)) || languageFromName(polyglossia[2]!);
  }
  const babel = /\\usepackage\s*\[([^\]]*)\]\s*\{[^}]*\bbabel\b[^}]*\}/.exec(text);
  if (!babel) return undefined;
  const options = babel[1]!.split(',').map((o) => o.trim()).filter(Boolean);
  const main = options.find((o) => /^main\s*=/.test(o))?.split('=')[1];
  const languages = options.filter((o) => !o.includes('='));
  for (const choice of [main, languages.at(-1)]) {
    const code = choice && languageFromName(choice);
    if (code) return code;
  }
  return undefined;
}

/** The language in force at a source offset, given the `% !lang=xx` comments. */
export function languageAt(marks: Converted['langMarks'], offset: number, fallback: string): string {
  let lang = fallback;
  for (const mark of marks) {
    if (mark.at > offset) break;
    lang = mark.lang;
  }
  return lang;
}
