import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error The browser-native shared module deliberately has no TS declarations.
import { afterPaint, wheelZoom } from '../public/shared/viewport-motion.js';

describe('viewport wheel zoom', () => {
  it('accepts small trackpad deltas and normalizes line/page wheels', () => {
    expect(wheelZoom(1, -2)).toBeGreaterThan(1);
    expect(wheelZoom(1, 3, 1)).toBe(wheelZoom(1, 48, 0));
    expect(wheelZoom(1, 1, 2, 600)).toBe(wheelZoom(1, 120));
  });
  it('bounds repeated zoom and ignores invalid input without a camera jump', () => {
    let zoom = 1;
    for (let i=0;i<100;i++) zoom=wheelZoom(zoom,-1000);
    expect(zoom).toBe(1.8);
    for (let i=0;i<100;i++) zoom=wheelZoom(zoom,1000);
    expect(zoom).toBe(.7);
    expect(wheelZoom(1,NaN)).toBe(1);
  });
});

describe('first-frame reveal lifetime', () => {
  function frames() {
    let id=0;
    const pending=new Map<number,()=>void>();
    return {
      request:(fn:()=>void)=>{pending.set(++id,fn);return id;},
      cancel:(ticket:number)=>{pending.delete(ticket);},
      paint:()=>{const work=[...pending.values()];pending.clear();work.forEach(fn=>fn());}
    };
  }
  it('does not uncover the canvas in the same frame that its first draw was submitted', () => {
    const f=frames(), reveal=vi.fn();
    afterPaint(reveal,f.request,f.cancel);
    expect(reveal).not.toHaveBeenCalled();
    f.paint();expect(reveal).not.toHaveBeenCalled();
    f.paint();expect(reveal).toHaveBeenCalledOnce();
  });
  it('cannot reveal a closed or replaced viewport at either paint boundary', () => {
    for (const cancelAfterFirst of [false,true]) {
      const f=frames(), reveal=vi.fn(), cancel=afterPaint(reveal,f.request,f.cancel);
      if(cancelAfterFirst)f.paint();
      cancel();f.paint();f.paint();expect(reveal).not.toHaveBeenCalled();
    }
  });
});
