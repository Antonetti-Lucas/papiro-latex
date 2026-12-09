export interface LogError {
  file: string | null;
  line: number | null;
  message: string;
}

// Produced by -file-line-error: "./chapters/intro.tex:12: Undefined control sequence."
const FILE_LINE = /^((?:[A-Za-z]:)?[^:\n]*?\.[A-Za-z0-9]+):(\d+): (.*)$/;
const BANG = /^! (.*)$/;

export function parseLog(log: string, limit = 200): LogError[] {
  const lines = log.split(/\r?\n/);
  const errors: LogError[] = [];
  const seen = new Set<string>();

  for (let i = 0; i < lines.length && errors.length < limit; i++) {
    const located = FILE_LINE.exec(lines[i]!);
    const bang = located ? null : BANG.exec(lines[i]!);
    if (!located && !bang) continue;

    let message = (located ? located[3]! : bang![1]!).trim();
    // The "==> Fatal error occurred" line only repeats that something failed.
    if (message.startsWith('==>')) continue;

    if (/^Undefined control sequence/.test(message)) {
      // TeX breaks the "l.N" context line right after the offending command.
      for (let j = i + 1; j < Math.min(i + 8, lines.length); j++) {
        const command = /^l\.\d+ .*?(\\[A-Za-z@]+|\\.)\s*$/.exec(lines[j]!);
        if (command) {
          message = `Undefined control sequence ${command[1]}`;
          break;
        }
      }
    }

    const error: LogError = {
      file: located ? located[1]!.replace(/^\.\//, '') : null,
      line: located ? Number(located[2]) : null,
      message,
    };
    const key = `${error.file}:${error.line}:${error.message}`;
    if (seen.has(key)) continue;
    seen.add(key);
    errors.push(error);
  }
  return errors;
}

export type Severity = 'error' | 'warning' | 'badbox';

export interface LogEntry {
  severity: Severity;
  file: string | null;
  line: number | null;
  message: string;
}

const WARNING = /^((?:LaTeX|Package [^\s:]+|Class [^\s:]+|LaTeX Font|Module [^\s:]+) Warning|Missing character): ?(.*)$/;
const BADBOX =
  /^((?:Overfull|Underfull) \\[hv]box \([^)]*\))(?: (in paragraph|in alignment|detected) at lines? (\d+)(?:--\d+)?| has occurred while \\output is active)?/;
// Messages that span lines continue with "(package)   text".
const CONTINUATION = /^\([^\s()]+\)\s{2,}(.*)$/;
// Start of an error message, whose context lines may hold stray brackets; it runs until the next empty line.
// (Lines such as "<use fig.pdf>" are not part of one: they sit between a file's lines and its closing ")".)
const BLOCK_START = /^(!|l\.\d+ |\S+:\d+: )/;

/** Index of the last line of the block that starts at `from`: it ends before an empty line or the next message. */
function skipBlock(lines: string[], from: number): number {
  let i = from;
  while (i + 1 < lines.length) {
    const next = lines[i + 1]!;
    if (next.trim() === '' || WARNING.test(next) || BADBOX.test(next) || BLOCK_START.test(next)) break;
    i++;
  }
  return i;
}

/**
 * Warnings and bad boxes (overfull and underfull) from a TeX log. Each is
 * attributed to the file TeX was reading, which the log shows as nested
 * "(./file.tex ... )". Paths are as TeX printed them, relative to the main
 * document's folder.
 */
export function parseLogEntries(log: string, limit = 500): LogEntry[] {
  const lines = log.split(/\r?\n/);
  const entries: LogEntry[] = [];
  const seen = new Set<string>();
  // One slot per open "(": the file it opened, or null for a bracket in text.
  const stack: (string | null)[] = [];
  const currentFile = () => {
    for (let i = stack.length - 1; i >= 0; i--) if (stack[i]) return stack[i]!;
    return null;
  };
  const add = (entry: LogEntry) => {
    const key = `${entry.severity}|${entry.file}|${entry.line}|${entry.message}`;
    if (seen.has(key) || entries.length >= limit) return;
    seen.add(key);
    entries.push(entry);
  };

  for (let i = 0; i < lines.length; i++) {
    const text = lines[i]!;
    const warning = WARNING.exec(text);
    const badbox = warning ? null : BADBOX.exec(text);

    if (warning || badbox) {
      const file = currentFile();
      if (warning) {
        let message = warning[2]!.trim();
        for (; i + 1 < lines.length; i++) {
          const next = CONTINUATION.exec(lines[i + 1]!);
          if (!next) break;
          message += ` ${next[1]!.trim()}`;
        }
        const at = /\s*on input line (\d+)\.?\s*$/.exec(message);
        message = (at ? message.slice(0, at.index) : message).replace(/\s+/g, ' ').trim();
        const label = warning[1]!.replace(/ Warning$/, '').replace(/^(Package|Class|Module) /, '');
        add({
          severity: 'warning',
          file,
          line: at ? Number(at[1]) : null,
          // Plain LaTeX warnings need no prefix; others say which package spoke.
          message: label === 'LaTeX' ? message : `${label}: ${message}`,
        });
      } else {
        add({
          severity: 'badbox',
          file,
          line: badbox![3] ? Number(badbox![3]) : null,
          message: text.trim().replace(/\s+/g, ' '),
        });
      }
      // The box contents that follow may hold brackets that are not files.
      if (badbox) i = skipBlock(lines, i);
      continue;
    }
    if (BLOCK_START.test(text)) {
      i = skipBlock(lines, i);
      continue;
    }

    for (const m of text.matchAll(/\("([^"]+)"|\(([^\s()]*)|\)/g)) {
      if (m[0] === ')') stack.pop();
      else {
        const token = m[1] ?? m[2] ?? '';
        // A path has a dot or a slash; "(see" or "(Font)" is not a file.
        stack.push(/[./\\]/.test(token) ? token : null);
      }
    }
  }
  return entries;
}
