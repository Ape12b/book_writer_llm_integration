import {randomUUID} from 'node:crypto';
import {deflateSync} from 'node:zlib';
import {join} from 'node:path';
import {existsSync,readdirSync} from 'node:fs';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {parseCaptureRequest,type CaptureRequest,type CapturePdfRegionSource} from '@nocturne/domain';
import {openStore,restoreBackup} from '@nocturne/storage';
import {cleanupTempDirs,doc,expectAppError,newStore,tempDir} from './helpers';

afterEach(() => {vi.restoreAllMocks();cleanupTempDirs();});

function pngChunk(kind:string,data:Buffer):Buffer {
    const out = Buffer.alloc(data.length+12);out.writeUInt32BE(data.length);out.write(kind,4,'ascii');data.copy(out,8);
    let crc=0xffffffff;
    for (const n of out.subarray(4,out.length-4)) {crc^=n;for(let b=0;b<8;b++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}
    out.writeUInt32BE((crc^0xffffffff)>>>0,out.length-4);return out;
}
function png(width=2,height=2):string {
  const header=Buffer.alloc(13);header.writeUInt32BE(width);header.writeUInt32BE(height,4);header[8]=8;header[9]=6;
  const scan=Buffer.alloc((width*4+1)*height,255);for(let y=0;y<height;y++)scan[y*(width*4+1)]=0;
  return 'data:image/png;base64,'+Buffer.concat([Buffer.from('89504e470d0a1a0a','hex'),pngChunk('IHDR',header),pngChunk('IDAT',deflateSync(scan)),pngChunk('IEND',Buffer.alloc(0))]).toString('base64');
}
const pngMetadata=(dataUrl:string,kind:string,data:Buffer):string=>{
  const bytes=Buffer.from(dataUrl.split(',')[1]!,'base64');
  return 'data:image/png;base64,'+Buffer.concat([bytes.subarray(0,33),pngChunk(kind,data),bytes.subarray(33)]).toString('base64');
};

function world() {
  const w=newStore();
  const sourceProject=w.store.projects.create({title:'Source manuscript'});
  const targetProject=w.store.projects.create({title:'Destination novel'});
  const bookId=randomUUID(),sourceId=randomUUID();
  w.store.files.writeAtomic('originals/test/source.pdf','PDF source fixture');
  w.store.library.createImported({itemId:bookId,sourceId,title:'Old classic',author:'Public domain author',format:'pdf',contentHash:'c'.repeat(64),originalName:'source.pdf',managedPath:'originals/test/source.pdf',mediaType:'application/pdf',byteSize:18,originalModifiedAt:null,metadata:{notices:[]}});
  const source:CapturePdfRegionSource={kind:'pdf-region',bookId,bookRevision:1,contentHash:'c'.repeat(64),locator:{v:1,kind:'pdf',sourceId,sourceRevision:1,pageIndex:1,pageCount:3,offset:.2,quote:''},rect:{x:.1,y:.2,width:.5,height:.4},rotation:90,imageDataUrl:png(),extraction:{status:'pending',rawText:'',correctedText:'',engine:null,language:null}};
  const request=(over:Partial<CaptureRequest>={}):CaptureRequest=>({projectId:targetProject.project.id,title:'A reference',body:'My own reading of the scene',adaptation:'Use a similar emotional reversal',tags:['reference'],source,idempotencyKey:randomUUID(),...over});
  return {...w,sourceProject,targetProject,bookId,sourceId,source,request};
}

describe('structured notes and destinations',()=>{
  it('finds ideas by linked character/event labels, tags and adaptations without reading linked private bodies',()=>{
    const w=world(),projectId=w.targetProject.project.id;
    const note=w.store.notes.create({projectId,title:'A turning point',body:'Let the audience expect a rescue.',adaptation:'Reverse the expectation at dawn.',tags:['suspense']});
    const character=w.store.lore.create({projectId,type:'character',title:'Captain Lenora',body:'A private biography must not enter note retrieval.'});
    const event=w.store.lore.create({projectId,type:'event',title:'The mutiny at midnight',body:'Private event details.'});
    w.store.links.add({type:'note',id:note.id},{type:'lore',id:character.id},'emotional pivot');
    w.store.links.add({type:'note',id:note.id},{type:'lore',id:event.id});
    for(const query of ['Lenora','mutiny','emotional pivot','suspense','dawn']) expect(w.store.notes.list(projectId,{query}).map(n=>n.id)).toContain(note.id);
    expect(w.store.notes.searchText(note.id)).toContain('Character: Captain Lenora');
    expect(w.store.notes.searchText(note.id)).toContain('Event: The mutiny at midnight');
    expect(w.store.notes.searchText(note.id)).not.toContain('private biography');
    expect(w.store.notes.searchText(note.id)).not.toContain('Private event details');
    expect(w.store.notePlacements.list(note.id)).toEqual([]);w.store.close();
  });
  it('invalidates note retrieval on reference edits, removal, renaming and restoration',()=>{
    const w=world(),projectId=w.targetProject.project.id,note=w.store.notes.create({projectId,title:'Idea'});
    const character=w.store.lore.create({projectId,type:'character',title:'Mina'});
    const rev=()=>w.store.notes.get(note.id).revision;
    let before=rev();const [link]=w.store.links.add({type:'note',id:note.id},{type:'lore',id:character.id},'old relationship');expect(rev()).toBeGreaterThan(before);
    before=rev();w.store.db.prepare('UPDATE entity_links SET label=? WHERE id=?').run('new relationship',link!.id);expect(rev()).toBeGreaterThan(before);
    expect(w.store.notes.list(projectId,{query:'new relationship'})).toHaveLength(1);
    before=rev();w.store.lore.update(character.id,character.revision,{title:'Mina Harker'});expect(rev()).toBeGreaterThan(before);
    expect(w.store.notes.searchText(note.id)).toContain('Mina Harker');
    before=rev();w.store.lore.softDelete(character.id);expect(rev()).toBeGreaterThan(before);expect(w.store.notes.list(projectId,{query:'Harker'})).toEqual([]);
    before=rev();w.store.lore.restore(character.id);expect(rev()).toBeGreaterThan(before);expect(w.store.notes.list(projectId,{query:'Harker'})).toHaveLength(1);
    before=rev();w.store.links.remove(link!.id);expect(rev()).toBeGreaterThan(before);expect(w.store.notes.searchText(note.id)).not.toContain('Harker');w.store.close();
  });
  it('updates document and related-note reference labels without recursive revision changes',()=>{
    const w=world(),projectId=w.targetProject.project.id;
    const note=w.store.notes.create({projectId,title:'First idea'}),related=w.store.notes.create({projectId,title:'Second idea'});
    w.store.links.add({type:'note',id:note.id},{type:'note',id:related.id});
    const old=w.store.notes.get(note.id).revision;
    w.store.notes.update(related.id,w.store.notes.get(related.id).revision,{title:'Revised scenario'});
    expect(w.store.notes.get(note.id).revision).toBe(old+1);expect(w.store.notes.searchText(note.id)).toContain('Revised scenario');
    w.store.links.add({type:'note',id:note.id},{type:'document',id:w.targetProject.firstDocumentId});
    const before=w.store.notes.get(note.id).revision;
    w.store.documents.rename(w.targetProject.firstDocumentId,'The opening betrayal');
    expect(w.store.notes.get(note.id).revision).toBeGreaterThan(before);expect(w.store.notes.list(projectId,{query:'betrayal'})).toHaveLength(1);w.store.close();
  });
  it('keeps legacy notes and restores adaptation through the existing draft journal',()=>{
    const w=world(),id=w.targetProject.project.id;
    const note=w.store.notes.create({projectId:id,title:'Legacy note',body:'Interpretation'});
    expect(note.adaptation).toBe('');
    const saved=w.store.recordDrafts.saveNote(note.id,note.revision,{adaptation:'Turn dread into anticipation'});
    expect(saved.body).toBe('Interpretation');expect(saved.adaptation).toBe('Turn dread into anticipation');
    expect(w.store.notes.list(id,{query:'anticipation'})).toHaveLength(1);
    w.store.close();const reopened=openStore(w.dir);expect(reopened.notes.get(note.id).adaptation).toBe(saved.adaptation);reopened.close();
  });
  it('assigns an idea in its destination project and preserves renamed/deleted destinations',async()=>{
    const w=world();const note=w.store.notes.create({projectId:w.targetProject.project.id,title:'Idea'});
    const act=w.store.acts.create(w.targetProject.project.id,'Act One');
    const placement=w.store.notePlacements.add(note.id,{kind:'act',id:act.id});
    expect(w.store.notePlacements.add(note.id,{kind:'act',id:act.id}).id).toBe(placement.id);
    const rev=w.store.notes.get(note.id).revision;
    const renamed=w.store.acts.rename(act.id,act.revision,'The Reckoning');
    expect(w.store.notes.get(note.id).revision).toBeGreaterThan(rev);
    expect(w.store.notePlacements.list(note.id)[0]).toMatchObject({targetTitle:'The Reckoning',state:'ok'});
    expect(w.store.notes.searchText(note.id)).toContain('The Reckoning');
    await expectAppError(()=>w.store.notePlacements.add(note.id,{kind:'document',id:w.sourceProject.firstDocumentId}),'VALIDATION');
    w.store.acts.delete(act.id,renamed.revision);
    expect(w.store.notePlacements.list(note.id)[0]).toMatchObject({state:'deleted',targetTitle:'The Reckoning'});
    w.store.notePlacements.remove(placement.id);expect(w.store.notePlacements.list(note.id)).toEqual([]);w.store.close();
  });
  it('flags a section whose stable block was removed without deleting the idea',()=>{
    const w=world(),document=w.store.documents.get(w.targetProject.firstDocumentId),content=doc('A precise section');
    const receipt=w.store.documents.save({id:document.id,expectedRevision:document.revision,editorJson:content});
    const note=w.store.notes.create({projectId:w.targetProject.project.id,title:'Placed idea'});
    w.store.notePlacements.add(note.id,{kind:'section',id:document.id,blockId:content.content[0]!.attrs!.id as string});
    w.store.documents.save({id:document.id,expectedRevision:receipt.revision,editorJson:doc('Replacement section')});
    expect(w.store.notePlacements.list(note.id)[0]!.state).toBe('missing');expect(w.store.notes.get(note.id).title).toBe('Placed idea');w.store.close();
  });
});

describe('PDF region provenance and managed attachments',()=>{
  it('accepts ordinary canvas PNG and fixed-size colour metadata, while refusing compressed ancillary payloads',async()=>{
    const w=world();
    const plain=w.store.capture.saveIdea(w.request());expect(w.store.capture.attachment(plain.note.id)!.width).toBe(2);
    const standard=pngMetadata(pngMetadata(w.source.imageDataUrl,'sRGB',Buffer.from([0])),'gAMA',Buffer.from([0,0,177,143]));
    const supported=w.store.capture.saveIdea(w.request({source:{...w.source,imageDataUrl:standard}}));expect(w.store.capture.attachment(supported.note.id)!.dataUrl).toBe(standard);
    for(const kind of ['iCCP','zTXt','iTXt']) {
      const imageDataUrl=pngMetadata(w.source.imageDataUrl,kind,Buffer.concat([Buffer.from('profile\0\0'),deflateSync(Buffer.from('compressed metadata'))]));
      await expectAppError(()=>w.store.capture.saveIdea(w.request({source:{...w.source,imageDataUrl}})),'VALIDATION');
    }
    await expectAppError(()=>w.store.capture.saveIdea(w.request({source:{...w.source,imageDataUrl:pngMetadata(w.source.imageDataUrl,'sRGB',Buffer.alloc(10))}})),'VALIDATION');
    expect(w.store.notes.list(w.targetProject.project.id)).toHaveLength(2);w.store.close();
  });
  it('saves image-only captures offline, survives source removal and backup/restore, and never grants model access',()=>{
    const w=world(),fetch=vi.spyOn(globalThis,'fetch');
    const result=w.store.capture.saveIdea(w.request());
    const image=w.store.capture.attachment(result.note.id)!;
    expect(image).toMatchObject({mimeType:'image/png',width:2,height:2,dataUrl:w.source.imageDataUrl});
    expect(result.provenance).toMatchObject({kind:'pdf-region',reading:{quote:'',bookId:w.bookId},region:{rotation:90,extraction:{status:'pending'}}});
    expect(fetch).not.toHaveBeenCalled();
    expect(w.store.db.prepare('SELECT count(*) AS n FROM source_grants').get()).toMatchObject({n:0});
    w.store.library.remove(w.bookId,'catalog');
    expect(w.store.capture.provenance(result.note.id)!.reading!.state).toBe('missing');
    expect(w.store.capture.attachment(result.note.id)!.sha256).toBe(image.sha256);
    const backup=join(tempDir(),'backup');w.store.backup(backup);w.store.close();
    const restored=join(tempDir(),'restored');restoreBackup(backup,restored);const again=openStore(restored);
    expect(again.capture.attachment(result.note.id)).toEqual(image);expect(again.notes.get(result.note.id).adaptation).toBe('Use a similar emotional reversal');again.close();
  });
  it('keeps OCR evidence separate from personal fields and refuses changed source/reused keys',async()=>{
    const w=world(),request=w.request({source:{...w.source,extraction:{status:'extracted',rawText:'a garbled 0riginal',correctedText:'a corrected original',engine:'tesseract.js',language:'eng'}}});
    const first=w.store.capture.saveIdea(request);expect(w.store.capture.saveIdea(request).created).toBe(false);
    const changed=w.store.recordDrafts.saveNote(first.note.id,first.note.revision,{body:'Changed interpretation',adaptation:'Changed adaptation'});
    expect(changed.body).toBe('Changed interpretation');expect(w.store.capture.provenance(first.note.id)!.reading!.quote).toBe('a corrected original');
    expect(w.store.capture.provenance(first.note.id)!.region!.extraction.rawText).toBe('a garbled 0riginal');
    expect(w.store.notes.searchText(first.note.id)).not.toContain('garbled');expect(w.store.notes.searchText(first.note.id)).not.toContain('corrected original');
    await expectAppError(()=>w.store.capture.saveIdea({...request,adaptation:'Different retry'}),'CONFLICT');
    w.store.db.prepare('UPDATE source_files SET source_revision=2 WHERE id=?').run(w.sourceId);
    await expectAppError(()=>w.store.capture.saveIdea(w.request()),'CONFLICT');w.store.close();
  });
  it('rolls back note, destination and newly written crop on attachment-transaction failure',()=>{
    const w=world(),act=w.store.acts.create(w.targetProject.project.id,'Act One');
    w.store.db.exec("CREATE TRIGGER fail_capture_details BEFORE INSERT ON note_capture_details BEGIN SELECT RAISE(ABORT,'injected capture error'); END");
    expect(()=>w.store.capture.saveIdea(w.request({placements:[{kind:'act',id:act.id}]}))).toThrow(/injected capture error/);
    expect(w.store.notes.list(w.targetProject.project.id)).toEqual([]);
    expect(w.store.db.prepare('SELECT count(*) AS n FROM note_provenance').get()).toMatchObject({n:0});
    expect(w.store.db.prepare('SELECT count(*) AS n FROM note_placements').get()).toMatchObject({n:0});
    expect(readdirSync(w.store.files.resolve('originals'))).toEqual(['test']);w.store.close();
  });
  it('rejects outside rectangles, image bombs, corrupt PNG bytes and arbitrary attachment paths',async()=>{
    const w=world();
    await expectAppError(()=>w.store.capture.saveIdea(w.request({source:{...w.source,rect:{x:.9,y:0,width:.5,height:.2}}})),'VALIDATION');
    await expectAppError(()=>w.store.capture.saveIdea(w.request({source:{...w.source,imageDataUrl:png(4096,1).replace('data:image/png','data:image/jpeg')}})),'VALIDATION');
    const corrupt=w.source.imageDataUrl.slice(0,-12)+'AAAAAAAAAAAA';
    await expectAppError(()=>w.store.capture.saveIdea(w.request({source:{...w.source,imageDataUrl:corrupt}})),'VALIDATION');
    const ok=w.store.capture.saveIdea(w.request());
    w.store.db.prepare("UPDATE note_capture_details SET attachment_path='../outside.png' WHERE note_id=?").run(ok.note.id);
    await expectAppError(()=>w.store.capture.attachment(ok.note.id),'STORAGE');expect(w.store.notes.get(ok.note.id)).toBeDefined();w.store.close();
  });
});

describe('authored manuscript capture',()=>{
  it('captures into another project, checks revision and text, and retains source after deletion',async()=>{
    const w=world(),original=w.store.documents.get(w.sourceProject.firstDocumentId),content=doc('The original passage has emotional significance.');
    const revision=w.store.documents.save({id:original.id,expectedRevision:original.revision,editorJson:content}).revision;
    const source={kind:'manuscript' as const,documentId:original.id,documentRevision:revision,blockId:content.content[0]!.attrs!.id as string,quote:'The original passage has emotional significance.',prefix:'',suffix:''};
    const capture=w.store.capture.saveIdea(w.request({source}));
    expect(capture.note.projectId).toBe(w.targetProject.project.id);expect(capture.provenance.manuscript).toMatchObject({projectId:w.sourceProject.project.id,state:'ok',quote:source.quote});
    await expectAppError(()=>w.store.capture.saveIdea(w.request({source:{...source,quote:'An invented quote'}})),'CONFLICT');
    w.store.documents.save({id:original.id,expectedRevision:revision,editorJson:doc('Changed later')});
    await expectAppError(()=>w.store.capture.saveIdea(w.request({source})),'CONFLICT');
    expect(w.store.capture.provenance(capture.note.id)!.manuscript!.state).toBe('stale');
    w.store.documents.softDelete(original.id);expect(w.store.capture.provenance(capture.note.id)!.manuscript).toMatchObject({state:'missing',quote:source.quote});w.store.close();
  });
  it('rejects oversized corrected text instead of cutting it and accepts image-only fallback with raw evidence',()=>{
    const w=world();const extraction={...w.source.extraction,rawText:'x'.repeat(9000),correctedText:'x'.repeat(9000)};
    expect(()=>parseCaptureRequest(w.request({source:{...w.source,extraction}}))).toThrow(/8,000/);
    const saved=w.store.capture.saveIdea(w.request({source:{...w.source,extraction:{...extraction,correctedText:''}}}));
    expect(saved.provenance.region!.extraction.rawText).toHaveLength(9000);expect(saved.provenance.reading!.quote).toBe('');w.store.close();
  });
});
