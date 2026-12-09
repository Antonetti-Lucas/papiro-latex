import { useState } from 'react';
import { api, type LogEntry, type Problem } from '../api';
import { useStored } from '../useStored';
import type { SpellIssue } from './CodeEditor';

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
  /** The spelling and grammar findings of the open file; absent when the check is off. */
  spell?: {
    issues: SpellIssue[];
    /** Why there is nothing to list: the checker is missing or failed. */
    problem: string | null;
    onJump(issue: SpellIssue): void;
  };
}

const SPELL_LABELS = { spelling: 'Spelling', grammar: 'Grammar', style: 'Style' } as const;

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

export function ProblemsPanel({ projectId, errors, entries, warnings, open, onToggle, onJump, spell }: Props) {
  const [shown, setShown] = useStored<Record<Kind, boolean>>('logFilters', DEFAULT_SHOWN);
  const [tab, setTab] = useState<'log' | 'spell'>('log');
  const spellCounts = { spelling: 0, grammar: 0, style: 0 };
  for (const issue of spell?.issues ?? []) spellCounts[issue.kind]++;
  const onSpellTab = spell !== undefined && tab === 'spell';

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
        {spell && spellCounts.spelling > 0 && <span className="spell-count spelling">Spelling ({spellCounts.spelling})</span>}
        {spell && spellCounts.grammar > 0 && <span className="spell-count grammar">Grammar ({spellCounts.grammar})</span>}
      </button>
      {open && spell && (
        <div className="problems-tabs" role="tablist">
          <button role="tab" aria-selected={!onSpellTab} onClick={() => setTab('log')}>Log</button>
          <button role="tab" aria-selected={onSpellTab} onClick={() => setTab('spell')}>
            Spelling and grammar ({spell.issues.length})
          </button>
        </div>
      )}
      {open && onSpellTab && (
        <>
          <div className="log-filters">
            {(Object.keys(SPELL_LABELS) as (keyof typeof SPELL_LABELS)[]).map((kind) => (
              <span key={kind} className={`spell-count ${kind}`}>{SPELL_LABELS[kind]} ({spellCounts[kind]})</span>
            ))}
          </div>
          <ul>
            {spell.issues.map((issue) => (
              <li key={`${issue.from}-${issue.ruleId}`} className={`spell-item ${issue.kind}`}>
                <button onClick={() => spell.onJump(issue)}>
                  <span className="location">line {issue.line}</span>
                  <span className="message"><strong>{issue.word}</strong> {issue.shortMessage || issue.message}</span>
                </button>
              </li>
            ))}
            {spell.issues.length === 0 && (
              <li className="muted">{spell.problem ?? 'No spelling or grammar problems in this file.'}</li>
            )}
          </ul>
        </>
      )}
      {open && !onSpellTab && (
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
