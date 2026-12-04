import { useCallback, useEffect, useState } from 'react';
import type { EmblemStage, HauntingOverview } from '@nocturne/domain';
import { call } from '../app/api';

/** Emblem stage and project decay, computed when the app opens and when it regains focus (never on a timer). `touch` records real use. */
export function useHaunting(ready: boolean, emblemEnabled: boolean) {
  const [overview, setOverview] = useState<HauntingOverview | null>(null);
  const refresh = useCallback(async () => {
    try { setOverview(await call('haunting:overview')); } catch { /* the emblem is decoration: stay bright */ }
  }, []);
  useEffect(() => {
    if (!ready) return;
    void refresh();
    const onVisible = () => { if (document.visibilityState === 'visible') void refresh(); };
    window.addEventListener('focus', onVisible);
    document.addEventListener('visibilitychange', onVisible);
    return () => { window.removeEventListener('focus', onVisible); document.removeEventListener('visibilitychange', onVisible); };
  }, [ready, emblemEnabled, refresh]);
  const touch = useCallback(async () => {
    try {
      await call('haunting:touch');
      setOverview((o) => (o ? { ...o, emblem: 'bright' } : o));
    } catch { /* not recording use is harmless */ }
  }, []);
  const emblem: EmblemStage = overview?.emblem ?? 'bright';
  return { overview, emblem, touch, refresh };
}
