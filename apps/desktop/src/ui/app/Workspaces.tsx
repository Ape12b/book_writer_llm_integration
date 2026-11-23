import type { ReactNode } from 'react';
import { GROVE_TABS, WRITING_TABS, formatRoute, type GroveTab, type Route, type WritingTab } from '@nocturne/domain';
import { LibraryView } from '../library/LibraryView';
import { ReaderView } from '../library/ReaderView';
import { BrainstormView } from '../lore/BrainstormView';
import { LoreView } from '../lore/LoreView';
import { ManuscriptView } from '../manuscript/ManuscriptView';
import { useApp } from './AppState';

const WRITING_LABELS: Record<WritingTab, string> = { manuscript: 'Manuscript', lore: 'Lore', brainstorm: 'Brainstorming' };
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

function NotBuilt({ what, task }: { what: string; task: string }) {
  return (
    <div className="empty" role="status">
      <h2>{what}</h2>
      <p>This workspace is not built yet. It is planned in {task}. Navigation, project selection and your saved data already work.</p>
    </div>
  );
}

export function Workspace({ route, go, openPicker }: { route: Route; go(path: string): void; openPicker(): void }) {
  const { projects } = useApp();

  switch (route.name) {
    case 'library':
      return (
        <Frame title="Library" purpose="Store and read imported books and your own writing.">
          <LibraryView go={go} />
        </Frame>
      );
    case 'reader':
      return (
        <Frame title="Reader" purpose="Read imported books and authored works." fill panelClass="reader-workspace">
          <ReaderView key={route.itemId} itemId={route.itemId} go={go} />
        </Frame>
      );
    case 'writing': {
      const project = projects.find((p) => p.id === route.projectId) ?? null;
      return (
        <Frame title="Writing Hall" purpose="Develop your manuscript, lore and brainstorming notes." fill={route.tab === 'manuscript' && !!project}
          selectedTab={route.tab}
          tabs={<Tabs label="Writing Hall views" tabs={WRITING_TABS} labels={WRITING_LABELS} current={route.tab}
            hrefFor={(t) => formatRoute({ name: 'writing', projectId: route.projectId, tab: t })} go={go} />}>
          {project ? (
            <>
              <p>Project: <strong>{project.title}</strong>{project.origin === 'demo' ? ' (sample)' : ''}</p>
              {route.tab === 'manuscript' && <ManuscriptView key={project.id} project={project} go={go} />}
              {route.tab === 'lore' && <LoreView key={project.id} project={project} go={go} />}
              {route.tab === 'brainstorm' && <BrainstormView key={project.id} project={project} go={go} />}
            </>
          ) : (
            <div className="empty"><h2>No project selected</h2><button type="button" onClick={openPicker}>Choose a project</button></div>
          )}
        </Frame>
      );
    }
    case 'tower': {
      const project = projects.find((p) => p.id === route.projectId) ?? null;
      return (
        <Frame title="Astronomy Tower" purpose="Explore story entities and relationships as constellations.">
          {project ? (
            <>
              <p>Project: <strong>{project.title}</strong>{project.origin === 'demo' ? ' (sample)' : ''}</p>
              <NotBuilt what="Constellations" task="Task 10" />
            </>
          ) : (
            <div className="empty"><h2>No project selected</h2><button type="button" onClick={openPicker}>Choose a project</button></div>
          )}
        </Frame>
      );
    }
    case 'grove':
      return (
        <Frame title="Grove" purpose="Configure local and online assistants, knowledge sources and RAG."
          selectedTab={route.tab}
          tabs={<Tabs label="Grove views" tabs={GROVE_TABS} labels={GROVE_LABELS} current={route.tab}
            hrefFor={(t) => formatRoute({ name: 'grove', tab: t })} go={go} />}>
          <p role="status">Model connection: <strong>not configured</strong>. AI help is unavailable until a connection exists. Reading and writing are not affected.</p>
          <NotBuilt what={GROVE_LABELS[route.tab]} task={route.tab === 'knowledge' ? 'Task 12' : route.tab === 'chat' ? 'Task 13' : 'Task 11'} />
        </Frame>
      );
    case 'academy':
      return null;
  }
}
