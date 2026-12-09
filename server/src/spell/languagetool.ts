// Runs LanguageTool's own HTTP server as a child process: started when the first check needs
// it, bound to this computer only, and stopped again when the app closes or nobody has asked
// for a check in a while. One server is shared by every project.
import { execFile, spawn, spawnSync, type ChildProcess } from 'node:child_process';
import { promises as fs } from 'node:fs';
import net from 'node:net';
import path from 'node:path';

export type SpellState = 'off' | 'starting' | 'ready' | 'error';
/** What went wrong: Java is missing or too old, LanguageTool is not installed, or it would not start. */
export type SpellProblem = 'java' | 'languagetool' | 'failed';

export interface SpellStatus {
  state: SpellState;
  problem?: SpellProblem;
  message?: string;
}

/** Something the user has to set up; not a bug. */
export class SetupError extends Error {
  constructor(
    public problem: SpellProblem,
    message: string,
  ) {
    super(message);
  }
}

export interface Launch {
  command: string;
  args: string[];
  cwd?: string;
}

export interface LanguageToolOptions {
  /** Works out how to start the server on `port`; throws SetupError when something is missing. */
  prepare(port: number): Promise<Launch>;
  /** No request for this long stops the server (default 15 minutes). */
  idleMs?: number;
  /** How long a start may take (default 90 seconds). */
  startTimeoutMs?: number;
  /** After a failed start, how long to wait before trying again (default 10 seconds). */
  retryAfterMs?: number;
}

/**
 * Ends the process and everything it started. On Windows the "java" on the PATH is often a small
 * launcher that starts the real JVM, and killing only the launcher would leave the JVM running.
 */
function killTree(child: ChildProcess): Promise<void> {
  if (child.pid === undefined || child.exitCode !== null) return Promise.resolve();
  if (process.platform !== 'win32') {
    child.kill();
    return Promise.resolve();
  }
  return new Promise((resolve) => {
    execFile('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true }, () => resolve());
  });
}

function killTreeSync(child: ChildProcess) {
  if (child.pid === undefined || child.exitCode !== null) return;
  if (process.platform === 'win32') spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true });
  else child.kill();
}

const live = new Set<ChildProcess>();
let exitHookSet = false;
/** Last resort if this process ends without closing the app: do not leave Java behind. */
function killOnExit(child: ChildProcess) {
  live.add(child);
  child.once('exit', () => live.delete(child));
  if (exitHookSet) return;
  exitHookSet = true;
  process.on('exit', () => {
    for (const each of live) killTreeSync(each);
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = net.createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const { port } = probe.address() as net.AddressInfo;
      probe.close(() => resolve(port));
    });
  });
}

export class LanguageTool {
  private child: ChildProcess | null = null;
  private port = 0;
  private state: SpellState = 'off';
  private problem: SpellProblem | undefined;
  private message: string | undefined;
  private booting: Promise<number> | null = null;
  private idleTimer: NodeJS.Timeout | undefined;
  private failedAt = 0;
  /** Bumped by stop(), so a start in progress knows it was cancelled. */
  private generation = 0;

  constructor(private options: LanguageToolOptions) {}

  status(): SpellStatus {
    return { state: this.state, ...(this.problem && { problem: this.problem }), ...(this.message && { message: this.message }) };
  }

  /** Starts the server if needed and resolves with its port once it answers. */
  ensure(): Promise<number> {
    this.touch();
    if (this.state === 'ready' && this.child) return Promise.resolve(this.port);
    if (this.booting) return this.booting;
    const wait = (this.options.retryAfterMs ?? 10_000) - (Date.now() - this.failedAt);
    if (this.state === 'error' && wait > 0) {
      return Promise.reject(new SetupError(this.problem ?? 'failed', this.message ?? 'LanguageTool is not available'));
    }
    this.booting = this.boot().finally(() => {
      this.booting = null;
    });
    return this.booting;
  }

