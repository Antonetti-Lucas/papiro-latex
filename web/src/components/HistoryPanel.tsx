import { useCallback, useEffect, useState } from 'react';
import { api, type ChangedFile, type FileContent, type Label, type Snapshot } from '../api';
import type { Ask } from './Dialog';
import { DiffView } from './DiffView';

interface Props {
  projectId: string;
  /** Limits the history to one file, named as it is now. */
  file: string | null;
  /** Changes whenever the server's history does. */
  version: number;
  ask: Ask;
  /** Saves everything still only in the editor. */
  flush(): Promise<void>;
  /** Runs an action that rewrites files, then reloads what is on screen. */
  onRestore(action: () => Promise<{ before: string; changed: boolean }>): Promise<{ before: string; changed: boolean }>;
  onShowAll(): void;
  onExport(commit: string, when: string): void;
  onClose(): void;
}

type History = { available: true; snapshots: Snapshot[] } | { available: false; reason: string };

const time = (ms: number) => new Date(ms).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });

function day(ms: number): string {
  const date = new Date(ms);
  const year = date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric';
  return date.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year }).replace(',', '');
}

function byDay(snapshots: Snapshot[]) {
  const days: { name: string; snapshots: Snapshot[] }[] = [];
  for (const snapshot of snapshots) {
    const name = day(snapshot.time);
    if (days.at(-1)?.name !== name) days.push({ name, snapshots: [] });
    days.at(-1)!.snapshots.push(snapshot);
  }
  return days;
}

function summary(snapshots: Snapshot[]): string {
  const files = [...new Set(snapshots.flatMap((s) => s.files.map((f) => f.path)))];
  const count = snapshots.length === 1 ? '1 snapshot' : `${snapshots.length} snapshots`;
  const names = files.slice(0, 3).join(', ') + (files.length > 3 ? ` and ${files.length - 3} more` : '');
  return names ? `${count}: ${names}` : count;
}

const STATUS = { A: 'added', M: 'changed', D: 'deleted', R: 'renamed' } as const;

type Compare = 'previous' | 'current';

/** The two sides of the diff for one file of a snapshot. */
function useSides(projectId: string, snapshot: Snapshot, file: ChangedFile, current: string, compare: Compare, version: number) {
  const [sides, setSides] = useState<{ before: FileContent | null; after: FileContent | null } | string | null>(null);

  useEffect(() => {
    let stale = false;
    setSides(null);
    (async () => {
      const old = await api.historyFile(projectId, snapshot.hash, file, compare === 'previous' ? snapshot.parent : null);
      if (compare === 'previous') return old;
      const now = await api.readFile(projectId, current).catch((error) => {
        if (error.status === 404 || /ENOENT/.test(error.message)) return null;
        throw error;
      });
      return { before: old.after, after: now };
    })()
      .then((result) => !stale && setSides(result))
      .catch((error) => !stale && setSides((error as Error).message));
    return () => {
      stale = true;
    };
  }, [projectId, snapshot.hash, file.path, current, compare, version]);

  return sides;
}

function Changes(props: {
  projectId: string;
  snapshot: Snapshot;
  file: ChangedFile;
  current: string;
  compare: Compare;
  version: number;
}) {
  const sides = useSides(props.projectId, props.snapshot, props.file, props.current, props.compare, props.version);
  if (sides === null) return <div className="placeholder">Loading…</div>;
  if (typeof sides === 'string') return <div className="placeholder">{sides}</div>;
  const { before, after } = sides;
  if (before?.kind === 'binary' || after?.kind === 'binary') {
    return <div className="placeholder">This is not a text file, so there are no lines to compare.</div>;
  }
  if (before?.content === after?.content) {
    return <div className="placeholder">No differences</div>;
  }
  return <DiffView before={before?.content ?? ''} after={after?.content ?? ''} />;
}

