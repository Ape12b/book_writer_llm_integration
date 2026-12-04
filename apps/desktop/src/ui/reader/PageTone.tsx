import { useCallback, useRef, useState } from 'react';
import type { ReaderPrefs } from '@nocturne/domain';
import { useApp } from '../app/AppState';
import './page-tone.css';

export type PageTone = ReaderPrefs['theme'];

/** One existing preference supplies the document tone across reading and writing. */
export function usePageTone(): { theme: PageTone; setTheme(theme: PageTone): Promise<void>; error: string | null } {
  const app = useApp();
  const prefs = useRef(app.settings['reader.prefs']);
  prefs.current = app.settings['reader.prefs'];
  const save = useRef<Promise<void>>(Promise.resolve());
  const [error, setError] = useState<string | null>(null);
  const { setSetting } = app;
  const setTheme = useCallback((theme: PageTone): Promise<void> => {
    setError(null);
    // Serialize rapid choices and read the current other preferences when saving.
    const next = save.current.catch(() => undefined).then(async () => {
      await setSetting('reader.prefs', { ...prefs.current, theme });
    });
    save.current = next;
    return next.catch((reason: unknown) => setError(reason instanceof Error ? reason.message : 'The page tone could not be saved.'));
  }, [setSetting]);
  return { theme: app.settings['reader.prefs'].theme, setTheme, error };
}

export function PageToneField({ theme, onChange, id = 'page-tone' }: {
  theme: PageTone;
  onChange(theme: PageTone): void;
  id?: string;
}) {
  return <div className="pp-page-tone-field">
    <label htmlFor={id}>Page tone</label>
    <select id={id} value={theme} onChange={event => onChange(event.target.value as PageTone)}>
      <option value="dark">Dark</option><option value="light">Light</option><option value="sepia">Sepia</option>
    </select>
  </div>;
}
