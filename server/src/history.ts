// Each project folder is its own git repository. Snapshots are commits and
// labels are tags; nothing here ever rewrites or removes a commit.
import { existsSync, promises as fs } from 'node:fs';
import path from 'node:path';
import { simpleGit, type SimpleGit } from 'simple-git';
import { HttpError, resolveUserPath, validateName } from './paths';

export interface Label {
  slug: string;
  text: string;
}

export interface ChangedFile {
  path: string;
  /** Set when the snapshot renamed the file. */
  oldPath?: string;
  status: 'A' | 'M' | 'D' | 'R';
}

export interface Snapshot {
  hash: string;
  parent: string | null;
  /** Milliseconds since 1970. */
  time: number;
  message: string;
  files: ChangedFile[];
  labels: Label[];
}

// Applied to every command, so the user's own git settings cannot change what
// is stored, and a repository's hooks never run.
const CONFIG = [
  'core.autocrlf=false',
  'core.safecrlf=false',
  'core.symlinks=false',
  'core.quotepath=false',
  'core.longpaths=true',
  'core.hooksPath=/dev/null',
  'core.fsmonitor=false',
  'core.excludesFile=/dev/null',
  'diff.ignoreSubmodules=all',
  'log.showSignature=false',
  'commit.gpgsign=false',
  'tag.gpgsign=false',
  'tag.forceSignAnnotated=false',
  'user.name=Papiro LaTeX',
  'user.email=history@papiro.invalid',
];

const SETTINGS_FILE = '.latexapp.json';
const EXCLUDE_HEADER = '# Papiro LaTeX';
const EXCLUDED = ['.build/', '.latexapp/', SETTINGS_FILE, '_minted*/', '*.synctex.gz', 'Thumbs.db', '.DS_Store'];

// Settings that cannot make git run a program.
const HARMLESS_KEYS =
  /^(core\.(repositoryformatversion|filemode|bare|logallrefupdates|symlinks|ignorecase|autocrlf|eol|safecrlf|quotepath|longpaths|precomposeunicode)|user\.(name|email)|branch\..+\.(remote|merge)|remote\..+\.(url|pushurl|fetch))$/i;

const git = (dir: string): SimpleGit =>
  simpleGit({
    baseDir: dir,
    config: CONFIG,
    // simple-git refuses unfamiliar settings unless they are named.
    allowConfig: CONFIG.map((setting) => setting.split('=')[0]!),
    // For --git-dir and --work-tree, which are only ever the project's own.
    unsafe: { allowUnsafeConfigPaths: true },
  });

const chunks = <T>(items: T[], size = 100) =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

function fileList(files: string[]): string {
  const shown = files.slice(0, 4).join(', ');
  return files.length > 4 ? `${shown} and ${files.length - 4} more` : shown;
}

const when = (time: number) =>
  new Date(time).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

function parseNameStatus(tokens: string[]): ChangedFile[] {
  const files: ChangedFile[] = [];
  for (let i = 0; i < tokens.length; ) {
    const status = tokens[i++]![0]!;
    if (status === 'R' || status === 'C') {
      const oldPath = tokens[i++]!;
      files.push({ status: 'R', oldPath, path: tokens[i++]! });
    } else {
      files.push({ status: status === 'A' || status === 'D' ? status : 'M', path: tokens[i++]! });
    }
  }
  return files;
}

function cleanLabel(text: unknown): string {
  const label = typeof text === 'string' ? text.replace(/\s+/g, ' ').trim() : '';
  if (!label || label.length > 200) throw new HttpError(400, 'A label needs 1 to 200 characters');
  return label;
}

function slugify(text: string): string {
  const slug = text
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .slice(0, 50)
    .replace(/^-+|-+$/g, '');
  try {
    // A tag is stored as a file, so Windows' reserved names do not work.
    validateName(slug);
    return slug;
  } catch {
    return slug ? `${slug}-label` : 'label';
  }
}

