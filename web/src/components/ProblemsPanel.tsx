import { api, type LogEntry, type Problem } from '../api';
import { useStored } from '../useStored';

type Kind = 'error' | 'warning' | 'badbox' | 'overleaf';

interface Props {
  projectId: string;
  errors: Problem[];
  /** Everything from the TeX log; its errors are already in `errors`. */
  entries: LogEntry[];
  /** Overleaf-parity warnings. */
  warnings: Problem[];
  open: boolean;
  onToggle(): void;
  onJump(file: string, line: number | null): void;
}

const LABELS: Record<Kind, string> = {
  error: 'Errors',
  warning: 'Warnings',
  badbox: 'Bad boxes',
  overleaf: 'Overleaf checks',
};
const KINDS = Object.keys(LABELS) as Kind[];
const TITLES: Record<Kind, string> = {
  error: 'Errors that TeX reported',
  warning: 'Warnings from LaTeX and packages, such as undefined references',
  badbox: 'Overfull and underfull boxes: lines that stick out or are stretched',
  overleaf: 'Things that work here but may fail on Overleaf',
};

const DEFAULT_SHOWN: Record<Kind, boolean> = { error: true, warning: true, badbox: false, overleaf: true };

export function ProblemsPanel({ projectId, errors, entries, warnings, open, onToggle, onJump }: Props) {
  const [shown, setShown] = useStored<Record<Kind, boolean>>('logFilters', DEFAULT_SHOWN);

  const groups: Record<Kind, Problem[]> = {
    error: errors,
    warning: entries.filter((e) => e.severity === 'warning'),
    badbox: entries.filter((e) => e.severity === 'badbox'),
    overleaf: warnings,
  };
  const visible = KINDS.filter((kind) => shown[kind] ?? DEFAULT_SHOWN[kind]);
  const total = visible.reduce((sum, kind) => sum + groups[kind].length, 0);

  return (
    <div className={`problems ${open ? 'open' : ''}`}>
      <button className="problems-header" onClick={onToggle} aria-expanded={open}>
        <span>{open ? '▾' : '▸'}</span>
        <span className={errors.length ? 'error-count' : ''}>Errors ({errors.length})</span>
        {groups.warning.length > 0 && <span className="warning-count">Warnings ({groups.warning.length})</span>}
        {groups.badbox.length > 0 && <span className="muted">Bad boxes ({groups.badbox.length})</span>}
        {warnings.length > 0 && <span className="warning-count">Overleaf ({warnings.length})</span>}
      </button>
      {open && (
        <>
          <div className="log-filters" role="group" aria-label="Show">
            {KINDS.map((kind) => (
              <button
                key={kind}
                className={`filter-${kind}`}
                title={TITLES[kind]}
                aria-pressed={shown[kind] ?? DEFAULT_SHOWN[kind]}
                onClick={() => setShown({ ...DEFAULT_SHOWN, ...shown, [kind]: !(shown[kind] ?? DEFAULT_SHOWN[kind]) })}
              >
                {LABELS[kind]} ({groups[kind].length})
              </button>
            ))}
            <span className="spacer" />
            <a href={api.logUrl(projectId)} target="_blank" rel="noreferrer">View full log</a>
          </div>
          <ul>
            {visible.flatMap((kind) =>
              groups[kind].map((problem, index) => (
                <li key={`${kind}${index}`} className={kind}>
                  <button disabled={!problem.file} onClick={() => problem.file && onJump(problem.file, problem.line)}>
                    {problem.file && (
                      <span className="location">
                        {problem.file}
                        {problem.line ? `:${problem.line}` : ''}
                      </span>
                    )}
                    <span className="message">{problem.message}</span>
                  </button>
                </li>
              )),
            )}
            {total === 0 && (
              <li className="muted">
                {KINDS.some((kind) => !visible.includes(kind) && groups[kind].length > 0)
                  ? 'No errors or warnings. Some messages are hidden by the filters above.'
                  : 'No errors or warnings.'}
              </li>
            )}
          </ul>
        </>
      )}
    </div>
  );
}
