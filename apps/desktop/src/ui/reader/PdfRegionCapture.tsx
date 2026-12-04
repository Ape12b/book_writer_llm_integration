import { useEffect, useRef, useState, type PointerEvent } from 'react';
import type { CaptureSource } from '@nocturne/domain';
import { Button, Drawer } from '../components/Primitives';
import { extractLocalText, type OcrProgress } from './localOcr';
import { normalizeRegion, regionFromPercent, REGION_LIMITS, type RegionRect } from './pdfRegion';
import './pdf-region.css';

export type PdfRegionSource = Extract<CaptureSource,{kind:'pdf-region'}>;
export interface SelectedPdfRegion { source:PdfRegionSource; sourceTitle:string; locationLabel:string; width:number; height:number; resized:boolean }

/** Pointer-only overlay; the coordinate form below provides the keyboard equivalent. */
export function PdfRegionOverlay({ pageIndex, onSelect }: { pageIndex:number; onSelect(pageIndex:number,rect:RegionRect):void }) {
  const [rect,setRect]=useState<RegionRect|null>(null);
  const drag=useRef<{id:number;x:number;y:number}|null>(null);
  const point=(event:PointerEvent<HTMLDivElement>)=>{const bounds=event.currentTarget.getBoundingClientRect();return {x:event.clientX-bounds.left,y:event.clientY-bounds.top,width:bounds.width,height:bounds.height};};
  return <div className="pdf-region-overlay" aria-hidden="true" onContextMenu={event=>{event.preventDefault();event.stopPropagation();}}
    onPointerDown={event=>{
      if (!event.isPrimary || event.button!==0) return;
      event.preventDefault(); const p=point(event); drag.current={id:event.pointerId,x:p.x,y:p.y}; setRect(null); event.currentTarget.setPointerCapture(event.pointerId);
    }} onPointerMove={event=>{
      const start=drag.current;if (!start || start.id!==event.pointerId) return;
      const p=point(event);setRect(normalizeRegion(start,p,p));
    }} onPointerUp={event=>{
      const start=drag.current;if (!start || start.id!==event.pointerId) return;
      const p=point(event), next=normalizeRegion(start,p,p); drag.current=null; setRect(null);
      if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
      if (next && next.width*p.width>=6 && next.height*p.height>=6) onSelect(pageIndex,next);
    }} onPointerCancel={()=>{drag.current=null;setRect(null);}} onLostPointerCapture={()=>{drag.current=null;setRect(null);}}>
    {rect && <span className="pdf-region-outline" style={{left:`${rect.x*100}%`,top:`${rect.y*100}%`,width:`${rect.width*100}%`,height:`${rect.height*100}%`}}/>}
  </div>;
}

export function PdfRegionCoordinates({pageIndex,pageCount,busy,onPreview,onClose}: {pageIndex:number;pageCount:number;busy:boolean;onPreview(pageIndex:number,rect:RegionRect):void;onClose():void}) {
  const [page,setPage]=useState(String(pageIndex+1));
  const [coordinates,setCoordinates]=useState({x:'10',y:'10',width:'80',height:'35'});
  const [error,setError]=useState('');
  useEffect(()=>setPage(String(pageIndex+1)),[pageIndex]);
  return <section className="pdf-region-tools" aria-label="Select a PDF region">
    <div className="pdf-region-instruction"><strong>Select a region</strong><span>Drag a box on a page, or enter percentages below.</span><Button variant="quiet" onClick={onClose}>Done</Button></div>
    <form className="pdf-region-coordinates" onSubmit={event=>{
      event.preventDefault();const index=Number(page)-1;
      const next=regionFromPercent({x:Number(coordinates.x),y:Number(coordinates.y),width:Number(coordinates.width),height:Number(coordinates.height)});
      if (!Number.isInteger(index) || index<0 || index>=pageCount || Object.values(coordinates).some(value=>value.trim()==='') || !next) {setError('Choose a page and a region inside its boundaries. Left + width and top + height must be at most 100%.');return;}
      setError('');onPreview(index,next);
    }}>
      <label>Page<input aria-label="Region page" type="number" min={1} max={pageCount} step={1} value={page} onChange={event=>setPage(event.target.value)}/></label>
      {(['x','y','width','height'] as const).map(key=><label key={key}>{({x:'Left %',y:'Top %',width:'Width %',height:'Height %'})[key]}<input aria-label={`Region ${key} percent`} type="number" min={key==='width'||key==='height'?0.1:0} max={100} step="any" value={coordinates[key]} onChange={event=>setCoordinates(current=>({...current,[key]:event.target.value}))}/></label>)}
      <Button type="submit" disabled={busy}>{busy?'Preparing region…':'Preview region'}</Button>
      {error && <p role="alert">{error}</p>}
    </form>
  </section>;
}

