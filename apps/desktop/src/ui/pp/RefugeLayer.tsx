import { useEffect, useState } from 'react';
import { MeditationPicker } from '../hub/MeditationPicker';
import { MeditationSession } from '../hub/MeditationSession';
import type { MeditationDuration } from '../hub/meditationPlan';
import { WhaleSwim } from '../hub/WhaleSwim';
import '../hub/hub.css';
import '../hub/pp-theme.css';
import { setRefuge } from './refuge';
export type RefugeMode = 'meditation' | 'reflection';
/**
 * The refuge shown over any workspace. It reuses meditation sessions and the whale reflection game. The workspace underneath stays mounted but inert, so nothing
 * is lost. Closing returns through `onClose`, which restores route, scroll and selection.
 */
export function RefugeLayer({ mode, reduced, onClose }: { mode: RefugeMode; reduced: boolean; onClose(): void }) {
  const [duration, setDuration] = useState<MeditationDuration | undefined>(undefined);
  // The workspace behind the layer cannot be reached by keyboard or screen reader while the refuge is open.
  useEffect(() => {
    const parts = [...document.querySelectorAll<HTMLElement>('.shell > .topbar, .shell > .content, .shell > .return-bar')];
    for (const el of parts) el.inert = true;
    return () => { for (const el of parts) el.inert = false; };
  }, []);
  useEffect(() => {
    setRefuge({ whale: mode === 'reflection' });
    return () => setRefuge({ whale: false });
  }, [mode]);
  const body = mode === 'reflection' ? <WhaleSwim reduced={reduced} title="Reflect" backLabel="Return to work" onClose={onClose} />
    : duration !== undefined ? <MeditationSession duration={duration} reduced={reduced} onClose={() => setDuration(undefined)} />
    : <section className="hub-world pp-refuge-world" aria-label="Meditation duration menu"><MeditationPicker reduced={reduced} onClose={onClose} onChoose={setDuration} /></section>;
  return <div className="story-hub pp-refuge-layer" data-theme="plunder-prose" data-refuge-mode={mode} data-testid="refuge-layer">{body}</div>;
}
