import { useEffect, useState } from 'react';
import { api } from './api';
import { Workspace } from './Workspace';

const projectFromHash = () => {
  const match = /^#\/p\/(.+)$/.exec(location.hash);
  return match ? decodeURIComponent(match[1]!) : null;
};

const openProject = (id: string) => (location.hash = `/p/${encodeURIComponent(id)}`);

function ProjectList() {
  const [projects, setProjects] = useState<{ id: string }[] | null>(null);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.projects().then(setProjects).catch((failure) => setError(failure.message));
  }, []);

  return (
    <main className="project-list">
      <h1>Projects</h1>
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
    </main>
  );
}

export function App() {
  const [projectId, setProjectId] = useState(projectFromHash);

  useEffect(() => {
    const onHash = () => setProjectId(projectFromHash());
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  useEffect(() => {
    document.title = projectId ? `${projectId} · latexApp` : 'latexApp';
  }, [projectId]);

  return projectId ? <Workspace key={projectId} projectId={projectId} /> : <ProjectList />;
}
