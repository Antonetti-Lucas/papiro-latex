import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { parseLog, parseLogEntries, type LogEntry, type LogError } from './logParser';
import { checkParity } from './parity';
import { HttpError, resolveUserPath } from './paths';
import type { Compiler, ProjectConfig } from './projects';
import type { TexInstall } from './tex';

// Flags as used by Overleaf's compile service (services/clsi/app/js/LatexRunner.js).
const ENGINE_FLAG: Record<Compiler, string> = {
  pdflatex: '-pdf',
  latex: '-pdfdvi',
  xelatex: '-xelatex',
  lualatex: '-lualatex',
};

export interface CompileOptions {
  stopOnFirstError?: boolean;
  /** Seconds; 0 or absent means no limit. */
  timeLimitSec?: number;
}

export interface CompileResult {
  compileId: number;
  status: 'running' | 'success' | 'failed' | 'cancelled' | 'timeout';
  ok: boolean;
  durationMs: number;
  hasPdf: boolean;
  errors: LogError[];
  /** Overleaf-parity warnings. */
  warnings: LogError[];
  /** Everything from the TeX log: errors, warnings and bad boxes. */
  entries: LogEntry[];
}

export type CompileEvent =
  | { type: 'compile:start'; projectId: string; compileId: number }
  | ({ type: 'compile:done'; projectId: string } & CompileResult);

export function latexmkArgs(dir: string, config: Pick<ProjectConfig, 'compiler' | 'mainDocument' | 'texliveVersion' | 'trusted'>, options: CompileOptions): string[] {
  const outDir = path.join(dir, '.build');
  const trusted = config.trusted === true;
  return [
    '-cd',
    '-jobname=output',
    `-auxdir=${outDir}`,
    `-outdir=${outDir}`,
    '-synctex=1',
    '-interaction=batchmode',
    '-time',
    options.stopOnFirstError ? '-halt-on-error' : '-f',
    // Only changes how errors are written to the log, so they can be located.
    '-latexoption=-file-line-error',
    // A latexmkrc is Perl code, so untrusted projects do not get to run one.
    ...(trusted ? ['-latexoption=-shell-escape'] : ['-norc']),
    ENGINE_FLAG[config.compiler],
    path.join(dir, config.mainDocument),
  ];
}

export function compileEnv(binDir: string): NodeJS.ProcessEnv {
  const env = { ...process.env };
  const pathKey = Object.keys(env).find((k) => k.toLowerCase() === 'path') ?? 'PATH';
  env[pathKey] = `${binDir}${path.delimiter}${env[pathKey] ?? ''}`;
  // Stops a project from shadowing pdflatex, bibtex, etc. with its own files.
  env.NoDefaultCurrentDirectoryInExePath = '1';
  // Keeps log messages on one line.
  env.max_print_line = '10000';
  env.error_line = '254';
  env.half_error_line = '238';
  return env;
}

function killTree(child: ChildProcess): void {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') {
    const taskkill = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'taskkill.exe');
    execFile(taskkill, ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true }, () => {});
  } else {
    process.kill(-child.pid, 'SIGKILL');
  }
}

/** A killed run can leave half-written files that break the next one. */
async function removePartialOutput(outDir: string): Promise<void> {
  const entries = await fs.readdir(outDir, { recursive: true }).catch(() => [] as string[]);
  const partial = /(\.(aux|toc|lof|lot|out|nav|snm|fdb_latexmk|bcf|xdv)|^output\.pdf)$/i;
  await Promise.all(
    entries.filter((e) => partial.test(e)).map((e) => fs.rm(path.join(outDir, e), { force: true })),
  );
}

interface Job {
  child: ChildProcess;
  reason?: 'cancelled' | 'timeout';
  done: Promise<void>;
}

export class CompileManager {
  private jobs = new Map<string, Job>();
  private latest = new Map<string, number>();
  private results = new Map<string, CompileResult>();
  private lastId = Date.now();

  constructor(private tex: TexInstall, private emit: (event: CompileEvent) => void) {}

  result(projectId: string): CompileResult | undefined {
    return this.results.get(projectId);
  }

