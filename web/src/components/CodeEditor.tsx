import { StreamLanguage } from '@codemirror/language';
import { stex } from '@codemirror/legacy-modes/mode/stex';
import { EditorState, type Text } from '@codemirror/state';
import { EditorView } from '@codemirror/view';
import { basicSetup } from 'codemirror';
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from 'react';
import { api, type FileContent } from '../api';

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
  ref: Ref<EditorHandle>;
  onEdit(): void;
  onSaved(): void;
  onSaveError(message: string | null): void;
}

const IMAGE = /\.(png|jpe?g|gif|svg)$/i;
const AUTOSAVE_MS = 500;

export function CodeEditor({ projectId, path, line, ref, ...callbacks }: Props) {
  const host = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const docs = useRef(new Map<string, Doc>());
  const shown = useRef<string | null>(null);
  const events = useRef(callbacks);
  events.current = callbacks;
  const [kind, setKind] = useState<FileContent['kind'] | 'loading'>('loading');
  const [error, setError] = useState<string | null>(null);
  const [generation, setGeneration] = useState(0);

  const isDirty = (doc: Doc) => !doc.state.doc.eq(doc.saved);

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
      jumpIfRequested();
    })().catch((failure) => !stale && setError((failure as Error).message));

    return () => {
      stale = true;
    };
  }, [projectId, path, generation]);

  useEffect(() => {
    if (shown.current === path) jumpIfRequested();
  }, [line]);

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
