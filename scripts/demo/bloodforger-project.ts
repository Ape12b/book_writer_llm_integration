import { randomUUID } from 'node:crypto';
import {
  AppError, MAX_BODY, MAX_TITLE, buildLoreIndex, emptyEditorDoc, extractMentions, extractText,
  isLoreType, mentionNode, type EditorDoc, type EditorNode, type LoreIndex, type LoreType
} from '@nocturne/domain';
import { transaction, type Store } from '@nocturne/storage';

export const BLOODFORGER_DEMO_REQUEST_ID = 'prose-plunder:voyage-of-the-bloodforger:v1';
export interface BloodforgerEntity { key:string; type:LoreType; title:string; aliases:string[]; body:string; tags:string[] }
export interface BloodforgerSource {
  title:string; synopsis:string; entities:BloodforgerEntity[];
  chapters:{title:string; scenes:{title:string; paragraphs:string[]}[]}[];
}
export interface BloodforgerReport {
  projectId:string; title:string; created:boolean; chapters:number; scenes:number; wordCount:number;
  loreEntries:number; explicitMentions:number; derivedMentions:number; ambiguousMentions:number;
  unresolvedMentions:number; resolvedMentions:number; wordCountsState:string; loreMentionsState:string;
  entities:{id:string;title:string;type:LoreType;mentions:number;scenes:number;chapters:number}[];
  sceneBreakdown:{id:string;title:string;chapterId:string;wordCount:number;mentions:number}[];
}
const fail=(message:string):never=>{throw new AppError('VALIDATION',message);};
const text=(value:unknown,label:string,max:number):string=>{
  if(typeof value!=='string'||!value.trim()||value.length>max)fail(`Invalid ${label}.`);
  return value as string;
};
const strings=(value:unknown,label:string):string[]=>{
  if(!Array.isArray(value)||value.some(item=>typeof item!=='string'||!item.trim()||item.length>MAX_TITLE))fail(`Invalid ${label}.`);
  return value as string[];
};
const plainDoc=(paragraphs:string[]):EditorDoc=>({type:'doc',content:paragraphs.map(value=>({type:'paragraph',attrs:{id:randomUUID()},content:[{type:'text',text:value}]}))});
const extract=(doc:EditorDoc,index:LoreIndex)=>extractMentions(doc,{documentId:'demo-validation',revision:1,deletedAt:null},index);
/** Uses the application's Unicode, boundary, longest-match and ambiguity contract unchanged. */
function annotate(doc:EditorDoc,index:LoreIndex):{doc:EditorDoc;used:Set<string>} {
  const found=extract(doc,index);
  if(found.ambiguities.length)fail(`Ambiguous lore reference: ${found.ambiguities[0]!.matchedText}. Use a unique entity name.`);
  if(found.problems.length)fail('The demo has an invalid lore reference.');
  const used=new Set<string>();
  const content=doc.content.map(block=>{
    const value=block.content?.[0]?.text??'',nodes:EditorNode[]=[];
    const spans=found.mentions.filter(item=>item.anchor.blockId===block.attrs?.id).sort((a,b)=>a.anchor.start-b.anchor.start);
    let cursor=0;
    for(const item of spans){
      if(item.anchor.start>cursor)nodes.push({type:'text',text:value.slice(cursor,item.anchor.start)});
      nodes.push(mentionNode(item.target.loreId,item.matchedText));used.add(item.target.loreId);cursor=item.anchor.end;
    }
    if(cursor<value.length)nodes.push({type:'text',text:value.slice(cursor)});
    return{...block,content:nodes};
  });
  const annotated:EditorDoc={type:'doc',content},check=extract(annotated,index);
  if(extractText(annotated)!==extractText(doc)||check.ambiguities.length||check.problems.length||check.mentions.some(item=>item.kind!=='explicit'))fail('The demo could not preserve and annotate every entity reference.');
  return{doc:annotated,used};
}

/** Validate and prepare the entire source before opening a write transaction. */
export function prepareBloodforgerSource(raw:unknown){
  if(!raw||typeof raw!=='object')fail('A Bloodforger source is required.');
  const source=raw as BloodforgerSource;
  text(source.title,'project title',MAX_TITLE);text(source.synopsis,'synopsis',20_000);
  if(!Array.isArray(source.entities)||!source.entities.length||source.entities.length>100)fail('Supply 1 to 100 lore entities.');
  const keys=new Set<string>();
  for(const entity of source.entities){
    if(!entity||typeof entity.key!=='string'||!/^[a-z][a-z0-9-]{0,79}$/.test(entity.key)||keys.has(entity.key))fail('Lore entity keys must be unique.');
    keys.add(entity.key);if(!isLoreType(entity.type))fail('Invalid lore entity type.');
    text(entity.title,'lore title',MAX_TITLE);text(entity.body,'lore body',MAX_BODY);
    strings(entity.aliases,'lore aliases');strings(entity.tags,'lore tags');
  }
  if(!Array.isArray(source.chapters)||source.chapters.length!==3)fail('The demo requires exactly three chapters.');
  const index=buildLoreIndex(source.entities.map(entity=>({id:entity.key,title:entity.title,aliases:entity.aliases,deletedAt:null}))),allUsed=new Set<string>();
  const chapters=source.chapters.map(chapter=>{
    text(chapter.title,'chapter title',MAX_TITLE);
    if(!Array.isArray(chapter.scenes)||chapter.scenes.length!==3)fail('Each chapter requires exactly three scenes.');
    return{title:chapter.title,scenes:chapter.scenes.map(scene=>{
      text(scene.title,'scene title',MAX_TITLE);
      if(!Array.isArray(scene.paragraphs)||!scene.paragraphs.length||scene.paragraphs.length>500)fail('Each scene requires paragraphs.');
      for(const paragraph of scene.paragraphs)text(paragraph,'scene paragraph',MAX_BODY);
      const prepared=annotate(plainDoc(scene.paragraphs),index);for(const id of prepared.used)allUsed.add(id);
      return{title:scene.title,...prepared};
    })};
  });
  for(const entity of source.entities)if(!allUsed.has(entity.key))fail(`Lore entity has no manuscript appearance: ${entity.title}.`);
  const related=source.entities.map(entity=>({key:entity.key,used:annotate(plainDoc([entity.body]),index).used}));
  return{source,chapters,related};
}