  /** Starts a compile, first cancelling any compile already running for the project. */
  async start(projectId: string, dir: string, config: ProjectConfig, options: CompileOptions): Promise<number> {
    const { latexmk, binDir } = this.tex;
    if (!latexmk || !binDir) throw new HttpError(500, 'TeX Live (latexmk) was not found');
    const main = await resolveUserPath(dir, config.mainDocument);
    if (!existsSync(main.abs)) throw new HttpError(400, `Main document "${config.mainDocument}" does not exist`);
    await fs.mkdir(path.join(dir, '.build'), { recursive: true });

    const compileId = ++this.lastId;
    this.latest.set(projectId, compileId);
    await this.stop(projectId);
    // A newer request arrived while the old compile was shutting down.
    if (this.latest.get(projectId) !== compileId) return compileId;

    const startedAt = Date.now();
    const child = spawn(latexmk, latexmkArgs(dir, { ...config, mainDocument: main.rel }, options), {
      cwd: dir,
      env: compileEnv(binDir),
      windowsHide: true,
      detached: process.platform !== 'win32',
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    let output = '';
    const collect = (chunk: Buffer) => (output = (output + chunk).slice(-8000));
    child.stdout!.on('data', collect);
    child.stderr!.on('data', collect);

    let finish!: () => void;
    const job: Job = { child, done: new Promise((resolve) => (finish = resolve)) };
    this.jobs.set(projectId, job);

    const limit = Number(options.timeLimitSec) || 0;
    const timer = limit > 0
      ? setTimeout(() => {
          job.reason = 'timeout';
          killTree(child);
        }, limit * 1000)
      : undefined;

    this.results.set(projectId, {
      compileId, status: 'running', ok: false, durationMs: 0,
      hasPdf: this.hasPdf(dir), errors: [], warnings: [], entries: [],
    });
    this.emit({ type: 'compile:start', projectId, compileId });

    let spawnError: Error | undefined;
    child.on('error', (error) => (spawnError = error));
    child.on('close', async (code) => {
      clearTimeout(timer);
      try {
        const result = await this.collectResult(dir, main.rel, job, code, spawnError?.message ?? output);
        const full: CompileResult = { compileId, durationMs: Date.now() - startedAt, ...result };
        this.results.set(projectId, full);
        this.emit({ type: 'compile:done', projectId, ...full });
      } catch (error) {
        const failed: CompileResult = {
          compileId, status: 'failed', ok: false, durationMs: Date.now() - startedAt, hasPdf: this.hasPdf(dir),
          errors: [{ file: null, line: null, message: (error as Error).message }], warnings: [], entries: [],
        };
        this.results.set(projectId, failed);
        this.emit({ type: 'compile:done', projectId, ...failed });
      } finally {
        if (this.jobs.get(projectId) === job) this.jobs.delete(projectId);
        finish();
      }
    });

    return compileId;
  }

  async stop(projectId: string): Promise<void> {
    const job = this.jobs.get(projectId);
    if (!job) return;
    job.reason = 'cancelled';
    killTree(job.child);
    await job.done;
  }

  async stopAll(): Promise<void> {
    await Promise.all([...this.jobs.keys()].map((id) => this.stop(id)));
  }

  hasPdf(dir: string): boolean {
    return existsSync(path.join(dir, '.build', 'preview.pdf'));
  }

  private async collectResult(dir: string, main: string, job: Job, code: number | null, output: string) {
    const outDir = path.join(dir, '.build');
    if (job.reason) {
      await removePartialOutput(outDir);
      const errors = job.reason === 'timeout'
        ? [{ file: null, line: null, message: 'Stopped: the compile time limit in Settings was reached' }]
        : [];
      return { status: job.reason, ok: false, hasPdf: this.hasPdf(dir), errors, warnings: [], entries: [] };
    }

    // The preview is a copy, so a compile in progress never serves a half-written PDF.
    const pdf = path.join(outDir, 'output.pdf');
    if (existsSync(pdf)) await fs.copyFile(pdf, path.join(outDir, 'preview.pdf'));

    const log = await fs.readFile(path.join(outDir, 'output.log'), 'utf8').catch(() => '');
    const errors = this.locate(parseLog(log), dir, main);
    const ok = code === 0;
    if (!ok && errors.length === 0) {
      const tail = output.trim().split(/\r?\n/).filter(Boolean).slice(-6).join('\n');
      errors.push({ file: null, line: null, message: tail || `latexmk exited with code ${code}` });
    }
    const warnings = await checkParity(dir, main).catch(() => []);
    const entries: LogEntry[] = [
      ...errors.map((e) => ({ ...e, severity: 'error' as const })),
      ...this.locateEntries(parseLogEntries(log), dir, main),
    ];
    return {
      status: ok ? ('success' as const) : ('failed' as const), ok, hasPdf: this.hasPdf(dir), errors, warnings, entries,
    };
  }

  /** Like locate, but entries from outside the project keep their message and lose the position. */
  private locateEntries(entries: LogEntry[], dir: string, main: string): LogEntry[] {
    const mainDir = path.dirname(path.join(dir, main));
    return entries.map((entry) => {
      if (!entry.file) return entry;
      const abs = path.resolve(mainDir, entry.file);
      const rel = path.relative(dir, abs);
      const inside = !rel.startsWith('..') && !path.isAbsolute(rel) && existsSync(abs);
      return inside ? { ...entry, file: rel.split(path.sep).join('/') } : { ...entry, file: null, line: null };
    });
  }

  /** Log paths are relative to the main document's folder (latexmk -cd). */
  private locate(errors: LogError[], dir: string, main: string): LogError[] {
    const mainDir = path.dirname(path.join(dir, main));
    return errors.map((error) => {
      if (!error.file) return error;
      const abs = path.resolve(mainDir, error.file);
      const rel = path.relative(dir, abs);
      const inside = !rel.startsWith('..') && !path.isAbsolute(rel) && existsSync(abs);
      // Errors raised inside TeX Live packages have no file to jump to.
      if (!inside) return { file: null, line: null, message: `${path.basename(error.file)}: ${error.message}` };
      return { ...error, file: rel.split(path.sep).join('/') };
    });
  }
}
