/** Small helpers for reading LaTeX source around the cursor. */

/** Removes "% comments", keeping "\%". Line lengths change, so only use it for counting. */
export function withoutComments(text: string): string {
  return text.replace(/(^|[^\\])%.*$/gm, '$1');
}

/** The environments still open at the end of `text`, innermost last. */
export function openEnvironments(text: string): string[] {
  const stack: string[] = [];
  for (const match of withoutComments(text).matchAll(/\\(begin|end)\s*\{([^{}\n]*)\}/g)) {
    if (match[1] === 'begin') stack.push(match[2]!);
    else if (stack.lastIndexOf(match[2]!) >= 0) stack.length = stack.lastIndexOf(match[2]!);
  }
  return stack;
}

const MATH_ENVIRONMENTS =
  'equation|align|alignat|flalign|gather|multline|eqnarray|displaymath|math|split|cases|aligned|gathered';

/** True when the end of `text` is inside math mode ($...$, \(...\), \[...\] or a math environment). */
export function isInMath(text: string): boolean {
  // Only the current paragraph matters: a blank line ends any unbalanced "$".
  const paragraph = withoutComments(text).split(/\n[ \t]*\n/).pop() ?? '';
  const tokens = new RegExp(
    `\\\\\\$|\\\\\\[|\\\\\\]|\\\\\\(|\\\\\\)|\\$\\$|\\$|\\\\(begin|end)\\{(?:${MATH_ENVIRONMENTS})\\*?\\}`,
    'g',
  );
  let inline = false;
  let display = false;
  let depth = 0;
  for (const match of paragraph.matchAll(tokens)) {
    const token = match[0];
    if (token === '\\$') continue;
    if (token === '$') inline = !inline;
    else if (token === '$$' || token === '\\[') display = token === '\\[' ? true : !display;
    else if (token === '\\]') display = false;
    else if (token === '\\(') inline = true;
    else if (token === '\\)') inline = false;
    else if (match[1] === 'begin') depth++;
    else depth = Math.max(0, depth - 1);
  }
  return inline || display || depth > 0;
}

/** `file` as \includegraphics and \input name it: relative to the main document's folder. */
export function relativeToMain(file: string, mainDocument: string): string {
  const from = mainDocument.split('/').slice(0, -1);
  const to = file.split('/');
  let shared = 0;
  while (shared < from.length && shared < to.length - 1 && from[shared] === to[shared]) shared++;
  return [...Array<string>(from.length - shared).fill('..'), ...to.slice(shared)].join('/');
}
