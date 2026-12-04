import { useEffect, useState } from 'react';
import { mentionTextBlocks, type ActRecord, type NotePlacement, type NotePlacementTarget, type OutlineItem } from '@nocturne/domain';
import { call } from '../app/api';
import { message } from './shared';
import './note-placements.css';

const targetKey = (target: NotePlacementTarget) => `${target.kind}:${target.id}:${target.blockId ?? ''}`;
const kindLabel = (kind: NotePlacementTarget['kind']) => kind === 'act' ? 'Act' : kind === 'section' ? 'Section' : 'Chapter / scene';

/** The same project-scoped picker is used before capture and after a note is saved. */
export function NotePlacementPicker({ projectId, value, onChange, disabled = false, idPrefix = 'idea-placement' }: {
  projectId: string; value: NotePlacementTarget[]; onChange(targets: NotePlacementTarget[]): void; disabled?: boolean; idPrefix?: string;
}) {
  const [acts, setActs] = useState<ActRecord[]>([]);
  const [documents, setDocuments] = useState<OutlineItem[]>([]);
  const [kind, setKind] = useState<NotePlacementTarget['kind']>('document');
  const [targetId, setTargetId] = useState('');
  const [blockId, setBlockId] = useState('');
  const [blocks, setBlocks] = useState<{ id: string; text: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const [blocksLoading, setBlocksLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setActs([]); setDocuments([]); setTargetId(''); setBlockId(''); setBlocks([]); setError(null);
    if (!projectId) return;
    setLoading(true);
    void Promise.all([call('act:list', { projectId }), call('document:outline', { projectId })])
      .then(([nextActs, nextDocuments]) => { if (active) { setActs(nextActs); setDocuments(nextDocuments); } })
      .catch(e => { if (active) setError(message(e)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [projectId]);
  useEffect(() => {
    let active = true;
    setBlockId(''); setBlocks([]);
    if (kind !== 'section' || !targetId) { setBlocksLoading(false); return; }
    setBlocksLoading(true);
    void call('document:get', { id: targetId }).then(doc => {
      if (active && doc.projectId === projectId) setBlocks(mentionTextBlocks(doc.editorJson)
        .filter(block => block.idSource === 'attr')
        .map(block => ({ id: block.blockId, text: block.text.trim() || 'Empty paragraph' })));
    }).catch(e => { if (active) setError(message(e)); })
      .finally(() => { if (active) setBlocksLoading(false); });
    return () => { active = false; };
  }, [kind, targetId, projectId]);

  const options = kind === 'act' ? acts : documents;
  const target: NotePlacementTarget = { kind, id: targetId, ...(kind === 'section' ? { blockId } : {}) };
  const alreadyChosen = value.some(item => targetKey(item) === targetKey(target));
  const labelOf = (item: NotePlacementTarget) => {
    const title = (item.kind === 'act' ? acts : documents).find(option => option.id === item.id)?.title ?? 'Assigned destination';
    return `${title}${item.kind === 'section' ? ' · section' : ''}`;
  };
  return <div className="note-placement-picker">
    {error && <p role="alert" className="error small">Destinations could not be loaded: {error}</p>}
    <div className="note-placement-fields">
      <label htmlFor={`${idPrefix}-kind`}>Place in</label>
      <select id={`${idPrefix}-kind`} value={kind} disabled={disabled || !projectId} onChange={event => { setKind(event.target.value as NotePlacementTarget['kind']); setTargetId(''); }}>
        <option value="document">Chapter or scene</option><option value="act">Act</option><option value="section">Specific manuscript section</option>
      </select>
      <label htmlFor={`${idPrefix}-target`}>{kind === 'act' ? 'Act' : 'Chapter or scene'}</label>
      <select id={`${idPrefix}-target`} value={targetId} disabled={disabled || loading || !projectId} onChange={event => setTargetId(event.target.value)}>
        <option value="">{loading ? 'Loading destinations…' : 'Choose a destination…'}</option>
        {options.map(option => <option key={option.id} value={option.id}>{option.title}{'kind' in option ? ` (${option.kind})` : ''}</option>)}
      </select>
      {kind === 'section' && <><label htmlFor={`${idPrefix}-block`}>Section</label>
        <select id={`${idPrefix}-block`} value={blockId} disabled={disabled || blocksLoading || !targetId} onChange={event => setBlockId(event.target.value)}>
          <option value="">{blocksLoading ? 'Loading sections…' : 'Choose a paragraph or heading…'}</option>
          {blocks.map((block, index) => <option key={block.id} value={block.id}>{index + 1}. {block.text.slice(0, 110)}</option>)}
        </select>
        {targetId && !blocksLoading && blocks.length === 0 && <p className="muted small">This document has no saved sections with stable identifiers yet. Open and save it in the manuscript, or assign the whole chapter.</p>}
      </>}
      <button type="button" className="secondary" disabled={disabled || loading || !targetId || (kind === 'section' && !blockId) || alreadyChosen}
        onClick={() => { onChange([...value, target]); setTargetId(''); setBlockId(''); }}>Add assignment</button>
    </div>
    {value.length > 0 && <ul className="note-placement-pending" aria-label="Assignments to save">
      {value.map(item => <li key={targetKey(item)}><span>{labelOf(item)} <small>{kindLabel(item.kind)}</small></span>
        <button type="button" className="quiet" disabled={disabled} aria-label={`Remove assignment to ${labelOf(item)}`} onClick={() => onChange(value.filter(target => targetKey(target) !== targetKey(item)))}>Remove</button>
      </li>)}
    </ul>}
  </div>;
}

export function NotePlacementsPanel({ noteId, projectId, beforeChange, afterChange, onBusyChange, disabled = false }: {
  noteId: string; projectId: string; beforeChange?(): Promise<void>; afterChange?():Promise<void>; onBusyChange?(busy:boolean):void; disabled?:boolean;
}) {
  const [placements, setPlacements] = useState<NotePlacement[] | null>(null);
  const [pending, setPending] = useState<NotePlacementTarget[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    setPlacements(null); setPending([]); setError(null);
    void call('note:placements', { noteId }).then(next => { if (active) setPlacements(next); })
      .catch(e => { if (active) setError(message(e)); });
    return () => { active = false; };
  }, [noteId]);
  const apply = async () => {
    if (busy || disabled || pending.length === 0) return;
    setBusy(true); onBusyChange?.(true); setError(null);
    let changed = false;
    try {
      await beforeChange?.();
      // Each successful assignment is removed from the pending list, so retrying a later failure preserves the remaining work.
      for (const target of pending) {
        await call('note:place', { noteId, target });
        changed = true;
        setPending(current => current.filter(item => targetKey(item) !== targetKey(target)));
      }
      setPlacements(await call('note:placements', { noteId }));
    } catch (e) { setError(message(e)); setPlacements(await call('note:placements', { noteId }).catch(() => null)); }
    finally {
      if (changed) await afterChange?.().catch(e => setError(message(e)));
      setBusy(false); onBusyChange?.(false);
    }
  };
  const remove = async (placement: NotePlacement) => {
    if (busy || disabled) return;
    setBusy(true); onBusyChange?.(true); setError(null);
    let changed = false;
    try { await beforeChange?.(); await call('note:unplace', { placementId: placement.id }); changed = true; setPlacements(await call('note:placements', { noteId })); }
    catch (e) { setError(message(e)); } finally {
      if (changed) await afterChange?.().catch(e => setError(message(e)));
      setBusy(false); onBusyChange?.(false);
    }
  };
  return <section className="note-placements" aria-label="Manuscript assignments">
    <h3>Where this idea belongs</h3>
    {error && <p role="alert" className="error small">{error}</p>}
    {placements === null ? <p role="status" className="muted small">Loading assignments…</p>
      : placements.length === 0 ? <p className="muted small" data-testid="note-unassigned">Unassigned. Keep the idea here until its place becomes clear.</p>
        : <ul className="note-placement-saved" aria-label="Saved assignments">{placements.map(item => <li key={item.id} data-state={item.state}>
          <span>{item.targetTitle} <small>{kindLabel(item.target.kind)}{item.state !== 'ok' ? ` · ${item.state === 'deleted' ? 'deleted' : 'unavailable'}` : ''}</small></span>
          <button type="button" className="quiet" disabled={busy || disabled} aria-label={`Unassign ${item.targetTitle}`} onClick={() => void remove(item)}>Unassign</button>
        </li>)}</ul>}
    <details className="pp-disclosure"><summary>Assign to the manuscript</summary>
      <NotePlacementPicker projectId={projectId} value={pending} onChange={setPending} disabled={busy || disabled} idPrefix={`note-${noteId}`} />
      {pending.length > 0 && <button type="button" disabled={busy || disabled} onClick={() => void apply()}>{busy ? 'Saving…' : 'Save assignments'}</button>}
    </details>
    <p className="muted small">Characters and scenarios can be connected in the references below. Assignments do not copy or change manuscript text.</p>
  </section>;
}
