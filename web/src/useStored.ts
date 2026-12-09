import { useEffect, useState } from 'react';

/** State remembered in this browser. */
export function useStored<T>(key: string, initial: T) {
  const [value, setValue] = useState<T>(() => {
    try {
      const stored = localStorage.getItem(`latexapp.${key}`);
      return stored === null ? initial : (JSON.parse(stored) as T);
    } catch {
      return initial;
    }
  });
  useEffect(() => localStorage.setItem(`latexapp.${key}`, JSON.stringify(value)), [key, value]);
  return [value, setValue] as const;
}
