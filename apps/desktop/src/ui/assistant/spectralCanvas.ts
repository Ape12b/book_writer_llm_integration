import { drawSpectralOrb, type SpectralOrbOptions } from './spectralOrb';

/** One tiny 2D surface. Pausing draws once; cleanup releases every observer and queued frame. */
export function mountSpectralCanvas(canvas:HTMLCanvasElement,read:()=>SpectralOrbOptions,paused:boolean):()=>void {
  const ctx=canvas.getContext('2d');
  if(!ctx)return()=>undefined;
  let frame=0,disposed=false,size=64,ratio=1,query:MediaQueryList|null=null;
  const draw=(time:number)=>{
    if(disposed)return;
    ctx.setTransform(ratio,0,0,ratio,0,0);
    drawSpectralOrb(ctx,size,time,read());
    canvas.dataset.renderCount=String(Number(canvas.dataset.renderCount??0)+1);
  };
  const render=(now:number)=>{frame=0;if(disposed)return;draw(now*.001);if(!disposed)frame=requestAnimationFrame(render);};
  const resize=()=>{
    if(disposed)return;
    const rect=canvas.getBoundingClientRect();
    size=Math.max(1,Math.min(256,rect.width||canvas.clientWidth||64));
    const dpr=window.devicePixelRatio;
    const pixels=Math.max(1,Math.round(size*(Number.isFinite(dpr)&&dpr>0?Math.min(dpr,8):1)));
    if(canvas.width!==pixels||canvas.height!==pixels){canvas.width=pixels;canvas.height=pixels;}
    ratio=pixels/size;
    canvas.dataset.pixelRatio=String(ratio);
    draw(paused?0:performance.now()*.001);
  };
  const dprChanged=()=>{if(disposed)return;watchDpr();resize();};
  const watchDpr=()=>{
    if(disposed)return;
    query?.removeEventListener('change',dprChanged);
    query=window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener('change',dprChanged,{once:true});
  };
  const observer=new ResizeObserver(resize);observer.observe(canvas);
  window.addEventListener('resize',resize);watchDpr();resize();
  if(!paused)frame=requestAnimationFrame(render);
  return()=>{
    disposed=true;cancelAnimationFrame(frame);observer.disconnect();
    window.removeEventListener('resize',resize);query?.removeEventListener('change',dprChanged);
  };
}
