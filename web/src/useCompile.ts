import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type CompileResult } from './api';

export interface CompileState extends CompileResult {
  /** Bumped whenever the preview PDF should be reloaded. */
  pdfVersion: number;
  startedAt?: number;
}

const IDLE: CompileState = { status: 'idle', hasPdf: false, errors: [], warnings: [], entries: [], pdfVersion: 0 };

/**
 * The project's live connection. Keeping it open is also what tells the server
 * the project is open; closing it ends the editing session.
 */
export function useProjectEvents(projectId: string, idleMinutes: number) {
  const [state, setState] = useState<CompileState>(IDLE);
  const [historyVersion, setHistoryVersion] = useState(0);
  const current = useRef(0);
  const live = useRef<WebSocket | null>(null);
  const idle = useRef(idleMinutes);
  idle.current = idleMinutes;

  useEffect(() => {
    if (live.current?.readyState === WebSocket.OPEN) live.current.send(JSON.stringify({ idleMinutes }));
  }, [idleMinutes]);

  const apply = useCallback((result: CompileResult) => {
    if ((result.compileId ?? 0) < current.current) return;
    current.current = result.compileId ?? current.current;
    setState((previous) => {
      if (result.status === 'running') {
        return { ...previous, status: 'running', compileId: result.compileId, startedAt: Date.now() };
      }
      // A cancelled run has nothing new to say about the document.
      const kept =
        result.status === 'cancelled'
          ? { errors: previous.errors, warnings: previous.warnings, entries: previous.entries }
          : {};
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
      socket = new WebSocket(`${protocol}://${location.host}/ws?project=${encodeURIComponent(projectId)}`);
      live.current = socket;
      socket.onopen = () => {
        socket.send(JSON.stringify({ idleMinutes: idle.current }));
        // Catches up on anything that happened while disconnected.
        void sync();
        setHistoryVersion((v) => v + 1);
      };
      socket.onmessage = (message) => {
        const event = JSON.parse(message.data);
        if (event.projectId !== projectId) return;
        if (event.type === 'compile:start') apply({ ...event, status: 'running', hasPdf: false, errors: [], warnings: [], entries: [] });
        if (event.type === 'compile:done') apply(event);
        if (event.type === 'history:changed') setHistoryVersion((v) => v + 1);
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
    setState((previous) => ({
      ...previous,
      status: 'failed',
      errors: [{ file: null, line: null, message }],
      entries: [],
    }));
  }, []);

  return { state, fail, historyVersion };
}
