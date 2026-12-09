import { useCallback, useEffect, useRef, useState } from 'react';
import { api, type SpellStatus } from './api';

/** One line about the checker for tooltips and Settings. */
export function describeSpell(status: SpellStatus | null): string {
  if (!status) return 'Checking…';
  if (status.state === 'ready') return 'LanguageTool is ready';
  if (status.state === 'starting') return 'LanguageTool is starting…';
  if (status.state === 'error') return status.message ?? 'LanguageTool is not available';
  if (!status.installed) return 'LanguageTool is not installed';
  return status.message ?? 'LanguageTool is off; it starts with the first check';
}

/** Follows the LanguageTool server's state while the check is on: often while it starts, rarely afterwards. */
export function useSpellStatus(enabled: boolean) {
  const [status, setStatus] = useState<SpellStatus | null>(null);
  const timer = useRef<number | undefined>(undefined);
  const live = useRef(true);
  const active = useRef(enabled);
  active.current = enabled;

  const poll = useCallback(async () => {
    clearTimeout(timer.current);
    let next: SpellStatus | null = null;
    try {
      next = await api.spellStatus();
      if (live.current) setStatus(next);
    } catch {
      // The server is not answering; try again later.
    }
    if (live.current && active.current) {
      timer.current = window.setTimeout(() => void poll(), next?.state === 'starting' ? 1200 : 8000);
    }
  }, []);

  useEffect(() => {
    live.current = true;
    // Once even when the check is off, so Settings can say whether LanguageTool is installed.
    void poll();
    return () => {
      live.current = false;
      clearTimeout(timer.current);
    };
  }, [enabled, poll]);

  return { status, refresh: poll };
}
