// Colour themes for the code editor. Written here rather than pulled in, so nothing is fetched
// and the list stays short. The default keeps the editor's own light colours.
import { HighlightStyle, syntaxHighlighting } from '@codemirror/language';
import type { Extension } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { tags } from '@lezer/highlight';

export interface EditorTheme {
  id: string;
  label: string;
  dark: boolean;
  extension: Extension;
}

interface Palette {
  dark: boolean;
  background: string;
  text: string;
  selection: string;
  activeLine: string;
  gutter: string;
  gutterText: string;
  /** \section, \begin, \usepackage ... */
  command: string;
  /** Other keywords. */
  keyword: string;
  /** Arguments such as the name in \begin{name}. */
  atom: string;
  bracket: string;
  comment: string;
  number: string;
  error: string;
}

function palette(p: Palette): Extension {
  const theme = EditorView.theme(
    {
      '&': { color: p.text, backgroundColor: p.background },
      '.cm-content': { caretColor: p.text },
      '.cm-cursor, .cm-dropCursor': { borderLeftColor: p.text },
      '&.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection': {
        backgroundColor: p.selection,
      },
      '.cm-activeLine': { backgroundColor: p.activeLine },
      '.cm-gutters': { backgroundColor: p.gutter, color: p.gutterText, border: 'none', borderRight: `1px solid ${p.activeLine}` },
      '.cm-activeLineGutter': { backgroundColor: p.activeLine },
      '&.cm-focused .cm-matchingBracket, &.cm-focused .cm-nonmatchingBracket': { backgroundColor: p.selection },
    },
    { dark: p.dark },
  );
  const highlight = HighlightStyle.define([
    { tag: tags.tagName, color: p.command },
    { tag: tags.keyword, color: p.keyword },
    { tag: tags.atom, color: p.atom },
    { tag: tags.bracket, color: p.bracket },
    { tag: tags.comment, color: p.comment, fontStyle: 'italic' },
    { tag: tags.number, color: p.number },
    { tag: tags.invalid, color: p.error },
  ]);
  return [theme, syntaxHighlighting(highlight)];
}

export const DEFAULT_EDITOR_THEME = 'default';

export const EDITOR_THEMES: EditorTheme[] = [
  { id: DEFAULT_EDITOR_THEME, label: 'Default', dark: false, extension: [] },
  {
    id: 'github-light',
    label: 'GitHub Light',
    dark: false,
    extension: palette({
      dark: false, background: '#ffffff', text: '#24292f', selection: '#b6d6fd', activeLine: '#f3f5f8', gutter: '#ffffff',
      gutterText: '#8c959f', command: '#0550ae', keyword: '#cf222e', atom: '#116329', bracket: '#6e7781', comment: '#6e7781',
      number: '#0a3069', error: '#cf222e',
    }),
  },
  {
    id: 'solarized-light',
    label: 'Solarized Light',
    dark: false,
    extension: palette({
      dark: false, background: '#fdf6e3', text: '#586e75', selection: '#e3dcc2', activeLine: '#f2ebd3', gutter: '#fdf6e3',
      gutterText: '#93a1a1', command: '#268bd2', keyword: '#859900', atom: '#2aa198', bracket: '#93a1a1', comment: '#93a1a1',
      number: '#d33682', error: '#dc322f',
    }),
  },
  {
    id: 'one-dark',
    label: 'One Dark',
    dark: true,
    extension: palette({
      dark: true, background: '#282c34', text: '#abb2bf', selection: '#3e4451', activeLine: '#2c313a', gutter: '#282c34',
      gutterText: '#636d83', command: '#61afef', keyword: '#c678dd', atom: '#98c379', bracket: '#7f848e', comment: '#7f848e',
      number: '#d19a66', error: '#e06c75',
    }),
  },
  {
    id: 'solarized-dark',
    label: 'Solarized Dark',
    dark: true,
    extension: palette({
      dark: true, background: '#002b36', text: '#93a1a1', selection: '#0a4452', activeLine: '#073642', gutter: '#002b36',
      gutterText: '#586e75', command: '#268bd2', keyword: '#859900', atom: '#2aa198', bracket: '#657b83', comment: '#586e75',
      number: '#d33682', error: '#dc322f',
    }),
  },
  {
    id: 'dracula',
    label: 'Dracula',
    dark: true,
    extension: palette({
      dark: true, background: '#282a36', text: '#f8f8f2', selection: '#44475a', activeLine: '#2f3241', gutter: '#282a36',
      gutterText: '#6272a4', command: '#ff79c6', keyword: '#8be9fd', atom: '#50fa7b', bracket: '#bd93f9', comment: '#6272a4',
      number: '#ffb86c', error: '#ff5555',
    }),
  },
];

export function editorTheme(id: string | undefined): EditorTheme {
  return EDITOR_THEMES.find((t) => t.id === id) ?? EDITOR_THEMES[0]!;
}

export interface EditorAppearance {
  theme: string;
  /** In pixels. */
  fontSize: number;
  lineHeight: number;
}

export const DEFAULT_APPEARANCE: EditorAppearance = { theme: DEFAULT_EDITOR_THEME, fontSize: 13, lineHeight: 1.4 };

export const FONT_SIZE_RANGE = { min: 8, max: 36 };
export const LINE_HEIGHTS = [1.2, 1.4, 1.6, 1.8, 2];

/** Settings from storage, kept within what the editor can show. */
export function normalizeAppearance(stored: Partial<EditorAppearance>): EditorAppearance {
  const size = Number(stored.fontSize);
  const height = Number(stored.lineHeight);
  return {
    theme: editorTheme(stored.theme).id,
    fontSize: Number.isFinite(size) && size > 0
      ? Math.min(Math.max(Math.round(size), FONT_SIZE_RANGE.min), FONT_SIZE_RANGE.max)
      : DEFAULT_APPEARANCE.fontSize,
    lineHeight: Number.isFinite(height) && height >= 1 && height <= 3 ? height : DEFAULT_APPEARANCE.lineHeight,
  };
}
