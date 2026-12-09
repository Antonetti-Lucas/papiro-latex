import { useCallback, useEffect, useRef } from 'react';
import { api, type ProjectIndex } from './api';

const EMPTY: ProjectIndex = { labels: [], citations: [] };
const DELAY_MS = 300;

/**
 * Labels and citation keys of the project, for autocomplete. The server reads
 * them from the saved files, so call `refresh` after anything that changes
 * files; a burst of calls becomes one request.
 */
export function useProjectIndex(projectId: string) {
  const current = useRef<ProjectIndex>(EMPTY);
  const timer = useRef<number | undefined>(undefined);
  const generation = useRef(0);

  const load = useCallback(async () => {
    const mine = ++generation.current;
    try {
      const next = await api.index(projectId);
      // A newer request may already have answered.
      if (mine === generation.current) current.current = next;
    } catch {
      // Autocomplete just keeps the last list.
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

  /** Always the latest list, so completion never holds an old copy. */
  const get = useCallback(() => current.current, []);
  return { get, refresh };
}
