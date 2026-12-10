import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { HttpError, resolveInside, resolveUserPath, validateName } from './paths';

export const COMPILERS = ['pdflatex', 'latex', 'xelatex', 'lualatex'] as const;
export type Compiler = (typeof COMPILERS)[number];

export interface ProjectConfig {
  compiler: Compiler;
  mainDocument: string;
  texliveVersion: string;
  /** null = the user has not been asked yet. */
  trusted: boolean | null;
  /** Spelling and grammar check on or off. */
  spellcheck: boolean;
  /** A LanguageTool code, or "auto" to take it from babel or polyglossia. */
  language: string;
  /** LanguageTool rule ids this project never wants to see. */
  ignoredRules: string[];
}

const LANGUAGE_CODE = /^(auto|[a-z]{2,3}(-[A-Za-z0-9]{2,4})?)$/;

export interface TreeNode {
  name: string;
  path: string;
  type: 'file' | 'dir';
  children?: TreeNode[];
}

const CONFIG_FILE = '.latexapp.json';

export async function projectDir(workspace: string, id: string): Promise<string> {
  validateName(id);
  if (id.startsWith('.')) throw new HttpError(404, 'Project not found');
  const { abs } = await resolveInside(workspace, id);
  const stat = await fs.stat(abs).catch(() => null);
  if (!stat?.isDirectory()) throw new HttpError(404, 'Project not found');
  return abs;
}

/**
 * When the project's files last changed. The folder's own date is no use: opening a
 * project creates its history and build folders, which would make every project look new.
 */
async function lastModified(dir: string, prefix = '', depth = 0): Promise<number> {
  const entries = await fs.readdir(path.join(dir, prefix), { withFileTypes: true }).catch(() => []);
  const times = await Promise.all(
    entries
      .filter((e) => !e.name.startsWith('.') || e.name === '.latexmkrc')
      .map(async (e) => {
        const rel = prefix ? `${prefix}/${e.name}` : e.name;
        // A folder's own date moves when a file in it is removed or renamed.
        const own = (await fs.stat(path.join(dir, rel)).catch(() => null))?.mtimeMs ?? 0;
        if (e.isDirectory()) return depth < 12 ? Math.max(own, await lastModified(dir, rel, depth + 1)) : own;
        return e.isFile() ? own : 0;
      }),
  );
  return Math.max(0, ...times);
}

export interface ProjectSummary {
  id: string;
  /** Milliseconds since 1970. */
  modifiedAt: number;
}

/** Projects, most recently changed first, as Overleaf lists them. */
export async function listProjects(workspace: string): Promise<ProjectSummary[]> {
  const entries = await fs.readdir(workspace, { withFileTypes: true });
  const projects = await Promise.all(
    entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map(async (e) => {
        const dir = path.join(workspace, e.name);
        // An empty project has no files to go by.
        const modifiedAt = (await lastModified(dir)) || (await fs.stat(dir)).mtimeMs;
        return { id: e.name, modifiedAt };
      }),
  );
  return projects.sort((a, b) => b.modifiedAt - a.modifiedAt || a.id.localeCompare(b.id));
}

/** Makes the empty folder for a new project. */
export async function newProjectDir(workspace: string, name: unknown) {
  const id = typeof name === 'string' ? name.trim() : '';
  validateName(id);
  if (id.startsWith('.')) throw new HttpError(400, 'Project names cannot start with a dot');
  const { abs } = await resolveInside(workspace, id);
  try {
    await fs.mkdir(abs);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new HttpError(409, 'A project with that name exists');
    throw error;
  }
  return { id, abs };
}

/** Folders that belong to the app, not to the project's own files: never copied. */
function newName(name: unknown): string {
  const id = typeof name === 'string' ? name.trim() : '';
  validateName(id);
  if (id.startsWith('.')) throw new HttpError(400, 'Project names cannot start with a dot');
  return id;
}

/** Gives a project's folder a new name. Its history is inside the folder, so it goes along. */
export async function renameProject(workspace: string, id: string, name: unknown): Promise<string> {
  const next = newName(name);
  const from = await projectDir(workspace, id);
  const target = path.join(path.dirname(from), next);
  // On Windows "Thesis" and "thesis" are one folder: that is a change of case, not a clash.
  if (next.toLowerCase() !== id.toLowerCase() && existsSync(target)) throw new HttpError(409, 'A project with that name exists');
  if (next === id) return id;
  try {
    await fs.rename(from, target);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES') {
      throw new HttpError(409, 'The folder is in use by another program. Close it there and try again.');
    }
    throw error;
  }
  // The build holds absolute paths of the old folder, which SyncTeX would follow to nowhere.
  await fs.rm(path.join(target, '.build'), { recursive: true, force: true });
  return next;
}

/** Copies a project's files, settings and dictionary into a new project. It gets no history from here. */
export async function copyProject(workspace: string, id: string, name: unknown): Promise<string> {
  const source = await projectDir(workspace, id);
  const { id: copy, abs } = await newProjectDir(workspace, name);
  try {
    await fs.cp(source, abs, {
      recursive: true,
      filter: async (from) => {
        if (from === source) return true;
        const rel = path.relative(source, from).split(path.sep);
        if (rel.some((part) => part === '.git') || (rel.length === 1 && rel[0] === '.build')) return false;
        // Links could lead out of the project.
        return !(await fs.lstat(from)).isSymbolicLink();
      },
    });
  } catch (error) {
    await fs.rm(abs, { recursive: true, force: true });
    throw error;
  }
  return copy;
}

/** Name of the file in each template folder that describes it; it is not copied into projects. */
export const TEMPLATE_INFO = 'template.json';

