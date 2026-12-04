import {readFileSync,writeFileSync,mkdtempSync,rmSync} from 'node:fs';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash} from 'node:crypto';
import {ImportService,EpubService,DocxService,convertDocx,ZipArchive} from '@nocturne/documents';
import {openStore} from '@nocturne/storage';

export async function verify() {
  const root=resolve('sample-books'),manifest=JSON.parse(readFileSync(join(root,'manifest.json'),'utf8'));
  const dir=mkdtempSync(join(tmpdir(),'plunder-classics-import-'));
  const store=openStore(join(dir,'data'));
  const report:{files:unknown[];totalImported:number;userLibraryChanged:boolean;docxPagination:string}={files:[],totalImported:0,userLibraryChanged:false,docxPagination:'Bundled render_docx.py was attempted, but bundled LibreOffice/soffice.exe is unavailable. Native DOCX conversion and content checks pass; Word pagination is not claimed.'};
  try {
    const importer=new ImportService(store);
    for(const book of manifest.books) {
      for(const item of book.files.filter((f:any)=>['epub','pdf','docx'].includes(f.format))) {
        const path=join(root,item.path),bytes=readFileSync(path),sha=createHash('sha256').update(bytes).digest('hex');
        if(sha!==item.sha256)throw new Error(`Checksum mismatch: ${item.path}`);
        const [job]=importer.start([path]);await importer.whenIdle();
        const completed=importer.list().find(j=>j.id===job!.id)!;
        if(completed.state!=='succeeded')throw new Error(`Import failed: ${item.path}: ${JSON.stringify(completed.failure)}`);
        const record:any={path:item.path,format:item.format,importState:completed.state,sha256:sha,bytes:bytes.length};
        if(item.format==='epub') {
          const entry=store.library.list({kind:'imported'}).find(e=>e.source?.contentHash===sha)!;
          const s=store.reader.source(entry.id),service=new EpubService();
          const extraction=await service.extractSections(path,{itemId:entry.id,sourceId:s.sourceId,sourceRevision:s.sourceRevision,title:s.title,author:s.author});
          const all=extraction.sections.flatMap(s=>s.blocks.map(b=>b.text)).join('\n');
          if(all.length<100_000||!all.includes('Project Gutenberg'))throw new Error(`Incomplete EPUB content: ${item.path}`);
          record.sections=extraction.sectionCount;record.extractedCharacters=all.length;record.licencePresent=all.includes('Project Gutenberg');
        }
        if(item.format==='docx') {
          const converted=await convertDocx(path),zip=ZipArchive.open(path);
          try {
            const xml=zip.readText('word/document.xml');
            if(converted.report.counts.words<20_000||!xml.includes('Project Gutenberg'))throw new Error(`Incomplete DOCX content: ${item.path}`);
            record.words=converted.report.counts.words;record.headings=converted.report.counts.headings;record.paragraphs=converted.report.counts.paragraphs;record.licencePresent=true;record.notices=converted.report.notices;
          } finally {zip.close();}
          if(book.slug==='alice-in-wonderland') {
            const document=await new DocxService().open(path,{itemId:'00000000-0000-4000-8000-000000000010',sourceId:'10000000-0000-4000-8000-000000000010',sourceRevision:1,title:book.title,author:book.author});
            writeFileSync(join(root,'verification/alice-docx.json'),JSON.stringify(document)+'\n');
            writeFileSync(join(root,'verification/alice-docx-source.json'),JSON.stringify({path:item.path,sha256:sha,bytes:bytes.length,reader:'Actual DocxService.open output',docxPagination:'Reading reflow only; no Word print-layout claim'},null,2)+'\n');
          }
        }
        report.files.push(record);report.totalImported++;
        console.log(`Verified ${item.path}`);
      }
    }
    const fixture=manifest.fixtures[0];const [scan]=importer.start([join(root,fixture.path)]);await importer.whenIdle();
    const state=importer.list().find(j=>j.id===scan!.id)!;
    if(state.state!=='succeeded')throw new Error('Image-only PDF fixture import failed');
    report.files.push({path:fixture.path,format:'pdf',fixture:true,importState:state.state});
    writeFileSync(join(root,'verification/import-report.json'),JSON.stringify(report,null,2)+'\n');
    console.log(`All ${report.totalImported} complete book files and OCR fixture imported into an isolated temporary store.`);
  } finally {store.close();rmSync(dir,{recursive:true,force:true});}
}
