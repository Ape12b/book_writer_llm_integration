import { useId, useMemo, useState } from 'react';
import { LORE_TYPE_LABELS, type LoreMentionEntry, type LoreType } from '@nocturne/domain';
import { buildStars, shortStarLabel, STAR_LABEL_Y, STAR_LIMIT } from './starModel';
import './star-chart.css';

export const STAR_COLORS: Record<LoreType, string> = {
  character: '#65d8cd', place: '#8bc4ee', organization: '#e6cd99', object: '#dba883',
  event: '#c5b4eb', concept: '#9dd3a7', custom: '#cbd7d5'
};
export const entityCategory = (entry: LoreMentionEntry): string => entry.type === 'custom' && entry.customType ? entry.customType : LORE_TYPE_LABELS[entry.type];

export function StarChart({ entries, selectedId, onSelect, onOpenEntry }: {
  entries: readonly LoreMentionEntry[]; selectedId: string | null;
  onSelect(entry: LoreMentionEntry): void; onOpenEntry(entry: LoreMentionEntry): void;
}) {
  const titleId = useId(), descId = useId();
  const stars = useMemo(() => buildStars(entries), [entries]);
  const [hovered, setHovered] = useState<string | null>(null);
  const selected = entries.find(entry => entry.loreId === selectedId) ?? null;
  const active = entries.find(entry => entry.loreId === hovered) ?? selected;
  const height = Math.max(100, ...stars.map(star => star.y + STAR_LABEL_Y + 9));
  const types = [...new Set(stars.map(star => star.entry.type))];
  const focusStar = (index: number): void => {
    const star = stars[(index + stars.length) % stars.length];
    if (star) document.getElementById(`${titleId}-${star.entry.loreId}`)?.focus();
  };
  return <figure className="star-chart" data-testid="lore-chart">
    <figcaption><span id={titleId}>Entity mention frequency</span><span className="star-view-count">{Math.min(entries.length, STAR_LIMIT)} of {entries.length} matching entries</span></figcaption>
    <p className="star-chart-note star-reading-key" id={descId}>Size = mentions · Hollow = none · Position carries no analytical meaning</p>
    <p className="sr-only" id={`${descId}-counts`} data-testid="lore-chart-text">{stars.map(({ entry }) => `${entry.title}: ${entry.total} mentions (${entry.explicit} explicit, ${entry.alias} alias, ${entry.name} title)`).join('; ')}</p>
    <div className="star-chart-information" aria-live="polite">
      {active ? <><strong>{active.title}</strong><span>{entityCategory(active)}</span><span>{active.total.toLocaleString()} {active.total === 1 ? 'mention' : 'mentions'}</span></>
        : <span>Hover or focus a star to inspect it. Select one to see its references.</span>}
    </div>
    {stars.length === 0 ? <p className="star-no-results">No entities match these filters.</p> : <div className="star-chart-scroll" role="region" aria-label="Entity frequency star chart" tabIndex={0}>
      <svg viewBox={`0 0 1200 ${height}`} role="group" aria-labelledby={titleId} aria-describedby={`${descId} ${descId}-counts`} className="star-chart-svg">
        <defs><pattern id={`${titleId}-grid`} width="148" height="62" patternUnits="userSpaceOnUse"><path d="M148 0H0V62" fill="none" stroke="currentColor" strokeWidth=".6"/></pattern></defs>
        <rect width="1200" height={height} fill={`url(#${titleId}-grid)`} className="star-chart-grid"/>
        {stars.map((star, index) => {
          const entry = star.entry, chosen = selectedId === entry.loreId, inspecting = hovered === entry.loreId;
          const showLabel = star.label || chosen || inspecting;
          return <g key={entry.loreId} id={`${titleId}-${entry.loreId}`} role="button" tabIndex={0}
            aria-label={`${entry.title}, ${entityCategory(entry)}, ${entry.total} mentions${entry.total > 0 ? '. Show references' : '. No recorded mentions'}`}
            aria-pressed={chosen} className="star-point" data-selected={chosen} data-zero={entry.total === 0} data-lore-star={entry.loreId} data-total={entry.total} data-category={entry.type}
            transform={`translate(${star.x} ${star.y})`} style={{ color: STAR_COLORS[entry.type] }}
            onMouseEnter={() => setHovered(entry.loreId)} onMouseLeave={() => setHovered(null)}
            onFocus={() => setHovered(entry.loreId)} onBlur={() => setHovered(null)}
            onClick={() => onSelect(entry)} onKeyDown={event => {
              if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); onSelect(entry); }
              else if (['ArrowRight', 'ArrowDown', 'ArrowLeft', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
                event.preventDefault(); focusStar(event.key === 'Home' ? 0 : event.key === 'End' ? stars.length - 1 : index + (event.key === 'ArrowLeft' || event.key === 'ArrowUp' ? -1 : 1));
              }
            }}>
            <title>{`${entry.title} · ${entityCategory(entry)} · ${entry.total.toLocaleString()} mentions`}</title>
            <rect x="-34" y="-32" width="68" height="68" fill="transparent"/>
            <circle r={star.radius + 9} className="star-point-halo"/>
            <circle r={star.radius} className="star-point-core"/>
            {entry.total > 0 && <path d={`M0 ${-star.radius - 5}V${star.radius + 5}M${-star.radius - 5} 0H${star.radius + 5}`} className="star-point-rays"/>}
            <circle r={star.radius + 6} className="star-point-focus"/>
            {showLabel && <text x="0" y={STAR_LABEL_Y} textAnchor="middle" textLength={Math.min(126, shortStarLabel(entry.title).length * 8)} lengthAdjust="spacingAndGlyphs" className="star-point-label">{shortStarLabel(entry.title)}</text>}
          </g>;
        })}
      </svg>
    </div>}
    <ul className="star-legend" aria-label="Entity category legend">{types.map(type => <li key={type}><span style={{ background: STAR_COLORS[type] }} aria-hidden="true"/>{LORE_TYPE_LABELS[type]}</li>)}</ul>
    {entries.length > STAR_LIMIT && <p className="star-chart-note">Showing the first {STAR_LIMIT} entries in the chosen sort order. Narrow the search or change the sort to inspect the rest.</p>}
    {selected && <div className="star-selection" aria-label={`Selected entity: ${selected.title}`}>
      <div><strong>{selected.title}</strong><span>{entityCategory(selected)} · {selected.total.toLocaleString()} mentions · {selected.chapters.toLocaleString()} chapters</span></div>
      <button type="button" onClick={() => onOpenEntry(selected)}>Open lore entry</button>
    </div>}
  </figure>;
}
