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
