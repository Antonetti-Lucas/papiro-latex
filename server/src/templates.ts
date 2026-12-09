import { promises as fs } from 'node:fs';
import path from 'node:path';
import { HttpError, validateName } from './paths';
import { COMPILERS, TEMPLATE_INFO, type Compiler } from './projects';

export interface TemplateInfo {
  /** The folder name. */
  id: string;
  title: string;
  description: string;
  compiler: Compiler;
  mainDocument: string;
}

export async function listTemplates(dir: string): Promise<TemplateInfo[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  const templates: TemplateInfo[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.')) continue;
    let info: Partial<TemplateInfo> = {};
    try {
      info = JSON.parse(await fs.readFile(path.join(dir, entry.name, TEMPLATE_INFO), 'utf8'));
    } catch {
      // A folder without a description is still a template.
    }
    const mainDocument = typeof info.mainDocument === 'string' ? info.mainDocument : 'main.tex';
    templates.push({
      id: entry.name,
      title: typeof info.title === 'string' ? info.title : entry.name,
      description: typeof info.description === 'string' ? info.description : '',
      compiler: COMPILERS.includes(info.compiler as Compiler) ? info.compiler! : 'pdflatex',
      mainDocument,
    });
  }
  return templates.sort((a, b) => a.title.localeCompare(b.title));
}

/** Looks a template up by folder name; the name never reaches the file system unchecked. */
export async function findTemplate(dir: string, id: unknown): Promise<{ info: TemplateInfo; path: string }> {
  if (typeof id !== 'string') throw new HttpError(400, 'Unknown template');
  validateName(id);
  const info = (await listTemplates(dir)).find((t) => t.id === id);
  if (!info) throw new HttpError(404, 'Unknown template');
  return { info, path: path.join(dir, info.id) };
}