export async function createProject(
  workspace: string,
  name: unknown,
  template: string,
  texYear: string,
  settings: { compiler?: Compiler; mainDocument?: string } = {},
) {
  const { id, abs } = await newProjectDir(workspace, name);
  await fs.cp(template, abs, { recursive: true, filter: (source) => path.basename(source) !== TEMPLATE_INFO });
  // Written here by the user, so shell escape is allowed from the start.
  await writeConfig(abs, {
    compiler: settings.compiler ?? 'pdflatex',
    mainDocument: settings.mainDocument ?? 'main.tex',
    texliveVersion: texYear,
    trusted: true,
    ...SPELL_DEFAULTS,
  });
  return id;
}

const SPELL_DEFAULTS = { spellcheck: false, language: 'auto', ignoredRules: [] as string[] };

export async function fileTree(dir: string, prefix = '', depth = 0): Promise<TreeNode[]> {
  if (depth > 12) return [];
  const entries = await fs.readdir(path.join(dir, prefix), { withFileTypes: true });
  const nodes: TreeNode[] = [];
  for (const entry of entries) {
    if (entry.name.startsWith('.') && entry.name !== '.latexmkrc') continue;
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) {
      nodes.push({ name: entry.name, path: rel, type: 'dir', children: await fileTree(dir, rel, depth + 1) });
    } else if (entry.isFile()) {
      nodes.push({ name: entry.name, path: rel, type: 'file' });
    }
  }
  return nodes.sort((a, b) => (a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1));
}

export function flattenFiles(nodes: TreeNode[]): string[] {
  return nodes.flatMap((n) => (n.type === 'dir' ? flattenFiles(n.children ?? []) : [n.path]));
}

export async function pickMainDocument(files: string[], read: (file: string) => Promise<Buffer>): Promise<string> {
  const texFiles = files
    .filter((f) => f.toLowerCase().endsWith('.tex'))
    // Root files first, with main.tex ahead of the rest.
    .sort((a, b) => a.split('/').length - b.split('/').length || Number(b === 'main.tex') - Number(a === 'main.tex'));
  // A figure or a single chapter can have its own \documentclass.
  let part: string | undefined;
  for (const file of texFiles) {
    const text = (await read(file)).toString('utf8');
    if (!/^[^%\n]*\\documentclass/m.test(text)) continue;
    if (!/^[^%\n]*\\documentclass\s*(\[[^\]]*\]\s*)?\{(standalone|subfiles)\}/m.test(text)) return file;
    part ??= file;
  }
  return part ?? texFiles[0] ?? 'main.tex';
}

export async function detectMainDocument(dir: string): Promise<string> {
  return pickMainDocument(flattenFiles(await fileTree(dir)), (file) => fs.readFile(path.join(dir, file)));
}

export async function readConfig(dir: string, texYear: string): Promise<ProjectConfig> {
  let stored: Partial<ProjectConfig> = {};
  try {
    stored = JSON.parse(await fs.readFile(path.join(dir, CONFIG_FILE), 'utf8'));
  } catch {
    // Missing or broken: fall back to detected defaults.
  }
  return {
    compiler: COMPILERS.includes(stored.compiler as Compiler) ? stored.compiler! : 'pdflatex',
    mainDocument: typeof stored.mainDocument === 'string' ? stored.mainDocument : await detectMainDocument(dir),
    texliveVersion: typeof stored.texliveVersion === 'string' ? stored.texliveVersion : texYear,
    trusted: typeof stored.trusted === 'boolean' ? stored.trusted : null,
    spellcheck: stored.spellcheck === true,
    language: typeof stored.language === 'string' && LANGUAGE_CODE.test(stored.language) ? stored.language : 'auto',
    ignoredRules: Array.isArray(stored.ignoredRules)
      ? stored.ignoredRules.filter((r): r is string => typeof r === 'string')
      : [],
  };
}

export async function writeConfig(dir: string, config: ProjectConfig): Promise<void> {
  await fs.writeFile(path.join(dir, CONFIG_FILE), `${JSON.stringify(config, null, 2)}\n`);
}

export async function updateConfig(dir: string, patch: Record<string, unknown>, texYear: string) {
  const config = await readConfig(dir, texYear);
  if (patch.compiler !== undefined) {
    if (!COMPILERS.includes(patch.compiler as Compiler)) throw new HttpError(400, 'Unknown compiler');
    config.compiler = patch.compiler as Compiler;
  }
  if (patch.mainDocument !== undefined) {
    const { abs, rel } = await resolveUserPath(dir, patch.mainDocument);
    if (!rel.toLowerCase().endsWith('.tex') || !(await fs.stat(abs).catch(() => null))?.isFile()) {
      throw new HttpError(400, 'The main document must be an existing .tex file');
    }
    config.mainDocument = rel;
  }
  if (patch.texliveVersion !== undefined) {
    if (!/^\d{4}$/.test(String(patch.texliveVersion))) throw new HttpError(400, 'Invalid TeX Live year');
    config.texliveVersion = String(patch.texliveVersion);
  }
  if (patch.trusted !== undefined) config.trusted = patch.trusted === true;
  if (patch.spellcheck !== undefined) config.spellcheck = patch.spellcheck === true;
  if (patch.language !== undefined) {
    if (typeof patch.language !== 'string' || !LANGUAGE_CODE.test(patch.language)) throw new HttpError(400, 'Invalid language');
    config.language = patch.language;
  }
  if (patch.ignoredRules !== undefined) {
    const rules = patch.ignoredRules;
    if (!Array.isArray(rules) || rules.some((r) => typeof r !== 'string' || !/^[A-Za-z0-9_.:-]{1,120}$/.test(r))) {
      throw new HttpError(400, 'Invalid rule list');
    }
    config.ignoredRules = [...new Set(rules as string[])].sort();
  }
  await writeConfig(dir, config);
  return config;
}
