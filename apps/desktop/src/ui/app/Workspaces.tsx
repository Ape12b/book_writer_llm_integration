import type { ReactNode } from 'react';
import { GROVE_TABS, formatRoute, type GroveTab, type Route } from '@nocturne/domain';
import { GroveView } from '../grove/GroveView';
import { LibraryView } from '../library/LibraryView';
import { ReaderView } from '../library/ReaderView';
import { useApp } from './AppState';
import { useReaderNonce } from '../knowledge/jump';
import { TowerWorkspace } from '../tower/TowerWorkspace';
import { CaptainsQuarter } from '../writing/CaptainsQuarter';

const GROVE_LABELS: Record<GroveTab, string> = { connections: 'Connections', assistants: 'Assistants', knowledge: 'Knowledge', chat: 'Chat' };

function Tabs<T extends string>({ label, tabs, labels, current, hrefFor, go }: {
  label: string; tabs: readonly T[]; labels: Record<T, string>; current: T; hrefFor(t: T): string; go(path: string): void;
}) {
  return (
    <div role="tablist" aria-label={label} className="tabs">
      {tabs.map((t) => (
        <button key={t} role="tab" id={`tab-${t}`} aria-selected={t === current} aria-controls="workspace-panel" tabIndex={t === current ? 0 : -1}
          onClick={() => go(hrefFor(t))}
          onKeyDown={(e) => {
            const i = tabs.indexOf(t);
            const next = e.key === 'ArrowRight' ? tabs[(i + 1) % tabs.length] : e.key === 'ArrowLeft' ? tabs[(i - 1 + tabs.length) % tabs.length] : null;
            if (next) { e.preventDefault(); go(hrefFor(next)); requestAnimationFrame(() => document.getElementById(`tab-${next}`)?.focus()); }
          }}>
          {labels[t]}
        </button>
      ))}
    </div>
  );
}

function Frame({ title, purpose, tabs, children, selectedTab, fill, panelClass }: { title: string; purpose: string; tabs?: ReactNode; children: ReactNode; selectedTab?: string; fill?: boolean; panelClass?: string }) {
  return (
    <section className={fill ? 'workspace workspace-fill' : 'workspace'} aria-labelledby="workspace-heading">
      <h1 id="workspace-heading" tabIndex={-1}>{title}</h1>
      <p className="muted">{purpose}</p>
      {tabs}
      <div id="workspace-panel" role={tabs ? 'tabpanel' : undefined} aria-labelledby={selectedTab ? `tab-${selectedTab}` : undefined} className={panelClass ? `panel ${panelClass}` : 'panel'}>
        {children}
      </div>
    </section>
  );
}

export function Workspace({ route, go, openPicker }: { route: Route; go(path: string): void; openPicker(): void }) {
  const { projects } = useApp();
  const readerNonce = useReaderNonce();

  switch (route.name) {
    case 'library':
      return (
        <section className="workspace hold-workspace" aria-labelledby="workspace-heading">
          <LibraryView go={go} />
        </section>
      );
    case 'reader':
      return (
        <Frame title="Reader" purpose="Read imported books and authored works." fill panelClass="reader-workspace">
          <ReaderView key={`${route.itemId}:${readerNonce}`} itemId={route.itemId} go={go} />
        </Frame>
      );
    case 'writing': {
      const project = projects.find((p) => p.id === route.projectId) ?? null;
      return <CaptainsQuarter project={project} tab={route.tab} go={go} openPicker={openPicker}/>;
    }
    case 'tower': {
      const project = projects.find((p) => p.id === route.projectId) ?? null;
      return (
        <Frame title="The Lookout" purpose="Manuscript Analytics" panelClass="lookout-workspace-panel">
          {project ? (
            <TowerWorkspace key={project.id} project={project} go={go} openPicker={openPicker} />
          ) : (
            <div className="empty"><h2>No project selected</h2><button type="button" onClick={openPicker}>Choose a project</button></div>
          )}
        </Frame>
      );
    }
    case 'grove':
      return (
        <Frame title="Main Deck · AI Crew" purpose="Connect your models, manage knowledge and revisit conversations."
          selectedTab={route.tab}
          tabs={<Tabs label="Main Deck views" tabs={GROVE_TABS} labels={GROVE_LABELS} current={route.tab}
            hrefFor={(t) => formatRoute({ name: 'grove', tab: t })} go={go} />}>
          <GroveView tab={route.tab} go={go} />
        </Frame>
      );
    case 'academy':
      return null;
  }
}
