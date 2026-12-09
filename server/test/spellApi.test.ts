import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { LanguageTool, locateLanguageTool, SetupError, type Launch } from '../src/spell/languagetool';
import { normalizeWords, readProjectDictionary, SpellSettingsStore, writeProjectDictionary } from '../src/spell/settings';

const fake = path.resolve(import.meta.dirname, 'fixtures/fake-languagetool.mjs');
const headers = { host: 'localhost:3210' };
const launchFake = async (port: number): Promise<Launch> => ({ command: process.execPath, args: [fake, '--port', String(port)] });
const alive = (port: number) =>
  fetch(`http://127.0.0.1:${port}/v2/languages`, { signal: AbortSignal.timeout(500) }).then(() => true, () => false);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

let base: string;

beforeAll(async () => {
  base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'latexapp-spell-')));
});
afterAll(async () => {
  await fs.rm(base, { recursive: true, force: true });
});

describe('LanguageTool process', () => {
  it('starts on demand, stays down until asked, and stops again', async () => {
    let port = 0;
    const lt = new LanguageTool({ prepare: async (p) => ((port = p), launchFake(p)) });
    expect(lt.status().state).toBe('off');
    expect(port).toBe(0);
    const started = await lt.ensure();
    expect(started).toBe(port);
    expect(lt.status().state).toBe('ready');
    expect(await alive(port)).toBe(true);
    // The same server answers later requests.
    expect(await lt.ensure()).toBe(port);
    await lt.stop();
    expect(lt.status().state).toBe('off');
    expect(await alive(port)).toBe(false);
    // And a later request starts it again.
    const again = await lt.ensure();
    expect(await alive(again)).toBe(true);
    await lt.stop();
  });

  it('also stops what the launched program started, like the Windows java launcher that starts the JVM', async () => {
    let port = 0;
    const script = `require('child_process').spawn(process.execPath, [${JSON.stringify(fake)}, '--port', '${'${PORT}'}'], { stdio: 'ignore' }); setInterval(() => {}, 1000)`;
    const lt = new LanguageTool({
      prepare: async (p) => ((port = p), { command: process.execPath, args: ['-e', script.replace('${PORT}', String(p))] }),
    });
    await lt.ensure();
    expect(await alive(port)).toBe(true);
    await lt.stop();
    await sleep(300);
    expect(await alive(port)).toBe(false);
  });

  it('stops after the idle time and restarts on the next request', async () => {
    let port = 0;
    const lt = new LanguageTool({ prepare: async (p) => ((port = p), launchFake(p)), idleMs: 400 });
    await lt.ensure();
    const first = port;
    await sleep(1000);
    expect(lt.status().state).toBe('off');
    expect(await alive(first)).toBe(false);
    const answer = (await lt.post('/v2/check', new URLSearchParams({ text: 'tets', language: 'en-US' }))) as { matches: unknown[] };
    expect(answer.matches).toHaveLength(1);
    expect(lt.status().state).toBe('ready');
    await lt.stop();
  });

  it('keeps the server alive while requests keep coming', async () => {
    const lt = new LanguageTool({ prepare: launchFake, idleMs: 500 });
    for (let i = 0; i < 4; i++) {
      await lt.post('/v2/check', new URLSearchParams({ text: 'x', language: 'en-US' }));
      await sleep(250);
    }
    expect(lt.status().state).toBe('ready');
    await lt.stop();
  });

  it('shares one start between requests that arrive together', async () => {
    let starts = 0;
    const lt = new LanguageTool({ prepare: async (p) => (starts++, launchFake(p)) });
    const ports = await Promise.all([lt.ensure(), lt.ensure(), lt.ensure()]);
    expect(new Set(ports).size).toBe(1);
    expect(starts).toBe(1);
    await lt.stop();
  });

  it('reports a setup problem and does not retry at once', async () => {
    let tries = 0;
    const lt = new LanguageTool({
      prepare: async () => {
        tries++;
        throw new SetupError('java', 'Java was not found.');
      },
      retryAfterMs: 60_000,
    });
    await expect(lt.ensure()).rejects.toThrow('Java was not found.');
    expect(lt.status()).toEqual({ state: 'error', problem: 'java', message: 'Java was not found.' });
    await expect(lt.ensure()).rejects.toThrow('Java was not found.');
    expect(tries).toBe(1);
  });

  it('reports a server that dies while starting', async () => {
    const lt = new LanguageTool({
      prepare: async () => ({ command: process.execPath, args: ['-e', 'console.error("boom"); process.exit(3)'] }),
    });
    await expect(lt.ensure()).rejects.toThrow(/stopped while starting.*boom/);
    expect(lt.status()).toMatchObject({ state: 'error', problem: 'failed' });
  });

  it('reports a program that cannot be started', async () => {
    const lt = new LanguageTool({ prepare: async () => ({ command: path.join(base, 'no-such-java'), args: [] }) });
    await expect(lt.ensure()).rejects.toThrow(/could not be started/);
    expect(lt.status().problem).toBe('java');
  });

  it('can be stopped while it is starting', async () => {
    const lt = new LanguageTool({
      prepare: async () => ({ command: process.execPath, args: ['-e', 'setTimeout(() => {}, 60000)'] }),
      startTimeoutMs: 30_000,
    });
    const pending = lt.ensure().then(() => new Error('started'), (error: Error) => error);
    await sleep(300);
    expect(lt.status().state).toBe('starting');
    await lt.stop();
    expect((await pending).message).toBe('Stopped');
    expect(lt.status().state).toBe('off');
  });
});

