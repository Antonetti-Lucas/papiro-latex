import { useEffect, useState } from 'react';
import { api } from './api';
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

function ProjectList({ theme }: { theme: Theme }) {
  const [projects, setProjects] = useState<{ id: string }[] | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.projects().then(setProjects).catch((failure) => setError(failure.message));
  }, []);

  return (
    <div className="project-page">
      <main className="project-list">
        <h1>Papiro LaTeX</h1>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            api.createProject(name).then(({ id }) => openProject(id)).catch((failure) => setError(failure.message));
          }}
        >
          <input placeholder="New project name" value={name} onChange={(e) => setName(e.target.value)} />
          <button className="primary" disabled={!name.trim()}>Create</button>
        </form>
        {error && <p className="banner">{error}</p>}
        <ul>
          {projects?.map(({ id }) => (
            <li key={id}>
              <button onClick={() => openProject(id)}>{id}</button>
            </li>
          ))}
        </ul>
        {projects?.length === 0 && <p className="muted">No projects yet.</p>}
        <label>
          <input type="checkbox" checked={theme.dark} onChange={(e) => theme.setDark(e.target.checked)} />
          Dark mode
        </label>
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
