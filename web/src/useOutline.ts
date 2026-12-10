import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type OutlineEntry } from './api';

const DELAY_MS = 300;

/**
 * Headings of the whole project. The server reads the saved files, so call `refresh`
 * after a save or anything else that changes files; a burst of calls becomes one request.
 */
export function useOutline(projectId: string) {
  const [entries, setEntries] = useState<OutlineEntry[]>([]);
  const timer = useRef<number | undefined>(undefined);
  const generation = useRef(0);

  const load = useCallback(async () => {
    const mine = ++generation.current;
    try {
      const next = await api.outline(projectId);
      // A newer request may already have answered.
      if (mine === generation.current) setEntries(next);
    } catch {
      // The outline just keeps the last list.
    }
  }, [projectId]);

  const refresh = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => void load(), DELAY_MS);
  }, [load]);

  useEffect(() => {
    void load();
    return () => clearTimeout(timer.current);
  }, [load]);

  return { entries, refresh };
}
