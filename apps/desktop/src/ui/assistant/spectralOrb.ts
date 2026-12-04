// Canvas 2D rendering ported from the supplied banshee_spectral_pill_test_bench.html.
// Includes the full smoke under-trail and secondary gossamer tendril, not the minimal snippet.
export type SpectralMode = 'idle' | 'hover' | 'active' | 'outburst';
export interface SpectralOrbOptions {
  mode:SpectralMode;amplitude:number;wispiness:number;
  layers:{coreGlow:boolean;ectoplasmRibbons:boolean;sonarRing:boolean;driftingMotes:boolean};
}
interface RibbonConfig {baseY:number;ampY:number;freq:number;phase:number;thickness:number;wispiness:number;energy:number;isLower:boolean;opacityScale?:number}
export const SPECTRAL_LAYERS=Object.freeze({coreGlow:true,ectoplasmRibbons:true,sonarRing:true,driftingMotes:true});
export const normalizedAmplitude=(value:number):number=>Number.isFinite(value)?Math.max(0,Math.min(1,value)):0;
export function spectralModeForPhase(phase:string,hovered=false):SpectralMode {
  if(phase==='attention'||phase==='outburst')return 'outburst';
  if(phase==='working'||phase==='speaking'||phase==='active')return 'active';
  if(hovered||phase==='ready'||phase==='listening'||phase==='focused'||phase==='hover')return 'hover';
  return 'idle';
}

// Create deterministic floating spectral motes
const motes = Array.from({ length: 14 }, (_, i) => ({
  seed: i * 1.73,
  xOffset: (Math.sin(i * 2.4) * 0.55),
  speed: 0.22 + (i % 5) * 0.06,
  radius: 0.9 + (i % 3) * 0.45,
  phase: (i / 14) * Math.PI * 2
}));

