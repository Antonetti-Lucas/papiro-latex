import { useEffect, useRef, useState } from 'react';
import { api, ApiError, type TemplateSummary } from './api';
import { useDialog } from './components/Dialog';
import { useStored } from './useStored';
import { Workspace } from './Workspace';

export interface Theme {
  dark: boolean;
  setDark(dark: boolean): void;
}

const projectFromHash = () => {
  const match = /^#\/p\/(.+)$/.exec(location.hash);
  return match ? decodeURIComponent(match[1]!) : null;
};

const openProject = (id: string) => (location.hash = `/p/${encodeURIComponent(id)}`);

/** "Today, 14:03", "Yesterday, 09:10" or a date: how long ago a project last changed. */
function formatModified(time: number): string {
  const when = new Date(time);
  const day = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const days = Math.round((day(new Date()) - day(when)) / 86_400_000);
  const clock = when.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  if (days === 0) return `Today, ${clock}`;
  if (days === 1) return `Yesterday, ${clock}`;
  return when.toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: when.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

function ProjectList({ theme }: { theme: Theme }) {
  const [projects, setProjects] = useState<{ id: string; modifiedAt: number }[] | null>(null);
  const [name, setName] = useState('');
  const [templates, setTemplates] = useState<TemplateSummary[]>([]);
  const [template, setTemplate] = useState('article');
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const picker = useRef<HTMLInputElement>(null);
  const [ask, dialog] = useDialog();

  const importZip = async (file: File) => {
    setError(null);
    let question = 'Name for the imported project';
    let chosen = file.name.replace(/\.zip$/i, '');
    for (;;) {
      const answer = await ask.prompt(question, chosen);
      if (!answer) return;
      chosen = answer;
      setImporting(true);
      try {
        const { id, skipped } = await api.importZip(chosen, file);
        if (skipped.length) {
          const names = skipped.slice(0, 8).join(', ') + (skipped.length > 8 ? ` and ${skipped.length - 8} more` : '');
          await ask.confirm(`Imported, but Windows cannot store these files: ${names}`, 'Open project', 'Close');
        }
        openProject(id);
        return;
      } catch (failure) {
        // A taken name is the one problem another name solves.
        if (!(failure instanceof ApiError) || failure.status !== 409) return setError((failure as Error).message);
        question = `${failure.message}. Choose another name`;
      } finally {
        setImporting(false);
      }
    }
  };

  const reload = () => api.projects().then(setProjects);

  /** Asks for a name until the server takes one; a name that is already used asks again. */
  const nameProject = async (question: string, initial: string, action: (name: string) => Promise<unknown>) => {
    setError(null);
    let text = question;
    let chosen = initial;
    for (;;) {
      const answer = await ask.prompt(text, chosen);
      if (!answer) return false;
      chosen = answer;
      try {
        await action(chosen);
        await reload();
        return true;
      } catch (failure) {
        if (!(failure instanceof ApiError) || (failure.status !== 409 && failure.status !== 400)) {
          setError((failure as Error).message);
          return false;
        }
        text = `${failure.message}. Choose another name`;
      }
    }
  };

  const renameProject = (id: string) =>
    nameProject(`Rename "${id}" to`, id, async (name) => {
      if (name !== id) await api.renameProject(id, name);
    });

  const copyProject = (id: string) =>
    nameProject(`Name for the copy of "${id}"`, `${id} copy`, (name) => api.copyProject(id, name));

  const deleteProject = async (id: string) => {
    setError(null);
    const sure = await ask.confirm(
      `Move "${id}" and everything in it, including its history, to the Recycle Bin?`,
      'Delete',
      'Cancel',
    );
    if (!sure) return;
    try {
      await api.deleteProject(id);
      setProjects((all) => all?.filter((p) => p.id !== id) ?? null);
    } catch (failure) {
      setError((failure as Error).message);
    }
  };

  useEffect(() => {
    api.projects().then(setProjects).catch((failure) => setError(failure.message));
    api.templates().then(setTemplates).catch(() => {});
  }, []);

  return (
    <div className="project-page">
      <main className="project-list">
        <h1>Papiro LaTeX</h1>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            api.createProject(name, template).then(({ id }) => openProject(id)).catch((failure) => setError(failure.message));
          }}
        >
          <input placeholder="New project name" value={name} onChange={(e) => setName(e.target.value)} />
          {templates.length > 0 && (
            <select aria-label="Template" value={template} onChange={(e) => setTemplate(e.target.value)}>
              {templates.map((t) => <option key={t.id} value={t.id}>{t.title}</option>)}
            </select>
          )}
          <button className="primary" disabled={!name.trim()}>Create</button>
          <button type="button" disabled={importing} onClick={() => picker.current?.click()}>
            {importing ? 'Importing…' : 'Import ZIP'}
          </button>
          <input
            ref={picker}
            type="file"
            accept=".zip"
            hidden
            onChange={(event) => {
              const file = event.target.files?.[0];
              // So picking the same file again still counts.
              event.target.value = '';
              if (file) void importZip(file);
            }}
          />
        </form>
        {templates.find((t) => t.id === template)?.description && (
          <p className="muted template-description">{templates.find((t) => t.id === template)!.description}</p>
        )}
        {error && <p className="banner">{error}</p>}
        <ul>
          {projects?.map(({ id, modifiedAt }) => (
            <li key={id}>
              <button className="project-open" onClick={() => openProject(id)}>
                {id}
                <span className="muted project-date">{formatModified(modifiedAt)}</span>
              </button>
              <button
                aria-label={`Rename ${id}`}
                title="Rename project"
                onClick={() => void renameProject(id)}
              >
                Rename
              </button>
              <button
                aria-label={`Copy ${id}`}
                title="Copy project, with a fresh history"
                onClick={() => void copyProject(id)}
              >
                Copy
              </button>
              <button
                className="project-delete"
                aria-label={`Delete ${id}`}
                title="Delete project"
                onClick={() => void deleteProject(id)}
              >
                Delete
              </button>
            </li>
          ))}
        </ul>
        {projects?.length === 0 && <p className="muted">No projects yet.</p>}
        <label>
          <input type="checkbox" checked={theme.dark} onChange={(e) => theme.setDark(e.target.checked)} />
          Dark mode
        </label>
        {dialog}
      </main>
    </div>
  );
}

export function App() {
  const [projectId, setProjectId] = useState(projectFromHash);
  const [dark, setDark] = useStored('dark', true);
  const theme = { dark, setDark };

  useEffect(() => {
    document.documentElement.dataset.theme = dark ? 'dark' : 'light';
  }, [dark]);

  useEffect(() => {
    const onHash = () => setProjectId(projectFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.title = projectId ? `${projectId} · Papiro LaTeX` : 'Papiro LaTeX';
  }, [projectId]);

  return projectId
    ? <Workspace key={projectId} projectId={projectId} theme={theme} />
    : <ProjectList theme={theme} />;
}