export class Repo {
  private constructor(private dir: string, private git: SimpleGit) {}

  /** Opens the project's repository, creating it on first use. */
  static async open(dir: string, trusted: boolean): Promise<Repo> {
    const gitDir = path.join(dir, '.git');
    const stat = await fs.lstat(gitDir).catch(() => null);
    if (!stat) await git(dir).raw(['init', '--quiet', '--initial-branch=main']);
    // A ".git" file or link could point anywhere, including at this app's repository.
    else if (!stat.isDirectory()) throw new HttpError(409, 'History is off: ".git" here is not a folder');
    else if (!trusted) await assertHarmless(dir);

    const exclude = path.join(gitDir, 'info', 'exclude');
    const current = await fs.readFile(exclude, 'utf8').catch(() => '');
    // Also picks up entries added since the repository was made.
    const lines = current.split(/\r?\n/);
    const missing = EXCLUDED.filter((pattern) => !lines.includes(pattern));
    if (!current.includes(EXCLUDE_HEADER) || missing.length) {
      await fs.mkdir(path.dirname(exclude), { recursive: true });
      const added = current.includes(EXCLUDE_HEADER) ? missing : [EXCLUDE_HEADER, ...EXCLUDED];
      await fs.writeFile(exclude, `${current.trimEnd()}\n${added.join('\n')}\n`);
    }
    return new Repo(dir, git(dir));
  }

  private run(...args: string[]): Promise<string> {
    // Explicit, so git can never wander up into an enclosing repository.
    return this.git.raw([`--git-dir=${path.join(this.dir, '.git')}`, `--work-tree=${this.dir}`, ...args]);
  }

  async head(): Promise<string | null> {
    const out = await this.run('rev-list', '--all', '--max-count=1');
    if (!out.trim()) return null;
    return (await this.run('rev-parse', 'HEAD')).trim();
  }

  /** Commits the current files; returns null when nothing changed. */
  async snapshot(prefix: string): Promise<string | null> {
    this.assertIdle();
    await this.run('add', '--all');
    return this.commitStaged((files) => `${prefix}: ${fileList(files)}`);
  }

  async log(file?: string): Promise<Snapshot[]> {
    if (!(await this.head())) return [];
    const format = '--format=%x01%H%x00%P%x00%ct%x00%s%x00';
    const scope = file ? ['--follow', '--', (await resolveUserPath(this.dir, file)).rel] : [];
    const [out, labels] = await Promise.all([
      this.run('log', format, '--name-status', '-z', '--find-renames', ...scope),
      this.labels(),
    ]);
    return out
      .split('\x01')
      .slice(1)
      .map((record) => {
        const [hash, parents, time, message, ...rest] = record.split('\0');
        return {
          hash: hash!,
          parent: parents!.split(' ')[0] || null,
          time: Number(time) * 1000,
          message: message!,
          files: parseNameStatus(rest.map((token) => token.replace(/^\n+/, '')).filter(Boolean)),
          labels: labels.get(hash!) ?? [],
        };
      });
  }

  /** The bytes of a file as it was in a snapshot, or null if it did not exist. */
  async read(commit: string, file: unknown): Promise<Buffer | null> {
    await this.assertCommit(commit);
    const { rel } = await resolveUserPath(this.dir, file);
    const listed = await this.run('--literal-pathspecs', 'ls-tree', '-z', commit, '--', rel);
    if (!/^\d+ blob /.test(listed)) return null;
    return this.git.binaryCatFile(['blob', `${commit}:${rel}`]);
  }

  /** The files a snapshot holds, and when it was taken. */
  async files(commit: string) {
    const time = await this.assertCommit(commit);
    const listed = await this.run('ls-tree', '-r', '-z', '-l', commit);
    const files = listed.split('\0').flatMap((line) => {
      // Regular files only: "<mode> blob <hash> <size>\t<path>"
      const match = /^100\d{3} blob [0-9a-f]+ +(\d+)\t([\s\S]+)$/.exec(line);
      return match ? [{ path: match[2]!, size: Number(match[1]) }] : [];
    });
    return { time, files };
  }

