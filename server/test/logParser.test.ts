import { describe, expect, it } from 'vitest';
import { parseLog, parseLogEntries } from '../src/logParser';

describe('parseLog', () => {
  it('reads located errors and names the undefined command', () => {
    const log = [
      './main.tex:4: Undefined control sequence.',
      'l.4 Hello \\nosuchmacro',
      '                      ',
      './chapters/one.tex:9: LaTeX Error: Environment foo undefined.',
      '! Emergency stop.',
      '!  ==> Fatal error occurred, no output PDF file produced!',
    ].join('\n');
    expect(parseLog(log)).toEqual([
      { file: 'main.tex', line: 4, message: 'Undefined control sequence \\nosuchmacro' },
      { file: 'chapters/one.tex', line: 9, message: 'LaTeX Error: Environment foo undefined.' },
      { file: null, line: null, message: 'Emergency stop.' },
    ]);
  });

  it('keeps Windows drive paths whole and drops repeats', () => {
    const line = 'd:/texlive/2026/texmf-dist/tex/latex/x/x.sty:12: Package x Error: nope.';
    expect(parseLog(`${line}\n${line}`)).toEqual([
      { file: 'd:/texlive/2026/texmf-dist/tex/latex/x/x.sty', line: 12, message: 'Package x Error: nope.' },
    ]);
  });
});

describe('parseLogEntries', () => {
  // Trimmed from a real pdfLaTeX log (max_print_line=10000): main.tex inputs part.tex.
  const LOG = [
    '(./main.tex',
    'LaTeX2e <2025-11-01>',
    '(d:/texlive/2026/texmf-dist/tex/latex/base/article.cls',
    'Document Class: article 2025/01/22 v1.4n Standard LaTeX document class',
    '(d:/texlive/2026/texmf-dist/tex/latex/base/size10.clo))',
    '(d:/texlive/2026/texmf-dist/tex/latex/hyperref/hyperref.sty',
    'Package hyperref Warning: Token not allowed in a PDF string (Unicode):',
    '(hyperref)                removing `math shift\' on input line 5.',
    ')',
    'LaTeX Warning: Reference `nolabel\' on page 1 undefined on input line 5.',
    '',
    '',
    '(./part.tex',
    'LaTeX Warning: Reference `missing2\' on page 1 undefined on input line 2.',
    '',
    '',
    'Overfull \\hbox (240.51189pt too wide) in paragraph at lines 4--4',
    '[]\\OT1/cmr/m/n/10 Averyvery (long) word ',
    ' []',
    '',
    ')',
    'Overfull \\hbox (201.55598pt too wide) detected at line 7',
    '\\OT1/cmr/m/n/10 Overfull hbox test text ',
    ' []',
    '',
    'Underfull \\vbox (badness 10000) has occurred while \\output is active',
    'Missing character: There is no ω in font cmr10!',
    '(.build/output.out) (see the transcript file for additional information)',
    'LaTeX Warning: There were undefined references.',
    ')',
  ].join('\n');

  const entries = parseLogEntries(LOG);

  it('attributes warnings to the file TeX was reading', () => {
    expect(entries.find((e) => e.message.includes('nolabel'))).toEqual({
      severity: 'warning', file: './main.tex', line: 5, message: "Reference `nolabel' on page 1 undefined",
    });
    expect(entries.find((e) => e.message.includes('missing2'))).toMatchObject({ file: './part.tex', line: 2 });
  });

  it('joins package warnings that continue on "(package)" lines', () => {
    expect(entries.find((e) => e.message.startsWith('hyperref:'))).toEqual({
      severity: 'warning',
      file: 'd:/texlive/2026/texmf-dist/tex/latex/hyperref/hyperref.sty',
      line: 5,
      message: "hyperref: Token not allowed in a PDF string (Unicode): removing `math shift'",
    });
  });

  it('reads bad boxes with the first line of their range', () => {
    const boxes = entries.filter((e) => e.severity === 'badbox');
    expect(boxes.map((b) => [b.file, b.line])).toEqual([
      ['./part.tex', 4],
      ['./main.tex', 7],
      ['./main.tex', null],
    ]);
    expect(boxes[0]!.message).toBe('Overfull \\hbox (240.51189pt too wide) in paragraph at lines 4--4');
    expect(boxes[2]!.message).toBe('Underfull \\vbox (badness 10000) has occurred while \\output is active');
  });

  it('is not thrown off by brackets in box contents or warning text', () => {
    // After "(long)" and "(see ...)" the file stack must still be [main.tex].
    const last = entries.at(-1)!;
    expect(last).toMatchObject({ file: './main.tex', message: 'There were undefined references.' });
  });

  it('keeps counting files across image and font lines, which hold brackets and "<...>"', () => {
    // Real excerpt: the ")" that closes background.tex follows an image's "<...>" lines.
    const log = [
      '(./main.tex',
      '(./chapters/background.tex',
      'Chapter 2.',
      '<example-image-a.pdf, id=74, 321.2pt x 240.9pt>',
      'File: example-image-a.pdf Graphic file (type pdf)',
      '<use example-image-a.pdf>',
      'Package pdftex.def Info: example-image-a.pdf  used on input line 15.',
      '(pdftex.def)             Requested size: 182.09486pt x 136.57558pt.',
      ') [5]',
      'LaTeX Warning: There were undefined references.',
      ')',
    ].join('\n');
    expect(parseLogEntries(log)).toEqual([
      { severity: 'warning', file: './main.tex', line: null, message: 'There were undefined references.' },
    ]);
  });

  it('keeps missing characters as warnings without a line', () => {
    expect(entries.find((e) => e.message.startsWith('Missing character'))).toMatchObject({
      severity: 'warning', line: null,
    });
  });

  it('removes repeats and respects the limit', () => {
    const again = LOG.split('\n').find((line) => line.includes('nolabel'))!;
    // Inserted inside main.tex, so the repeat has the same file and line.
    const twice = parseLogEntries(LOG.replace(/\n\)$/, `\n${again}\n)`));
    expect(twice.filter((e) => e.message.includes('nolabel'))).toHaveLength(1);
    expect(parseLogEntries(LOG, 2)).toHaveLength(2);
  });

  it('returns nothing for a clean log', () => {
    expect(parseLogEntries('(./main.tex [1] )\n')).toEqual([]);
    expect(parseLogEntries('')).toEqual([]);
  });
});