function remap(doc:EditorDoc,ids:Map<string,string>):EditorDoc {
  const node=(value:EditorNode):EditorNode=>value.type==='loreMention'
    ?mentionNode(ids.get(String(value.attrs?.loreId))!,String(value.attrs?.text))
    :{...value,...(value.content?{content:value.content.map(node)}:{})};
  return{type:'doc',content:doc.content.map(node)};
}

export async function bloodforgerProjectReport(store:Store,projectId:string,created=false):Promise<BloodforgerReport>{
  await store.mentions.whenIdle();await store.mentions.rebuild(projectId,{mode:'all'});await store.mentions.whenIdle();
  await store.counts.rebuild(projectId,{mode:'all'});
  const project=store.projects.get(projectId),docs=store.documents.listByProject(projectId),counts=store.counts.wordCounts(projectId),mentions=store.mentions.loreMentions(projectId),lore=store.lore.list(projectId);
  let resolvedMentions=0;
  for(const entity of lore){
    let offset=0;
    while(true){
      const page=store.mentionEvidence.resolve({projectId,loreId:entity.id,kind:'all',offset,limit:200});
      resolvedMentions+=page.items.filter(item=>item.resolution.state==='ok'&&item.target.kind==='passage').length;
      offset+=page.items.length;if(!page.truncated||!page.items.length)break;
    }
  }
  return{
    projectId,title:project.title,created,chapters:docs.filter(doc=>doc.kind==='chapter').length,scenes:docs.filter(doc=>doc.kind==='scene').length,
    wordCount:counts.counts.projectWords,loreEntries:lore.length,explicitMentions:mentions.totals.explicit,derivedMentions:mentions.totals.derived,
    ambiguousMentions:mentions.totals.ambiguousSpans,unresolvedMentions:mentions.totals.unresolvedMentions,resolvedMentions,
    wordCountsState:counts.state,loreMentionsState:mentions.state,
    entities:mentions.entries.map(entry=>({id:entry.loreId,title:entry.title,type:entry.type,mentions:entry.total,scenes:entry.scenes,chapters:entry.chapters})),
    sceneBreakdown:docs.filter(doc=>doc.kind==='scene').map(doc=>({id:doc.id,title:doc.title,chapterId:doc.parentId!,wordCount:doc.wordCount,
      mentions:extractMentions(doc.editorJson,{documentId:doc.id,revision:doc.revision,deletedAt:null},buildLoreIndex(lore)).mentions.length}))
  };
}

/** Adds one explicit, local demo; never replaces or edits an existing project, including an edited earlier demo. */
export async function seedBloodforgerProject(store:Store,raw:unknown):Promise<BloodforgerReport>{
  const prepared=prepareBloodforgerSource(raw);
  const result=transaction(store.db,()=>{
    const prior=store.db.prepare('SELECT id,deleted_at FROM projects WHERE client_request_id=?').get(BLOODFORGER_DEMO_REQUEST_ID) as {id:string;deleted_at:string|null}|undefined;
    if(prior){if(prior.deleted_at)fail('The Bloodforger demo is in Removed items. Restore it instead of creating a duplicate.');return{projectId:prior.id,created:false};}
    const created=store.projects.create({title:prepared.source.title,author:'Prose & Plunder demo',synopsis:prepared.source.synopsis,origin:'demo',clientRequestId:BLOODFORGER_DEMO_REQUEST_ID}),projectId=created.project.id,ids=new Map<string,string>();
    for(const entity of prepared.source.entities){
      const entry=store.lore.create({projectId,type:entity.type,customType:'',title:entity.title,aliases:entity.aliases,body:entity.body,tags:entity.tags});ids.set(entity.key,entry.id);
    }
    prepared.chapters.forEach((chapter,index)=>{
      const chapterDoc=index===0?store.documents.save({id:created.firstDocumentId,expectedRevision:1,title:chapter.title,editorJson:emptyEditorDoc(randomUUID()),cause:'import'})
        :store.documents.create({projectId,kind:'chapter',parentId:null,title:chapter.title,editorJson:emptyEditorDoc(randomUUID())});
      for(const scene of chapter.scenes){
        const document=store.documents.create({projectId,kind:'scene',parentId:chapterDoc.id,title:scene.title,editorJson:remap(scene.doc,ids)});
        for(const key of scene.used)store.links.add({type:'lore',id:ids.get(key)!},{type:'document',id:document.id},'Appears in this scene');
      }
    });
    for(const relation of prepared.related)for(const key of relation.used)if(key!==relation.key)store.links.add({type:'lore',id:ids.get(relation.key)!},{type:'lore',id:ids.get(key)!},'Referenced in lore');
    return{projectId,created:true};
  });
  const report=await bloodforgerProjectReport(store,result.projectId,result.created);
  if(result.created&&(report.chapters!==3||report.scenes!==9||report.derivedMentions||report.ambiguousMentions||report.unresolvedMentions||report.resolvedMentions!==report.explicitMentions||report.wordCountsState!=='fresh'||report.loreMentionsState!=='fresh'))throw new Error('The demo was saved but its analytics need rebuilding. Rerun the importer to repair derived data.');
  return report;
}
