import {readFileSync,existsSync} from 'node:fs';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {buildLoreIndex,extractMentions,extractText} from '@nocturne/domain';
import {type Store} from '@nocturne/storage';
import {cleanupTempDirs,newStore,doc} from './helpers';
// CLI source lives outside the composite tests project's root. Vitest loads its TS runtime by URL.
interface DemoReport {projectId:string;created:boolean;chapters:number;scenes:number;wordCount:number;loreEntries:number;explicitMentions:number;resolvedMentions:number;entities:{title:string;mentions:number}[]}
const {prepareBloodforgerSource,seedBloodforgerProject}=await import(new URL('../../scripts/demo/bloodforger-project.ts',import.meta.url).href) as {
  prepareBloodforgerSource(raw:unknown):unknown;seedBloodforgerProject(store:Store,raw:unknown):Promise<DemoReport>
};

const stores:Store[]=[];
afterEach(()=>{vi.restoreAllMocks();for(const store of stores.splice(0))store.close();cleanupTempDirs();});
function fixture(){return{
  title:'Voyage of the Bloodforger',synopsis:'An original demo of conquest, a warning, and a petrified crew.',
  entities:[
    {key:'captain',type:'character',title:'Captain Ironhand',aliases:['Ironhand'],body:'Captain Ironhand commands Bloodforger and seeks Calypso.',tags:['crew']},
    {key:'ship',type:'object',title:'Bloodforger',aliases:['the Bloodforger'],body:'Bloodforger carries Captain Ironhand toward Calypso.',tags:['ship']},
    {key:'port',type:'place',title:'Calypso',aliases:[],body:'Calypso is a harbour raided by Captain Ironhand.',tags:['harbour']}
  ],
  chapters:Array.from({length:3},(_,c)=>({title:`Chapter ${c+1}`,scenes:Array.from({length:3},(_,s)=>({title:`Scene ${c+1}.${s+1}`,paragraphs:[`Captain Ironhand watched Calypso from the Bloodforger. Ironhand’s order carried across the water. ${'A quiet wave. '.repeat(c+s+1)}`]}))}))
};}
function world(){const {store}=newStore();stores.push(store);return store;}

describe('Bloodforger demonstration project',()=>{
  it('creates the exact hierarchy, explicit passage anchors, source text and fresh analytics without altering other work',async()=>{
    const store=world(),other=store.projects.create({title:'Keep my novel'}),before=store.documents.get(other.firstDocumentId);
    const source=fixture(),report=await seedBloodforgerProject(store,source);
    expect(report).toMatchObject({created:true,chapters:3,scenes:9,loreEntries:3,explicitMentions:36,derivedMentions:0,ambiguousMentions:0,unresolvedMentions:0,resolvedMentions:36,wordCountsState:'fresh',loreMentionsState:'fresh'});
    expect(report.wordCount).toBeGreaterThan(100);expect(store.projects.get(report.projectId).origin).toBe('demo');
    expect(store.documents.get(before.id)).toEqual(before);expect(store.projects.list()).toHaveLength(2);
    const docs=store.documents.outline(report.projectId),lore=store.lore.list(report.projectId),index=buildLoreIndex(lore);
    for(const chapter of docs.filter(item=>item.kind==='chapter')){
      expect(extractText(store.documents.get(chapter.id).editorJson)).toBe('');expect(docs.filter(item=>item.parentId===chapter.id)).toHaveLength(3);
    }
    const scenes=docs.filter(item=>item.kind==='scene');
    expect(scenes.map(item=>store.documents.get(item.id).derivedText)).toEqual(source.chapters.flatMap(chapter=>chapter.scenes.map(scene=>scene.paragraphs.join('\n'))));
    for(const scene of scenes){
      const record=store.documents.get(scene.id),found=extractMentions(record.editorJson,{documentId:record.id,revision:record.revision,deletedAt:null},index);
      expect(found.mentions).toHaveLength(4);expect(found.mentions.every(item=>item.kind==='explicit')).toBe(true);
      expect(store.links.list('document',scene.id)).toHaveLength(3);
      const evidence=store.mentionEvidence.resolve({projectId:report.projectId,mentionIds:found.mentions.map(item=>item.id)});
      expect(evidence.items.every(item=>item.resolution.state==='ok'&&item.target.kind==='passage')).toBe(true);
    }
    expect(report.entities.find(entity=>entity.title==='Captain Ironhand')?.mentions).toBe(18);
    expect(store.links.list('lore',lore.find(entity=>entity.title==='Captain Ironhand')!.id).some(link=>link.otherType==='lore')).toBe(true);
  });
  it('reuses its identity without overwriting an author edit or duplicating the graph',async()=>{
    const store=world(),source=fixture(),first=await seedBloodforgerProject(store,source),scene=store.documents.listByProject(first.projectId).find(item=>item.kind==='scene')!;
    store.documents.save({id:scene.id,expectedRevision:scene.revision,editorJson:doc('My own replacement.')});
    const edited=store.documents.get(scene.id),again=await seedBloodforgerProject(store,source);
    expect(again.created).toBe(false);expect(again.projectId).toBe(first.projectId);expect(store.projects.list()).toHaveLength(1);
    expect(store.documents.listByProject(first.projectId)).toHaveLength(12);expect(store.lore.list(first.projectId)).toHaveLength(3);expect(store.documents.get(scene.id)).toEqual(edited);
  });
  it('rejects malformed, ambiguous or unused entities before writing a project',async()=>{
    const store=world();
    const short=fixture();short.chapters.pop();await expect(seedBloodforgerProject(store,short)).rejects.toThrow('three chapters');
    const ambiguous=fixture();ambiguous.entities[2]!.aliases=['Ironhand'];await expect(seedBloodforgerProject(store,ambiguous)).rejects.toThrow('Ambiguous');
    const unused=fixture();unused.entities.push({key:'unseen',type:'object',title:'Unseen Compass',aliases:[],body:'An unused object.',tags:[]});await expect(seedBloodforgerProject(store,unused)).rejects.toThrow('no manuscript appearance');
    expect(store.projects.list()).toHaveLength(0);
  });
  it('rolls back the entire new graph when an existing storage operation fails',async()=>{
    const store=world(),create=store.documents.create.bind(store.documents);let scenes=0;
    vi.spyOn(store.documents,'create').mockImplementation(input=>{if(input.kind==='scene'&&++scenes===4)throw new Error('Injected import failure');return create(input);});
    await expect(seedBloodforgerProject(store,fixture())).rejects.toThrow('Injected import failure');
    expect(store.projects.list()).toHaveLength(0);expect(Number((store.db.prepare('SELECT count(*) AS n FROM lore_entries').get() as {n:number}).n)).toBe(0);
  });
  it('validates and imports the supplied novel source when present',async()=>{
    const path=new URL('../../scripts/demo/voyage-of-the-bloodforger.json',import.meta.url);
    if(!existsSync(path))return;
    const source=JSON.parse(readFileSync(path,'utf8')) as unknown;prepareBloodforgerSource(source);
    const report=await seedBloodforgerProject(world(),source);
    expect(report.chapters).toBe(3);expect(report.scenes).toBe(9);expect(report.wordCount).toBeGreaterThan(2000);
    expect(report.entities.every(entity=>entity.mentions>0)).toBe(true);expect(report.explicitMentions).toBe(report.resolvedMentions);
  });
});
