import type { CSSProperties } from 'react';
import type { CaptainMood } from './captainState';
import './captain-animation.css';

// All painted poses use the same 1312×1199 canvas. These masks cut the existing
// artwork into moving pieces at render time; the source PNGs stay untouched.
const HEAD = 'M430 0H1150V365L1110 520L1010 625L855 671L741 611L650 543L533 471L380 445L270 378L287 292L420 230Z';
const HAND = 'M230 1020C275 970 370 972 440 994C500 966 606 1022 631 1115L631 1199H278C240 1150 228 1080 230 1020Z';
function mask(shapes: string, inverse = false): CSSProperties {
  // SVG image masks use alpha by default. Bake the inverse into transparent
  // output rather than relying on opaque black pixels to hide the head/hand.
  const content = inverse
    ? `<defs><mask id="cut" maskUnits="userSpaceOnUse" x="0" y="0" width="1312" height="1199" style="mask-type:luminance"><rect width="1312" height="1199" fill="white"/>${shapes}</mask></defs><rect width="1312" height="1199" fill="white" mask="url(#cut)"/>`
    : shapes;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1312 1199">${content}</svg>`;
  const value = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  return { maskImage: value, WebkitMaskImage: value };
}
const HEAD_MASK = mask(`<path d="${HEAD}" fill="white" stroke="white" stroke-width="12"/>`);
const HAND_MASK = mask(`<path d="${HAND}" fill="white"/>`);
const BODY_MASK = mask(`<path d="${HEAD}" fill="black"/><path d="${HAND}" fill="black"/>`, true);
const EYES_MASK = mask('<ellipse cx="760" cy="302" rx="43" ry="21" fill="white"/><ellipse cx="866" cy="327" rx="40" ry="20" fill="white"/>');

function PaintedPose({ angry, active }: { angry: boolean; active: boolean }) {
  const src = `./captain/assets/captain-${angry ? 'angry' : 'calm'}.png`;
  return <div className={`captain-painted-pose ${angry ? 'captain-pose-angry' : 'captain-pose-calm'}`} data-active={active ? 'true' : 'false'}>
    <div className="captain-piece captain-body-piece" style={BODY_MASK}><img src={src} alt="" draggable={false}/></div>
    <div className="captain-piece captain-head-piece" style={HEAD_MASK}>
      <img src={src} alt="" draggable={false}/>
      <div className="captain-blink-piece" style={EYES_MASK}><img src="./captain/assets/captain-blink.png" alt="" draggable={false}/></div>
      {angry && <svg className="captain-eye-light" viewBox="0 0 1312 1199" preserveAspectRatio="xMidYMax meet"><ellipse cx="764" cy="304" rx="14" ry="5"/><ellipse cx="866" cy="332" rx="12" ry="5"/></svg>}
    </div>
    <div className="captain-piece captain-hand-piece" style={HAND_MASK}><img src={src} alt="" draggable={false}/></div>
  </div>;
}

/** A 2D cutout performance. Only the character moves; the editor and controls stay still. */
export function CaptainPortrait({ mood, frozen, reacting }: { mood: CaptainMood; frozen: boolean; reacting: boolean }) {
  const still = frozen || mood === 'checking' || mood === 'paused';
  const rebuke = reacting && !still;
  const angry = rebuke || mood === 'angry';
  return <div className="captain-portrait captain-animated-portrait" aria-hidden="true" data-frozen={still ? 'true' : 'false'} data-performance={rebuke ? 'rebuke' : still ? 'rest' : 'idle'}>
    <span className="captain-aura"/>
    <div className="captain-puppet">
      <PaintedPose angry={false} active={!angry}/>
      <PaintedPose angry active={angry}/>
    </div>
    <span className="captain-impact-dust"/>
  </div>;
}
