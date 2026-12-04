/** Geometry uses the displayed page after intrinsic PDF rotation. Normalized
 * rectangles remain stable when the reader zoom, display density or scroll changes. */
export interface RegionRect { x:number; y:number; width:number; height:number }
export const REGION_LIMITS = { maxPixels:4_000_000, maxImageBytes:4*1024*1024, maxRawText:200_000, maxText:8_000 } as const;
const clamp = (n:number, min=0, max=1):number => Math.min(max,Math.max(min,n));
export function normalizeRegion(a:{x:number;y:number}, b:{x:number;y:number}, size:{width:number;height:number}):RegionRect | null {
  if (![a.x,a.y,b.x,b.y,size.width,size.height].every(Number.isFinite) || size.width <= 0 || size.height <= 0) return null;
  const left=clamp(Math.min(a.x,b.x)/size.width), top=clamp(Math.min(a.y,b.y)/size.height);
  const right=clamp(Math.max(a.x,b.x)/size.width), bottom=clamp(Math.max(a.y,b.y)/size.height);
  if (right<=left || bottom<=top) return null;
  return { x:left, y:top, width:right-left, height:bottom-top };
}
export function validRegion(rect:RegionRect):boolean {
  return [rect.x,rect.y,rect.width,rect.height].every(Number.isFinite) && rect.x>=0 && rect.y>=0 && rect.width>0 && rect.height>0 && rect.x+rect.width<=1.000001 && rect.y+rect.height<=1.000001;
}
export function regionFromPercent(values:RegionRect):RegionRect | null {
  const rect={ x:values.x/100, y:values.y/100, width:values.width/100, height:values.height/100 };
  return validRegion(rect) ? rect : null;
}
export function cropGeometry(rect:RegionRect, canvas:{width:number;height:number}, maxPixels:number=REGION_LIMITS.maxPixels) {
  if (!validRegion(rect) || !Number.isInteger(canvas.width) || !Number.isInteger(canvas.height) || canvas.width<1 || canvas.height<1 || !Number.isFinite(maxPixels) || maxPixels<1) throw new Error('The selected page region is invalid.');
  const x=Math.min(canvas.width-1,Math.floor(rect.x*canvas.width)), y=Math.min(canvas.height-1,Math.floor(rect.y*canvas.height));
  const right=Math.min(canvas.width,Math.ceil((rect.x+rect.width)*canvas.width)), bottom=Math.min(canvas.height,Math.ceil((rect.y+rect.height)*canvas.height));
  const width=right-x, height=bottom-y;
  const scale=Math.min(1,Math.sqrt(maxPixels/(width*height)));
  return { x,y,width,height, outputWidth:Math.max(1,Math.floor(width*scale)), outputHeight:Math.max(1,Math.floor(height*scale)) };
}
export function pngDataBytes(dataUrl:string):Uint8Array {
  const prefix='data:image/png;base64,';
  if (!dataUrl.startsWith(prefix) || dataUrl.length>prefix.length+Math.ceil(REGION_LIMITS.maxImageBytes/3)*4) throw new Error('The region image is too large. Select a smaller area.');
  const encoded=dataUrl.slice(prefix.length);
  if (!encoded || !/^[A-Za-z0-9+/]*={0,2}$/.test(encoded) || encoded.length%4!==0) throw new Error('The region image is invalid.');
  const decoded=atob(encoded);
  if (decoded.length>REGION_LIMITS.maxImageBytes || decoded.length<33) throw new Error('The region image is invalid or too large.');
  const bytes=Uint8Array.from(decoded,character=>character.charCodeAt(0));
  if (![137,80,78,71,13,10,26,10].every((value,index)=>bytes[index]===value) || String.fromCharCode(...bytes.slice(12,16))!=='IHDR') throw new Error('The region is not a PNG image.');
  const view=new DataView(bytes.buffer), width=view.getUint32(16), height=view.getUint32(20);
  if (!width || !height || width*height>REGION_LIMITS.maxPixels) throw new Error('The region image exceeds the local OCR pixel limit.');
  return bytes;
}
