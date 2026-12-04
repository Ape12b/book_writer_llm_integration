/** Cached glyphs and time-based dust: no layout reads, sampling or allocation on hover-out. */
export function mountBrigLabelWind(canvas: HTMLCanvasElement, text: string, color: string, dustColor = color) {
  const context = canvas.getContext('2d', { willReadFrequently: true });
  if (!context) return { update(_active: boolean, _still: boolean) {}, dispose() {} };
  type Glyph = { x: number; y: number; alpha: number; releaseAt: number; speed: number; seed: number; size: number; accent: boolean };
  let points: Glyph[] = [];
  let disposed = false, active = false, still = false, running = false, frame = 0;
  let width = 0, height = 0, baseline = 0, entered = 0, started = 0, previous = 0, exitOpacity = 1;
  let minGlyphX = 0, maxGlyphX = 0, drawText = text, cacheKey = '', prepMs = 0;
  let frameCount = 0, maxStepMs = 0, maxRenderMs = 0;
  const cos = Math.cos(-.22), sin = Math.sin(-.22);

  function clear(reason = 'cancelled') {
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    context!.clearRect(0, 0, width, height);
    if (running) {
      // One local diagnostic write at completion/cancellation, never per frame.
      canvas.dataset.brigExitMetrics = JSON.stringify({ reason, particles: points.length, frames: frameCount, prepMs: +prepMs.toFixed(2), maxStepMs: +maxStepMs.toFixed(2), maxRenderMs: +maxRenderMs.toFixed(2) });
      running = false;
    }
  }
  function prepare() {
    if (disposed) return;
    const prepStart = performance.now();
    const bounds = canvas.getBoundingClientRect(), style = getComputedStyle(canvas);
    const nextWidth = Math.max(1, Math.min(420, bounds.width || 360));
    const nextHeight = Math.max(1, Math.min(160, bounds.height || 140));
    const ratio = Math.min(1.5, Math.max(1, window.devicePixelRatio || 1));
    const key = `${nextWidth}/${nextHeight}/${ratio}/${style.font}/${style.letterSpacing}/${style.textTransform}`;
    if (key === cacheKey) return;
    clear('resize'); cacheKey = key;
    width = nextWidth; height = nextHeight;
    canvas.width = Math.round(width * ratio); canvas.height = Math.round(height * ratio);
    context!.setTransform(ratio, 0, 0, ratio, 0, 0);
    context!.font = style.font || '400 23px Georgia';
    if ('letterSpacing' in context!) context!.letterSpacing = style.letterSpacing === 'normal' ? '0px' : style.letterSpacing;
    drawText = style.textTransform === 'uppercase' ? text.toUpperCase() : text;
    context!.textAlign = 'center';
    const metrics = context!.measureText?.(drawText);
    const ascent = metrics?.fontBoundingBoxAscent, descent = metrics?.fontBoundingBoxDescent;
    const hasMetrics = Number.isFinite(ascent) && Number.isFinite(descent);
    context!.textBaseline = hasMetrics ? 'alphabetic' : 'middle';
    baseline = height / 2 + (hasMetrics ? (ascent! - descent!) / 2 : 0);
    context!.fillStyle = color;
    context!.globalAlpha = 1;
    context!.fillText(drawText, width / 2, baseline);
    const pixels = context!.getImageData(0, 0, canvas.width, canvas.height).data;
    const candidates: Glyph[] = [];
    minGlyphX = width; maxGlyphX = 0;
    for (let y = 0; y < height; y += 2) for (let x = 0; x < width; x += 2) {
      const alpha = pixels[(Math.floor(y * ratio) * canvas.width + Math.floor(x * ratio)) * 4 + 3]! / 255;
      if (alpha <= .08) continue;
      minGlyphX = Math.min(minGlyphX, x); maxGlyphX = Math.max(maxGlyphX, x);
      const seed = x * .37 + y * .73;
      candidates.push({ x, y, alpha, seed, releaseAt: 0, speed: 1.15 + (Math.sin(seed * 1.7) + 1) * .925, size: 1.15 + (Math.sin(seed * 2.5) + 1) * .475, accent: Math.sin(seed) > -.1 });
    }
    points = candidates.length <= 1000 ? candidates : Array.from({ length: 1000 }, (_, i) => candidates[Math.floor(i * candidates.length / 1000)]!);
    const span = Math.max(1, maxGlyphX - minGlyphX + 64);
    for (const point of points) point.releaseAt = Math.max(0, (point.x - Math.sin(point.y * .08 + point.seed) * 11 - minGlyphX + 16) / span * 1150);
    context!.clearRect(0, 0, width, height);
    prepMs = performance.now() - prepStart;
  }
  function tick(now: number) {
    frame = 0;
    if (disposed || active || still || document.hidden || !running) return;
    const elapsed = Math.max(0, now - started);
    if (elapsed >= 2800) { clear('complete'); return; }
    const renderStart = performance.now();
    maxStepMs = Math.max(maxStepMs, now - previous); previous = now;
    const progress = Math.min(1, elapsed / 1150);
    const front = minGlyphX - 16 + (maxGlyphX - minGlyphX + 64) * progress;
    context!.clearRect(0, 0, width, height);
    context!.fillStyle = color; context!.globalAlpha = exitOpacity;
    if (front < maxGlyphX + 16) {
      context!.save(); context!.beginPath();
      context!.rect(Math.max(0, front), 0, Math.max(0, width - front), height); context!.clip();
      context!.shadowColor = color; context!.shadowBlur = 4;
      context!.fillText(drawText, width / 2, baseline); context!.restore();
    }
    let alive = 0;
    for (let index = 0; index < points.length; index++) {
      const point = points[index]!;
      if (elapsed < point.releaseAt) continue;
      const age = (elapsed - point.releaseAt) / 16.67;
      const alpha = point.alpha * exitOpacity * .955 ** age;
      if (alpha <= .015) continue;
      alive++;
      // Analytic breeze/curl, so low frame rates never slow or accumulate stale physics.
      const travel = point.speed * age * .85 + .011 * age * age;
      const unfurl = Math.min(1, age / 12);
      const curlX = (Math.sin(age * .055 + point.seed) - Math.sin(point.seed)) * 5 * unfurl;
      const curlY = (Math.cos(age * .075 + point.seed) - Math.cos(point.seed)) * 7 * unfurl;
      context!.globalAlpha = alpha; context!.fillStyle = point.accent ? color : dustColor;
      context!.fillRect(point.x + cos * travel + curlX, point.y + sin * travel + curlY, point.size * (1 + (point.speed + .022 * age) * .55), point.size);
    }
    context!.globalAlpha = 1;
    frameCount++; maxRenderMs = Math.max(maxRenderMs, performance.now() - renderStart);
    if ((progress < 1 || alive > 0) && !disposed && !active && !still && !document.hidden) frame = requestAnimationFrame(tick);
    else clear('complete');
  }
  function visibilityChanged() { if (document.hidden) clear('hidden'); else prepare(); }
  prepare();
  const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(prepare);
  observer?.observe(canvas);
  window.addEventListener('resize', prepare);
  document.addEventListener('visibilitychange', visibilityChanged);
  document.fonts?.addEventListener('loadingdone', prepare);
  void document.fonts?.ready.then(() => prepare());

  return {
    update(nextActive: boolean, nextStill: boolean) {
      if (disposed) return;
      const leaving = active && !nextActive;
      if (nextActive && !active) entered = performance.now();
      active = nextActive; still = nextStill;
      clear(nextActive ? 'reenter' : 'paused');
      if (!leaving || still || document.hidden || !points.length) return;
      const revealed = Math.min(1, Math.max(0, (performance.now() - entered) / 260));
      exitOpacity = 1 - (1 - revealed) ** 3;
      if (exitOpacity < .015) return;
      started = performance.now(); previous = started;
      frameCount = 0; maxStepMs = 0; maxRenderMs = 0; running = true;
      tick(started);
    },
    dispose() {
      disposed = true; clear('unmount'); points = [];
      observer?.disconnect(); window.removeEventListener('resize', prepare);
      document.removeEventListener('visibilitychange', visibilityChanged);
      document.fonts?.removeEventListener('loadingdone', prepare);
    }
  };
}
