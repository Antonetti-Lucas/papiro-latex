import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';

interface Request {
  message: string;
  input?: string;
  yes: string;
  no: string;
  resolve(value: string | null): void;
}

export interface Ask {
  prompt(message: string, initial?: string): Promise<string | null>;
  confirm(message: string, yes?: string, no?: string): Promise<boolean>;
}

/** In-page replacement for window.prompt and window.confirm. */
export function useDialog(): [Ask, ReactNode] {
  const [request, setRequest] = useState<Request | null>(null);
  const ref = useRef<HTMLDialogElement>(null);
  const [value, setValue] = useState('');

  useEffect(() => {
    if (request) ref.current?.showModal();
  }, [request]);

  const open = useCallback(
    (options: Omit<Request, 'resolve'>) =>
      new Promise<string | null>((resolve) => {
        setValue(options.input ?? '');
        setRequest({ ...options, resolve });
      }),
    [],
  );

  const [ask] = useState<Ask>(() => ({
    prompt: (message, initial = '') => open({ message, input: initial, yes: 'OK', no: 'Cancel' }),
    confirm: async (message, yes = 'OK', no = 'Cancel') => (await open({ message, yes, no })) !== null,
  }));

  const close = (result: string | null) => {
    request?.resolve(result);
    setRequest(null);
  };

  const element = request && (
    <dialog ref={ref} onCancel={() => close(null)}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          close(request.input === undefined ? '' : value.trim() || null);
        }}
      >
        <p>{request.message}</p>
        {request.input !== undefined && <input autoFocus value={value} onChange={(e) => setValue(e.target.value)} />}
        <div className="dialog-actions">
          <button type="button" onClick={() => close(null)}>{request.no}</button>
          <button type="submit" className="primary">{request.yes}</button>
        </div>
      </form>
    </dialog>
  );

  return [ask, element];
}
