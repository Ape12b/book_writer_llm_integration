// Port of design/layers/cat/cat.js. Same coat in every form: only the supplied sprite sheet is used.
export const CAT_FORMS = ['Witch cat', 'Ninja cat', 'Halloween cat'] as const;
export const CAT_DURATION = 24;
export const CAT_POSITION = { x: 327, y: 677 };

export interface CatState {
  t: number; local: number; form: number; pose: number; effectFrame: number; progress: number; catVisible: boolean; label: string;
}

export function sampleCat(seconds: number): CatState {
  const t = ((seconds % CAT_DURATION) + CAT_DURATION) % CAT_DURATION;
  const segment = Math.floor(t / 8), local = t % 8, burst = local >= 6;
  const progress = burst ? (local - 6) / 2 : 0;
  const effectFrame = burst ? Math.min(7, Math.floor(progress * 8)) : -1;
  const form = (segment + (effectFrame >= 3 ? 1 : 0)) % 3;
  return {
    t, local, form, pose: !burst && local >= 3.2 && local < 3.45 ? 1 : 0, effectFrame, progress,
    catVisible: effectFrame < 2 || effectFrame > 4,
    label: burst ? `Transforming: ${CAT_FORMS[segment]} to ${CAT_FORMS[(segment + 1) % 3]}` : CAT_FORMS[form]!
  };
}

export function createCat(formsUrl: string, burstUrl: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 1672; canvas.height = 941; canvas.className = 'scene-canvas'; canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d')!;
  const cats = new Image(), burst = new Image();
  cats.src = formsUrl; burst.src = burstUrl;
  const loaded = Promise.all([cats.decode(), burst.decode()]);
  function draw(seconds: number, idle = true): CatState {
    const state = sampleCat(seconds);
    ctx.clearRect(0, 0, 1672, 941);
    if (!cats.complete || !cats.naturalWidth || !burst.complete || !burst.naturalWidth) return state;
    const w = cats.naturalWidth / 3, h = cats.naturalHeight / 2, size = 0.17, P = CAT_POSITION;
    ctx.save();
    ctx.translate(P.x, P.y);
    if (idle && state.effectFrame < 0) ctx.scale(1, 1 + Math.sin(state.t * 2) * 0.012);
    if (state.catVisible) ctx.drawImage(cats, state.form * w, state.pose * h, w, h, -w * 0.54 * size, -h * 0.977 * size, w * size, h * size);
    ctx.restore();
    if (state.effectFrame >= 0) {
      const ew = burst.naturalWidth / 4, eh = burst.naturalHeight / 2, f = state.effectFrame, s = 0.36;
      ctx.save(); ctx.translate(P.x, P.y - 43);
      ctx.drawImage(burst, (f % 4) * ew, Math.floor(f / 4) * eh, ew, eh, (-ew * s) / 2, (-eh * s) / 2, ew * s, eh * s);
      ctx.restore();
    }
    return state;
  }
  return { canvas, loaded, draw };
}