/** Things that work on Windows but fail on Overleaf's Linux servers. */
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { fileTree, flattenFiles } from './projects';
import type { LogError } from './logParser';

const SOURCE = /\.(tex|ltx|sty|cls|bib)$/i;
const MAX_BYTES = 2 * 1024 * 1024;
const REFERENCE =
  /\\(input|include|includegraphics|bibliography|addbibresource)\*?\s*(?:\[[^\]]*\]\s*)*\{([^{}]*)\}/g;
const FONT =
  /\\(?:setmainfont|setsansfont|setmonofont|setmathfont|fontspec|newfontfamily\s*\\[A-Za-z]+)\s*(?:\[[^\]]*\]\s*)?\{([^{}]+)\}/g;
const WINDOWS_FONTS = [
  'arial', 'arial narrow', 'bahnschrift', 'calibri', 'cambria', 'cambria math', 'candara', 'comic sans ms',
  'consolas', 'constantia', 'corbel', 'courier new', 'franklin gothic medium', 'gabriola', 'georgia', 'impact',
  'lucida console', 'lucida sans unicode', 'palatino linotype', 'segoe ui', 'sylfaen', 'tahoma',
  'times new roman', 'trebuchet ms', 'verdana',
];
const EXTENSIONS: Record<string, string[]> = {
  input: ['', '.tex'],
  include: ['.tex'],
  includegraphics: ['', '.pdf', '.png', '.jpg', '.jpeg', '.eps'],
  bibliography: ['.bib', ''],
  addbibresource: ['', '.bib'],
};

const stripComment = (line: string) => line.replace(/(^|[^\\])((?:\\\\)*)%.*$/, '$1$2');

export async function checkParity(dir: string, mainDocument: string): Promise<LogError[]> {
  const files = flattenFiles(await fileTree(dir));
  const exact = new Set(files);
  const byLower = new Map(files.map((f) => [f.toLowerCase(), f]));
  const mainDir = path.posix.dirname(mainDocument);
  const issues: LogError[] = [];

  const sources: { file: string; lines: string[] }[] = [];
  for (const file of files.filter((f) => SOURCE.test(f))) {
    const abs = path.join(dir, file);
    if ((await fs.stat(abs)).size > MAX_BYTES) continue;
    const bytes = await fs.readFile(abs);
    let text: string;
    try {
      text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch {
      issues.push({ file, line: null, message: 'File is not UTF-8; Overleaf expects UTF-8' });
      continue;
    }
    sources.push({ file, lines: text.split(/\r?\n/).map(stripComment) });
  }

  const graphicsPaths = [''];
  for (const { lines } of sources) {
    for (const match of lines.join('\n').matchAll(/\\graphicspath\s*\{((?:\s*\{[^{}]*\})+)\s*\}/g)) {
      graphicsPaths.push(...[...match[1]!.matchAll(/\{([^{}]*)\}/g)].map((m) => m[1]!));
    }
  }

  for (const { file, lines } of sources) {
    if (file.toLowerCase().endsWith('.bib')) continue;
    lines.forEach((text, index) => {
      const report = (message: string) => issues.push({ file, line: index + 1, message });

      for (const [, command, argument] of text.matchAll(REFERENCE)) {
        const targets = command === 'bibliography' ? argument!.split(',') : [argument!];
        for (const target of targets.map((t) => t.trim())) {
          // Paths built from macros cannot be checked.
          if (!target || target.includes('#') || /^\\[A-Za-z@]+/.test(target)) continue;
          if (target.includes('\\')) report(`Use "/" instead of "\\" in "${target}"`);
          else if (/^([A-Za-z]:|\/|~)/.test(target)) report(`Absolute path "${target}" will not exist on Overleaf`);
          else if (target.split('/').includes('..')) report(`"${target}" uses "..", which may not work on Overleaf`);
          else {
            const prefixes = command === 'includegraphics' ? graphicsPaths : [''];
            const candidates = prefixes.flatMap((prefix) =>
              EXTENSIONS[command!]!.map((ext) => path.posix.join(mainDir, prefix, target + ext)),
            );
            if (candidates.some((c) => exact.has(c))) continue;
            const actual = candidates.map((c) => byLower.get(c.toLowerCase())).find(Boolean);
            if (actual) report(`Filename case differs: "${target}" is "${actual}" on disk`);
          }
        }
      }

      for (const [, name] of text.matchAll(FONT)) {
        const font = name!.trim().toLowerCase();
        if (!WINDOWS_FONTS.includes(font)) continue;
        report(`"${name!.trim()}" is a Windows font that Overleaf lacks; add the font files to the project`);
      }
    });
  }
  return issues;
}
