/** Normalize trackpad, line and page wheels; one event cannot jump past the zoom bounds. */
export function wheelZoom(current, deltaY, deltaMode = 0, pageHeight = 800, min = .7, max = 1.8) {
  if (!Number.isFinite(current) || !Number.isFinite(deltaY)) return current;
  const pixels = deltaY * (deltaMode === 1 ? 16 : deltaMode === 2 ? Math.max(1, pageHeight) : 1);
  return Math.max(min, Math.min(max, current * Math.exp(-Math.max(-120, Math.min(120, pixels)) * .0015)));
}

/** Leave a paint opportunity between drawing a hidden canvas and revealing it. */
export function afterPaint(reveal, request = requestAnimationFrame, cancel = cancelAnimationFrame) {
  let ticket = 0, cancelled = false;
  ticket = request(() => {
    if (cancelled) return;
    ticket = request(() => { ticket = 0; if (!cancelled) reveal(); });
  });
  return () => { cancelled = true; if (ticket) cancel(ticket); ticket = 0; };
}