  /** The bytes of a path that files() listed. */
  blob(commit: string, file: string): Promise<Buffer> {
    return this.git.binaryCatFile(['blob', `${commit}:${file}`]);
  }

  /** An imported project's first snapshot; its .gitignore cannot hide sources. */
  async saveImport(sources: string[]): Promise<void> {
    await this.run('add', '--all');
    for (const group of chunks(sources)) await this.run('--literal-pathspecs', 'add', '--force', '--', ...group);
    await this.commitStaged(() => 'Imported from ZIP');
  }

  /** A copied project's first snapshot: its history starts here, not with the original's. */
  async saveCopy(from: string): Promise<void> {
    await this.run('add', '--all');
    await this.commitStaged(() => `Copied from ${from}`);
  }

  /** Puts every file back as it was in a snapshot. */
  async restoreProject(commit: string) {
    const time = await this.assertCommit(commit);
    const listed = await this.run('ls-tree', '-r', '-z', '--name-only', commit);
    const targets = listed.split('\0').filter((f) => f && f !== SETTINGS_FILE);
    const before = await this.saveSafety('restore', targets);

    await this.run('restore', `--source=${commit}`, '--staged', '--worktree', '--', '.', `:(exclude)${SETTINGS_FILE}`);
    const after = await this.commitStaged(() => `Restore project to ${when(time)}`);
    return { before, changed: after !== null };
  }

  /**
   * Makes the file `to` match `from` in a snapshot. If `from` did not exist
   * then, `to` is deleted, which is what lets a restore be undone.
   */
  async restoreFile(commit: string, from: unknown, to: unknown) {
    const time = await this.assertCommit(commit);
    const bytes = await this.read(commit, from);
    const target = await resolveUserPath(this.dir, to);
    const exists = existsSync(target.abs);
    if (!bytes && !exists) throw new HttpError(404, 'That file did not exist in this version');
    if (exists && !(await fs.stat(target.abs)).isFile()) throw new HttpError(409, `"${target.rel}" is a folder`);
    const before = await this.saveSafety('restore', [target.rel]);

    if (bytes) {
      await fs.mkdir(path.dirname(target.abs), { recursive: true });
      await fs.writeFile(target.abs, bytes);
      await this.run('--literal-pathspecs', 'add', '--force', '--', target.rel);
    } else {
      await this.run('--literal-pathspecs', 'rm', '--quiet', '--force', '--', target.rel);
    }
    const after = await this.commitStaged(() => `Restore ${target.rel} to ${when(time)}`);
    return { before, changed: after !== null };
  }

  /**
   * Snapshot taken before an action that overwrites files. `targets` are the
   * files at risk: they are saved even if a .gitignore would skip them.
   * Returns the commit that holds the state from before the action.
   */
  async saveSafety(action: 'restore' | 'import' | 'replace', targets: string[] = []): Promise<string> {
    this.assertIdle();
    const present = targets.filter((file) => existsSync(path.join(this.dir, file)));
    for (const group of chunks(present)) await this.run('--literal-pathspecs', 'add', '--force', '--', ...group);
    await this.snapshot(`Before ${action}`);
    const head = await this.head();
    if (!head) throw new HttpError(409, 'There is no history to restore from yet');
    return head;
  }

  /** Labels a snapshot, or the current files when no snapshot is given. */
  async addLabel(text: unknown, commit?: string): Promise<Label> {
    const label = cleanLabel(text);
    if (commit === undefined) await this.snapshot('Auto');
    else await this.assertCommit(commit);
    const target = commit ?? (await this.head());
    if (!target) throw new HttpError(409, 'There is nothing to label yet');
    const slug = await this.freeSlug(slugify(label));
    await this.writeTag(slug, label, target);
    return { slug, text: label };
  }

