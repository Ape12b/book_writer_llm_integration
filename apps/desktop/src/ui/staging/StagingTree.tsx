import { useEffect, useMemo, useRef, type KeyboardEvent } from 'react';
import { stagingTree, type StagingIssue, type StagingItem } from '@nocturne/domain';
import { targetLabel } from './stagingText';

export interface StagingTreeProps {
  items: StagingItem[];
  selectedId: string | null;
  collapsed: ReadonlySet<string>;
  issues: readonly StagingIssue[];
  onSelect(id: string): void;
  onToggle(id: string, open: boolean): void;
  /** Set to focus a row (for example after "Go to item"). The tree clears it through onFocused. */
  focusId: string | null;
  onFocused(): void;
}

/**
 * The plan as a tree (WAI-ARIA tree pattern): one tab stop, Up/Down move, Right opens or enters, Left closes or goes to the parent,
 * Home/End jump. The focused row is the selected row, and its details open beside the tree.
 */
export function StagingTree({ items, selectedId, collapsed, issues, onSelect, onToggle, focusId, onFocused }: StagingTreeProps) {
  const rows = useMemo(() => stagingTree(items), [items]);
  const refs = useRef(new Map<string, HTMLLIElement>());
  const withSections = useMemo(() => new Set(items.filter((i) => i.kind === 'section' && i.parentId).map((i) => i.parentId!)), [items]);
  const problemIds = useMemo(() => new Set(issues.filter((i) => i.severity === 'error' && i.itemId).map((i) => i.itemId!)), [issues]);

  // A row is visible when none of its ancestors is collapsed.
  const visible = useMemo(() => {
    const hidden = new Set<string>();
    const out: typeof rows = [];
    for (const r of rows) {
      if (r.item.parentId && (hidden.has(r.item.parentId) || collapsed.has(r.item.parentId))) { hidden.add(r.item.id); continue; }
      out.push(r);
    }
    return out;
  }, [rows, collapsed]);

  const tabStop = visible.some((r) => r.item.id === selectedId) ? selectedId : visible[0]?.item.id ?? null;

  useEffect(() => {
    if (!focusId) return;
    refs.current.get(focusId)?.focus();
    onFocused();
  }, [focusId, onFocused]);

  const focusRow = (id: string | undefined): void => { if (id) refs.current.get(id)?.focus(); };

  function onKey(e: KeyboardEvent<HTMLLIElement>, idx: number): void {
    const row = visible[idx]!;
    const open = row.hasChildren && !collapsed.has(row.item.id);
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); focusRow(visible[idx + 1]?.item.id); break;
      case 'ArrowUp': e.preventDefault(); focusRow(visible[idx - 1]?.item.id); break;
      case 'Home': e.preventDefault(); focusRow(visible[0]?.item.id); break;
      case 'End': e.preventDefault(); focusRow(visible[visible.length - 1]?.item.id); break;
      case 'ArrowRight':
        e.preventDefault();
        if (row.hasChildren && !open) onToggle(row.item.id, true);
        else if (open) focusRow(visible[idx + 1]?.item.id);
        break;
      case 'ArrowLeft':
        e.preventDefault();
        if (open) onToggle(row.item.id, false);
        else if (row.item.parentId) focusRow(row.item.parentId);
        break;
      case 'Enter':
      case ' ':
        e.preventDefault();
        onSelect(row.item.id);
        break;
    }
  }

  return (
    <ul role="tree" aria-label="Import preview" className="staging-tree" data-testid="staging-tree">
      {visible.map(({ item, level, hasChildren }, idx) => {
        const open = hasChildren && !collapsed.has(item.id);
        const bits = [targetLabel(item, withSections.has(item.id))];
        if (item.target !== 'excluded' && item.confidence === 'low' && item.target !== 'group') bits.push('please check');
        if (item.warnings.length > 0) bits.push(`${item.warnings.length} warning${item.warnings.length === 1 ? '' : 's'}`);
        if (item.duplicateOf.length > 0) bits.push(item.duplicateResolution === 'skip' ? 'duplicate: skipped' : item.duplicateResolution === 'keep' ? 'duplicate: keep both' : 'possible duplicate');
        if (problemIds.has(item.id)) bits.push('needs attention');
        return (
          <li key={item.id} role="treeitem" id={`stg-${item.id}`} data-item-id={item.id} data-path={item.relativePath} data-target={item.target}
            data-problem={problemIds.has(item.id) ? 'true' : undefined}
            aria-level={level} aria-setsize={undefined} aria-expanded={hasChildren ? open : undefined} aria-selected={item.id === selectedId}
            aria-label={`${item.title}. ${bits.join(', ')}`}
            tabIndex={item.id === tabStop ? 0 : -1}
            ref={(el) => { if (el) refs.current.set(item.id, el); else refs.current.delete(item.id); }}
            className={`staging-row${item.id === selectedId ? ' selected' : ''}${item.target === 'excluded' ? ' excluded' : ''}`}
            style={{ paddingLeft: `${(level - 1) * 20 + 8}px` }}
            onFocus={(e) => { if (e.target === e.currentTarget) onSelect(item.id); }}
            onClick={(e) => { e.stopPropagation(); onSelect(item.id); }}
            onKeyDown={(e) => { if (e.target === e.currentTarget) onKey(e, idx); }}>
            <span className="staging-toggle" aria-hidden="true" onClick={(e) => { if (hasChildren) { e.stopPropagation(); onToggle(item.id, !open); } }}>{hasChildren ? (open ? '▾' : '▸') : ''}</span>
            <span className="staging-title">{item.title || '(no title)'}</span>
            <span className="staging-kind">{bits[0]}</span>
            {bits.slice(1).map((b) => <span key={b} className="badge staging-badge" data-kind={b.startsWith('duplicate') || b === 'possible duplicate' ? 'duplicate' : b === 'needs attention' ? 'problem' : 'note'}>{b}</span>)}
          </li>
        );
      })}
    </ul>
  );
}
