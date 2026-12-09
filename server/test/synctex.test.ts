import { describe, expect, it } from 'vitest';
import { parseSynctexEdit, parseSynctexView } from '../src/synctex';

// Output captured from SyncTeX 1.5 on Windows.
const EDIT = `This is SyncTeX command line utility, version 1.5
SyncTeX result begin
Output:C:/work/proj/.build/output.pdf
Input:C:/work/proj/./chapters/one.tex
Line:5
Column:-1
Offset:0
Context:
SyncTeX result end
`;

const VIEW = `This is SyncTeX command line utility, version 1.5
SyncTeX result begin
Output:C:/work/proj/.build/output.pdf
Page:1
x:133.768356
y:702.635132
h:133.768356
v:702.635132
W:343.711060
H:6.420366
before:
offset:-1
middle:
after:
Output:C:/work/proj/.build/output.pdf
Page:1
x:71.999985
y:71.999985
h:71.999985
v:71.999985
W:0.000000
H:0.000000
before:
offset:-1
middle:
after:
Output:C:/work/proj/.build/output.pdf
Page:2
x:100
y:200
h:90
v:210
W:300
H:12
before:
offset:-1
middle:
after:
SyncTeX result end
`;

describe('parseSynctexEdit', () => {
  it('reads the source file and line, keeping the drive letter intact', () => {
    expect(parseSynctexEdit(EDIT)).toEqual([
      { input: 'C:/work/proj/./chapters/one.tex', line: 5, column: 0 },
    ]);
  });

  it('reads several results and keeps a real column', () => {
    const two = EDIT.replace('SyncTeX result end', 'Output:o.pdf\nInput:main.tex\nLine:9\nColumn:4\nSyncTeX result end');
    expect(parseSynctexEdit(two).map((r) => [r.input, r.line, r.column])).toEqual([
      ['C:/work/proj/./chapters/one.tex', 5, 0],
      ['main.tex', 9, 4],
    ]);
  });

  it('returns nothing when SyncTeX found no match or printed an error', () => {
    expect(parseSynctexEdit('SyncTeX result begin\nSyncTeX result end\n')).toEqual([]);
    expect(parseSynctexEdit('This is SyncTeX command line utility\nsynctex_scanner_new_with_output_file failed\n')).toEqual([]);
    expect(parseSynctexEdit('')).toEqual([]);
  });

  it('ignores records without a usable line', () => {
    expect(parseSynctexEdit('SyncTeX result begin\nOutput:a.pdf\nInput:main.tex\nLine:0\nSyncTeX result end')).toEqual([]);
    expect(parseSynctexEdit('SyncTeX result begin\nOutput:a.pdf\nLine:3\nSyncTeX result end')).toEqual([]);
  });
});

describe('parseSynctexView', () => {
  it('turns baseline boxes into top-left rectangles and drops empty placeholders', () => {
    const [first, second, ...rest] = parseSynctexView(VIEW);
    expect(rest).toEqual([]);
    expect(first!.page).toBe(1);
    expect(first!.x).toBeCloseTo(133.768356);
    // The baseline (702.6) minus the box height gives the top edge.
    expect(first!.y).toBeCloseTo(702.635132 - 6.420366);
    expect(first!.width).toBeCloseTo(343.71106);
    expect(first!.height).toBeCloseTo(6.420366);
    expect(second).toEqual({ page: 2, x: 90, y: 198, width: 300, height: 12 });
  });

  it('uses h and H (box) rather than x and y (point), which differ in case only', () => {
    const [box] = parseSynctexView(
      'SyncTeX result begin\nOutput:a.pdf\nPage:1\nx:1\ny:2\nh:50\nv:60\nW:70\nH:8\nSyncTeX result end',
    );
    expect(box).toEqual({ page: 1, x: 50, y: 52, width: 70, height: 8 });
  });

  it('never places a box above the page', () => {
    const [box] = parseSynctexView(
      'SyncTeX result begin\nOutput:a.pdf\nPage:1\nh:5\nv:3\nW:10\nH:8\nSyncTeX result end',
    );
    expect(box!.y).toBe(0);
  });

  it('returns nothing for empty or malformed output', () => {
    expect(parseSynctexView('')).toEqual([]);
    expect(parseSynctexView('SyncTeX result begin\nOutput:a.pdf\nPage:x\nh:1\nv:1\nW:1\nH:1\nSyncTeX result end')).toEqual([]);
  });
});
