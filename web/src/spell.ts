// Turns the findings of the spelling and grammar check into CodeMirror lint diagnostics:
// underlines in three colours, with the suggestions and quick actions in the hover tooltip.
import type { Action, Diagnostic } from '@codemirror/lint';
import type { SpellKind, SpellMatch } from './api';

export const SPELL_SOURCES: Record<SpellKind, string> = { spelling: 'Spelling', grammar: 'Grammar', style: 'Style' };
const SOURCE_NAMES = new Set(Object.values(SPELL_SOURCES));

/** Findings only exist in .tex files; never .bib, .sty or .cls. */
export const SPELL_FILES = /\.(tex|ltx)$/i;

export const isSpellDiagnostic = (d: Diagnostic) => d.source !== undefined && SOURCE_NAMES.has(d.source);

/** A suggestion is plain text, so characters that LaTeX treats as commands are escaped. */
export function escapeReplacement(text: string): string {
  return text.replace(/([%&$#_])/g, '\\$1');
}

export interface SpellHandlers {
  ignoreOnce(match: SpellMatch): void;
  ignoreRule(match: SpellMatch): void;
  addWord(match: SpellMatch, scope: 'project' | 'global'): void;
}

/** Actions that put a suggestion in place; Ctrl+. uses the first one at the cursor. */
export const replacementActions = new WeakSet<Action>();

export function spellDiagnostic(match: SpellMatch, handlers: SpellHandlers): Diagnostic {
  const suggestions: Action[] = match.replacements.slice(0, 5).map((value) => {
    const action: Action = {
      name: value === '' ? '(delete)' : value,
      markClass: 'spell-suggestion',
      apply(view, from, to) {
        view.dispatch({ changes: { from, to, insert: escapeReplacement(value) }, userEvent: 'input.complete' });
      },
    };
    replacementActions.add(action);
    return action;
  });
  const quick: Action[] = [
    { name: 'Ignore once', markClass: 'spell-quick', apply: () => handlers.ignoreOnce(match) },
    { name: 'Ignore rule', markClass: 'spell-quick', apply: () => handlers.ignoreRule(match) },
  ];
  if (match.kind === 'spelling') {
    quick.push(
      { name: 'Add to dictionary', markClass: 'spell-quick', apply: () => handlers.addWord(match, 'project') },
      { name: 'Add to all projects', markClass: 'spell-quick', apply: () => handlers.addWord(match, 'global') },
    );
  }
  return {
    from: match.from,
    to: match.to,
    severity: match.kind === 'spelling' ? 'error' : 'info',
    message: match.message,
    source: SPELL_SOURCES[match.kind],
    markClass: `spell-${match.kind}`,
    actions: [...suggestions, ...quick],
  };
}
