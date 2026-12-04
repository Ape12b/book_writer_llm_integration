import { useCallback, useEffect, useState } from 'react';
import type { LinkEndpointType, LinkView, PromotionTargetKind, PromotionView } from '@nocturne/domain';
import { call } from '../app/api';
import { message } from './shared';

interface Candidate { type: LinkEndpointType; id: string; title: string; kind: string }

const GROUP_TITLES: Record<LinkEndpointType, Partial<Record<LinkEndpointType, string>>> = {
  document: { lore: 'Story entities', note: 'Notes' },
  lore: { document: 'Appears in (evidence)', lore: 'Related lore', note: 'Notes' },
  note: { document: 'Scenes and chapters', lore: 'Lore', note: 'Related notes' }
};
const GROUP_ORDER: LinkEndpointType[] = ['document', 'lore', 'note'];

/**
 * Links of one record, as stored once and visible from both sides (so a backlink is the same row).
 * Adding and removing links are explicit actions; deleted targets stay listed and marked.
 */
export function LinksPanel({ projectId, type, id, allow, onOpen, compact, disabled = false, beforeChange, afterChange, onBusyChange }: {
  projectId: string;
  type: LinkEndpointType;
  id: string;
  /** Which kinds of record may be linked from here. */
  allow: LinkEndpointType[];
  onOpen(link: LinkView): void;
  compact?: boolean;
  disabled?: boolean;
  beforeChange?(other:{type:LinkEndpointType;id:string}):Promise<void>;
  afterChange?():Promise<void>;
  onBusyChange?(busy:boolean):void;
}) {
  const [links, setLinks] = useState<LinkView[] | null>(null);
  const [candidates, setCandidates] = useState<Candidate[]>([]);
  const [target, setTarget] = useState('');
  const [label, setLabel] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    const [l, lore, notes, outline] = await Promise.all([
      call('link:list', { type, id }),
      allow.includes('lore') ? call('lore:list', { projectId }) : Promise.resolve([]),
      allow.includes('note') ? call('note:list', { projectId }) : Promise.resolve([]),
      allow.includes('document') ? call('document:outline', { projectId }) : Promise.resolve([])
    ]);
    setLinks(l);
    setCandidates([
      ...outline.map((d): Candidate => ({ type: 'document', id: d.id, title: d.title, kind: d.kind === 'chapter' ? 'Chapter' : 'Scene' })),
      ...lore.map((e): Candidate => ({ type: 'lore', id: e.id, title: e.title, kind: e.type === 'custom' ? e.customType || 'Custom' : e.type[0]!.toUpperCase() + e.type.slice(1) })),
      ...notes.map((n): Candidate => ({ type: 'note', id: n.id, title: n.title, kind: 'Note' }))
    ]);
  }, [projectId, type, id, allow]);

  useEffect(() => {
    let cancelled = false;
    setLinks(null);
    setTarget('');
    setLabel('');
    void load().then(() => { if (!cancelled) setError(null); }).catch((e) => { if (!cancelled) setError(message(e)); });
    return () => { cancelled = true; };
  }, [load]);

  const linked = new Set((links ?? []).map((l) => `${l.otherType}:${l.otherId}`));
  const options = candidates.filter((c) =>
    !(c.type === type && c.id === id) && !linked.has(`${c.type}:${c.id}`) && !(type === 'document' && c.type === 'document'));

  async function add() {
    const c = candidates.find((x) => `${x.type}:${x.id}` === target);
    if (!c || busy || disabled) return;
    setBusy(true); onBusyChange?.(true);
    let changed = false;
    try {
      await beforeChange?.({type:c.type,id:c.id});
      setLinks(await call('link:add', { type, id, otherType: c.type, otherId: c.id, label }));
      changed = true;
      setTarget('');
      setLabel('');
      setError(null);
    } catch (e) { setError(message(e)); } finally {
      if (changed) await afterChange?.().catch(e => setError(message(e)));
      setBusy(false); onBusyChange?.(false);
    }
  }
  async function remove(l: LinkView) {
    if (busy || disabled) return;
    setBusy(true); onBusyChange?.(true);
    let changed = false;
    try {
      await beforeChange?.({type:l.otherType,id:l.otherId});
      await call('link:remove', { linkId: l.id });
      changed = true;
      setLinks(await call('link:list', { type, id }));
      setError(null);
    } catch (e) { setError(message(e)); } finally {
      if (changed) await afterChange?.().catch(e => setError(message(e)));
      setBusy(false); onBusyChange?.(false);
    }
  }

  const sel = `link-target-${type}`;
  return (
    <section className={compact ? 'links-panel compact' : 'links-panel'} aria-label="Links">
      <h3>{type === 'document' ? 'Linked story entities and notes' : 'Links and backlinks'}</h3>
      {error && <p role="alert" className="error">{error}</p>}
      {links === null ? <p className="muted" role="status">Loading links…</p> : links.length === 0 ? <p className="muted">No links yet.</p> : (
        GROUP_ORDER.filter((g) => links.some((l) => l.otherType === g)).map((g) => (
          <div key={g}>
            <h4>{GROUP_TITLES[type][g] ?? g}</h4>
            <ul className="link-list">
              {links.filter((l) => l.otherType === g).map((l) => (
                <li key={l.id} className="link-item" data-link-id={l.id} data-other-id={l.otherId} data-deleted={l.otherDeleted ? 'true' : 'false'}>
                  {l.otherDeleted ? (
                    <span>{l.otherTitle} <span className="muted">({l.otherKind}, deleted)</span></span>
                  ) : (
                    <button type="button" className="link-open" onClick={() => onOpen(l)}>{l.otherTitle}</button>
                  )}
                  {!l.otherDeleted && <span className="muted"> {l.otherKind}</span>}
                  {l.label && <span className="muted"> · {l.label}</span>}
                  <button type="button" className="secondary" disabled={busy || disabled} aria-label={`Remove link to ${l.otherTitle}`} onClick={() => void remove(l)}>Remove</button>
                </li>
              ))}
            </ul>
          </div>
        ))
      )}
      <div className="link-add">
        <label htmlFor={sel}>Link to</label>
        <select id={sel} disabled={busy || disabled} value={target} onChange={(e) => setTarget(e.target.value)}>
          <option value="">Choose…</option>
          {GROUP_ORDER.filter((g) => options.some((o) => o.type === g)).map((g) => (
            <optgroup key={g} label={g === 'document' ? 'Chapters and scenes' : g === 'lore' ? 'Lore' : 'Notes'}>
              {options.filter((o) => o.type === g).map((o) => <option key={`${o.type}:${o.id}`} value={`${o.type}:${o.id}`}>{o.title} ({o.kind})</option>)}
            </optgroup>
          ))}
        </select>
        <label htmlFor={`${sel}-label`}>Note about this link (optional)</label>
        <input id={`${sel}-label`} type="text" disabled={busy || disabled} maxLength={200} value={label} onChange={(e) => setLabel(e.target.value)} />
        <button type="button" className="link-add-button" disabled={!target || busy || disabled} onClick={() => void add()}>Add link</button>
      </div>
    </section>
  );
}

/** Where a record came from: the note it was promoted from, with its revision at that moment. */
export function ProvenancePanel({ kind, id, onOpenNote }: { kind: PromotionTargetKind; id: string; onOpenNote(noteId: string): void }) {
  const [items, setItems] = useState<PromotionView[]>([]);
  useEffect(() => {
    let cancelled = false;
    void call('promotion:forTarget', { kind, id }).then((r) => { if (!cancelled) setItems(r); }).catch(() => { if (!cancelled) setItems([]); });
    return () => { cancelled = true; };
  }, [kind, id]);
  if (items.length === 0) return null;
  return (
    <section className="provenance" aria-label="Provenance">
      <h3>Provenance</h3>
      <ul className="link-list">
        {items.map((p) => (
          <li key={p.id} data-promotion-id={p.id}>
            Promoted from note{' '}
            {p.noteDeleted ? <span>“{p.noteTitle}” <span className="muted">(deleted)</span></span>
              : <button type="button" className="link-open" onClick={() => onOpenNote(p.noteId)}>“{p.noteTitle}”</button>}
            <span className="muted"> (note revision {p.noteRevision}, {new Date(p.createdAt).toLocaleString()})</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
