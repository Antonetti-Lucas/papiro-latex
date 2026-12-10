import { useEffect, useRef, useState } from 'react';
import { api, type WordCount } from '../api';

interface Props {
  projectId: string;
  mainDocument: string;
  /** Saves everything still only in the editor. */
  flush(): Promise<void>;
  onClose(): void;
}

/** Like Overleaf's Menu → Word count: texcount on the main document and what it includes. */
export function WordCountDialog({ projectId, mainDocument, flush, onClose }: Props) {
  const [count, setCount] = useState<WordCount | null>(null);
  const [error, setError] = useState<string | null>(null);
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
    let stale = false;
    flush()
      .then(() => api.wordCount(projectId))
      .then((result) => !stale && setCount(result))
      .catch((failure) => !stale && setError((failure as Error).message));
    return () => {
      stale = true;
    };
  }, [projectId]);

  const rows: [string, number | undefined][] = count
    ? [
        ['Words in text', count.text],
        ['Words in headers', count.headers],
        ['Words in float captions and other', count.captions],
        ['Number of headers', count.headings],
        ['Number of floats', count.floats],
        ['Math inline', count.mathInline],
        ['Math displayed', count.mathDisplay],
      ]
    : [];

  return (
    <dialog ref={ref} className="wordcount-dialog" onCancel={onClose}>
      <h2>Word count</h2>
      {error && <p className="banner">{error}</p>}
      {!count && !error && <p className="muted">Counting…</p>}
      {count && (
        <>
          <p className="muted">
            {mainDocument}
            {count.files > 1 ? ` and ${count.files - 1} included ${count.files === 2 ? 'file' : 'files'}` : ''}
          </p>
          <dl>
            {rows.map(([label, value]) =>
              value === undefined ? null : (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{value.toLocaleString()}</dd>
                </div>
              ),
            )}
            <div className="wordcount-total">
              <dt>Total words</dt>
              <dd>{count.total.toLocaleString()}</dd>
            </div>
          </dl>
          {count.method === 'builtin' ? (
            <p className="banner">
              texcount was not found, so this counts only the words in running text. It is part of TeX Live.
            </p>
          ) : (
            <p className="muted">From texcount. The total also counts each formula as one word.</p>
          )}
        </>
      )}
      <div className="dialog-actions">
        <button className="primary" onClick={onClose}>Close</button>
      </div>
    </dialog>
  );
}
