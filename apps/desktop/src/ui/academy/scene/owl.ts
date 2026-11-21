// Port of design/layers/owl/owl.js. Math and timings are unchanged; image URL is injected.
export const OWL_DURATION = 20;
export const OWL_HOME = { x: 826, y: 310 };
export const OWL_DEST = { x: 1375, y: 222 };

export interface OwlState {
  x: number; y: number; t: number; frame: number; opacity: number; scale: number; rotation: number; spark: number; label: string;
}
type Pt = { x: number; y: number };
const mix = (a: number, b: number, t: number) => a + (b - a) * t;
const smooth = (t: number) => t * t * (3 - 2 * t);
const line = (a: Pt, b: Pt, u: number): Pt => ({ x: mix(a.x, b.x, u), y: mix(a.y, b.y, u) });
function curve(a: Pt, b: Pt, c: Pt, d: Pt, t: number): Pt {
  const s = 1 - t;
  return {
    x: s * s * s * a.x + 3 * s * s * t * b.x + 3 * s * t * t * c.x + t * t * t * d.x,
    y: s * s * s * a.y + 3 * s * s * t * b.y + 3 * s * t * t * c.y + t * t * t * d.y
  };
}

export function sampleOwl(seconds: number): OwlState {
  const D = OWL_DURATION, HOME = OWL_HOME, DEST = OWL_DEST;
  const t = ((seconds % D) + D) % D;
  let p: Pt = HOME, frame = 0, opacity = 1, scale = 1, rotation = 0, spark = 0, label = 'Resting on the classroom roof';
  if (t >= 3 && t < 3.8) {
    const u = (t - 3) / 0.8; p = line(HOME, { x: 855, y: 260 }, u * u); frame = u < 0.3 ? 1 : 2; rotation = -0.12 * Math.sin(u * Math.PI); label = 'Taking off';
  } else if (t >= 3.8 && t < 8.8) {
    const u = (t - 3.8) / 5;
    p = curve({ x: 855, y: 260 }, { x: 950, y: 60 }, { x: 1200, y: 75 }, { x: 1320, y: 190 }, u);
    frame = [2, 3, 4, 3][Math.floor((t - 3.8) * 8) % 4]!; rotation = mix(-0.13, 0.12, u); label = 'Flying to the divination tower';
  } else if (t >= 8.8 && t < 10) {
    const u = (t - 8.8) / 1.2; p = line({ x: 1320, y: 190 }, DEST, smooth(u)); frame = u < 0.6 ? 6 : 7; rotation = 0.08 * (1 - u); label = 'Landing on the tower';
  } else if (t >= 10 && t < 13.8) {
    p = DEST; frame = t < 10.4 ? 7 : 0; label = 'Resting on the tower';
  } else if (t >= 13.8 && t < 15) {
    const u = (t - 13.8) / 1.2; p = DEST; opacity = 1 - smooth(u); scale = 1 - 0.5 * u; spark = Math.sin(u * Math.PI); label = 'Vanishing in a shimmer';
  } else if (t >= 15 && t < 15.6) {
    p = HOME; opacity = 0; label = 'Returning through the hidden passage';
  } else if (t >= 15.6 && t < 17) {
    const u = (t - 15.6) / 1.4; p = HOME; opacity = smooth(u); scale = 0.5 + 0.5 * u; spark = Math.sin(u * Math.PI); label = 'Reappearing at the classroom';
  }
  return { ...p, t, frame, opacity, scale, rotation, spark, label };
}

const ANCHORS: [number, number][] = [[0.59, 0.83], [0.64, 0.83], [0.56, 0.79], [0.58, 0.76], [0.6, 0.69], [0.59, 0.63], [0.56, 0.78], [0.59, 0.81]];

export function createOwl(sheetUrl: string) {
  const canvas = document.createElement('canvas');
  canvas.width = 1672; canvas.height = 941; canvas.className = 'scene-canvas'; canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d')!;
  const sheet = new Image();
  sheet.src = sheetUrl;
  const loaded = sheet.decode();
  function draw(seconds: number): OwlState {
    ctx.clearRect(0, 0, 1672, 941);
    const state = sampleOwl(seconds);
    if (!sheet.complete || !sheet.naturalWidth) return state;
    const w = sheet.naturalWidth / 4, h = sheet.naturalHeight / 2, f = state.frame, a = ANCHORS[f]!, size = 0.23;
    ctx.save();
    ctx.translate(state.x, state.y); ctx.rotate(state.rotation); ctx.scale(state.scale, state.scale); ctx.globalAlpha = state.opacity;
    ctx.drawImage(sheet, (f % 4) * w, Math.floor(f / 4) * h, w, h, -a[0] * w * size, -a[1] * h * size, w * size, h * size);
    ctx.restore();
    if (state.spark > 0) {
      ctx.save(); ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 26; i++) {
        const angle = i * 2.399, spread = 12 + state.spark * (18 + (i % 7) * 3);
        const x = state.x + Math.cos(angle + state.t) * spread, y = state.y - 30 + Math.sin(angle) * spread;
        ctx.globalAlpha = state.spark * (0.35 + (i % 3) * 0.2); ctx.fillStyle = i % 3 ? '#c6a0ff' : '#fff1b3'; ctx.shadowColor = '#b780ff'; ctx.shadowBlur = 9;
        const r = i % 4 === 0 ? 2.2 : 1.2;
        ctx.beginPath(); ctx.moveTo(x - r, y); ctx.lineTo(x, y - r * 2); ctx.lineTo(x + r, y); ctx.lineTo(x, y + r * 2); ctx.closePath(); ctx.fill();
      }
      ctx.restore();
    }
    return state;
  }
  return { canvas, loaded, draw };
}