export function PdfRegionPreview({region,onClose,onCapture}: {region:SelectedPdfRegion;onClose():void;onCapture(source:PdfRegionSource):void}) {
  const [extraction,setExtraction]=useState<PdfRegionSource['extraction']>(region.source.extraction);
  const [busy,setBusy]=useState(false), [error,setError]=useState(''), [progress,setProgress]=useState<OcrProgress|null>(null);
  const [confidence,setConfidence]=useState<number|null>(null);
  const abort=useRef<AbortController|null>(null);
  const live=useRef(true);
  useEffect(()=>{live.current=true;return()=>{live.current=false;abort.current?.abort();};},[]);
  const extract=async()=>{
    if (busy) return;
    const controller=new AbortController();abort.current=controller;setBusy(true);setError('');setProgress({label:'Preparing local English OCR…',fraction:0});
    try {
      const result=await extractLocalText(region.source.imageDataUrl,{signal:controller.signal,onProgress:next=>{if(live.current)setProgress(next);}});
      if (!live.current) return;
      setExtraction({status:'extracted',rawText:result.text,correctedText:result.text,engine:result.engine,language:result.language});setConfidence(result.confidence);
    } catch(reason) {
      if (!live.current) return;
      const message=reason instanceof Error?reason.message:'Local text extraction failed. The image can still be saved.';
      if (!(reason instanceof DOMException && reason.name==='AbortError')) setExtraction(current=>({...current,status:'failed',engine:'tesseract.js 7.0.0',language:'eng'}));
      setError(message);
    } finally {if(live.current){setBusy(false);setProgress(null);}abort.current=null;}
  };
  const oversize=extraction.correctedText.length>REGION_LIMITS.maxText;
  return <Drawer open onClose={()=>{abort.current?.abort();onClose();}} title="Capture a page region" id="pdf-region-preview" className="pdf-region-preview">
    <p className="pdf-region-source">{region.sourceTitle} · {region.locationLabel}</p>
    <div className="pdf-region-image"><img src={region.source.imageDataUrl} width={region.width} height={region.height} alt={`Selected region from ${region.locationLabel}`}/></div>
    <p className="muted small">The image and its source stay together. Nothing is sent online.{region.resized?' This crop was resized to stay within the local memory limit.':''}</p>
    <div className="pdf-region-ocr-actions"><Button disabled={busy} onClick={()=>void extract()}>Extract text locally</Button>{busy && <Button variant="quiet" onClick={()=>abort.current?.abort()}>Cancel extraction</Button>}</div>
    {busy && <div className="pdf-region-progress" role="status"><span>{progress?.label}</span><progress value={progress?.fraction??0} max={1}/></div>}
    {error && <p role="alert" className="error">{error}</p>}
    {(extraction.status==='extracted' || extraction.correctedText) && <>
      <label className="pdf-region-text-label" htmlFor="pdf-region-text">Extracted text · review and correct</label>
      <textarea id="pdf-region-text" rows={7} value={extraction.correctedText} onChange={event=>setExtraction(current=>({...current,correctedText:event.target.value}))} aria-describedby="pdf-region-text-help"/>
      <p id="pdf-region-text-help" className="muted small">OCR can make mistakes{confidence===null?'':` · engine confidence ${Math.round(confidence)}%`}. The original image and raw extraction are preserved separately.</p>
      {oversize && <p role="alert">Keep the reviewed passage to {REGION_LIMITS.maxText.toLocaleString()} characters, select a smaller area, or save the image without a text passage.</p>}
    </>}
    {!busy && !extraction.correctedText && <p className="muted small">You can save the image now and extract its text later. A compatible vision connection is not currently available.</p>}
    <div className="pdf-region-save-actions">
      <Button variant="primary" disabled={busy||oversize} onClick={()=>onCapture({...region.source,extraction})}>Add to story</Button>
      {(oversize || extraction.status==='failed') && <Button disabled={busy} onClick={()=>onCapture({...region.source,extraction:{...extraction,correctedText:''}})}>Save image without text</Button>}
      <Button variant="quiet" onClick={()=>{abort.current?.abort();onClose();}}>Back to page</Button>
    </div>
  </Drawer>;
}
