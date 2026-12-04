import { useCallback, useEffect, useRef, useState } from 'react';
import { formatRoute, summarizeConnections, type AssistantView, type ConnectionView, type CredentialStoreInfo, type GroveTab } from '@nocturne/domain';
import { call } from '../app/api';
import { AssistantsPanel } from './AssistantsPanel';
import { ChatPanel } from './ChatPanel';
import { ConnectionsPanel } from './ConnectionsPanel';
import { KnowledgePanel } from './KnowledgePanel';
import { errText } from './shared';
import './grove-polish.css';

const WORKSPACE = 'grove';
type Selection = string | 'new' | null;

/**
 * The Grove: configure model connections and assistants. Everything here works with every connection offline or missing; it only
 * reads and writes local configuration, and the one network action is the Test connection button. All four tabs stay mounted
 * (hidden) so a form in progress survives switching tabs.
 */
export function GroveView({ tab, go }: { tab: GroveTab; go(path: string): void }) {
  const [connections, setConnections] = useState<ConnectionView[] | null>(null);
  const [assistants, setAssistants] = useState<AssistantView[] | null>(null);
  const [credentialStore, setCredentialStore] = useState<CredentialStoreInfo | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [selConn, setSelConn] = useState<Selection>(null);
  const [selAsst, setSelAsst] = useState<Selection>(null);
  const restored = useRef(false);

  const refreshConnections = useCallback(async () => {
    const v = await call('connection:list');
    setConnections(v);
    return v;
  }, []);
  const refreshAssistants = useCallback(async () => {
    const v = await call('assistant:list');
    setAssistants(v);
    // Connection destinations feed assistant summaries; keep both in step.
    void refreshConnections().catch(() => undefined);
    return v;
  }, [refreshConnections]);

  useEffect(() => {
    let live = true;
    void (async () => {
      try {
        const [c, a, store, ws] = await Promise.all([call('connection:list'), call('assistant:list'), call('grove:credentialStore'), call('workspace:get', { workspace: WORKSPACE })]);
        if (!live) return;
        setConnections(c); setAssistants(a); setCredentialStore(store);
        const sc = typeof ws?.selectedConnection === 'string' ? ws.selectedConnection : null;
        const sa = typeof ws?.selectedAssistant === 'string' ? ws.selectedAssistant : null;
        setSelConn(sc && c.some((x) => x.connection.id === sc) ? sc : null);
        setSelAsst(sa && a.some((x) => x.profile.id === sa) ? sa : null);
        restored.current = true;
      } catch (e) {
        if (live) setLoadError(errText(e));
      }
    })();
    return () => { live = false; };
  }, []);

  // The selected rows survive navigation and restarts (never "new" forms or secrets).
  useEffect(() => {
    if (!restored.current) return;
    void call('workspace:set', { workspace: WORKSPACE, state: { selectedConnection: selConn === 'new' ? null : selConn, selectedAssistant: selAsst === 'new' ? null : selAsst } }).catch(() => undefined);
  }, [selConn, selAsst]);

  // Opening the tab again re-reads the stored state (a restart or another tab may have changed it).
  useEffect(() => {
    if (!restored.current) return;
    void refreshConnections().catch(() => undefined);
    void call('assistant:list').then(setAssistants).catch(() => undefined);
  }, [tab, refreshConnections]);

  const summary = connections ? summarizeConnections(connections.map((c) => c.status)) : 'checking…';

  return (
    <div className="grove" data-grove-tab={tab}>
      <div className="grove-connection-summary" role="status" data-grove-summary>
        <span>Model connection <strong>{summary}</strong></span>
        <span className="muted small">{connections?.length === 0 ? 'Add a connection to enable AI help. ' : ''}Reading and writing work independently.</span>
      </div>
      {connections && connections.length > 0 && !connections.some((c) => c.status.capabilities.generation.state === 'verified') && <p className="muted small">Generation has not been verified. Open a connection’s tests to check its chat model.</p>}
      {loadError && <p role="alert" className="error">Main Deck settings could not be read: {loadError}. Your books and writing are not affected.</p>}

      <div hidden={tab !== 'connections'} role="presentation">
        {connections && <ConnectionsPanel connections={connections} credentialStore={credentialStore} selected={selConn} onSelect={setSelConn} refresh={refreshConnections} openKnowledge={() => go(formatRoute({ name: 'grove', tab: 'knowledge' }))} />}
      </div>
      <div hidden={tab !== 'assistants'} role="presentation">
        {assistants && connections && <AssistantsPanel assistants={assistants} connections={connections} selected={selAsst} onSelect={setSelAsst} refresh={refreshAssistants} />}
      </div>
      <div hidden={tab !== 'knowledge'} role="presentation">
        {assistants && connections && (
          <KnowledgePanel active={tab === 'knowledge'} assistants={assistants} connections={connections} refreshConnections={refreshConnections} refreshAssistants={refreshAssistants} go={go} />
        )}
      </div>
      <div hidden={tab !== 'chat'} role="presentation">
        {connections && connections.length === 0 ? (
          <div className="empty" role="status" data-empty="chat">
            <h2>Chat</h2>
            <p>No model connection is configured, so there is nothing to chat with. Add one first. Reading and writing work without it.</p>
            <button type="button" data-action="goto-connections" onClick={() => go(formatRoute({ name: 'grove', tab: 'connections' }))}>Set up a connection</button>
          </div>
        ) : assistants && <ChatPanel assistants={assistants} active={tab === 'chat'} go={go} />}
      </div>
    </div>
  );
}
