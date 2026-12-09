import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type CompileResult } from './api';

export interface CompileState extends CompileResult {
  /** Bumped whenever the preview PDF should be reloaded. */
  pdfVersion: number;
  startedAt?: number;
}

const IDLE: CompileState = { status: 'idle', hasPdf: false, errors: [], warnings: [], pdfVersion: 0 };

export function useCompileEvents(projectId: string) {
  const [state, setState] = useState<CompileState>(IDLE);
  const current = useRef(0);

  const apply = useCallback((result: CompileResult) => {
    if ((result.compileId ?? 0) < current.current) return;
    current.current = result.compileId ?? current.current;
    setState((previous) => {
      if (result.status === 'running') {
        return { ...previous, status: 'running', compileId: result.compileId, startedAt: Date.now() };
      }
      // A cancelled run has nothing new to say about the document.
      const kept = result.status === 'cancelled' ? { errors: previous.errors, warnings: previous.warnings } : {};
      const reload = result.hasPdf && result.status !== 'cancelled';
      const pdfVersion = reload || (result.hasPdf && !previous.hasPdf) ? Date.now() : previous.pdfVersion;
      return { ...previous, ...result, ...kept, pdfVersion };
    });
  }, []);

  useEffect(() => {
    let socket: WebSocket;
    let retry: number;
    let closed = false;
    const sync = () => api.compileStatus(projectId).then((r) => !closed && apply(r)).catch(() => {});

    const connect = () => {
      const protocol = location.protocol === 'https:' ? 'wss' : 'ws';
      socket = new WebSocket(`${protocol}://${location.host}/ws`);
      // Catches up on anything that happened while disconnected.
      socket.onopen = sync;
      socket.onmessage = (message) => {
        const event = JSON.parse(message.data);
        if (event.projectId !== projectId) return;
        if (event.type === 'compile:start') apply({ ...event, status: 'running', hasPdf: false, errors: [], warnings: [] });
        if (event.type === 'compile:done') apply(event);
      };
      socket.onclose = () => {
        if (!closed) retry = window.setTimeout(connect, 1000);
      };
    };
    connect();

    return () => {
      closed = true;
      clearTimeout(retry);
      socket.close();
    };
  }, [projectId, apply]);

  const fail = useCallback((message: string) => {
    setState((previous) => ({ ...previous, status: 'failed', errors: [{ file: null, line: null, message }] }));
  }, []);

  return { state, fail };
}
