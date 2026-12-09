import { autocompletion } from '@codemirror/autocomplete';
import { StreamLanguage } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { lintGutter, setDiagnostics } from '@codemirror/lint';
import { EditorSelection, EditorState, Prec, type Text } from '@codemirror/state';
import { EditorView, keymap } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { api, type FileContent, type Severity } from '../api';
import { isInMath } from '../latexText';
import { latexCompletion, type CompletionData } from '../latexCompletion';

export interface EditorHandle {
  /** Writes every unsaved change; rejects if a write fails. */
  flush(): Promise<void>;
  jumpTo(line: number): void;
  /** Drops cached documents at or under a path that was renamed or deleted. */
  forget(path: string): void;
  /** Drops every cached document, so nothing here can overwrite what changes on disk. */
  forgetAll(): void;
  /** Reads the open file from disk again. */
  reload(): void;
  /** The cursor in the open file, with a 1-based line and 0-based column; null when no text file is open. */
  cursor(): { file: string; line: number; column: number } | null;
  /** Puts `before` and `after` around the selection (or the cursor). */
  wrap(before: string, after: string): void;
  /** Replaces the selection with `text` and puts the cursor `cursor` characters into it (default: at the end). */
  insert(text: string, cursor?: number): void;
  /** Turns the selected lines into a list, or starts a new one. */
  list(kind: 'itemize' | 'enumerate'): void;
  /** Math inside $...$ unless the cursor is already in math. */
  insertMath(display: boolean): void;
  /** A symbol command, wrapped in $...$ when it is math-only and the cursor is outside math. */
  insertSymbol(command: string, mathOnly: boolean): void;
}

/** A compile message to show in the margin of one line. */
export interface Marker {
  line: number;
  severity: Severity;
  message: string;
}

interface Doc {
  state: EditorState;
  saved: Text;
  eol: string;
  timer?: number;
  writing: Promise<void>;
}

interface Props {
  projectId: string;
  path: string | null;
  /** Line to show once the file has opened. */
  line: { number: number } | null;
  /** Compile messages for the open file. */
  markers: Marker[];
  ref: Ref<EditorHandle>;
  /** What autocomplete suggests; read on every request. */
  completionData(): CompletionData;
  /** The shortcut that shows the cursor's line in the PDF. */
  onSyncToPdf(): void;
  onEdit(): void;
  onSaved(): void;
  onSaveError(message: string | null): void;
}

const IMAGE = /\.(png|jpe?g|gif|svg)$/i;
const AUTOSAVE_MS = 500;

