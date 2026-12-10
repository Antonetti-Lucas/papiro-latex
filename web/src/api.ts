export type Compiler = 'pdflatex' | 'latex' | 'xelatex' | 'lualatex';

export interface ProjectConfig {
  compiler: Compiler;
  mainDocument: string;
  texliveVersion: string;
  trusted: boolean | null;
  spellcheck: boolean;
  /** A LanguageTool code, or "auto" for what babel or polyglossia says. */
  language: string;
  ignoredRules: string[];
}

export interface ProjectInfo {
  id: string;
  config: ProjectConfig;
  texYear: string;
  texAvailable: boolean;
}

export interface TreeNode {
  name: string;
  path: string;
  type: 'file' | 'dir';
  children?: TreeNode[];
}

export interface Problem {
  file: string | null;
  line: number | null;
  message: string;
}

export type Severity = 'error' | 'warning' | 'badbox';

/** One message from the TeX log. */
export interface LogEntry extends Problem {
  severity: Severity;
}

export interface CompileResult {
  compileId?: number;
  status: 'idle' | 'running' | 'success' | 'failed' | 'cancelled' | 'timeout';
  durationMs?: number;
  hasPdf: boolean;
  errors: Problem[];
  /** Overleaf-parity warnings. */
  warnings: Problem[];
  /** Errors, warnings and bad boxes from the TeX log. */
  entries: LogEntry[];
}

export interface ProjectIndex {
  labels: { key: string; file: string; line: number }[];
  citations: { key: string; type: string; file: string; title?: string; author?: string; year?: string }[];
}

export interface TemplateSummary {
  id: string;
  title: string;
  description: string;
}

/** A box on a PDF page in PDF points, measured from the top-left corner. */
export interface PdfRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export type FileContent = { kind: 'text' | 'not-utf8'; content: string } | { kind: 'binary' };

export interface Label {
  slug: string;
  text: string;
}

export interface ChangedFile {
  path: string;
  oldPath?: string;
  status: 'A' | 'M' | 'D' | 'R';
}

export interface Snapshot {
  hash: string;
  parent: string | null;
  time: number;
  message: string;
  files: ChangedFile[];
  labels: Label[];
}

export interface ExportReport {
  files: number;
  mainDocument: string;
  warnings: Problem[];
  hasPdf: boolean;
}

export type SpellKind = 'spelling' | 'grammar' | 'style';

/** One finding; `from` and `to` are offsets in the file. */
export interface SpellMatch {
  from: number;
  to: number;
  message: string;
  shortMessage?: string;
  ruleId: string;
  ruleDescription: string;
  kind: SpellKind;
  replacements: string[];
  word: string;
  key: string;
}

export interface SpellStatus {
  state: 'off' | 'starting' | 'ready' | 'error';
  problem?: 'java' | 'languagetool' | 'failed';
  message?: string;
  /** LanguageTool is found where Settings (or tools/languagetool) says. */
  installed: boolean;
}

export interface SpellSettings {
  languagetoolPath: string;
  javaPath: string;
  picky: boolean;
  style: boolean;
  dictionary: string[];
}

export interface SpellResult {
  skipped?: boolean;
  unavailable?: boolean;
  language: string;
  matches: SpellMatch[];
  status?: Omit<SpellStatus, 'installed'>;
}

export interface OutlineEntry {
  kind: 'part' | 'chapter' | 'section' | 'subsection' | 'subsubsection';
  /** 0 for \part down to 4 for \subsubsection. */
  level: number;
  title: string;
  file: string;
  line: number;
  starred: boolean;
}