export function HistoryPanel(props: Props) {
  const { projectId, file, ask } = props;
  const [history, setHistory] = useState<History | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [labelsOnly, setLabelsOnly] = useState(false);
  const [openDays, setOpenDays] = useState<Set<string>>(new Set());
  const [selected, setSelected] = useState<string | null>(null);
  const [chosenFile, setChosenFile] = useState<string | null>(null);
  const [compare, setCompare] = useState<Compare>('previous');
  const [restored, setRestored] = useState<{ what: string; before: string; to?: string } | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    try {
      setHistory(await api.history(projectId, file));
      setError(null);
    } catch (failure) {
      setError((failure as Error).message);
    }
  }, [projectId, file]);

  useEffect(() => void load(), [load, props.version]);
  useEffect(() => {
    // Makes "compare with current" compare with what is on screen.
    void props.flush().catch(() => {});
    setSelected(null);
    setHistory(null);
  }, [file]);

  const snapshots = history?.available ? history.snapshots : [];
  const shown = labelsOnly ? snapshots.filter((s) => s.labels.length > 0) : snapshots;
  const snapshot = snapshots.find((s) => s.hash === selected) ?? null;
  const changed = snapshot ? (snapshot.files.find((f) => f.path === chosenFile) ?? snapshot.files[0]) : undefined;
  // In one file's history, that file may have had another name back then.
  const currentName = file ?? changed?.path;

  const act = async (action: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await action();
      setError(null);
    } catch (failure) {
      setError((failure as Error).message);
    }
    await load();
    setBusy(false);
  };

  const addLabel = async (commit?: string) => {
    const text = await ask.prompt(commit ? 'Label this version' : 'Label the current version');
    if (!text) return;
    await act(async () => {
      await props.flush();
      await api.addLabel(projectId, text, commit);
    });
  };

  const renameLabel = async (label: Label) => {
    const text = await ask.prompt('Rename label', label.text);
    if (text && text !== label.text) await act(() => api.renameLabel(projectId, label.slug, text));
  };

  const deleteLabel = async (label: Label) => {
    if (!(await ask.confirm(`Delete the label "${label.text}"? The snapshot itself is kept.`, 'Delete label'))) return;
    await act(() => api.deleteLabel(projectId, label.slug));
  };

  const restore = async (target?: { from: string; to: string }) => {
    if (!snapshot) return;
    const when = `${day(snapshot.time)} ${time(snapshot.time)}`;
    const what = target ? target.to : 'the whole project';
    // A file this snapshot deleted is brought back from just before it.
    const deleted = target && changed?.status === 'D' && snapshot.parent;
    const commit = deleted ? snapshot.parent! : snapshot.hash;
    const question = deleted
      ? `Bring back ${what} as it was before it was deleted?`
      : `Restore ${what} to how it was on ${when}?`;
    if (!(await ask.confirm(`${question} The current state is saved first, so you can undo this.`, 'Restore'))) return;
    await act(async () => {
      const result = await props.onRestore(() => api.restore(projectId, commit, target));
      if (!result.changed) {
        await ask.confirm(`Nothing to restore: ${what} already matches that version.`, 'OK', 'Close');
        return;
      }
      setRestored({ what, before: result.before, to: target?.to });
    });
  };

  const undo = () =>
    act(async () => {
      const { before, to } = restored!;
      await props.onRestore(() => api.restore(projectId, before, to === undefined ? undefined : { from: to, to }));
      setRestored(null);
    });

  const toggleDay = (name: string) =>
    setOpenDays((previous) => {
      const next = new Set(previous);
      if (!next.delete(name)) next.add(name);
      return next;
    });

  const row = (s: Snapshot) => (
    <li key={s.hash}>
      <button
        className={`snapshot ${s.hash === selected ? 'selected' : ''} ${s.labels.length ? 'labelled' : ''}`}
        onClick={() => {
          setSelected(s.hash);
          void props.flush().catch(() => {});
        }}
      >
        {s.labels.map((label) => <span key={label.slug} className="label-chip">★ {label.text}</span>)}
        <span><strong>{time(s.time)}</strong> {s.message}</span>
      </button>
    </li>
  );

  return (
    <section className="history" aria-label="History">
      <header className="history-header">
        <strong>History</strong>
        {file && (
          <span className="history-scope">
            of {file} <button onClick={props.onShowAll}>Whole project</button>
          </span>
        )}
        <span className="spacer" />
        <span className="toggle" role="group" aria-label="Which snapshots to show">
          <button aria-pressed={!labelsOnly} onClick={() => setLabelsOnly(false)}>All history</button>
          <button aria-pressed={labelsOnly} onClick={() => setLabelsOnly(true)}>Labels only</button>
        </span>
        <button disabled={busy || !history?.available} onClick={() => addLabel()}>Label current version</button>
        <button onClick={props.onClose} aria-label="Close history">✕</button>
      </header>

      {error && <div className="banner">{error}</div>}
      {restored && (
        <div className="banner history-restored" role="status">
          Restored {restored.what}. <button disabled={busy} onClick={undo}>Undo restore</button>
          <button onClick={() => setRestored(null)} aria-label="Dismiss">✕</button>
        </div>
      )}

      <div className="history-body">
        <div className="history-detail">
          {!snapshot || !changed ? (
            <div className="placeholder">Select a snapshot to see what changed.</div>
          ) : (
            <>
              <div className="history-detail-header">
                <div className="history-row">
                  <strong>{day(snapshot.time)} {time(snapshot.time)}</strong>
                  {snapshot.labels.map((label) => (
                    <span key={label.slug} className="label-chip">
                      ★ {label.text}
                      <button title="Rename label" disabled={busy} onClick={() => renameLabel(label)}>✎</button>
                      <button title="Delete label" disabled={busy} onClick={() => deleteLabel(label)}>✕</button>
                    </span>
                  ))}
                  <button disabled={busy} onClick={() => addLabel(snapshot.hash)}>Add label</button>
                </div>
                <div className="history-row" role="group" aria-label="Files changed in this snapshot">
                  {snapshot.files.map((f) => (
                    <button key={f.path} aria-pressed={f.path === changed.path} onClick={() => setChosenFile(f.path)}>
                      {f.oldPath ? `${f.oldPath} → ${f.path}` : f.path}
                      <span className={`file-status ${f.status}`}> {STATUS[f.status]}</span>
                    </button>
                  ))}
                </div>
                <div className="history-row">
                  <select aria-label="Compare with" value={compare} onChange={(e) => setCompare(e.target.value as Compare)}>
                    <option value="previous">Changes in this snapshot</option>
                    <option value="current">Compare with current file</option>
                  </select>
                  <button disabled={busy} onClick={() => restore({ from: changed.path, to: currentName! })}>
                    Restore this file
                  </button>
                  <button disabled={busy} onClick={() => restore()}>Restore whole project</button>
                  <button onClick={() => props.onExport(snapshot.hash, `${day(snapshot.time)} ${time(snapshot.time)}`)}>
                    Download this snapshot as ZIP
                  </button>
                </div>
                <div className="muted">
                  {compare === 'previous'
                    ? 'Green was added in this snapshot, red was removed.'
                    : 'Green was added since this snapshot, red was removed since.'}
                </div>
              </div>
              <Changes
                projectId={projectId}
                snapshot={snapshot}
                file={changed}
                current={currentName!}
                compare={compare}
                version={props.version}
              />
            </>
          )}
        </div>

        <div className="history-list">
          {history === null && !error && <div className="placeholder">Loading…</div>}
          {history?.available === false && <div className="placeholder">{history.reason}</div>}
          {history?.available && shown.length === 0 && (
            <div className="placeholder">
              {labelsOnly ? 'No labels yet.' : 'No snapshots yet. One is saved when you close the project.'}
            </div>
          )}
          {byDay(shown).map(({ name, snapshots: group }) => {
            const open = labelsOnly || openDays.has(name);
            // Labelled snapshots are milestones, so a closed day still shows them.
            const rows = open ? group : group.filter((s) => s.labels.length > 0);
            return (
              <div key={name} className="history-day">
                <button className="day-header" aria-expanded={open} disabled={labelsOnly} onClick={() => toggleDay(name)}>
                  {!labelsOnly && <span className="tree-icon">{open ? '▾' : '▸'}</span>}
                  <strong>{name}</strong>
                  {!labelsOnly && `: ${summary(group)}`}
                </button>
                {rows.length > 0 && <ul>{rows.map(row)}</ul>}
              </div>
            );
          })}
        </div>
      </div>
    </section>
  );
}
