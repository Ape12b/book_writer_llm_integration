// "Read before the bell": an optional, explicitly started reading challenge inside the existing reader (EPUB, PDF and DOCX share ReaderShell).
// Rules live in `readChallenge.ts` (pure) and `challengeReducer` (@nocturne/domain). This file only wires them to the window:
// ONE managed one-second tick, window blur / visibility, open dialogs, the refuge store and a keyboard-reachable control strip.
// Nothing here moves the reader: the place the user was reading stays exactly where it is, and the reader keeps saving it as usual.
import { useCallback, useEffect, useRef, useState } from 'react';
import { INITIAL_CHALLENGE, activePauseReasons, challengeElapsed, challengeReducer, isChallengeTicking, type ChallengeEvent, type ChallengeState, type PauseReason } from '@nocturne/domain';
import { useApp } from '../app/AppState';
import { Art } from './Art';
import { gatesFromSettings } from './atmosphere';
import { LIMIT_MINUTES, MEASURE_NOTE, TARGET_STEPS, checkpointSetup, dread, formatClock, gapKind, judge, lanternLight, percent, reactionFor, showsHauntedVisuals, stageOf, timedSetup, type ChallengeSetup, type Reaction } from './readChallenge';
import { useRefuge } from './refuge';
import { playShriek } from './shriek';
import { useReducedMotion } from './useReducedMotion';
const TICK_MS = 1000;
/** A dismissible scare lasts at most this long. */
const SCARE_MS = 4000;
type Phase = 'idle' | 'setup' | 'active' | 'ended';
export interface Outcome { verdict: 'completed' | 'missed' | 'cancelled'; reaction: Reaction | null; furthest: number; setup: ChallengeSetup | null; minutes: number }
const REASON_TEXT: Record<PauseReason, string> = {
  blur: 'the window is not in front', sleep: 'the computer was asleep', dialog: 'a dialog is open', refuge: 'you are taking a breath', whale: 'the whale is swimming', user: 'you paused it'
};
export function useReadChallenge(progress: number, progressText: string) {
  const app = useApp();
  const reducedSetting = useReducedMotion(app.settings['ui.reducedMotion']);
  const reduced = reducedSetting || app.settings['ui.animationPaused'];
  const gates = gatesFromSettings(app.settings, reduced);
  const refuge = useRefuge();
  const [phase, setPhaseState] = useState<Phase>('idle');
  const phaseRef = useRef<Phase>('idle');
  const setPhase = (p: Phase): void => { phaseRef.current = p; setPhaseState(p); };
  const [setup, setSetup] = useState<ChallengeSetup | null>(null);
  const setupRef = useRef<ChallengeSetup | null>(null);
  const [state, setState] = useState<ChallengeState>(INITIAL_CHALLENGE);
  const stateRef = useRef<ChallengeState>(INITIAL_CHALLENGE);
  const [now, setNow] = useState(0);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  const [scareUntil, setScareUntil] = useState<number | null>(null);
  const [startPlace, setStartPlace] = useState('');
  const furthest = useRef(0);
  const lastTick = useRef(0);
  const progressRef = useRef(progress);
  progressRef.current = progress;
  const gatesRef = useRef(gates);
  gatesRef.current = gates;
  /** What is currently pausing us, so each source is paused and resumed exactly once. */
  const held = useRef({ blur: false, refuge: false, whale: false, dialogs: 0 });
  const stopSound = useRef<(() => void) | null>(null);
  const send = useCallback((e: ChallengeEvent): void => {
    stateRef.current = challengeReducer(stateRef.current, e);
    setState(stateRef.current);
  }, []);
  /** Moves the managed clock to `n`: a long gap is sleep (cut out of the count), a clock that went backwards adds nothing. */
  const advance = useCallback((n: number): void => {
    const kind = gapKind(lastTick.current, n);
    if (kind === 'sleep') { send({ type: 'pause', reason: 'sleep', at: lastTick.current }); send({ type: 'resume', reason: 'sleep', at: n }); }
    lastTick.current = n;
    setNow(n);
  }, [send]);
  const finish = useCallback((verdict: 'completed' | 'missed' | 'cancelled', n: number): void => {
    send(verdict === 'cancelled' ? { type: 'cancel', at: n } : { type: 'complete', at: n });
    const reaction = verdict === 'missed' ? reactionFor(gatesRef.current) : null;
    setOutcome({ verdict, reaction, furthest: furthest.current, setup: setupRef.current, minutes: Math.round(challengeElapsed(stateRef.current, n) / 60_000) });
    setPhase('ended');
    if (reaction === 'scare') {
      setScareUntil(n + SCARE_MS); // once per challenge: the challenge is over, so it cannot be raised again
      if (gatesRef.current.characterSounds && !gatesRef.current.staticEffects) stopSound.current = playShriek();
    }
  }, [send]);
  const evaluate = useCallback((n: number): void => {
    const s = setupRef.current;
    if (!s || stateRef.current.status !== 'running') return;
    const v = judge(s, challengeElapsed(stateRef.current, n), furthest.current);
    if (v !== 'running') finish(v, n);
  }, [finish]);
  // Progress reported by the reader: the furthest place reached is what a checkpoint measures.
  useEffect(() => {
    if (phaseRef.current !== 'active') return;
    furthest.current = Math.max(furthest.current, progress);
    evaluate(Date.now());
  }, [progress, evaluate]);
  const pauseOn = useCallback((reason: PauseReason): void => { advance(Date.now()); send({ type: 'pause', reason, at: Date.now() }); }, [advance, send]);
  const resumeOn = useCallback((reason: PauseReason): void => { advance(Date.now()); send({ type: 'resume', reason, at: Date.now() }); }, [advance, send]);
  const dismissScare = useCallback((): void => { setScareUntil(null); stopSound.current?.(); stopSound.current = null; }, []);
  const ticking = phase === 'active' || scareUntil !== null;
  // The single managed tick, plus the window listeners. Created only while a challenge (or its scare) is on screen; all removed on exit and unmount.
  useEffect(() => {
    if (!ticking) return;
    const tick = (): void => {
      const n = Date.now();
      if (phaseRef.current === 'active') { advance(n); evaluate(n); }
      else setNow(n);
      setScareUntil((until) => (until !== null && n >= until ? null : until));
    };
    const timer = setInterval(tick, TICK_MS);
    const toggleBlur = (on: boolean): void => {
      if (phaseRef.current !== 'active' || held.current.blur === on) return;
      held.current.blur = on;
      if (on) pauseOn('blur'); else resumeOn('blur');
    };
    // Focus moving into the book's own frame also blurs this window; that is still reading.
    const onBlur = (): void => { if (document.activeElement?.tagName !== 'IFRAME') toggleBlur(true); };
    const onFocus = (): void => toggleBlur(document.hidden);
    const onVisibility = (): void => toggleBlur(document.hidden);
    window.addEventListener('blur', onBlur);
    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    // Blocking dialogs: every open <dialog> is one stacked pause.
    const syncDialogs = (): void => {
      if (phaseRef.current !== 'active') return;
      const n = document.querySelectorAll('dialog[open]').length;
      while (held.current.dialogs < n) { held.current.dialogs++; pauseOn('dialog'); }
      while (held.current.dialogs > n) { held.current.dialogs--; resumeOn('dialog'); }
    };
    const observer = new MutationObserver(syncDialogs);
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey && e.shiftKey && !e.altKey && !e.metaKey) {
        const k = e.key.toLowerCase();
        if (k === 'y' && phaseRef.current === 'active') { e.preventDefault(); toggleUser(); }
        else if (k === 'x' && phaseRef.current === 'active') { e.preventDefault(); finish('cancelled', Date.now()); }
      } else if (e.key === 'Escape') {
        if (scareUntil !== null) { e.preventDefault(); dismissScare(); }
        else if (phaseRef.current === 'active' && (e.target as Element | null)?.closest?.('.pp-bell')) { e.preventDefault(); finish('cancelled', Date.now()); }
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      clearInterval(timer);
      window.removeEventListener('blur', onBlur);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
      observer.disconnect();
      window.removeEventListener('keydown', onKey, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticking, scareUntil !== null]);
  // The refuge and the whale pause the challenge while they are open.
  useEffect(() => {
    if (phaseRef.current !== 'active') return;
    if (refuge.open !== held.current.refuge) { held.current.refuge = refuge.open; if (refuge.open) pauseOn('refuge'); else resumeOn('refuge'); }
    if (refuge.whale !== held.current.whale) { held.current.whale = refuge.whale; if (refuge.whale) pauseOn('whale'); else resumeOn('whale'); }
  }, [refuge.open, refuge.whale, pauseOn, resumeOn]);
  useEffect(() => () => { stopSound.current?.(); stopSound.current = null; }, []);
  const toggleUser = (): void => { if (stateRef.current.pauses.user > 0) resumeOn('user'); else pauseOn('user'); };
  const start = (s: ChallengeSetup): void => {
    const n = Date.now();
    dismissScare();
    setupRef.current = s; setSetup(s); setOutcome(null);
    furthest.current = progressRef.current;
    lastTick.current = n; setNow(n);
    held.current = { blur: document.hidden, refuge: false, whale: false, dialogs: document.querySelectorAll('dialog[open]').length };
    stateRef.current = challengeReducer(INITIAL_CHALLENGE, { type: 'start', at: n });
    for (let i = 0; i < held.current.dialogs; i++) stateRef.current = challengeReducer(stateRef.current, { type: 'pause', reason: 'dialog', at: n });
    if (held.current.blur) stateRef.current = challengeReducer(stateRef.current, { type: 'pause', reason: 'blur', at: n });
    setState(stateRef.current);
    setStartPlace(progressText);
    setPhase('active');
  };
  const active = phase === 'active';
  const elapsed = setup ? challengeElapsed(state, active ? now : lastTick.current) : 0;
  const d = setup && active ? dread(setup, elapsed, furthest.current) : 0;
  return {
    phase, setup, state, outcome, gates, reduced, startPlace, scareOpen: scareUntil !== null,
    elapsed, dread: d, stage: stageOf(d), light: lanternLight(d), furthest: furthest.current,
    reasons: activePauseReasons(state), paused: active && !isChallengeTicking(state), progress, progressText,
    openSetup: () => { if (phase !== 'active') setPhase('setup'); },
    closeSetup: () => setPhase(outcome ? 'ended' : 'idle'),
    start, toggleUser, dismissScare,
    end: () => finish('cancelled', Date.now()),
    dismissOutcome: () => { dismissScare(); setOutcome(null); setPhase('idle'); }
  };
}
export type ReadChallenge = ReturnType<typeof useReadChallenge>;
/** The toolbar button. */
export function BellButton({ bell }: { bell: ReadChallenge }) {
  return (
    <button type="button" data-action="bell" aria-pressed={bell.phase === 'active'} aria-expanded={bell.phase === 'setup'} aria-controls="pp-bell-panel" disabled={bell.phase === 'active'}
      title="Optional reading challenge: set a time or a place to reach, started only when you choose" onClick={bell.openSetup}>Read before the bell</button>
  );
}
function Setup({ bell }: { bell: ReadChallenge }) {
  const [kind, setKind] = useState<'timed' | 'checkpoint'>('timed');
  const [minutes, setMinutes] = useState<number>(10);
  const [step, setStep] = useState<number>(10);
  const target = Math.min(100, Math.round(bell.progress * 100) + step);
  return (
    <form className="pp-bell-setup" aria-label="Start a reading challenge" onSubmit={(e) => { e.preventDefault(); bell.start(kind === 'timed' ? timedSetup(minutes) : checkpointSetup(minutes, bell.progress, step)); }}>
      <fieldset>
        <legend>Read before the bell</legend>
        <label><input type="radio" name="bell-kind" checked={kind === 'timed'} onChange={() => setKind('timed')} /> Timed: keep reading until the bell rings</label>
        <label><input type="radio" name="bell-kind" checked={kind === 'checkpoint'} onChange={() => setKind('checkpoint')} /> Checkpoint: reach a place in the book before the bell</label>
        <label>Time <select aria-label="Time before the bell" value={minutes} onChange={(e) => setMinutes(Number(e.target.value))}>{LIMIT_MINUTES.map((m) => <option key={m} value={m}>{m} minutes</option>)}</select></label>
        {kind === 'checkpoint' && (
          <label>Reach <select aria-label="How much further to read" value={step} onChange={(e) => setStep(Number(e.target.value))}>{TARGET_STEPS.map((s) => <option key={s} value={s}>{s}% further</option>)}</select>
            <span className="muted small"> (from {percent(bell.progress)} to {target}% of the book)</span></label>
        )}
        <p className="muted small" data-testid="bell-measure-note">{MEASURE_NOTE}</p>
        <p className="muted small">The clock stops while the window is behind another, a dialog is open, you take a breath or the computer sleeps. Nothing here changes your book or your saved place.</p>
      </fieldset>
      <div className="pp-bell-actions"><button type="submit" className="hub-gold" data-action="bell-start">Start</button><button type="button" className="secondary" data-action="bell-setup-cancel" onClick={bell.closeSetup}>Not now</button></div>
    </form>
  );
}
function Hud({ bell }: { bell: ReadChallenge }) {
  const s = bell.setup!;
  const left = Math.max(0, s.limitMs - bell.elapsed);
  const target = s.kind === 'checkpoint' ? `Reach ${percent(s.targetProgress)} of the book (now ${percent(bell.furthest)}).` : 'Keep the book open until the bell.';
  return (
    <div className="pp-bell-hud" data-testid="bell-hud" data-paused={bell.paused ? 'true' : 'false'} data-reasons={bell.reasons.join(',')}>
      <strong className="pp-bell-clock" data-testid="bell-clock">{formatClock(left)}</strong>
      <span className="pp-bell-line">{target}</span>
      <span className="pp-bell-state" data-testid="bell-state" role="status">{bell.paused ? `Paused: ${bell.reasons.map((r) => REASON_TEXT[r]).join('; ')}.` : 'Running.'}</span>
      <button type="button" data-action="bell-pause" aria-keyshortcuts="Control+Shift+Y" onClick={bell.toggleUser}>{bell.state.pauses.user > 0 ? 'Resume' : 'Pause'}</button>
      <button type="button" className="secondary" data-action="bell-end" aria-keyshortcuts="Control+Shift+X" onClick={bell.end}>End challenge</button>
    </div>
  );
}
function OutcomeNote({ bell }: { bell: ReadChallenge }) {
  const o = bell.outcome!;
  const s = o.setup;
  const place = s?.kind === 'checkpoint' ? ` You were at ${percent(o.furthest)} of the book; the mark was ${percent(s.targetProgress)}.` : '';
  const text = o.verdict === 'completed'
    ? `The bell rings. The lanterns glow again.${place}`
    : o.verdict === 'cancelled' ? 'The challenge ended. Your reading place is where you left it.'
    : o.reaction === 'notice' ? `The bell rang before the mark.${place} No harm done. Try again whenever you like.`
    : `The bell rang before the mark.${place} The shadows gathered at the edge of the page. They fade when you close this note.`;
  return (
    <p className="pp-bell-outcome" role="status" data-testid="bell-outcome" data-verdict={o.verdict} data-reaction={o.reaction ?? ''}>
      {text} <button type="button" className="secondary" data-action="bell-dismiss" onClick={bell.dismissOutcome}>Close</button>
    </p>
  );
}
/** The strip under the toolbar: setup, the running controls, or the outcome. */
export function BellPanel({ bell }: { bell: ReadChallenge }) {
  if (bell.phase === 'idle') return null;
  return (
    <div id="pp-bell-panel" className="pp-bell" role="region" aria-label="Read before the bell" data-phase={bell.phase}>
      {bell.phase === 'setup' && <Setup bell={bell} />}
      {bell.phase === 'active' && bell.setup && <Hud bell={bell} />}
      {bell.phase === 'ended' && bell.outcome && <OutcomeNote bell={bell} />}
    </div>
  );
}
/**
 * The room reacting: dimming lanterns, a restrained edge vignette and shadows creeping in from the page corners. Only from Haunted upward;
 * pointer-transparent and hidden from assistive technology (the same facts are in the text strip). The reading surface stays clear.
 */
export function BellAtmosphere({ bell }: { bell: ReadChallenge }) {
  const live = bell.phase === 'active' || (bell.phase === 'ended' && bell.outcome?.verdict === 'missed' && bell.outcome.reaction !== 'notice');
  const visuals = showsHauntedVisuals(bell.gates);
  const stage = bell.phase === 'ended' ? 3 : bell.stage;
  const dim = bell.phase === 'ended' ? 1 : bell.dread;
  const light = bell.phase === 'ended' ? lanternLight(1) : bell.light;
  return (
    <>
      {live && visuals && (
        <div className="pp-bell-atmos" aria-hidden="true" data-testid="bell-atmos" data-stage={stage} data-light={light.toFixed(2)} data-static={bell.gates.staticEffects ? 'true' : 'false'}
          style={{ ['--bell-dread' as string]: String(dim), ['--bell-light' as string]: String(light) }}>
          <span className="pp-bell-vignette" />
          <Art id="lantern" className="pp-bell-lantern pp-bell-lantern-l" />
          <Art id="lantern" className="pp-bell-lantern pp-bell-lantern-r" />
          {stage >= 1 && <Art id="librarian_idle" className="pp-bell-shadow pp-bell-shadow-l" style={{ ['--bell-near' as string]: String(Math.min(1, stage / 3)) }} />}
          {stage >= 2 && <Art id="zombie_pirate" className="pp-bell-shadow pp-bell-shadow-r" style={{ ['--bell-near' as string]: String(Math.min(1, (stage - 1) / 2)) }} />}
        </div>
      )}
      {bell.scareOpen && (
        <div className="pp-bell-scare" role="alert" data-testid="bell-scare" data-static={bell.gates.staticEffects ? 'true' : 'false'}>
          <Art id="librarian_shriek" className="pp-bell-scare-art" />
          <p>A shadow lunges from the stacks! It is only a missed mark.</p>
          <button type="button" data-action="bell-scare-dismiss" onClick={bell.dismissScare} autoFocus>Dismiss</button>
        </div>
      )}
    </>
  );
}
