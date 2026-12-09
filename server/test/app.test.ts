import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { buildApp } from '../src/app';
import { latexmkArgs } from '../src/compile';

let base: string;
let app: Awaited<ReturnType<typeof buildApp>>;
const headers = { host: 'localhost:3210' };

beforeAll(async () => {
  base = await fs.mkdtemp(path.join(os.tmpdir(), 'latexapp-api-'));
  await fs.mkdir(path.join(base, 'projects'));
  app = await buildApp({
    workspace: path.join(base, 'projects'),
    template: path.resolve(import.meta.dirname, '../../templates/article'),
    tex: { binDir: null, latexmk: null, year: '2026' },
    origins: ['http://localhost:5173'],
  });
  await app.inject({ method: 'POST', url: '/api/projects', headers, payload: { name: 'demo' } });
});

afterAll(async () => {
  await app.close();
  await fs.rm(base, { recursive: true, force: true });
});

describe('API', () => {
  it('creates a trusted project with a main file', async () => {
    const response = await app.inject({ url: '/api/projects/demo', headers });
    expect(response.json().config).toMatchObject({ mainDocument: 'main.tex', compiler: 'pdflatex', trusted: true });
  });

  it('refuses to write outside the project', async () => {
    const response = await app.inject({
      method: 'PUT', url: '/api/projects/demo/file', headers, payload: { path: '../escaped.tex', content: 'x' },
    });
    expect(response.statusCode).toBe(400);
    expect(existsSync(path.join(base, 'projects', 'escaped.tex'))).toBe(false);
  });

  it.each(['..', '%2e%2e', '..%5Cdemo'])('refuses the project id %s', async (id) => {
    const response = await app.inject({ url: `/api/projects/${id}/tree`, headers });
    expect(response.statusCode).toBeGreaterThanOrEqual(400);
  });

  it('refuses foreign hosts and origins', async () => {
    const rebinding = await app.inject({ url: '/api/projects', headers: { host: 'evil.example' } });
    const crossSite = await app.inject({
      method: 'POST', url: '/api/projects', headers: { ...headers, origin: 'https://evil.example' }, payload: { name: 'x' },
    });
    expect([rebinding.statusCode, crossSite.statusCode]).toEqual([403, 403]);
  });
});

describe('latexmkArgs', () => {
  const config = { compiler: 'pdflatex', mainDocument: 'main.tex', texliveVersion: '2026' } as const;

  it('keeps going by default and halts on request', () => {
    expect(latexmkArgs('/p', { ...config, trusted: true }, {})).toContain('-f');
    const halting = latexmkArgs('/p', { ...config, trusted: true }, { stopOnFirstError: true });
    expect(halting).toContain('-halt-on-error');
    expect(halting).not.toContain('-f');
  });

  it('allows shell escape and latexmkrc only when trusted', () => {
    expect(latexmkArgs('/p', { ...config, trusted: true }, {})).toContain('-latexoption=-shell-escape');
    for (const trusted of [false, null]) {
      const args = latexmkArgs('/p', { ...config, trusted }, {});
      expect(args).toContain('-norc');
      expect(args).not.toContain('-latexoption=-shell-escape');
    }
  });
});
