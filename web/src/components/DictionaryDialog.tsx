import { useEffect, useRef, useState } from 'react';
import { api } from '../api';

interface Props {
  projectId: string;
  onClose(changed: boolean): void;
}

const toList = (text: string) => text.split(/\r?\n/).map((w) => w.trim()).filter(Boolean);

/** The words the spelling check leaves alone: one list for this project, one for every project. */
export function DictionaryDialog({ projectId, onClose }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const [project, setProject] = useState<string | null>(null);
  const [global, setGlobal] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
    api
      .spellDictionary(projectId)
      .then((lists) => {
        setProject(lists.project.join('\n'));
        setGlobal(lists.global.join('\n'));
      })
      .catch((failure) => setError((failure as Error).message));
  }, [projectId]);

  const save = async () => {
    try {
      await api.saveSpellDictionary(projectId, { project: toList(project ?? ''), global: toList(global) });
      onClose(true);
    } catch (failure) {
      setError((failure as Error).message);
    }
  };

  return (
    <dialog ref={ref} className="dictionary-dialog" onCancel={() => onClose(false)}>
      <h2>Dictionary</h2>
      <p className="muted">One word per line. These words are never flagged as misspelled.</p>
      {error && <p className="banner">{error}</p>}
      {project === null && !error && <p className="muted">Loading…</p>}
      {project !== null && (
        <>
          <label>
            This project
            <textarea rows={7} value={project} onChange={(e) => setProject(e.target.value)} spellCheck={false} />
          </label>
          <label>
            All projects
            <textarea rows={7} value={global} onChange={(e) => setGlobal(e.target.value)} spellCheck={false} />
          </label>
        </>
      )}
      <div className="dialog-actions">
        <button onClick={() => onClose(false)}>Cancel</button>
        <button className="primary" disabled={project === null} onClick={() => void save()}>Save</button>
      </div>
    </dialog>
  );
}