export function drawSpectralOrb(ctx: CanvasRenderingContext2D, size: number, timeSec: number, state: SpectralOrbOptions) {
  const cx = size * 0.5;
  const cy = size * 0.5;
  const rUnit = size / 64; // Normalized to 64x64 coordinate space

  ctx.clearRect(0, 0, size, size);
  ctx.save();
  ctx.globalCompositeOperation = 'lighter';

  // Dynamic energy factor combining state + voice amplitude
  const modeEnergy =
    state.mode === 'outburst' ? 1.0 :
    state.mode === 'active' ? 0.55 :
    state.mode === 'hover' ? 0.28 : 0.0;
  const energy = Math.min(1.2, modeEnergy + state.amplitude * 0.85);
  const wisp = state.wispiness;

  // 1. CORE GLOW & DRIFTING SMOKE HALO
  if (state.layers.coreGlow) {
    const breathe = Math.sin(timeSec * (2.1 + energy * 4.5)) * 0.08 + 1.0;
    const coreScale = breathe + energy * 0.22;

    // Outer drifting ectoplasmic smoke cloud
    const smokeDriftX = Math.cos(timeSec * 1.1) * 1.6 * rUnit * wisp;
    const smokeDriftY = Math.sin(timeSec * 0.9) * 1.6 * rUnit * wisp;
    const outerR = (27 + wisp * 5) * rUnit * coreScale;
    const outerGrad = ctx.createRadialGradient(
      cx + smokeDriftX, cy + smokeDriftY, 1 * rUnit,
      cx + smokeDriftX, cy + smokeDriftY, outerR
    );
    outerGrad.addColorStop(0, `rgba(129, 230, 217, ${0.42 + energy * 0.25})`);
    outerGrad.addColorStop(0.45, `rgba(79, 209, 197, ${0.24 + wisp * 0.14})`);
    outerGrad.addColorStop(0.8, `rgba(29, 64, 68, ${0.08 + wisp * 0.08})`);
    outerGrad.addColorStop(1, 'rgba(13, 25, 27, 0)');

    ctx.fillStyle = outerGrad;
    ctx.beginPath();
    ctx.arc(cx + smokeDriftX, cy + smokeDriftY, outerR, 0, Math.PI * 2);
    ctx.fill();

    // Inner luminous cyan-white wisp core
    const innerR = 14 * rUnit * coreScale;
    const innerGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, innerR);
    innerGrad.addColorStop(0, 'rgba(255, 255, 255, 0.98)');
    innerGrad.addColorStop(0.32, 'rgba(230, 255, 250, 0.85)');
    innerGrad.addColorStop(0.68, 'rgba(79, 209, 197, 0.35)');
    innerGrad.addColorStop(1, 'rgba(79, 209, 197, 0)');

    ctx.fillStyle = innerGrad;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
    ctx.fill();
  }

  // 2. SONAR PULSE RING
  if (state.layers.sonarRing) {
    const ringCycle = (timeSec * (0.32 + energy * 0.55)) % 1;
    const ringRadius = (10 + ringCycle * 15) * rUnit;
    const ringAlpha = (1 - ringCycle) * (0.42 + energy * 0.35);

    ctx.strokeStyle = `rgba(129, 230, 217, ${ringAlpha.toFixed(3)})`;
    ctx.lineWidth = (1.1 + (1 - ringCycle) * 0.6) * rUnit;
    ctx.beginPath();
    ctx.arc(cx, cy, ringRadius, 0, Math.PI * 2);
    ctx.stroke();
  }

  // 3. WISPY ECTOPLASM RIBBONS & DIFFUSED SMOKE TRAILS
  if (state.layers.ectoplasmRibbons) {
    drawWispyRibbon(ctx, rUnit, timeSec, {
      baseY: 22.5,
      ampY: 5.5 + energy * 4.5,
      freq: 0.14,
      phase: timeSec * (1.8 + energy * 3.5),
      thickness: 2.3,
      wispiness: wisp,
      energy,
      isLower: false
    });

    // Gossamer secondary smoke tendril
    drawWispyRibbon(ctx, rUnit, timeSec, {
      baseY: 31.0,
      ampY: 3.8 + energy * 3.2,
      freq: 0.17,
      phase: timeSec * (1.3 + energy * 2.6) + 1.9,
      thickness: 1.4,
      wispiness: Math.min(1, wisp + 0.15),
      energy: energy * 0.8,
      isLower: false,
      opacityScale: 0.55
    });

    // Primary lower spectral wave ribbon
    drawWispyRibbon(ctx, rUnit, timeSec, {
      baseY: 39.5,
      ampY: 6.5 + energy * 5.8,
      freq: 0.13,
      phase: -timeSec * (2.2 + energy * 4.0) + 0.8,
      thickness: 3.1,
      wispiness: wisp,
      energy,
      isLower: true
    });
  }

  // 4. DRIFTING SPECTRAL MOTES
  if (state.layers.driftingMotes) {
    const count = Math.max(4, Math.round(6 + wisp * 8));
    for (let i = 0; i < count; i++) {
      const m = motes[i]!;
      const life = (timeSec * (m.speed + energy * 0.25) + m.seed) % 1;
      const riseY = (44 - life * 28) * rUnit;
      const swayX = (32 + m.xOffset * 34 + Math.sin(timeSec * 2.2 + m.phase) * (2.5 + wisp * 3.5)) * rUnit;
      const alpha = Math.sin(life * Math.PI) * (0.55 + energy * 0.35);
      const rad = m.radius * (0.7 + Math.sin(life * Math.PI) * 0.5) * rUnit;

      ctx.fillStyle = `rgba(230, 255, 250, ${alpha.toFixed(3)})`;
      ctx.beginPath();
      ctx.arc(swayX, riseY, rad, 0, Math.PI * 2);
      ctx.fill();
    }
  }

  ctx.restore();
}

