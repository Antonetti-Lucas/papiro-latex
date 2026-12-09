import { describe, expect, it } from 'vitest';
import { parseLog } from '../src/logParser';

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
