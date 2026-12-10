import { useEffect, useRef, useState } from 'react';
import { api, type SearchMatch, type SearchOptions, type SearchResult } from '../api';
import type { Ask } from './Dialog';

interface Props {
  projectId: string;
  /** Text to start with, taken from the editor's selection. */
  initialQuery: string;
  /** Changes each time the shortcut is pressed, to bring the cursor back to the search box. */
  focusToken: number;
  /** Saves what is only in the editor, so the search sees it. */
  flush(): Promise<void>;
  /** Runs a change to files on disk the way a restore does: the editor lets go of its copies first. */
  rewrite<T>(action: () => Promise<T>): Promise<T>;
  ask: Ask;
  onOpen(file: string, match: SearchMatch): void;
  onClose(): void;
}

const SEARCH_DELAY_MS = 350;

function Preview({ match }: { match: SearchMatch }) {
  const { preview, previewStart, previewLength } = match;
  return (
    <span className="search-preview">
      {preview.slice(0, previewStart)}
      <mark>{preview.slice(previewStart, previewStart + previewLength)}</mark>
      {preview.slice(previewStart + previewLength)}
    </span>
  );
}

/** Search across all text files of the project, with replace-all. */
export function SearchPanel({ projectId, initialQuery, focusToken, flush, rewrite, ask, onOpen, onClose }: Props) {
  const [query, setQuery] = useState(initialQuery);
  const [replacement, setReplacement] = useState('');
  const [caseSensitive, setCaseSensitive] = useState(false);
  const [wholeWord, setWholeWord] = useState(false);
  const [regex, setRegex] = useState(false);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const input = useRef<HTMLInputElement>(null);
  const generation = useRef(0);
  const options: SearchOptions = { query, caseSensitive, wholeWord, regex };

  useEffect(() => {
    input.current?.focus();
    input.current?.select();
  }, [focusToken]);

  const run = async (current: SearchOptions) => {
    const mine = ++generation.current;
    try {
      await flush();
      const found = await api.search(projectId, current);
      if (mine !== generation.current) return;
      setResult(found);
      setError(null);
    } catch (failure) {
      if (mine !== generation.current) return;
      setResult(null);
      setError((failure as Error).message);
    }
  };

  // Searches shortly after typing stops, and again when an option changes.
  useEffect(() => {
    if (!query) {
      generation.current++;
      setResult(null);
      setError(null);
      return;
    }
    const timer = window.setTimeout(() => void run(options), SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [projectId, query, caseSensitive, wholeWord, regex]);

  const replaceAll = async () => {
    if (!result || result.total === 0) return;
    const files = result.files.length;
    const sure = await ask.confirm(
      `Replace ${result.total} ${result.total === 1 ? 'match' : 'matches'} in ${files} ${files === 1 ? 'file' : 'files'} with "${replacement}"? ` +
        'A snapshot of the project is saved first, so History can bring every file back.',
      'Replace all',
      'Cancel',
    );
    if (!sure) return;
    setBusy(true);
    setMessage(null);
    try {
      const done = await rewrite(() => api.replaceAll(projectId, options, replacement));
      setMessage(
        done.total === 0
          ? 'Nothing was replaced.'
          : `Replaced ${done.total} in ${done.files.length} ${done.files.length === 1 ? 'file' : 'files'}. To undo it, restore the version before "Replace all" in History.`,
      );
    } catch (failure) {
      setMessage((failure as Error).message);
    } finally {
      setBusy(false);
    }
    await run(options);
  };

  const toggle = (file: string) =>
    setClosed((previous) => {
      const next = new Set(previous);
      if (!next.delete(file)) next.add(file);
      return next;
    });

  const option = (label: string, title: string, on: boolean, set: (value: boolean) => void) => (
    <button type="button" className="search-option" aria-pressed={on} title={title} onClick={() => set(!on)}>
      {label}
    </button>
  );

  return (
    <aside className="sidebar search-panel" aria-label="Search">
      <div className="search-head">
        <strong>Search in project</strong>
        <button type="button" onClick={onClose} title="Back to the files (Esc)">Files</button>
      </div>
      <form className="search-form" onSubmit={(event) => (event.preventDefault(), void run(options))}>
        <input
          ref={input}
          aria-label="Search"
          placeholder="Search"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && onClose()}
        />
        <div className="search-options">
          {option('Aa', 'Match case', caseSensitive, setCaseSensitive)}
          {option('ab', 'Whole word', wholeWord, setWholeWord)}
          {option('.*', 'Regular expression', regex, setRegex)}
        </div>
        <input
          aria-label="Replace with"
          placeholder="Replace with"
          value={replacement}
          onChange={(e) => setReplacement(e.target.value)}
          onKeyDown={(e) => e.key === 'Escape' && onClose()}
        />
        <button type="button" disabled={busy || !result?.total} onClick={() => void replaceAll()}>
          Replace all
        </button>
      </form>
      {error && <p className="search-note warning-count">{error}</p>}
      {message && <p className="search-note" role="status">{message}</p>}
      {result && (
        <p className="search-note muted" role="status">
          {result.total === 0
            ? 'No results'
            : `${result.total} ${result.total === 1 ? 'result' : 'results'} in ${result.files.length} ${result.files.length === 1 ? 'file' : 'files'}`}
          {result.truncated && ' (only the first ones are listed)'}
        </p>
      )}
      <ul className="search-results">
        {result?.files.map((file) => (
          <li key={file.path}>
            <button className="search-file" aria-expanded={!closed.has(file.path)} onClick={() => toggle(file.path)} title={file.path}>
              <span className="tree-icon">{closed.has(file.path) ? '▸' : '▾'}</span>
              <span className="search-file-name">{file.path}</span>
              <span className="muted">{file.count}</span>
            </button>
            {!closed.has(file.path) && (
              <ul>
                {file.matches.map((match, index) => (
                  <li key={index}>
                    <button className="search-match" onClick={() => onOpen(file.path, match)}>
                      <span className="search-line muted">{match.line}</span>
                      <Preview match={match} />
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ul>
    </aside>
  );
}
