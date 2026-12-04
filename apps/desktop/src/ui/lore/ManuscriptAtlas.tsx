import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { LORE_TYPE_LABELS, mentionTextBlocks, orderManuscript, type ActRecord, type JournalTarget, type LoreEntry, type NotePlacementTarget, type OutlineItem } from '@nocturne/domain';
import { call } from '../app/api';

export type SummaryTarget = { kind:'act'|'document'; id:string };
export const journalTargetKey = (target:JournalTarget):string => JSON.stringify(target);
export const manuscriptTarget = (target:JournalTarget):NotePlacementTarget|null => target.kind==='section'?{kind:'section',id:target.id,blockId:target.blockId}:target.kind==='act'||target.kind==='document'?{kind:target.kind,id:target.id}:null;

/** A selection atlas. Its drop targets assign records; they never reorder the manuscript. */
export function ManuscriptAtlas({ projectId, outline, acts, lore, target, onSelect, onSummary, assigning, onAssign }: {
  projectId:string; outline:OutlineItem[]; acts:ActRecord[]; lore:LoreEntry[]; target:JournalTarget;
  onSelect(target:JournalTarget):void; onSummary(target:SummaryTarget,title:string):void;
  assigning:string|null; onAssign(target:NotePlacementTarget):void;
}) {
  const [lens,setLens]=useState<'manuscript'|'places'|'people'>('manuscript');
  const [query,setQuery]=useState('');
  const [expanded,setExpanded]=useState<Set<string>>(()=>new Set());
  const [sections,setSections]=useState<Record<string,{id:string;text:string}[]>>({});
  const [sectionError,setSectionError]=useState<Record<string,string>>({});
  const sectionRevisions=useRef<Record<string,number>>({});
  const mounted=useRef(true);
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;};},[]);
  useEffect(()=>setSections(current=>{
    const valid=Object.fromEntries(Object.entries(current).filter(([id])=>outline.some(doc=>doc.id===id&&doc.revision===sectionRevisions.current[id])));
    return Object.keys(valid).length===Object.keys(current).length?current:valid;
  }),[outline]);
  const entries=useMemo(()=>orderManuscript(outline,acts),[outline,acts]);
  const orderedDocs=entries.flatMap(item=>item.type==='doc'?[item.doc]:[]);
  const text=query.toLocaleLowerCase().trim();
  const matches=(title:string)=>!text||title.toLocaleLowerCase().includes(text);
  const toggle=(key:string)=>setExpanded(current=>{const next=new Set(current);next.has(key)?next.delete(key):next.add(key);return next;});
  const loadSections=async (doc:OutlineItem)=>{
    const key=`sections:${doc.id}`;
    toggle(key);
    if(sections[doc.id])return;
    try {
      const saved=await call('document:get',{id:doc.id});
      if(!mounted.current||saved.projectId!==projectId)return;
      sectionRevisions.current[doc.id]=saved.revision;
      setSections(current=>({...current,[doc.id]:mentionTextBlocks(saved.editorJson).filter(block=>block.idSource==='attr').map(block=>({id:block.blockId,text:block.text.trim()||'Empty paragraph'}))}));
      setSectionError(current=>({...current,[doc.id]:''}));
    }catch(reason){if(mounted.current)setSectionError(current=>({...current,[doc.id]:reason instanceof Error?reason.message:'Sections could not be loaded.'}));}
  };
  const choose=(next:JournalTarget)=>{
    const destination=manuscriptTarget(next);
    if(assigning&&destination)onAssign(destination);else if(!assigning)onSelect(next);
  };
  const selected=(next:JournalTarget)=>journalTargetKey(next)===journalTargetKey(target);
  const row=(next:JournalTarget,title:string,kind:string,level=0,summary?:SummaryTarget)=><button type="button" className="journal-atlas-row" style={{'--atlas-level':level} as CSSProperties}
    data-journal-target={manuscriptTarget(next)?JSON.stringify(next):undefined} aria-current={selected(next)?'true':undefined}
    disabled={!!assigning&&!manuscriptTarget(next)} onClick={()=>choose(next)}
    onMouseEnter={()=>{if(summary&&!assigning)onSummary(summary,title);}} onFocus={()=>{if(summary&&!assigning)onSummary(summary,title);}}>
    <span className="journal-atlas-kind">{kind}</span><span>{title}</span>{selected(next)&&<span className="journal-atlas-mark" aria-hidden="true">✦</span>}
  </button>;
  const docNode=(doc:OutlineItem,level:number):ReactNode=>{
    const scenes=orderedDocs.filter(item=>item.parentId===doc.id);
    const visible=matches(doc.title)||scenes.some(item=>matches(item.title));
    if(!visible)return null;
    const open=text!==''||expanded.has(doc.id);
    const sectionOpen=expanded.has(`sections:${doc.id}`);
    return <li key={doc.id} className="journal-atlas-node">
      <div className="journal-atlas-line"><button type="button" className="journal-atlas-expand" aria-label={`${open?'Collapse':'Expand'} ${doc.title}`} aria-expanded={open} onClick={()=>toggle(doc.id)}>{open?'−':'+'}</button>
        {row({kind:'document',id:doc.id},doc.title,doc.kind==='chapter'?'Chapter':'Scene',level,{kind:'document',id:doc.id})}</div>
      {open&&<ul>
        <li className="journal-atlas-sections"><button type="button" className="journal-section-toggle" aria-expanded={sectionOpen} onClick={()=>void loadSections(doc)}>{sectionOpen?'−':'+'} Paragraphs &amp; headings</button>
          {sectionOpen&&<ul>{sectionError[doc.id]?<li><p role="alert" className="error small">{sectionError[doc.id]}</p></li>:!sections[doc.id]?<li><p role="status" className="muted small">Opening sections…</p></li>:sections[doc.id]!.length===0?<li><p className="muted small">No saved paragraph identifiers yet.</p></li>:sections[doc.id]!.map((block,index)=><li key={block.id}>{row({kind:'section',id:doc.id,blockId:block.id},`${index+1}. ${block.text.slice(0,90)}`,'¶',level+1)}</li>)}</ul>}
        </li>
        {scenes.map(scene=>docNode(scene,level+1))}
      </ul>}
    </li>;
  };
  const roots=entries.flatMap<ReactNode>(entry=>{
    if(entry.type==='doc')return entry.doc.kind==='chapter'&&entry.act===null?[docNode(entry.doc,0)]:[];
    const act=entry.act;
    const chapters=entries.flatMap(item=>item.type==='doc'&&item.act?.id===act.id&&item.doc.kind==='chapter'?[item.doc]:[]);
    if(!matches(act.title)&&!chapters.some(chapter=>matches(chapter.title)||orderedDocs.some(scene=>scene.parentId===chapter.id&&matches(scene.title))))return [];
    const open=text!==''||expanded.has(act.id);
    return [<li key={act.id} className="journal-atlas-node journal-atlas-act"><div className="journal-atlas-line"><button type="button" className="journal-atlas-expand" aria-expanded={open} aria-label={`${open?'Collapse':'Expand'} ${act.title}`} onClick={()=>toggle(act.id)}>{open?'−':'+'}</button>
      {row({kind:'act',id:act.id},act.title,'Act',0,{kind:'act',id:act.id})}</div>{open&&<ul>{chapters.map(chapter=>docNode(chapter,1))}{chapters.length===0&&<li className="muted small">No chapters in this act.</li>}</ul>}</li>];
  });
  const entities=lore.filter(entry=>lens==='places'?entry.type==='place':entry.type!=='place').filter(entry=>matches(entry.title));
  return <nav className="manuscript-atlas" aria-label="Manuscript Atlas" aria-describedby={assigning?'journal-assignment-instruction':undefined}>
    <div className="journal-page-caption"><span aria-hidden="true">Ⅰ</span> Manuscript Atlas</div>
    <h2>A place for every thread</h2>
    <p className="journal-atlas-intro">Follow your manuscript, or find a familiar soul.</p>
    <div className="journal-atlas-lenses" role="group" aria-label="Atlas view">{(['manuscript','places','people'] as const).map(item=><button key={item} type="button" aria-pressed={lens===item} onClick={()=>setLens(item)}>{({manuscript:'Manuscript',places:'Places',people:'Lore'})[item]}</button>)}</div>
    <label className="sr-only" htmlFor="journal-atlas-search">Find in the atlas</label><input id="journal-atlas-search" type="search" value={query} placeholder="Find a chapter or name…" onChange={event=>setQuery(event.target.value)}/>
    <div className="journal-atlas-top">{row({kind:'all'},'All project','∞')}{row({kind:'unassigned'},'Unassigned','○')}</div>
    {assigning&&<span id="journal-assignment-instruction" style={{position:'absolute',width:1,height:1,padding:0,margin:-1,overflow:'hidden',clipPath:'inset(50%)',whiteSpace:'nowrap',border:0}}>Assign “{assigning}”: choose an act, chapter, scene or paragraph. Escape cancels.</span>}
    <ul className="journal-atlas-tree">{lens==='manuscript'?roots:entities.map(entry=><li key={entry.id}>{row({kind:'lore',id:entry.id},entry.title,LORE_TYPE_LABELS[entry.type])}</li>)}</ul>
    {lens==='manuscript'&&roots.length===0&&<p className="journal-empty-note">{query?'No matching manuscript titles.':'Your atlas begins when you add a chapter.'}</p>}
    {lens!=='manuscript'&&entities.length===0&&<p className="journal-empty-note">{query?'No matching entries.':`No ${lens==='places'?'places':'lore entries'} established yet.`}</p>}
    <div className="journal-atlas-foot"><span className="journal-compass" aria-hidden="true">✥</span><p>Drop a journal card on a manuscript destination to plan a use.</p></div>
  </nav>;
}
