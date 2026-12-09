import { useEffect, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { api, type SpellStatus } from '../api';
import symbolData from '../data/symbols.json';
import { relativeToMain } from '../latexText';
import { describeSpell } from '../useSpellStatus';
import type { EditorHandle } from './CodeEditor';

interface Props {
  projectId: string;
  editor: RefObject<EditorHandle | null>;
  /** Every file of the project, as relative paths. */
  files: string[];
  mainDocument: string;
  onSyncToPdf(): void;
  onUpload(files: File[]): void;
  /** The spelling and grammar check: on or off, how the checker is doing, and the switch. */
  spell: { enabled: boolean; status: SpellStatus | null; onToggle(): void };
}

type Menu = 'table' | 'figure' | 'symbols';

const IMAGE = /\.(png|jpe?g|pdf|eps)$/i;
const PREVIEWABLE = /\.(png|jpe?g)$/i;
const TABLE_ROWS = 8;
const TABLE_COLUMNS = 8;

const SECTIONS = ['section', 'subsection', 'subsubsection', 'paragraph'] as const;

function tabular(rows: number, columns: number) {
  const head = `\\begin{tabular}{|${'c|'.repeat(columns)}}\n  \\hline\n`;
  const row = `  ${Array<string>(columns).fill('').join(' & ')} \\\\\n  \\hline\n`;
  // The cursor starts in the first cell.
  return { text: `${head}${row.repeat(rows)}\\end{tabular}`, cursor: head.length + 2 };
}

function figure(file: string, mainDocument: string) {
  const name = (file.split('/').pop() ?? file).replace(/\.[^.]+$/, '').replace(/[^A-Za-z0-9]+/g, '-');
  const text = [
    '\\begin{figure}[ht]',
    '  \\centering',
    `  \\includegraphics[width=0.8\\linewidth]{${relativeToMain(file, mainDocument)}}`,
    '  \\caption{}',
    `  \\label{fig:${name}}`,
    '\\end{figure}',
  ].join('\n');
  return { text, cursor: text.indexOf('\\caption{') + '\\caption{'.length };
}

function TablePicker({ onPick }: { onPick(rows: number, columns: number): void }) {
  const [hover, setHover] = useState({ rows: 0, columns: 0 });
  return (
    <div className="table-picker">
      <div
        className="table-grid"
        style={{ gridTemplateColumns: `repeat(${TABLE_COLUMNS}, 18px)` }}
        onMouseLeave={() => setHover({ rows: 0, columns: 0 })}
      >
        {Array.from({ length: TABLE_ROWS * TABLE_COLUMNS }, (_, i) => {
          const rows = Math.floor(i / TABLE_COLUMNS) + 1;
          const columns = (i % TABLE_COLUMNS) + 1;
          return (
            <button
              key={i}
              className={rows <= hover.rows && columns <= hover.columns ? 'on' : ''}
              aria-label={`${rows} rows, ${columns} columns`}
              onMouseEnter={() => setHover({ rows, columns })}
              onFocus={() => setHover({ rows, columns })}
              onClick={() => onPick(rows, columns)}
            />
          );
        })}
      </div>
      <p className="muted">{hover.rows ? `${hover.rows} × ${hover.columns}` : 'Choose the size of the table'}</p>
    </div>
  );
}

interface SymbolGroup {
  name: string;
  mode: 'math' | 'text';
  symbols: string[][];
}
const GROUPS = (symbolData as { groups: SymbolGroup[] }).groups;

function SymbolPalette({ onPick }: { onPick(command: string, mathOnly: boolean): void }) {
  const [query, setQuery] = useState('');
  const [shown, setShown] = useState<{ command: string; package: string } | null>(null);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => search.current?.focus(), []);

  const groups = useMemo(() => {
    const terms = query.toLowerCase().split(/\s+/).filter(Boolean);
    if (terms.length === 0) return GROUPS;
    return GROUPS.map((group) => ({
      ...group,
      symbols: group.symbols.filter(([command, glyph, pkg, words]) => {
        const haystack = `${command} ${glyph} ${pkg ?? ''} ${words ?? ''} ${group.name}`.toLowerCase();
        return terms.every((term) => haystack.includes(term));
      }),
    })).filter((group) => group.symbols.length > 0);
  }, [query]);

  return (
    <div className="symbol-palette">
      <input
        ref={search}
        type="search"
        placeholder="Search symbols (alpha, arrow, ≤, amssymb…)"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
      />
      <div className="symbol-scroll">
        {groups.map((group) => (
          <section key={group.name}>
            <h4>{group.name}</h4>
            <div className="symbol-grid">
              {group.symbols.map(([command, glyph, pkg]) => (
                <button
                  key={`${group.name}${command}`}
                  title={`${command}${pkg ? `  (needs ${pkg})` : ''}`}
                  onMouseEnter={() => setShown({ command: command!, package: pkg ?? '' })}
                  onFocus={() => setShown({ command: command!, package: pkg ?? '' })}
                  onClick={() => onPick(command!, group.mode === 'math')}
                >
                  {glyph}
                </button>
              ))}
            </div>
          </section>
        ))}
        {groups.length === 0 && <p className="muted">No symbol matches "{query}".</p>}
      </div>
      <p className="symbol-hint muted">
        {shown ? (
          <>
            <code>{shown.command}</code>
            {shown.package && <> needs <code>\usepackage{`{${shown.package}}`}</code></>}
          </>
        ) : (
          'Math symbols are wrapped in $…$ when the cursor is not in math.'
        )}
      </p>
    </div>
  );
}