  async renameLabel(slug: string, text: unknown): Promise<Label> {
    const label = cleanLabel(text);
    const commit = await this.commitOf(slug);
    const next = slugify(label) === slug ? slug : await this.freeSlug(slugify(label));
    await this.writeTag(next, label, commit, next === slug);
    if (next !== slug) await this.run('tag', '--delete', `label/${slug}`);
    return { slug: next, text: label };
  }

  /** Removes the tag only; the snapshot stays. */
  async deleteLabel(slug: string): Promise<void> {
    await this.commitOf(slug);
    await this.run('tag', '--delete', `label/${slug}`);
  }

  private async labels(): Promise<Map<string, Label[]>> {
    const out = await this.run(
      'for-each-ref',
      '--format=%(refname:strip=3)%00%(objectname)%00%(*objectname)%00%(contents:subject)',
      'refs/tags/label',
    );
    const labels = new Map<string, Label[]>();
    for (const line of out.split('\n').filter(Boolean)) {
      const [slug, object, commit, text] = line.split('\0');
      const hash = commit || object!;
      labels.set(hash, [...(labels.get(hash) ?? []), { slug: slug!, text: text || slug! }]);
    }
    return labels;
  }

  private async commitOf(slug: string): Promise<string> {
    for (const [commit, labels] of await this.labels()) {
      if (labels.some((label) => label.slug === slug)) return commit;
    }
    throw new HttpError(404, 'That label no longer exists');
  }

  private async freeSlug(base: string): Promise<string> {
    const taken = new Set([...(await this.labels()).values()].flat().map((label) => label.slug));
    let slug = base;
    for (let n = 2; taken.has(slug); n++) slug = `${base}-${n}`;
    return slug;
  }

  private async writeTag(slug: string, text: string, commit: string, replace = false): Promise<void> {
    const force = replace ? ['--force'] : [];
    await this.run('tag', '--annotate', '--cleanup=verbatim', ...force, '-m', text, `label/${slug}`, commit);
  }

  private async commitStaged(message: (files: string[]) => string): Promise<string | null> {
    const out = await this.run('diff', '--cached', '--name-status', '--no-renames', '-z');
    const files = parseNameStatus(out.split('\0').filter(Boolean)).map((file) => file.path);
    if (files.length === 0) return null;
    await this.run('commit', '--quiet', '--no-verify', '-m', message(files));
    return this.head();
  }

  /** Returns the commit's time. */
  private async assertCommit(commit: string): Promise<number> {
    if (!/^[0-9a-f]{40}$/.test(commit)) throw new HttpError(400, 'Invalid snapshot');
    const out = await this.run('log', '--max-count=1', '--format=%ct', commit, '--').catch(() => '');
    if (!out.trim()) throw new HttpError(404, 'Snapshot not found');
    return Number(out) * 1000;
  }

  /** Committing in the middle of the user's own merge would record conflicts as resolved. */
  private assertIdle(): void {
    const busy = ['MERGE_HEAD', 'CHERRY_PICK_HEAD', 'rebase-merge', 'rebase-apply'];
    if (busy.some((name) => existsSync(path.join(this.dir, '.git', name)))) {
      throw new HttpError(409, 'Finish the git merge or rebase in this project first');
    }
  }
}

/** A repository copied in from elsewhere can name programs for git to run. */
async function assertHarmless(dir: string): Promise<void> {
  const gitDir = path.join(dir, '.git');
  const config = path.join(gitDir, 'config');
  const keys = existsSync(config)
    ? (await git(dir).raw(['config', '--file', config, '--name-only', '--list'])).split('\n').filter(Boolean)
    : [];
  if (existsSync(path.join(gitDir, 'commondir')) || keys.some((key) => !HARMLESS_KEYS.test(key.trim()))) {
    throw new HttpError(409, 'History is off: trust this project to use its existing git repository');
  }
}
