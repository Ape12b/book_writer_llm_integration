import { useEffect, useRef } from 'react';
import { clearJump, useJump } from './jump';

/**
 * Shown while a cited passage is open (in the reader or the Writing Hall): the way back to the results that led here.
 * It disappears when the user returns to those results (after having left them) or dismisses it.
 */
export function ReturnBar({ path, go }: { path: string; go(path: string): void }) {
  const jump = useJump();
  const left = useRef<number | null>(null); // the jump (by time) for which the user has already left the results page
  useEffect(() => {
    if (!jump) { left.current = null; return; }
    if (path !== jump.returnTo) left.current = jump.at;
    else if (left.current === jump.at) clearJump();
  }, [jump, path]);
  if (!jump || path === jump.returnTo) return null;
  return (
    <div className="return-bar" role="region" aria-label={`Opened from ${jump.origin ?? 'a citation'}`} data-testid="return-bar">
      <span>Opened from {jump.origin ?? 'a citation'}.</span>
      <button type="button" data-action="return-to-citations" onClick={() => { const to = jump.returnTo; clearJump(); go(to); }}>Back to {jump.label}</button>
      <button type="button" className="secondary" data-action="dismiss-return" onClick={() => clearJump()}>Dismiss</button>
    </div>
  );
}
