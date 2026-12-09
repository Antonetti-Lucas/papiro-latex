import { api, type Problem } from '../api';

interface Props {
  projectId: string;
  errors: Problem[];
  warnings: Problem[];
  open: boolean;
  onToggle(): void;
  onJump(file: string, line: number | null): void;
}

export function ProblemsPanel({ projectId, errors, warnings, open, onToggle, onJump }: Props) {
  const row = (problem: Problem, kind: 'error' | 'warning', index: number) => (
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
  );

  return (
    <div className={`problems ${open ? 'open' : ''}`}>
      <button className="problems-header" onClick={onToggle} aria-expanded={open}>
        <span>{open ? '▾' : '▸'}</span>
        <span className={errors.length ? 'error-count' : ''}>Errors ({errors.length})</span>
        {warnings.length > 0 && <span className="warning-count">Overleaf warnings ({warnings.length})</span>}
      </button>
      {open && (
        <ul>
          {errors.map((p, i) => row(p, 'error', i))}
          {warnings.map((p, i) => row(p, 'warning', i))}
          {errors.length + warnings.length === 0 && <li className="muted">No problems</li>}
          <li className="log-link">
            <a href={api.logUrl(projectId)} target="_blank" rel="noreferrer">View full log</a>
          </li>
        </ul>
      )}
    </div>
  );
}
