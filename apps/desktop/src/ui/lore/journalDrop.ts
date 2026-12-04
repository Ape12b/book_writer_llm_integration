import { parseJournalTarget, type NotePlacementTarget } from '@nocturne/domain';

export interface JournalDropCandidate {
  target:unknown;
  rect:{left:number;right:number;top:number;bottom:number;width:number;height:number};
  disabled?:boolean;
}

/** Resolve visible destination geometry when a transient decorative layer wins elementFromPoint.
 * A record can only be assigned to a real manuscript destination, never an entity or navigation row. */
export function journalDropDestination(candidates:readonly JournalDropCandidate[],point:{x:number;y:number}):NotePlacementTarget|null {
  if(!Number.isFinite(point.x)||!Number.isFinite(point.y))return null;
  for(const candidate of candidates){
    const box=candidate.rect;
    if(candidate.disabled||box.width<=0||box.height<=0||point.x<box.left||point.x>=box.right||point.y<box.top||point.y>=box.bottom)continue;
    try{
      const target=parseJournalTarget(candidate.target);
      if(target.kind==='section')return {kind:'section',id:target.id,blockId:target.blockId};
      if(target.kind==='act'||target.kind==='document')return {kind:target.kind,id:target.id};
    }catch{/* An invalid or stale destination cannot be assigned. */}
  }
  return null;
}
