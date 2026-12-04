import { useMemo, useState, type CSSProperties } from 'react';
import type { WordCountsView } from '@nocturne/domain';
import { openInTab } from '../lore/LoreView';
import { buildVoyageModel, voyageAxis } from './voyageModel';
import { freshnessLabel } from './wordsModel';
import './voyage-chart.css';

const number = (value: number): string => value.toLocaleString();
const percent = (value: number): string => value.toLocaleString(undefined, { maximumFractionDigits: 1 });

/** One interactive bar per chapter. Chapter totals already include scene text. */
export function VoyageChart({ data, projectId, go }: { data: WordCountsView; projectId: string; go(path: string): void }) {
  const model = useMemo(() => buildVoyageModel(data), [data]);
  const axis = voyageAxis(model.maxWords);
  const [opening, setOpening] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const labelsEvery = Math.max(1, Math.ceil(model.chapters.length / 18));
  const open = async (id: string) => {
    setOpening(id); setError(null);
    try { await openInTab(projectId, 'manuscript', id, go); }
    catch (cause) { setError(cause instanceof Error ? cause.message : 'This chapter could not be opened.'); }
    finally { setOpening(null); }
  };
  return <figure className="voyage-chart-card" aria-labelledby="voyage-chart-heading" data-testid="voyage-chart" data-chapters={model.chapters.length}>
    <figcaption><h3 id="voyage-chart-heading">Words along the voyage</h3><p>Each chapter includes its scenes.</p></figcaption>
    <div className="voyage-chart">
      <div className="voyage-axis" aria-hidden="true">{axis.ticks.map(tick => <span key={tick} style={{ bottom: `${tick / axis.max * 100}%` }}>{number(tick)}</span>)}</div>
      <div className="voyage-chart-scroll" tabIndex={0} role="region" aria-label="Chapter word counts. Scroll horizontally to explore a long manuscript.">
        <div className="voyage-plot" style={{ '--voyage-columns': Math.max(1, model.chapters.length) } as CSSProperties}>
          <div className="voyage-act-groups" aria-label="Act groups">{model.groups.map(group => <span key={group.key} title={group.title} style={{ gridColumn: `${group.start + 1} / ${group.end + 2}` }}>{model.hasActs ? group.title : 'Manuscript order'}</span>)}</div>
          <div className="voyage-bars">
            {axis.ticks.map(tick => <i key={tick} className="voyage-gridline" aria-hidden="true" style={{ bottom: `${tick / axis.max * 100}%` }}/>)}
            {model.chapters.map((chapter, index) => {
              const label = `${chapter.title}. ${chapter.actTitle}. ${number(chapter.words)} words, ${percent(chapter.projectPercent)}% of the manuscript. ${freshnessLabel(chapter.freshness)}. Open chapter.`;
              const showLabel = index % labelsEvery === 0 || index === model.chapters.length - 1;
              return <button key={chapter.id} type="button" className="voyage-chapter" data-chapter-id={chapter.id} data-words={chapter.words} data-fresh={chapter.freshness.state} aria-label={label} aria-busy={opening === chapter.id} disabled={opening !== null} onClick={() => void open(chapter.id)}>
                <span className="voyage-bar" style={{ height: `${chapter.words / axis.max * 100}%` }}><span className="voyage-value">{number(chapter.words)}</span></span>
                {showLabel && <span className="voyage-x-label" aria-hidden="true">Ch. {chapter.number}<small>{chapter.title}</small></span>}
                <span className="voyage-tooltip" role="tooltip"><strong>{chapter.title}</strong><span>{chapter.actTitle}</span><span>{number(chapter.words)} words · {percent(chapter.projectPercent)}% of manuscript</span><span>{number(chapter.ownWords)} chapter text · {number(chapter.sceneWords)} in {chapter.sceneCount} {chapter.sceneCount === 1 ? 'scene' : 'scenes'}</span><span>{freshnessLabel(chapter.freshness)}</span><span>{opening === chapter.id ? 'Opening chapter…' : 'Open chapter →'}</span></span>
              </button>;
            })}
          </div>
        </div>
      </div>
    </div>
    <p className="voyage-chart-note">Chapter order · Words on the vertical axis. Focus or hover over a bar for exact counts; select it to return to the manuscript.{model.chapters.length > 18 ? ' Labels are spaced for readability; every chapter remains available.' : ''}</p>
    {error && <p role="alert" className="error">{error}</p>}
  </figure>;
}