export function CodeEditor({ projectId, path, line, markers, ref, ...callbacks }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const docs = useRef(new Map<string, Doc>());
  const shown = useRef<string | null>(null);
  const events = useRef(callbacks);
  events.current = callbacks;
  const [kind, setKind] = useState<FileContent['kind'] | 'loading'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);
  const markersRef = useRef(markers);
  markersRef.current = markers;

  const isDirty = (doc: Doc) => !doc.state.doc.eq(doc.saved);

  /** Shows the compile messages of the open file in the margin. */
  const applyMarkers = () => {
    const editor = view.current;
    if (!editor || shown.current === null) return;
    const text = editor.state.doc;
    const diagnostics = markersRef.current
      .filter((m) => m.line >= 1 && m.line <= text.lines)
      .map((m) => ({
        from: text.line(m.line).from,
        to: text.line(m.line).to,
        // Bad boxes only mark the margin: underlining the whole line would be noise.
        severity: m.severity === 'badbox' ? ('info' as const) : m.severity,
        message: m.message,
        source: m.severity === 'badbox' ? 'Box' : 'LaTeX',
      }));
    editor.dispatch(setDiagnostics(editor.state, diagnostics));
  };

  /** Runs `change` on the open document unless it is read-only. */
  const edit = (change: (view: EditorView) => void) => {
    const editor = view.current;
    if (!editor || shown.current === null || editor.state.readOnly) return;
    change(editor);
    editor.focus();
  };

  const save = (file: string, doc: Doc) => {
    clearTimeout(doc.timer);
    // Chained so an older write can never land after a newer one.
    doc.writing = doc.writing
      .catch(() => {})
      .then(async () => {
        const text = doc.state.doc;
        if (text.eq(doc.saved) || docs.current.get(file) !== doc) return;
        try {
          await api.writeFile(projectId, file, text.sliceString(0, text.length, doc.eol));
        } catch (failure) {
          events.current.onSaveError(`Could not save ${file}: ${(failure as Error).message}`);
          throw failure;
        }
        doc.saved = text;
        events.current.onSaveError(null);
        events.current.onSaved();
      });
    return doc.writing;
  };

  const createState = (file: string, content: string, readOnly: boolean) =>
    EditorState.create({
      doc: content,
      extensions: [
        basicSetup,
        // Replaces the default suggestions; each request reads the project's current lists.
        autocompletion({ override: [latexCompletion(() => events.current.completionData())] }),
        lintGutter(),
        Prec.high(
          keymap.of([{ key: 'Alt-Enter', run: () => (events.current.onSyncToPdf(), true), preventDefault: true }]),
        ),
        StreamLanguage.define(stex),
        EditorView.lineWrapping,
        EditorState.readOnly.of(readOnly),
        EditorView.updateListener.of((update) => {
          const doc = docs.current.get(file);
          if (!doc) return;
          doc.state = update.state;
          if (!update.docChanged || readOnly) return;
          events.current.onEdit();
          clearTimeout(doc.timer);
          doc.timer = window.setTimeout(() => void save(file, doc).catch(() => {}), AUTOSAVE_MS);
        }),
      ],
    });

  useImperativeHandle(ref, () => ({
    async flush() {
      await Promise.all([...docs.current].map(([file, doc]) => (isDirty(doc) ? save(file, doc) : doc.writing)));
    },
    jumpTo(number) {
      const editor = view.current;
      if (!editor) return;
      const target = editor.state.doc.line(Math.min(Math.max(number, 1), editor.state.doc.lines));
      editor.dispatch({
        selection: { anchor: target.from },
        effects: EditorView.scrollIntoView(target.from, { y: 'center' }),
      });
      editor.focus();
    },
    forget(prefix) {
      for (const [file, doc] of docs.current) {
        if (file !== prefix && !file.startsWith(`${prefix}/`)) continue;
        clearTimeout(doc.timer);
        docs.current.delete(file);
      }
    },
    forgetAll() {
      for (const doc of docs.current.values()) clearTimeout(doc.timer);
      docs.current.clear();
    },
    reload() {
      setGeneration((n) => n + 1);
    },
    cursor() {
      const editor = view.current;
      if (!editor || shown.current === null) return null;
      const head = editor.state.selection.main.head;
      const at = editor.state.doc.lineAt(head);
      return { file: shown.current, line: at.number, column: head - at.from };
    },
    wrap(before, after) {
      edit((editor) =>
        editor.dispatch(
          editor.state.changeByRange((range) => {
            const selected = editor.state.sliceDoc(range.from, range.to);
            return {
              changes: { from: range.from, to: range.to, insert: before + selected + after },
              range: EditorSelection.range(range.from + before.length, range.from + before.length + selected.length),
            };
          }),
          { userEvent: 'input' },
        ),
      );
    },
    insert(text, cursor) {
      edit((editor) => {
        const { from, to } = editor.state.selection.main;
        editor.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + (cursor ?? text.length) },
          scrollIntoView: true,
          userEvent: 'input',
        });
      });
    },
    list(kind) {
      edit((editor) => {
        const { from, to } = editor.state.selection.main;
        const indent = /^[ \t]*/.exec(editor.state.doc.lineAt(from).text)![0];
        const selected = editor.state.sliceDoc(from, to);
        const lines = selected.split('\n').map((l) => l.trim()).filter(Boolean);
        const items = (lines.length ? lines : ['']).map((l) => `${indent}  \\item ${l}`).join('\n');
        const text = `\\begin{${kind}}\n${items}\n${indent}\\end{${kind}}`;
        // With nothing selected, the cursor waits after the first "\item ".
        const cursor = selected ? text.length : `\\begin{${kind}}\n${indent}  \\item `.length;
        editor.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + cursor },
          scrollIntoView: true,
          userEvent: 'input',
        });
      });
    },
    insertMath(display) {
      edit((editor) => {
        const { from, to } = editor.state.selection.main;
        const indent = /^[ \t]*/.exec(editor.state.doc.lineAt(from).text)![0];
        const selected = editor.state.sliceDoc(from, to);
        const [before, after] = display ? [`\\[\n${indent}  `, `\n${indent}\\]`] : ['$', '$'];
        editor.dispatch({
          changes: { from, to, insert: before + selected + after },
          selection: { anchor: from + before.length + selected.length },
          scrollIntoView: true,
          userEvent: 'input',
        });
      });
    },
    insertSymbol(command, mathOnly) {
      edit((editor) => {
        const { from, to } = editor.state.selection.main;
        const wrapped = mathOnly && !isInMath(editor.state.sliceDoc(0, from));
        let text = wrapped ? `$${command}$` : command;
        // "\alpha" followed by a letter would read as another command name.
        if (!wrapped && /[A-Za-z]$/.test(command) && /[A-Za-z]/.test(editor.state.sliceDoc(to, to + 1))) text += ' ';
        editor.dispatch({
          changes: { from, to, insert: text },
          selection: { anchor: from + text.length },
          scrollIntoView: true,
          userEvent: 'input',
        });
      });
    },
  }));

  const jumped = useRef<Props['line']>(null);
  const jumpIfRequested = () => {
    if (!line || jumped.current === line || !view.current) return;
    jumped.current = line;
    const target = view.current.state.doc.line(Math.min(Math.max(line.number, 1), view.current.state.doc.lines));
    view.current.dispatch({
      selection: { anchor: target.from },
      effects: EditorView.scrollIntoView(target.from, { y: 'center' }),
    });
    view.current.focus();
  };

  useEffect(() => {
    view.current = new EditorView({ parent: host.current! });
    const pending = docs.current;
    // Last chance to write if the tab is hidden or closed.
    const flushAll = () => {
      for (const [file, doc] of pending) if (isDirty(doc)) void save(file, doc).catch(() => {});
    };
    const warn = (event: BeforeUnloadEvent) => {
      if (![...pending.values()].some(isDirty)) return;
      flushAll();
      event.preventDefault();
    };
    window.addEventListener('beforeunload', warn);
    document.addEventListener('visibilitychange', flushAll);
    return () => {
      flushAll();
      window.removeEventListener('beforeunload', warn);
      document.removeEventListener('visibilitychange', flushAll);
      view.current?.destroy();
    };
  }, []);

  useEffect(() => {
    let stale = false;
    const previous = shown.current ? docs.current.get(shown.current) : undefined;
    if (previous && isDirty(previous)) void save(shown.current!, previous).catch(() => {});
    shown.current = null;
    setError(null);
    setKind('loading');
    if (!path || IMAGE.test(path)) return;

    (async () => {
      const cached = docs.current.get(path);
      await cached?.writing.catch(() => {});
      const file = await api.readFile(projectId, path);
      if (stale) return;
      setKind(file.kind);
      if (file.kind === 'binary') return;
      // Keep undo history unless the file changed on disk.
      let doc = docs.current.get(path);
      const eol = file.content.includes('\r\n') ? '\r\n' : '\n';
      const text = EditorState.create({ doc: file.content }).doc;
      if (!doc || (!isDirty(doc) && !doc.saved.eq(text))) {
        const state = createState(path, file.content, file.kind === 'not-utf8');
        doc = { state, saved: state.doc, eol, writing: Promise.resolve() };
        docs.current.set(path, doc);
      }
      view.current!.setState(doc.state);
      shown.current = path;
      applyMarkers();
      jumpIfRequested();
    })().catch((failure) => !stale && setError((failure as Error).message));

    return () => {
      stale = true;
    };
  }, [projectId, path, generation]);

  useEffect(() => {
    if (shown.current === path) jumpIfRequested();
  }, [line]);

  useEffect(applyMarkers, [markers, path, kind]);

  const image = path && IMAGE.test(path);
  const editable = !image && (kind === 'text' || kind === 'not-utf8');

  return (
    <div className="editor">
      {kind === 'not-utf8' && <div className="banner">This file is not UTF-8, so it is read-only.</div>}
      <div className="editor-host" ref={host} hidden={!editable} />
      {image && <img className="image-preview" src={api.rawUrl(projectId, path)} alt={path} />}
      {!editable && !image && (
        <div className="placeholder">
          {error ?? (!path ? 'Select a file' : kind === 'binary' ? 'This file cannot be edited here' : 'Loading…')}
        </div>
      )}
    </div>
  );
}
