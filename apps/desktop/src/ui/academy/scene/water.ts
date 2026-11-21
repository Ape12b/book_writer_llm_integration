// Port of design/layers/water/water.js. Original alpha stays the fixed shoreline mask.
export const WATER_WIDTH = 1672, WATER_HEIGHT = 941, WATER_TOP = 690, WATER_LOOP = 32;
const TAU = Math.PI * 2;

export function waterDisplacement(y: number, seconds: number, strength = 1) {
  const phase = (TAU * seconds) / WATER_LOOP;
  const depth = Math.max(0, Math.min(1, (y - WATER_TOP) / (WATER_HEIGHT - WATER_TOP)));
  const amplitude = (0.45 + 0.55 * depth) * strength;
  return {
    x: (Math.sin(y * 0.079 + phase * 3) * 2.4 + Math.sin(y * 0.031 - phase * 2) * 1.2) * amplitude,
    y: Math.sin(y * 0.047 + phase * 2) * 1.1 * amplitude
  };
}

export function createWater(imageUrl: string) {
  const W = WATER_WIDTH, H = WATER_HEIGHT, TOP = WATER_TOP;
  const canvas = document.createElement('canvas');
  canvas.width = W; canvas.height = H; canvas.className = 'scene-canvas'; canvas.setAttribute('aria-hidden', 'true');
  const ctx = canvas.getContext('2d')!;
  const surface = document.createElement('canvas'); surface.width = W; surface.height = H;
  const paint = surface.getContext('2d')!;
  const image = new Image(); image.src = imageUrl;
  const loaded = image.decode();
  let previous: string | null = null;
  function draw(seconds: number, strength = 0.8, animated = true): void {
    if (!image.complete || !image.naturalWidth) return;
    const signature = [seconds, strength, animated].join(':');
    if (signature === previous) return;
    previous = signature;
    ctx.clearRect(0, 0, W, H);
    ctx.drawImage(image, 0, 0, W, H);
    if (!animated || strength === 0) return;
    paint.clearRect(0, 0, W, H);
    const sy = image.naturalHeight / H;
    for (let y = TOP; y < H; y += 2) {
      const d = waterDisplacement(y, seconds, strength), band = Math.min(2, H - y);
      const sourceY = Math.max(0, Math.min(H - band, y + d.y));
      paint.drawImage(image, 0, sourceY * sy, image.naturalWidth, band * sy, d.x, y, W, band);
    }
    ctx.drawImage(surface, 0, 0);
    ctx.save(); ctx.globalCompositeOperation = 'screen';
    const phase = (TAU * seconds) / WATER_LOOP;
    for (let i = 0; i < 60; i++) {
      const x = 350 + ((i * 127) % 1010), y = 706 + ((i * 43) % 225);
      const wave = 0.5 + 0.5 * Math.sin(phase * (1 + (i % 3)) + i * 2.399), depth = (y - TOP) / (H - TOP);
      ctx.strokeStyle = `rgba(169,255,239,${(0.025 + 0.085 * wave) * strength})`; ctx.lineWidth = 0.65 + depth * 0.45;
      ctx.beginPath(); ctx.ellipse(x + Math.sin(phase * 2 + i) * 4 * strength, y, 5 + (i % 7) * 2 + depth * 7, 0.4 + depth * 0.5, 0, Math.PI * 1.05, Math.PI * 1.95); ctx.stroke();
    }
    for (const [i, x] of [518, 620, 671, 830, 980].entries()) {
      for (let j = 0; j < 5; j++) {
        const y = 727 + j * 12 + (i % 2) * 4, pulse = 0.5 + 0.5 * Math.sin(phase * 2 + i * 1.7 + j);
        ctx.strokeStyle = `rgba(255,224,134,${(0.025 + 0.09 * pulse) * strength})`; ctx.lineWidth = 0.8;
        const d = waterDisplacement(y, seconds, strength);
        ctx.beginPath(); ctx.moveTo(x + d.x - 4 - j, y); ctx.lineTo(x + d.x + 5 + j, y + 0.3); ctx.stroke();
      }
    }
    ctx.restore();
    ctx.globalCompositeOperation = 'destination-in'; ctx.drawImage(image, 0, 0, W, H); ctx.globalCompositeOperation = 'source-over';
  }
  return { canvas, loaded, draw };
}