describe('locateLanguageTool', () => {
  it('finds the jar in a folder, one folder down, or by its own path', async () => {
    const root = path.join(base, 'tools');
    await fs.mkdir(path.join(root, 'LanguageTool-6.5'), { recursive: true });
    await fs.mkdir(path.join(root, 'LanguageTool-6.6'), { recursive: true });
    await fs.writeFile(path.join(root, 'LanguageTool-6.5', 'languagetool-server.jar'), '');
    await fs.writeFile(path.join(root, 'LanguageTool-6.6', 'languagetool-server.jar'), '');
    const newest = path.join(root, 'LanguageTool-6.6');
    expect((await locateLanguageTool(root))?.dir).toBe(newest);
    expect((await locateLanguageTool(newest))?.dir).toBe(newest);
    expect((await locateLanguageTool(path.join(newest, 'languagetool-server.jar')))?.dir).toBe(newest);
  });

  it('prefers the folder from Settings and skips empty or missing ones', async () => {
    const root = path.join(base, 'tools');
    expect(await locateLanguageTool('', undefined, path.join(base, 'missing'))).toBeNull();
    const own = path.join(base, 'own-install');
    await fs.mkdir(own);
    await fs.writeFile(path.join(own, 'languagetool-server.jar'), '');
    expect((await locateLanguageTool(own, root))?.dir).toBe(own);
  });
});

describe('settings and dictionaries', () => {
  it('normalises word lists', () => {
    expect(normalizeWords([' tets ', 'Tets', '', 'abc', 'Abc'])).toEqual(['abc', 'tets']);
    expect(() => normalizeWords('x')).toThrow();
    expect(() => normalizeWords(['two\nlines'])).toThrow();
  });

  it('saves settings, with the global dictionary, and reads them back', async () => {
    const file = path.join(base, 'settings.json');
    const store = new SpellSettingsStore(file);
    expect(await store.get()).toMatchObject({ picky: false, style: false, dictionary: [], languagetoolPath: '' });
    await store.update({ style: true, dictionary: ['Papiro', 'papiro', 'Zed'] });
    const reread = await new SpellSettingsStore(file).get();
    expect(reread).toMatchObject({ style: true, picky: false, dictionary: ['Papiro', 'Zed'] });
  });

  it('only accepts a Java program for the Java path', async () => {
    const store = new SpellSettingsStore(path.join(base, 'settings2.json'));
    await expect(store.update({ javaPath: 'C:/Windows/System32/cmd.exe' })).rejects.toThrow(/java program/);
    expect((await store.update({ javaPath: 'C:/Java/bin/java.exe' })).javaPath).toBe('C:/Java/bin/java.exe');
  });

  it('keeps a dictionary inside the project', async () => {
    const dir = path.join(base, 'project');
    await fs.mkdir(dir);
    expect(await readProjectDictionary(dir)).toEqual([]);
    await writeProjectDictionary(dir, ['beta', 'Alpha']);
    expect(await fs.readFile(path.join(dir, '.latexapp', 'dictionary.txt'), 'utf8')).toBe('Alpha\nbeta\n');
    expect(await readProjectDictionary(dir)).toEqual(['Alpha', 'beta']);
  });
});