  /** Sends a request to the running server, starting it first when needed. */
  async post(route: string, body: URLSearchParams): Promise<unknown> {
    for (let attempt = 0; ; attempt++) {
      const port = await this.ensure();
      try {
        const response = await fetch(`http://127.0.0.1:${port}${route}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          body,
          signal: AbortSignal.timeout(60_000),
        });
        if (!response.ok) throw new Error(`LanguageTool answered ${response.status}: ${(await response.text()).slice(0, 200)}`);
        this.touch();
        return await response.json();
      } catch (error) {
        // The process may have died between requests; start it again once.
        const gone = this.child === null || this.child.exitCode !== null;
        if (attempt === 0 && gone) continue;
        throw error;
      }
    }
  }

  private touch() {
    clearTimeout(this.idleTimer);
    if (!this.child) return;
    this.idleTimer = setTimeout(() => void this.stop(), this.options.idleMs ?? 15 * 60_000);
    this.idleTimer.unref();
  }

  private fail(problem: SpellProblem, message: string) {
    this.state = 'error';
    this.problem = problem;
    this.message = message;
    this.failedAt = Date.now();
  }

  private async ping(port: number) {
    try {
      const response = await fetch(`http://127.0.0.1:${port}/v2/languages`, { signal: AbortSignal.timeout(1500) });
      return response.ok;
    } catch {
      return false;
    }
  }

  private async boot(): Promise<number> {
    const generation = this.generation;
    this.state = 'starting';
    this.problem = undefined;
    this.message = undefined;
    let child: ChildProcess | undefined;
    try {
      const port = await freePort();
      const launch = await this.options.prepare(port);
      child = spawn(launch.command, launch.args, { cwd: launch.cwd, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      const started = child;
      killOnExit(started);
      this.child = started;
      let output = '';
      let spawnError: Error | undefined;
      const collect = (chunk: Buffer) => void (output = (output + chunk).slice(-4000));
      started.stdout?.on('data', collect);
      started.stderr?.on('data', collect);
      started.once('error', (error) => void (spawnError = error));
      started.once('exit', () => {
        if (this.child !== started) return;
        this.child = null;
        clearTimeout(this.idleTimer);
        if (this.state === 'ready') {
          this.state = 'off';
          this.message = 'LanguageTool stopped; it starts again with the next check.';
        }
      });

      const deadline = Date.now() + (this.options.startTimeoutMs ?? 90_000);
      for (;;) {
        if (generation !== this.generation) throw new Error('Stopped');
        if (spawnError) throw new SetupError('java', `Java could not be started: ${spawnError.message}`);
        if (this.child !== started) {
          const last = output.trim().split(/\r?\n/).filter(Boolean).at(-1) ?? '';
          throw new SetupError('failed', `LanguageTool stopped while starting. ${last}`.trim());
        }
        if (await this.ping(port)) break;
        if (Date.now() > deadline) throw new SetupError('failed', 'LanguageTool did not start in time.');
        await sleep(250);
      }
      this.port = port;
      this.state = 'ready';
      this.touch();
      return port;
    } catch (error) {
      if (child) await killTree(child);
      if (this.child === child) this.child = null;
      if (generation !== this.generation) {
        this.state = 'off';
        this.problem = undefined;
        this.message = undefined;
      } else if (error instanceof SetupError) this.fail(error.problem, error.message);
      else this.fail('failed', (error as Error).message);
      throw error;
    }
  }

  /** Stops the server; a later request starts it again. */
  async stop(): Promise<void> {
    this.generation++;
    clearTimeout(this.idleTimer);
    const child = this.child;
    this.child = null;
    this.state = 'off';
    this.problem = undefined;
    this.message = undefined;
    if (!child || child.exitCode !== null) return;
    const exited = new Promise<void>((resolve) => child.once('exit', () => resolve()));
    await killTree(child);
    await Promise.race([exited, sleep(3000)]);
  }
}

export interface Install {
  jar: string;
  dir: string;
}

const JAR = 'languagetool-server.jar';

/** Finds languagetool-server.jar in a candidate: the jar itself, its folder, or a folder holding that one level down. */
export async function locateLanguageTool(...candidates: (string | undefined)[]): Promise<Install | null> {
  const exists = (file: string) => fs.stat(file).then((s) => s.isFile(), () => false);
  for (const candidate of candidates) {
    if (!candidate?.trim()) continue;
    const given = path.resolve(candidate.trim());
    if (path.basename(given).toLowerCase() === JAR && (await exists(given))) return { jar: given, dir: path.dirname(given) };
    if (await exists(path.join(given, JAR))) return { jar: path.join(given, JAR), dir: given };
    const children = await fs.readdir(given, { withFileTypes: true }).catch(() => []);
    // The official zip unpacks into LanguageTool-<version>; the newest one wins.
    const folders = children.filter((c) => c.isDirectory()).map((c) => c.name).sort().reverse();
    for (const name of folders) {
      if (await exists(path.join(given, name, JAR))) return { jar: path.join(given, name, JAR), dir: path.join(given, name) };
    }
  }
  return null;
}

/** The Java command: the one chosen in Settings, JAVA_HOME's, or whatever `java` is on the PATH. */
export function javaCommand(chosen?: string): string {
  if (chosen?.trim()) return chosen.trim();
  const home = process.env.JAVA_HOME;
  return home ? path.join(home, 'bin', 'java') : 'java';
}

/** Throws a SetupError unless `command` is Java 17 or newer. */
export function checkJava(command: string): Promise<number> {
  return new Promise((resolve, reject) => {
    execFile(command, ['-version'], { timeout: 15_000, windowsHide: true }, (error, stdout, stderr) => {
      const text = `${stdout}${stderr}`;
      const version = /version "(\d+)(?:\.(\d+))?/.exec(text);
      if (!version) {
        reject(new SetupError('java', 'Java was not found. Install Java 17 or newer, or set its path in Settings.'));
        return;
      }
      // Old releases are "1.8.0": the second number is the major version.
      const major = version[1] === '1' ? Number(version[2]) : Number(version[1]);
      if (major < 17) reject(new SetupError('java', `LanguageTool needs Java 17 or newer; this is Java ${major}.`));
      else resolve(major);
      void error;
    });
  });
}

export const MISSING_HINT =
  'LanguageTool is not installed. Run "npm run setup:languagetool" in the app folder to download it ' +
  '(about 250 MB, once), or set the path of an existing install in Settings.';

/** Starts LanguageTool from the install found in Settings or in the app's tools folder. */
export function languageToolLauncher(
  settings: () => Promise<{ languagetoolPath: string; javaPath: string }>,
  defaultDir: string,
) {
  return async (port: number): Promise<Launch> => {
    const chosen = await settings();
    const install = await locateLanguageTool(chosen.languagetoolPath, defaultDir);
    if (!install) throw new SetupError('languagetool', MISSING_HINT);
    const java = javaCommand(chosen.javaPath);
    await checkJava(java);
    return {
      command: java,
      cwd: install.dir,
      args: [
        '-Xmx512m',
        '-Djava.net.preferIPv4Stack=true',
        '-cp',
        path.basename(install.jar),
        'org.languagetool.server.HTTPServer',
        '--port',
        String(port),
      ],
    };
  };
}