export function drawWispyRibbon(ctx: CanvasRenderingContext2D, rUnit: number, timeSec: number, cfg: RibbonConfig) {
  const startX = 9 * rUnit;
  const endX = 55 * rUnit;
  const steps = 36;
  const opacityScale = cfg.opacityScale || 1.0;

  // Build organic curl spine points
  const pts = [];
  for (let i = 0; i <= steps; i++) {
    const t = i / steps; // 0..1 across width
    const x = startX + (endX - startX) * t;
    // Taper envelope so ends vanish smoothly into vapor
    const taper = Math.sin(t * Math.PI);
    const primaryWave = Math.sin(t * 7.2 + cfg.phase) * cfg.ampY * taper;
    const curlHarmonic = Math.cos(t * 13.5 - cfg.phase * 1.4) * (1.4 + cfg.wispiness * 2.4) * taper;
    // Upward lift on right tail matching reference silhouette
    const tailLift = cfg.isLower ? -Math.pow(t, 2.2) * 14.5 : -Math.pow(t, 2.0) * 4.5;
    const y = (cfg.baseY + primaryWave + curlHarmonic + tailLift) * rUnit;
    pts.push({ x, y, taper });
  }

  // Pass A: Diffused Smoke Halo Under-Trail (scales with wispiness)
  if (cfg.wispiness > 0.05) {
    const smokeGrad = ctx.createLinearGradient(startX, 0, endX, 0);
    const smokeAlpha = (0.14 + cfg.wispiness * 0.28 + cfg.energy * 0.16) * opacityScale;
    smokeGrad.addColorStop(0, 'rgba(79, 209, 197, 0)');
    smokeGrad.addColorStop(0.25, `rgba(79, 209, 197, ${smokeAlpha.toFixed(3)})`);
    smokeGrad.addColorStop(0.55, `rgba(129, 230, 217, ${(smokeAlpha * 1.2).toFixed(3)})`);
    smokeGrad.addColorStop(0.85, `rgba(79, 209, 197, ${(smokeAlpha * 0.8).toFixed(3)})`);
    smokeGrad.addColorStop(1, 'rgba(79, 209, 197, 0)');

    ctx.strokeStyle = smokeGrad;
    ctx.lineCap = 'round';
    ctx.lineWidth = (cfg.thickness + 3.5 + cfg.wispiness * 6.5) * rUnit;
    ctx.beginPath();
    pts.forEach((p, idx) => {
      const driftY = Math.sin(timeSec * 1.6 + idx * 0.25) * 1.3 * cfg.wispiness * rUnit;
      if (idx === 0) ctx.moveTo(p.x, p.y + driftY);
      else ctx.lineTo(p.x, p.y + driftY);
    });
    ctx.stroke();
  }

  // Pass B: Tapered Luminous Ectoplasm Core Ribbon
  const coreGrad = ctx.createLinearGradient(startX, 0, endX, 0);
  const coreAlpha = (0.68 + cfg.energy * 0.3) * opacityScale;
  coreGrad.addColorStop(0, 'rgba(129, 230, 217, 0)');
  coreGrad.addColorStop(0.18, `rgba(129, 230, 217, ${(coreAlpha * 0.8).toFixed(3)})`);
  coreGrad.addColorStop(0.5, `rgba(230, 255, 250, ${coreAlpha.toFixed(3)})`);
  coreGrad.addColorStop(0.84, `rgba(129, 230, 217, ${(coreAlpha * 0.75).toFixed(3)})`);
  coreGrad.addColorStop(1, 'rgba(79, 209, 197, 0)');

  ctx.fillStyle = coreGrad;
  ctx.beginPath();
  // Upper edge of tapered ribbon
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]!;
    const halfThick = (cfg.thickness * 0.55 * p.taper) * rUnit;
    if (i === 0) ctx.moveTo(p.x, p.y - halfThick);
    else ctx.lineTo(p.x, p.y - halfThick);
  }
  // Lower edge back to start
  for (let i = pts.length - 1; i >= 0; i--) {
    const p = pts[i]!;
    const halfThick = (cfg.thickness * 0.55 * p.taper) * rUnit;
    ctx.lineTo(p.x, p.y + halfThick);
  }
  ctx.closePath();
  ctx.fill();
}