describe('spelling API', () => {
  let app: Awaited<ReturnType<typeof buildApp>>;
  let workspace: string;
  let port = 0;
  const call = (method: 'GET' | 'POST' | 'PUT' | 'PATCH', url: string, payload?: unknown) =>
    app.inject({ method, url, headers, payload: payload as object | undefined });
  const check = async (id: string, file: string, text: string) => (await call('POST', `/api/projects/${id}/spell`, { file, text })).json();

  beforeAll(async () => {
    workspace = path.join(base, 'api-projects');
    await fs.mkdir(workspace);
    app = await buildApp({
      workspace,
      template: path.resolve(import.meta.dirname, '../../templates/article'),
      tex: { binDir: null, latexmk: null, year: '2026' },
      origins: ['http://localhost:5173'],
      languagetool: { prepare: async (p) => ((port = p), launchFake(p)) },
    });
    for (const name of ['one', 'two']) await call('POST', '/api/projects', { name });
  });

  afterAll(async () => {
    await app.close();
  });

  it('starts nothing until a check is asked for', async () => {
    expect(port).toBe(0);
    expect((await call('GET', '/api/spell/status')).json()).toMatchObject({ state: 'off', installed: true });
  });

  it('checks a file and reports the findings in source offsets', async () => {
    const text = '\\section{Intro}\nThis is \\emph{a tets} with $tets$ math and a cite~\\cite{tets}.';
    const result = await check('one', 'main.tex', text);
    expect(result.matches.map((m: { from: number; to: number }) => text.slice(m.from, m.to))).toEqual(['tets']);
    expect(result.matches[0]).toMatchObject({ kind: 'spelling', ruleId: 'MORFOLOGIK_RULE_EN_US', replacements: ['test'] });
    expect(result.status.state).toBe('ready');
    expect(await alive(port)).toBe(true);
  });

  it.each(['refs.bib', 'style.sty', 'class.cls', 'notes.txt'])('never checks %s', async (file) => {
    const result = await check('one', file, 'A tets here.');
    expect(result).toMatchObject({ skipped: true, matches: [] });
  });

  it('takes the language from babel in the file, or from the main document for a chapter', async () => {
    await call('PUT', '/api/projects/one/file', { path: 'main.tex', content: '\\usepackage[brazilian]{babel}\n' });
    expect((await check('one', 'main.tex', '\\usepackage[ngerman]{babel}\nText.')).language).toBe('de-DE');
    expect((await check('one', 'chapter.tex', 'Text tets.')).language).toBe('pt-BR');
    expect((await check('one', 'chapter.tex', '% !lang=fr\nText.')).language).toBe('pt-BR');
    await call('PATCH', '/api/projects/one', { language: 'en-GB' });
    expect((await check('one', 'chapter.tex', 'Text.')).language).toBe('en-GB');
    await call('PATCH', '/api/projects/one', { language: 'auto' });
  });

  it('stops flagging a word added to the project dictionary, and only in that project', async () => {
    const text = 'A tets here.';
    expect((await check('one', 'main.tex', text)).matches).toHaveLength(1);
    expect((await call('POST', '/api/projects/one/spell/dictionary/add', { word: 'Tets', scope: 'project' })).statusCode).toBe(200);
    expect((await check('one', 'main.tex', text)).matches).toEqual([]);
    expect((await check('two', 'main.tex', text)).matches).toHaveLength(1);
    expect(existsSync(path.join(workspace, 'one', '.latexapp', 'dictionary.txt'))).toBe(true);
    expect((await call('GET', '/api/projects/one/spell/dictionary')).json()).toEqual({ project: ['Tets'], global: [] });
  });

  it('stops flagging a word added to the global dictionary in every project', async () => {
    await call('POST', '/api/projects/two/spell/dictionary/add', { word: 'teh', scope: 'global' });
    expect((await check('one', 'main.tex', 'Teh cat.')).matches).toEqual([]);
    expect((await check('two', 'main.tex', 'Teh cat.')).matches).toEqual([]);
    expect((await call('GET', '/api/projects/one/spell/dictionary')).json().global).toEqual(['teh']);
    // Removing it brings the findings back.
    await call('PUT', '/api/projects/one/spell/dictionary', { project: [], global: [] });
    expect((await check('two', 'main.tex', 'Teh cat.')).matches).toHaveLength(1);
  });

  it('leaves out a rule the project ignores', async () => {
    const text = 'They are tets.';
    expect((await check('two', 'main.tex', text)).matches.map((m: { ruleId: string }) => m.ruleId).sort()).toEqual(['AGREEMENT', 'MORFOLOGIK_RULE_EN_US']);
    const config = (await call('PATCH', '/api/projects/two', { ignoredRules: ['MORFOLOGIK_RULE_EN_US', 'MORFOLOGIK_RULE_EN_US'] })).json();
    expect(config.ignoredRules).toEqual(['MORFOLOGIK_RULE_EN_US']);
    expect((await check('two', 'main.tex', text)).matches.map((m: { ruleId: string }) => m.ruleId)).toEqual(['AGREEMENT']);
  });

  it('shows style findings only when the setting is on', async () => {
    const text = 'A very odd thing.';
    expect((await check('two', 'main.tex', text)).matches).toEqual([]);
    await call('PUT', '/api/spell/settings', { style: true });
    expect((await check('two', 'main.tex', text)).matches.map((m: { kind: string }) => m.kind)).toEqual(['style']);
    await call('PUT', '/api/spell/settings', { style: false });
  });

  it('turns the check on and off per project, with the default off', async () => {
    expect((await call('GET', '/api/projects/two')).json().config).toMatchObject({ spellcheck: false, language: 'auto', ignoredRules: expect.any(Array) });
    expect((await call('PATCH', '/api/projects/two', { spellcheck: true })).json().spellcheck).toBe(true);
    expect((await call('PATCH', '/api/projects/two', { language: 'not a code!' })).statusCode).toBe(400);
    expect((await call('PATCH', '/api/projects/two', { ignoredRules: ['bad rule'] })).statusCode).toBe(400);
    await call('PATCH', '/api/projects/two', { spellcheck: false });
  });

  it('stops the server on request, and starts it again with the next check', async () => {
    const before = port;
    expect((await call('POST', '/api/spell/stop')).json().state).toBe('off');
    expect(await alive(before)).toBe(false);
    expect((await check('one', 'main.tex', 'A tets.')).matches).toHaveLength(1);
    expect(await alive(port)).toBe(true);
    expect(port).not.toBe(before);
  });

  it('refuses foreign origins and reserved paths', async () => {
    const response = await app.inject({ method: 'POST', url: '/api/spell/stop', headers: { host: 'evil.example' } });
    expect(response.statusCode).toBe(403);
    const reserved = await call('PUT', '/api/projects/one/file', { path: '.latexapp/dictionary.txt', content: 'x' });
    expect(reserved.statusCode).toBe(400);
  });

  it('stops the server when the app closes', async () => {
    await fs.mkdir(path.join(base, 'close-projects'));
    const real = await buildApp({
      workspace: path.join(base, 'close-projects'),
      template: path.resolve(import.meta.dirname, '../../templates/article'),
      tex: { binDir: null, latexmk: null, year: '2026' },
      origins: [],
      languagetool: { prepare: async (p) => ((port = p), launchFake(p)) },
    });
    await real.inject({ method: 'POST', url: '/api/spell/start', headers });
    expect(await alive(port)).toBe(true);
    await real.close();
    expect(await alive(port)).toBe(false);
  });

  it('shows a setup hint, and nothing breaks, when LanguageTool is missing', async () => {
    const missing = path.join(base, 'missing-projects');
    await fs.mkdir(missing);
    const bare = await buildApp({
      workspace: missing,
      template: path.resolve(import.meta.dirname, '../../templates/article'),
      tex: { binDir: null, latexmk: null, year: '2026' },
      origins: [],
      languagetool: { defaultDir: path.join(base, 'nothing-here') },
    });
    await bare.inject({ method: 'POST', url: '/api/projects', headers, payload: { name: 'p' } });
    const status = (await bare.inject({ url: '/api/spell/status', headers })).json();
    expect(status).toMatchObject({ state: 'off', installed: false });
    const result = (await bare.inject({ method: 'POST', url: '/api/projects/p/spell', headers, payload: { file: 'main.tex', text: 'A tets.' } })).json();
    expect(result).toMatchObject({ unavailable: true, matches: [] });
    expect(result.status).toMatchObject({ state: 'error', problem: 'languagetool' });
    expect(result.status.message).toContain('npm run setup:languagetool');
    // The rest of the app is untouched.
    expect((await bare.inject({ url: '/api/projects/p/tree', headers })).statusCode).toBe(200);
    await bare.close();
  });
});