export interface SearchOptions {
  query: string;
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

export interface SearchMatch {
  line: number;
  column: number;
  length: number;
  preview: string;
  previewStart: number;
  previewLength: number;
}

export interface SearchResult {
  files: { path: string; count: number; matches: SearchMatch[] }[];
  total: number;
  truncated: boolean;
}

export interface WordCount {
  method: 'texcount' | 'builtin';
  total: number;
  text: number;
  headers: number;
  captions: number;
  headings?: number;
  floats?: number;
  mathInline?: number;
  mathDisplay?: number;
  files: number;
}

export class ApiError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function request<T>(url: string, method = 'GET', body?: unknown): Promise<T> {
  const isForm = body instanceof FormData;
  const response = await fetch(url, {
    method,
    headers: body === undefined || isForm ? undefined : { 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : isForm ? body : JSON.stringify(body),
  });
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new ApiError(response.status, data?.message ?? 'The server is not responding');
  return data as T;
}

const base = (id: string) => `/api/projects/${encodeURIComponent(id)}`;
const query = (params: Record<string, string>) => new URLSearchParams(params).toString();

export const api = {
  projects: () => request<{ id: string; modifiedAt: number }[]>('/api/projects'),
  createProject: (name: string, template?: string) =>
    request<{ id: string }>('/api/projects', 'POST', { name, template }),
  deleteProject: (id: string) => request<{ ok: true }>(base(id), 'DELETE'),
  renameProject: (id: string, name: string) => request<{ id: string }>(`${base(id)}/rename-project`, 'POST', { name }),
  copyProject: (id: string, name: string) => request<{ id: string }>(`${base(id)}/copy`, 'POST', { name }),
  outline: (id: string) => request<OutlineEntry[]>(`${base(id)}/outline`),
  search: (id: string, options: SearchOptions) => request<SearchResult>(`${base(id)}/search`, 'POST', options),
  /** Saves a snapshot, replaces in every text file, and saves another. */
  replaceAll: (id: string, options: SearchOptions, replacement: string) =>
    request<{ total: number; files: { path: string; count: number }[] }>(`${base(id)}/replace`, 'POST', {
      ...options,
      replacement,
    }),
  wordCount: (id: string) => request<WordCount>(`${base(id)}/wordcount`),
  templates: () => request<TemplateSummary[]>('/api/templates'),
  index: (id: string) => request<ProjectIndex>(`${base(id)}/index`),
  /** The source line behind a point on a page of the compiled PDF. */
  synctexEdit: (id: string, page: number, x: number, y: number) =>
    request<{ file: string; line: number; column: number }>(
      `${base(id)}/synctex/edit?${query({ page: String(page), x: String(x), y: String(y) })}`,
    ),
  /** Where a source line is in the compiled PDF. */
  synctexView: (id: string, file: string, line: number, column: number) =>
    request<{ page: number; rects: (PdfRect & { page: number })[] }>(
      `${base(id)}/synctex/view?${query({ file, line: String(line), column: String(column) })}`,
    ),
  importZip: (name: string, file: File) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ id: string; skipped: string[] }>(`/api/projects/import?${query({ name })}`, 'POST', form);
  },
  exportReport: (id: string, commit?: string) =>
    request<ExportReport>(`${base(id)}/export${commit ? `?${query({ commit })}` : ''}`),
  exportUrl: (id: string, commit?: string) => `${base(id)}/export.zip${commit ? `?${query({ commit })}` : ''}`,
  project: (id: string) => request<ProjectInfo>(base(id)),
  configure: (id: string, patch: Partial<ProjectConfig>) => request<ProjectConfig>(base(id), 'PATCH', patch),
  tree: (id: string) => request<TreeNode[]>(`${base(id)}/tree`),
  readFile: (id: string, path: string) => request<FileContent>(`${base(id)}/file?${query({ path })}`),
  writeFile: (id: string, path: string, content: string) => request(`${base(id)}/file`, 'PUT', { path, content }),
  createEntry: (id: string, path: string, type: 'file' | 'dir') => request(`${base(id)}/entry`, 'POST', { path, type }),
  rename: (id: string, from: string, to: string) => request(`${base(id)}/rename`, 'POST', { from, to }),
  remove: (id: string, path: string) => request(`${base(id)}/entry?${query({ path })}`, 'DELETE'),
  upload: (id: string, dir: string, file: File, overwrite: boolean) => {
    const form = new FormData();
    form.append('file', file);
    return request<{ path: string }>(
      `${base(id)}/upload?${query({ dir, overwrite: overwrite ? '1' : '0' })}`, 'POST', form,
    );
  },
  compile: (id: string, options: { stopOnFirstError: boolean; timeLimitSec: number }) =>
    request<{ compileId: number }>(`${base(id)}/compile`, 'POST', options),
  stopCompile: (id: string) => request(`${base(id)}/compile`, 'DELETE'),
  compileStatus: (id: string) => request<CompileResult>(`${base(id)}/compile`),
  spellCheck: (id: string, file: string, text: string) =>
    request<SpellResult>(`${base(id)}/spell`, 'POST', { file, text }),
  spellStatus: () => request<SpellStatus>('/api/spell/status'),
  spellStart: () => request<SpellStatus>('/api/spell/start', 'POST'),
  spellStop: () => request<SpellStatus>('/api/spell/stop', 'POST'),
  spellSettings: () => request<SpellSettings>('/api/spell/settings'),
  saveSpellSettings: (patch: Partial<SpellSettings>) => request<SpellSettings>('/api/spell/settings', 'PUT', patch),
  spellDictionary: (id: string) => request<{ project: string[]; global: string[] }>(`${base(id)}/spell/dictionary`),
  saveSpellDictionary: (id: string, lists: { project?: string[]; global?: string[] }) =>
    request<{ project: string[]; global: string[] }>(`${base(id)}/spell/dictionary`, 'PUT', lists),
  addSpellWord: (id: string, word: string, scope: 'project' | 'global') =>
    request(`${base(id)}/spell/dictionary/add`, 'POST', { word, scope }),
  rawUrl: (id: string, path: string) => `${base(id)}/raw?${query({ path })}`,
  pdfUrl: (id: string, version: number) => `${base(id)}/pdf?v=${version}`,
  downloadUrl: (id: string) => `${base(id)}/pdf?download=1`,
  logUrl: (id: string) => `${base(id)}/log`,
  history: (id: string, path: string | null) =>
    request<{ available: true; snapshots: Snapshot[] } | { available: false; reason: string }>(
      `${base(id)}/history${path ? `?${query({ path })}` : ''}`,
    ),
  /** A file in a snapshot; `before` is filled in when the parent snapshot is given. */
  historyFile: (id: string, commit: string, file: ChangedFile, parent: string | null) =>
    request<{ before: FileContent | null; after: FileContent | null }>(
      `${base(id)}/history/file?${query({
        commit,
        path: file.path,
        ...(file.oldPath ? { oldPath: file.oldPath } : {}),
        ...(parent ? { parent } : {}),
      })}`,
    ),
  /** Without `file`, restores the whole project. */
  restore: (id: string, commit: string, file?: { from: string; to: string }) =>
    request<{ before: string; changed: boolean }>(`${base(id)}/history/restore`, 'POST', { commit, ...file }),
  addLabel: (id: string, text: string, commit?: string) =>
    request<Label>(`${base(id)}/labels`, 'POST', { text, commit }),
  renameLabel: (id: string, slug: string, text: string) =>
    request<Label>(`${base(id)}/labels/${encodeURIComponent(slug)}`, 'PATCH', { text }),
  deleteLabel: (id: string, slug: string) => request(`${base(id)}/labels/${encodeURIComponent(slug)}`, 'DELETE'),
};

export function flattenFiles(nodes: TreeNode[]): string[] {
  return nodes.flatMap((n) => (n.type === 'dir' ? flattenFiles(n.children ?? []) : [n.path]));
}