export function EditorToolbar({ projectId, editor, files, mainDocument, onSyncToPdf, onUpload, spell }: Props) {
  const [open, setOpen] = useState<Menu | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const images = useMemo(() => files.filter((f) => IMAGE.test(f)), [files]);

  useEffect(() => {
    if (!open) return;
    const close = (event: Event) => {
      if (event instanceof KeyboardEvent ? event.key === 'Escape' : !root.current?.contains(event.target as Node)) {
        setOpen(null);
      }
    };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', close);
    return () => {
      document.removeEventListener('pointerdown', close);
      document.removeEventListener('keydown', close);
    };
  }, [open]);

  const act = (run: (handle: EditorHandle) => void) => () => {
    setOpen(null);
    if (editor.current) run(editor.current);
  };
  const menu = (name: Menu, label: ReactNode, title: string, body: ReactNode) => (
    <div className="tool-menu">
      <button aria-expanded={open === name} aria-haspopup="true" title={title} onClick={() => setOpen(open === name ? null : name)}>
        {label} <span className="caret">▾</span>
      </button>
      {open === name && <div className="popover">{body}</div>}
    </div>
  );

  return (
    <div className="editor-toolbar" ref={root} role="toolbar" aria-label="Editing tools">
      <button title="Bold (\textbf)" onClick={act((e) => e.wrap('\\textbf{', '}'))}><b>B</b></button>
      <button title="Italic (\textit)" onClick={act((e) => e.wrap('\\textit{', '}'))}><i>I</i></button>
      <select
        aria-label="Insert a heading"
        value=""
        onChange={(event) => {
          const level = event.target.value;
          if (level) act((e) => e.wrap(`\\${level}{`, '}'))();
        }}
      >
        <option value="">Heading</option>
        {SECTIONS.map((level) => <option key={level} value={level}>{level[0]!.toUpperCase() + level.slice(1)}</option>)}
      </select>
      <button title="Bulleted list" aria-label="Bulleted list" onClick={act((e) => e.list('itemize'))}>•</button>
      <button title="Numbered list" aria-label="Numbered list" onClick={act((e) => e.list('enumerate'))}>1.</button>
      <button title="Inline math ($…$)" onClick={act((e) => e.insertMath(false))}>$x$</button>
      <button title="Display math (\[…\])" onClick={act((e) => e.insertMath(true))}>\[ \]</button>
      <span className="tool-separator" />
      {menu('table', 'Table', 'Insert a table',
        <TablePicker
          onPick={(rows, columns) => {
            const { text, cursor } = tabular(rows, columns);
            act((e) => e.insert(text, cursor))();
          }}
        />)}
      {menu('figure', 'Figure', 'Insert a figure from the project',
        <div className="figure-picker">
          {images.length === 0 && <p className="muted">There are no images in this project yet.</p>}
          <ul>
            {images.map((file) => (
              <li key={file}>
                <button
                  onClick={() => {
                    const { text, cursor } = figure(file, mainDocument);
                    act((e) => e.insert(text, cursor))();
                  }}
                >
                  {PREVIEWABLE.test(file) ? <img src={api.rawUrl(projectId, file)} alt="" /> : <span className="thumb">PDF</span>}
                  <span>{file}</span>
                </button>
              </li>
            ))}
          </ul>
          <button className="upload" onClick={() => picker.current?.click()}>Upload an image…</button>
          <input
            ref={picker}
            type="file"
            accept=".png,.jpg,.jpeg,.pdf,.eps"
            multiple
            hidden
            onChange={(event) => {
              const chosen = [...(event.target.files ?? [])];
              event.target.value = '';
              if (chosen.length) onUpload(chosen);
            }}
          />
        </div>)}
      {menu('symbols', 'Ω', 'Symbol palette',
        <SymbolPalette onPick={(command, mathOnly) => editor.current?.insertSymbol(command, mathOnly)} />)}
      <span className="spacer" />
      <button
        className="spell-toggle"
        aria-pressed={spell.enabled}
        title={`Spelling and grammar: ${spell.enabled ? 'on' : 'off'}. ${describeSpell(spell.status)}`}
        onClick={spell.onToggle}
      >
        Abc<span className="check-mark">✓</span>
        {spell.enabled && <span className={`dot ${spell.status?.state ?? 'starting'}`} role="status" aria-label={describeSpell(spell.status)} />}
      </button>
      <button title="Show this line in the PDF (Alt+Enter)" onClick={onSyncToPdf}>→ PDF</button>
    </div>
  );
}
