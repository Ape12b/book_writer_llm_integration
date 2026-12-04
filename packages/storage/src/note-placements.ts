import {randomUUID} from 'node:crypto';
import {AppError,isUuid,mentionTextBlocks,parseNotePlacementTarget,type EditorDoc,type NotePlacement,type NotePlacementTarget} from '@nocturne/domain';
import {all,get,now,run,transaction,type Db,type Row} from './db';

/** Small local destination relation. General entity links are deliberately not reinterpreted as placements. */
export class NotePlacementRepository {
  constructor(private readonly db:Db) {}
  private note(noteId:string) {
    if (!isUuid(noteId)) throw new AppError('VALIDATION','Invalid note');
    const note = get(this.db,'SELECT project_id,deleted_at FROM brainstorm_notes WHERE id=?',noteId);
    if (!note) throw new AppError('NOT_FOUND','Note not found');
    return note;
  }
  private target(target:NotePlacementTarget):{projectId:string;title:string;state:NotePlacement['state']}|null {
    if (target.kind === 'act') {
      const row = get(this.db,'SELECT project_id,title,deleted_at FROM acts WHERE id=?',target.id);
      return row ? {projectId:row.project_id as string,title:row.title as string,state:row.deleted_at ? 'deleted' : 'ok'} : null;
    }
    const row = get(this.db,'SELECT project_id,title,editor_json,deleted_at FROM documents WHERE id=?',target.id);
    if (!row) return null;
    let state:NotePlacement['state'] = row.deleted_at ? 'deleted' : 'ok';
    if (state === 'ok' && target.kind === 'section') {
      try { if (!mentionTextBlocks(JSON.parse(row.editor_json as string) as EditorDoc).some(block => block.blockId === target.blockId)) state = 'missing'; }
      catch { state = 'missing'; }
    }
    return {projectId:row.project_id as string,title:row.title as string,state};
  }
  private view(row:Row):NotePlacement {
    const target:NotePlacementTarget = {kind:row.target_kind as NotePlacementTarget['kind'],id:row.target_id as string,...(row.target_kind === 'section' ? {blockId:row.block_id as string} : {})};
    const current = this.target(target);
    return {id:row.id as string,noteId:row.note_id as string,projectId:row.project_id as string,target,
      targetTitle:current?.title ?? row.target_title as string,state:current?.state ?? 'missing',createdAt:row.created_at as string};
  }
  list(noteId:string):NotePlacement[] {
    this.note(noteId);
    return all(this.db,'SELECT * FROM note_placements WHERE note_id=? ORDER BY created_at,id',noteId).map(row => this.view(row));
  }
  add(noteId:string,raw:unknown):NotePlacement {
    const target = parseNotePlacementTarget(raw);
    return transaction(this.db,() => {
      const note = this.note(noteId);
      if (note.deleted_at) throw new AppError('NOT_FOUND','Restore this note before assigning it');
      const info = this.target(target);
      if (!info || info.state !== 'ok') throw new AppError('NOT_FOUND','This manuscript destination is unavailable');
      if (info.projectId !== note.project_id) throw new AppError('VALIDATION','Choose a destination in this note’s project');
      const existing = get(this.db,'SELECT * FROM note_placements WHERE note_id=? AND target_kind=? AND target_id=? AND block_id=?',noteId,target.kind,target.id,target.blockId ?? '');
      if (existing) return this.view(existing);
      if (this.list(noteId).length >= 50) throw new AppError('VALIDATION','Use at most 50 manuscript destinations');
      const id = randomUUID(),ts = now();
      run(this.db,'INSERT INTO note_placements(id,note_id,project_id,target_kind,target_id,block_id,target_title,created_at) VALUES (?,?,?,?,?,?,?,?)',id,noteId,note.project_id as string,target.kind,target.id,target.blockId ?? '',info.title,ts);
      this.touch(noteId,note.project_id as string,ts);
      return this.view(get(this.db,'SELECT * FROM note_placements WHERE id=?',id)!);
    });
  }
  remove(id:string):void {
    if (!isUuid(id)) throw new AppError('VALIDATION','Invalid destination');
    transaction(this.db,() => {
      const row = get(this.db,'SELECT * FROM note_placements WHERE id=?',id);
      if (!row) return;
      this.note(row.note_id as string);
      run(this.db,'DELETE FROM note_placements WHERE id=?',id);
      this.touch(row.note_id as string,row.project_id as string,now());
    });
  }
  private touch(noteId:string,projectId:string,ts:string):void {
    // Placement edits invalidate note retrieval just like an edit of the note body.
    run(this.db,'UPDATE brainstorm_notes SET updated_at=?,revision=revision+1 WHERE id=?',ts,noteId);
    run(this.db,'UPDATE projects SET updated_at=? WHERE id=?',ts,projectId);
  }
}
