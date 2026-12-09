import { useEffect, useRef, useState } from 'react';
import { api, type ExportReport, type ProjectConfig } from '../api';
import { ENGINES } from './TopBar';

interface Props {
  projectId: string;
  config: ProjectConfig;
  /** Exports a version from history instead of the current files. */
  snapshot?: { commit: string; when: string };
  /** Saves everything still only in the editor. */
  flush(): Promise<void>;
  onClose(): void;
}

/** Shows what could go wrong on Overleaf before the ZIP is downloaded. */
export function ExportDialog({ projectId, config, snapshot, flush, onClose }: Props) {
  const [report, setReport] = useState<ExportReport | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloaded, setDownloaded] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  const commit = snapshot?.commit;

  useEffect(() => {
    if (!ref.current?.open) ref.current?.showModal();
    let stale = false;
    setReport(null);
    setError(null);
    setDownloaded(false);
    flush()
      .then(() => api.exportReport(projectId, commit))
      .then((result) => !stale && setReport(result))
      .catch((failure) => !stale && setError((failure as Error).message));
    return () => {
      stale = true;
    };
  }, [projectId, commit]);

  return (
    <dialog ref={ref} className="export-dialog" onCancel={onClose}>
      <h2>{snapshot ? `Overleaf ZIP of ${snapshot.when}` : 'Export for Overleaf'}</h2>
      {error && <p className="banner">{error}</p>}
      {!report && !error && <p className="muted">Checking…</p>}
      {report && (
        <>
          {report.warnings.length === 0 ? (
            <p>No problems found for Overleaf.</p>
          ) : (
            <>
              <p className="warning-count">These may not work on Overleaf:</p>
              <ul className="export-warnings">
                {report.warnings.map((warning, index) => (
                  <li key={index}>
                    {warning.file && <strong>{warning.file}{warning.line ? `:${warning.line}` : ''} </strong>}
                    {warning.message}
                  </li>
                ))}
              </ul>
            </>
          )}
          {downloaded && (
            <p className="banner">
              ZIP downloaded. After uploading it, set these three in Overleaf’s Menu so it compiles the same way.
            </p>
          )}
          <p>
            In Overleaf, choose <em>New Project → Upload Project</em>, then set these in its Menu. The ZIP cannot carry
            them{snapshot ? ' (these are the current settings)' : ''}:
          </p>
          <dl>
            <dt>Compiler</dt>
            <dd>{ENGINES[config.compiler]}</dd>
            <dt>Main document</dt>
            <dd>{report.mainDocument}</dd>
            <dt>TeX Live version</dt>
            <dd>{config.texliveVersion}</dd>
          </dl>
        </>
      )}
      <div className="dialog-actions">
        <button onClick={onClose}>Close</button>
        {report?.hasPdf && !snapshot && <a className="button" href={api.downloadUrl(projectId)} download>Download PDF</a>}
        {report && (
          <a className="button primary" href={api.exportUrl(projectId, commit)} download onClick={() => setDownloaded(true)}>
            Download ZIP
          </a>
        )}
      </div>
    </dialog>
  );
}
