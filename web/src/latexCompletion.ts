import { snippetCompletion, type Completion, type CompletionContext, type CompletionResult } from '@codemirror/autocomplete';
import type { EditorView } from '@codemirror/view';
import type { ProjectIndex } from './api';
import { CITE_COMMANDS, COMMANDS, ENVIRONMENTS, REF_COMMANDS } from './data/latexCommands';
import { openEnvironments, relativeToMain } from './latexText';

/** What autocomplete knows about the project; read afresh on every request, so it stays current. */
export interface CompletionData {
  index: ProjectIndex;
  files: string[];
  mainDocument: string;
}

const IMAGE = /\.(png|jpe?g|pdf|eps|svg)$/i;
const LIST_ENVIRONMENTS = new Set(['itemize', 'enumerate', 'description']);

const commandOptions: Completion[] = COMMANDS.map(([name, snippet, detail]) =>
  snippet
    ? snippetCompletion(snippet, { label: `\\${name}`, detail, type: 'function' })
    : { label: `\\${name}`, detail, type: 'function' },
);

/** \begin{name} with its \end{name} and the cursor inside, replacing an already typed "}". */
function beginEnvironment(name: string) {
  return (view: EditorView, _completion: Completion, from: number, to: number) => {
    const line = view.state.doc.lineAt(from);
    const indent = /^[ \t]*/.exec(line.text)![0];
    const item = LIST_ENVIRONMENTS.has(name) ? '\\item ' : '';
    const inner = `${indent}  ${item}`;
    const text = `${name}}\n${inner}\n${indent}\\end{${name}}`;
    const closing = view.state.sliceDoc(to, to + 1) === '}' ? 1 : 0;
    view.dispatch({
      changes: { from, to: to + closing, insert: text },
      selection: { anchor: from + name.length + 2 + inner.length },
      userEvent: 'input.complete',
    });
  };
}

function words(text: string): string[] {
  return text.toLowerCase().split(/\s+/).filter(Boolean);
}

export function latexCompletion(get: () => CompletionData) {
  const environments = (command: string, view: CompletionContext): CompletionResult['options'] => {
    const open = openEnvironments(view.state.sliceDoc(0, view.pos)).at(-1);
    return ENVIRONMENTS.map(([name, detail]) => ({
      label: name,
      detail,
      type: 'class',
      // The most useful \end is the one that closes the innermost open environment.
      boost: command === 'end' && name === open ? 99 : 0,
      apply: command === 'begin' ? beginEnvironment(name) : name,
    }));
  };

  const argument = (context: CompletionContext): CompletionResult | null => {
    const line = context.state.doc.lineAt(context.pos);
    const before = line.text.slice(0, context.pos - line.from);
    const match = /\\([A-Za-z]+)\*?(?:\[[^\]\n]*\])*\{([^{}\n]*)$/.exec(before);
    if (!match) return null;
    const command = match[1]!;
    // Lists such as \cite{a,b} complete the key after the last comma.
    const typed = /[^,\s]*$/.exec(match[2]!)![0];
    const from = context.pos - typed.length;
    const { index, files, mainDocument } = get();

    if (REF_COMMANDS.test(command)) {
      const seen = new Set<string>();
      const options: Completion[] = [];
      for (const label of index.labels) {
        if (seen.has(label.key)) continue;
        seen.add(label.key);
        options.push({ label: label.key, detail: `${label.file}:${label.line}`, type: 'constant' });
      }
      return { from, options, validFor: /^[^{},\s]*$/ };
    }

    if (CITE_COMMANDS.test(command)) {
      const query = words(typed);
      const found = index.citations
        .filter((c) => {
          const haystack = `${c.key} ${c.author ?? ''} ${c.title ?? ''} ${c.year ?? ''}`.toLowerCase();
          return query.every((w) => haystack.includes(w));
        })
        // Keys that start with what was typed come first.
        .sort((a, b) => Number(b.key.toLowerCase().startsWith(typed.toLowerCase())) - Number(a.key.toLowerCase().startsWith(typed.toLowerCase())));
      const options: Completion[] = found.map((c) => ({
        label: c.key,
        detail: [c.author?.split(' and ')[0]?.split(',')[0], c.year].filter(Boolean).join(' '),
        info: [c.title, c.author, `${c.type} · ${c.file}`].filter(Boolean).join('\n'),
        type: 'text',
      }));
      // Filtering by author and title is done above, so the editor must not filter again.
      return { from, options, filter: false };
    }

    if (command === 'begin' || command === 'end') {
      return { from, options: environments(command, context), validFor: /^[A-Za-z*]*$/ };
    }

    const pick = (test: RegExp, strip?: RegExp): CompletionResult => ({
      from,
      options: files
        .filter((f) => test.test(f))
        .map((f) => relativeToMain(f, mainDocument))
        .map((f) => ({ label: strip ? f.replace(strip, '') : f, type: 'file' })),
      validFor: /^[^{},]*$/,
    });
    if (command === 'includegraphics') return pick(IMAGE);
    if (/^(input|include|subfile|subfileinclude)$/.test(command)) return pick(/\.tex$/i, /\.tex$/i);
    if (command === 'bibliography') return pick(/\.bib$/i, /\.bib$/i);
    if (command === 'addbibresource') return pick(/\.bib$/i);
    return null;
  };

  return (context: CompletionContext): CompletionResult | null => {
    const inArgument = argument(context);
    if (inArgument) return inArgument;

    const word = context.matchBefore(/\\[A-Za-z]*$/);
    if (!word) return null;
    // "\\" is a line break, so a letter after it is plain text.
    const slashes = /\\*$/.exec(context.state.sliceDoc(Math.max(0, word.from - 20), word.from))![0].length;
    if (slashes % 2 === 1) return null;
    return { from: word.from, options: commandOptions, validFor: /^\\[A-Za-z]*$/ };
  };
}
