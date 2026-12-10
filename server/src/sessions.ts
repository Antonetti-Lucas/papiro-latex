// Decides when snapshots happen. An editing session ends when the project is
// closed, when the app shuts down, or after a quiet spell; each end commits
// whatever changed. Nothing is committed on a timer while typing.
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { Repo } from './history';
import { projectDir } from './projects';

export const DEFAULT_IDLE_MS = 20 * 60 * 1000;
/** Long enough for a page reload, and for the editor's last save to arrive. */
const CLOSE_GRACE_MS = 3000;
/** Present while a project has edits that are not in a snapshot yet. */
const MARKER = 'papiro-session';

export interface SessionOptions {
  workspace: string;
  isTrusted(dir: string): Promise<boolean>;
  /** A snapshot was added. */
  onSnapshot(projectId: string): void;
  idleMs?: number;
  closeGraceMs?: number;
}

interface Session {
  /** Open windows showing this project. */
  viewers: Set<object>;
  idleMs: number;
  idle?: NodeJS.Timeout;
  closing?: NodeJS.Timeout;
}

export class SessionManager {
  private sessions = new Map<string, Session>();
  private queues = new Map<string, Promise<unknown>>();
  private stopped = false;

  constructor(private options: SessionOptions) {}

  /** Runs git work for one project at a time. */
  use<T>(id: string, task: (repo: Repo, dir: string) => Promise<T>): Promise<T> {
    const result = (this.queues.get(id) ?? Promise.resolve())
      .catch(() => {})
      .then(async () => {
        const dir = await projectDir(this.options.workspace, id);
        return task(await Repo.open(dir, await this.options.isTrusted(dir)), dir);
      });
    this.queues.set(id, result);
    return result;
  }

  /** Records the starting state the first time a project gets a history. */
  async baseline(id: string): Promise<void> {
    await this.quietly(id, this.use(id, (repo) => this.ensureStart(id, repo)));
  }

  async imported(id: string, sources: string[]): Promise<void> {
    await this.quietly(id, this.use(id, (repo) => repo.saveImport(sources)));
  }

  /** A copy starts its own history, with the project it came from named in the first snapshot. */
  async copied(id: string, from: string): Promise<void> {
    await this.quietly(id, this.use(id, (repo) => repo.saveCopy(from)));
  }

  async open(id: string, viewer: object): Promise<void> {
    const session = this.session(id);
    session.viewers.add(viewer);
    clearTimeout(session.closing);
    await this.baseline(id);
  }

  leave(id: string, viewer: object): void {
    const session = this.sessions.get(id);
    if (!session?.viewers.delete(viewer) || session.viewers.size > 0 || this.stopped) return;
    this.closeSoon(id, session);
  }

  /** Call before the app changes a project's files. */
  async touch(id: string): Promise<void> {
    const marker = path.join(await projectDir(this.options.workspace, id), '.git', MARKER);
    // Once marked, the session has started: autosaves need not wait on git.
    if (!existsSync(marker)) {
      await this.quietly(
        id,
        this.use(id, async (repo) => {
          await this.ensureStart(id, repo);
          await fs.writeFile(marker, '');
        }),
      );
    }
    if (this.stopped) return;
    const session = this.session(id);
    clearTimeout(session.idle);
    session.idle = setTimeout(() => void this.snapshot(id), session.idleMs);
    // With no window open, this is a late save from one that just closed.
    if (session.viewers.size === 0) this.closeSoon(id, session);
  }

  setIdle(id: string, ms: number): void {
    const session = this.sessions.get(id);
    if (!session || !Number.isFinite(ms)) return;
    const next = Math.min(Math.max(ms, 60_000), 24 * 3_600_000);
    if (next === session.idleMs) return;
    session.idleMs = next;
    if (session.idle) {
      clearTimeout(session.idle);
      session.idle = setTimeout(() => void this.snapshot(id), next);
    }
  }

  /** Commits the project's changes, if there are any. */
  async snapshot(id: string): Promise<void> {
    clearTimeout(this.sessions.get(id)?.idle);
    await this.quietly(
      id,
      this.use(id, async (repo, dir) => {
        const marker = path.join(dir, '.git', MARKER);
        const marked = existsSync(marker);
        // Removed first, so an edit made during the commit marks the project again.
        await fs.rm(marker, { force: true });
        try {
          if (await repo.snapshot('Auto')) this.options.onSnapshot(id);
        } catch (error) {
          if (marked) await fs.writeFile(marker, '');
          throw error;
        }
      }),
    );
  }

  /** Drops a project that is being deleted: no snapshot may run on it afterwards. */
  async forget(id: string): Promise<void> {
    const session = this.sessions.get(id);
    if (session) {
      clearTimeout(session.idle);
      clearTimeout(session.closing);
      this.sessions.delete(id);
    }
    await (this.queues.get(id) ?? Promise.resolve()).catch(() => {});
    this.queues.delete(id);
  }

  /** Takes the snapshots a force-quit prevented last time. */
  async recover(): Promise<void> {
    const entries = await fs.readdir(this.options.workspace, { withFileTypes: true });
    const left = entries.filter(
      (e) => e.isDirectory() && existsSync(path.join(this.options.workspace, e.name, '.git', MARKER)),
    );
    await Promise.all(left.map((e) => this.snapshot(e.name)));
  }

  /** Ends every session; used when the app shuts down. */
  async shutdown(): Promise<void> {
    this.stopped = true;
    const open = [...this.sessions];
    for (const [, session] of open) clearTimeout(session.closing);
    await Promise.all(open.map(([id]) => this.snapshot(id)));
    await Promise.allSettled(this.queues.values());
    this.sessions.clear();
  }

  private session(id: string): Session {
    let session = this.sessions.get(id);
    if (!session) {
      session = { viewers: new Set(), idleMs: this.options.idleMs ?? DEFAULT_IDLE_MS };
      this.sessions.set(id, session);
    }
    return session;
  }

  private closeSoon(id: string, session: Session): void {
    clearTimeout(session.closing);
    session.closing = setTimeout(() => {
      void this.snapshot(id).then(() => {
        if (session.viewers.size === 0) this.sessions.delete(id);
      });
    }, this.options.closeGraceMs ?? CLOSE_GRACE_MS);
  }

  private async ensureStart(id: string, repo: Repo): Promise<void> {
    if (!(await repo.head()) && (await repo.snapshot('Start of history'))) this.options.onSnapshot(id);
  }

  /** A history problem must never stop the user from editing or saving. */
  private async quietly(id: string, work: Promise<unknown>): Promise<void> {
    await work.catch((error) => console.error(`History for "${id}": ${(error as Error).message}`));
  }
}
