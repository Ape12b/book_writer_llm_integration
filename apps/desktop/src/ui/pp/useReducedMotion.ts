import { useEffect, useState } from 'react';

/** Resolves the reduced-motion preference: the explicit setting wins, otherwise the system preference (kept live). */
export function useReducedMotion(setting: 'system' | 'on' | 'off'): boolean {
  const [system, setSystem] = useState(() => window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  useEffect(() => {
    const mq = window.matchMedia('(prefers-reduced-motion: reduce)');
    const on = (e: MediaQueryListEvent) => setSystem(e.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, []);
  return setting === 'on' || (setting === 'system' && system);
}
