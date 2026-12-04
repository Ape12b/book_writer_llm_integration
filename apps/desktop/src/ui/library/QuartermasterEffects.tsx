import { useEffect, useState } from 'react';
import { Alignment, Fit, Layout, RuntimeLoader, useRive } from '@rive-app/react-webgl2';
import riveWasmUrl from '@rive-app/webgl2/rive.wasm?url';
import type { QuartermasterClip } from './quartermasterVideo';
import './quartermaster-effects.css';

// Keep the renderer paired with its installed WASM, including in the offline
// desktop app. The portrait never needs an external CDN or Rive account.
RuntimeLoader.setWasmUrl(riveWasmUrl);
RuntimeLoader.setWasmFallbackUrl(null);

const MOODS: Record<QuartermasterClip, number> = {
  idle: 0, found: 1, outburst: 2, apology: 3, invitation: 4
};
const LAYOUT = new Layout({ fit: Fit.Contain, alignment: Alignment.Center });

/** One persistent decorative scene. Its drift timeline keeps running across
 * video handoffs; only the lighting mood changes. It owns no audio or search. */
export function QuartermasterEffects({ clip, paused }: { clip: QuartermasterClip; paused: boolean }) {
  const [failed, setFailed] = useState(false);
  const { rive, RiveComponent } = useRive({
    src: './hold/rive/quartermaster-effects.riv',
    artboard: 'QuartermasterEffects',
    stateMachine: 'QuartermasterEffects',
    autoBind: true,
    autoplay: false,
    layout: LAYOUT,
    enableRiveAssetCDN: false,
    shouldDisableRiveListeners: true,
    shouldDisableGamepad: true,
    onLoadError: () => setFailed(true)
  }, {
    customDevicePixelRatio: Math.min(window.devicePixelRatio || 1, 2),
    // The library's visibility/refuge/motion gates own playback. An automatic
    // intersection callback must not restart rendering after they pause it.
    shouldUseIntersectionObserver: false
  });

  useEffect(() => {
    if (!rive || failed) return;
    const mood = rive.viewModelInstance?.number('mood');
    if (!mood) { setFailed(true); rive.stopRendering(); return; }
    mood.value = paused ? 0 : MOODS[clip];
    if (paused) {
      rive.pause();
      rive.stopRendering();
    } else {
      rive.play('QuartermasterEffects');
      rive.startRendering();
    }
  }, [rive, clip, paused, failed]);

  const state = failed ? 'fallback' : !rive ? 'loading' : paused ? 'paused' : 'playing';
  return <div className="quartermaster-effects" aria-hidden="true" data-rive-state={state} data-rive-mood={paused ? 'idle' : clip}>
    <div className="quartermaster-effects-rest" />
    {!failed && <RiveComponent className="quartermaster-effects-canvas" tabIndex={-1} />}
  </div>;
}
