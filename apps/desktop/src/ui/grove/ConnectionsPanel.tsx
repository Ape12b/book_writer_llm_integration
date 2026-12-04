import { useEffect, useMemo, useRef, useState } from 'react';
import {
  ADAPTER_INFO, ADAPTER_TYPES, MAX_API_KEY, MAX_CONNECTION_NAME, MAX_MODEL_ID, UNASSIGNED_PROVIDER, checkEndpoint, credentialProblem, providerFitsAdapter,
  type AdapterType, type ConnectionView, type StoredProvider, type CredentialStoreInfo, type DiscoveryResult, type EmbeddingView
} from '@nocturne/domain';
import {
  PRESET_FIELD_LABELS, PROVIDERS, applyPresetPlan, describePresetValue, getProvider, isProviderId, planPresetFill, presetNeedsKey, providerOf,
  type PresetPlan, type ProviderId
} from '@nocturne/ai/providers';
import { call } from '../app/api';
import { requestSwitch, useDirtyForm } from '../app/navGuard';
import { ModalDialog } from '../library/LibraryDialogs';
import { FieldHelp } from './FieldHelp';
import { DetectSection, PickControl } from './ModelPicker';
import { discoverySignature, pickAction, summarizeDiscovery } from './modelPickerLogic';
import { CapabilityRows, DestinationBadge, Field, StatusPill, errText, hostOf } from './shared';

interface Draft {
  adapterType: AdapterType;
  /** Provider identity. Saved with the connection; choosing one is an explicit edit that makes the form dirty. */
  provider: StoredProvider;
  name: string;
  endpoint: string;
  modelId: string;
  /** Held only while the form is open; sent once on save and then cleared. Never stored in the renderer. */
  apiKey: string;
  removeKey: boolean;
}
const blank = (): Draft => ({ adapterType: 'ollama', provider: UNASSIGNED_PROVIDER, name: '', endpoint: '', modelId: '', apiKey: '', removeKey: false });
const fromView = (v: ConnectionView): Draft => ({ adapterType: v.connection.adapterType, provider: v.connection.provider, name: v.connection.name, endpoint: v.connection.endpoint, modelId: v.connection.modelId, apiKey: '', removeKey: false });

export function ConnectionsPanel({ connections, credentialStore, selected, onSelect, refresh, openKnowledge }: {
  connections: ConnectionView[];
  credentialStore: CredentialStoreInfo | null;
  selected: string | 'new' | null;
  onSelect(id: string | 'new' | null): void;
  refresh(): Promise<ConnectionView[]>;
  /** Opens the Knowledge tab, where the embedding model Prose & Plunder uses for indexing and searching is chosen (through the unsaved-changes guard). */
  openKnowledge(): void;
}) {
  const current = selected && selected !== 'new' ? connections.find((c) => c.connection.id === selected) ?? null : null;
  const [draft, setDraft] = useState<Draft>(() => (current ? fromView(current) : blank()));
  const [formKey, setFormKey] = useState(selected ?? 'none');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busy, setBusy] = useState<'save' | 'delete' | null>(null);
  const [testing, setTesting] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);
  /** The embedding model to try in "Test embedding". It is NOT saved with the connection: the model Prose & Plunder uses to index sources is the single setting in the Knowledge tab. */
  const [embedModel, setEmbedModel] = useState('');
  /** The Knowledge-tab embedding setting (read only here), so the form can show and prefill it instead of keeping a second copy. */
  const [embeddingView, setEmbeddingView] = useState<EmbeddingView | null>(null);
  /** True once the user (or a preset) set the server type, so a preset does not treat the untouched default as their choice. */
  const [adapterTouched, setAdapterTouched] = useState(false);
  const [pendingPreset, setPendingPreset] = useState<{ id: ProviderId; plan: PresetPlan } | null>(null);
  const [presetNotice, setPresetNotice] = useState('');
  // Model detection (NF-05). Held only in this form session: never saved, never shown as proof that a model works.
  const [disc, setDisc] = useState<{ result: DiscoveryResult; sig: string } | null>(null);
  const [discRunning, setDiscRunning] = useState(false);
  const [discNote, setDiscNote] = useState('');
  const [hasRun, setHasRun] = useState(false);
  const [pendingPick, setPendingPick] = useState<{ role: 'chat' | 'embedding'; id: string; current: string } | null>(null);
  const discReq = useRef<string | null>(null);
  const detectRef = useRef<HTMLButtonElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const mounted = useRef(true);
  const lastError = useRef<string | null>(null);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; abortDetect(); }; }, []);
  // Focus moves to Cancel while a detection runs and comes back to the Detect button when it ends, so keyboard users never lose their place.
  const wasRunning = useRef(false);
  useEffect(() => {
    if (discRunning) cancelRef.current?.focus();
    else if (wasRunning.current) {
      const a = document.activeElement;
      if (a === null || a === document.body || a === cancelRef.current) detectRef.current?.focus();
    }
    wasRunning.current = discRunning;
  }, [discRunning]);
  /** Stops any running detection and forgets results (another connection, discard, or leaving the form). */
  function abortDetect() {
    const id = discReq.current;
    discReq.current = null;
    if (mounted.current) { setDiscRunning(false); setDisc(null); setDiscNote(''); setHasRun(false); setPendingPick(null); }
    if (id) void call('connection:cancelDiscover', { requestId: id }).catch(() => undefined);
  }

  // Selecting another connection (or a new one) loads its saved values into the form.
  useEffect(() => {
    const key = selected ?? 'none';
    if (key === formKey) return;
    setFormKey(key);
    setDraft(current ? fromView(current) : blank());
    setError(null);
    setNotice(null);
    setAdapterTouched(false); setPendingPreset(null); setPresetNotice(''); setEmbedModel('');
    abortDetect();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selected]);
  // A selection restored after a restart may arrive before the list does.
  useEffect(() => {
    if (current && formKey === current.connection.id && draft.name === '' && draft.endpoint === '') setDraft(fromView(current));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [current?.connection.id]);

  // Read the Knowledge-tab embedding setting whenever the connection list is refreshed (after tests, saves and tab changes).
  useEffect(() => {
    let live = true;
    void call('embedding:get').then((v) => { if (live && mounted.current) setEmbeddingView(v); }).catch(() => { if (live) setEmbeddingView(null); });
    return () => { live = false; };
  }, [connections, selected]);
  // Prefill the field from that setting only when it is empty and this connection is the one Knowledge uses; typed text is never replaced.
  useEffect(() => {
    const cfg = embeddingView?.config;
    if (current && cfg && cfg.connectionId === current.connection.id && cfg.modelId !== '' && embedModel === '') setEmbedModel(cfg.modelId);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [embeddingView, current?.connection.id]);

  const set = <K extends keyof Draft>(k: K, v: Draft[K]) => { setDraft((d) => ({ ...d, [k]: v })); setNotice(null); };
  const endpointCheck = useMemo(() => (draft.endpoint.trim() === '' ? null : checkEndpoint(draft.adapterType, draft.endpoint)), [draft.adapterType, draft.endpoint]);
  const keyProblem = endpointCheck?.ok && (draft.apiKey !== '' || (current?.connection.credential === 'stored' && !draft.removeKey)) ? credentialProblem(endpointCheck) : null;
  const saved = current?.connection ?? null;
  const dirty = saved === null
    ? selected === 'new' && (draft.name !== '' || draft.endpoint !== '' || draft.modelId !== '' || draft.apiKey !== '')
    : draft.name !== saved.name || draft.adapterType !== saved.adapterType || draft.provider !== saved.provider || draft.endpoint !== saved.endpoint || draft.modelId !== saved.modelId || draft.apiKey !== '' || draft.removeKey;
  /** The provider as a preset id: '' while unassigned (generic help, no provider-specific discovery). */
  const preset: ProviderId | '' = providerOf(draft.provider);
  const presetDef = preset === '' ? null : getProvider(preset);
  const hasKey = draft.apiKey !== '' || (current?.connection.credential === 'stored' && !draft.removeKey);
  const needKey = presetDef !== null && presetNeedsKey(presetDef, draft.endpoint, hasKey);
  const canSave = !busy && draft.name.trim() !== '' && endpointCheck?.ok === true && !keyProblem && !needKey && (saved === null || dirty);

  // ---- Detect / Refresh (NF-05): explicit, cancellable, read-only. ----
  /** Only LM Studio needs the provider (its loaded-state endpoint is separate). Sent for an unsaved draft; a saved connection is asked by id and the main process uses its STORED provider. */
  const presetForRequest = preset === 'lm-studio' && draft.adapterType !== 'openai-compatible' ? '' : preset;
  const detectSig = discoverySignature(draft.adapterType, draft.endpoint, presetForRequest, saved?.id ?? null);
  /** A saved connection is asked by id (so its stored key is used) only while the form still matches it; otherwise the draft shape is used, with a typed key only. */
  const useSavedForDetect = saved !== null && draft.adapterType === saved.adapterType && draft.provider === saved.provider && draft.endpoint.trim() === saved.endpoint && draft.apiKey === '' && !draft.removeKey;
  const canDetect = endpointCheck?.ok === true && !keyProblem;
  const detectNote = ((): string | null => {
    if (draft.endpoint.trim() === '') return 'Enter a server address above to enable detection.';
    if (endpointCheck?.ok === false) return endpointCheck.message;
    if (keyProblem) return keyProblem;
    if (saved && saved.credential === 'stored' && !useSavedForDetect && draft.apiKey === '' && !draft.removeKey) return 'The stored key is used only for the saved address, so this check is sent without a key. Save your changes, or type the key again, to use one.';
    if (needKey) return `${presetDef!.label} needs an API key; detection will most likely be refused until you enter one.`;
    return null;
  })();
  const freshDisc = disc && disc.sig === detectSig ? disc.result : null;
  const staleDisc = disc !== null && disc.sig !== detectSig;
  const discModels = freshDisc && !freshDisc.error ? freshDisc.models : null;

  async function detect() {
    if (discRunning || !canDetect) return;
    const requestId = crypto.randomUUID();
    discReq.current = requestId;
    const sig = detectSig;
    setDiscRunning(true); setHasRun(true); setDisc(null);
    setDiscNote('Detecting models… this only reads the server’s model list.');
    try {
      const result = await call('connection:discover', {
        requestId,
        ...(useSavedForDetect && saved ? { connectionId: saved.id } : { draft: { adapterType: draft.adapterType, endpoint: draft.endpoint.trim(), ...(draft.apiKey !== '' ? { apiKey: draft.apiKey } : {}) } }),
        ...(presetForRequest !== '' ? { presetId: presetForRequest } : {})
      });
      if (!mounted.current || discReq.current !== requestId) return;
      setDisc({ result, sig });
      setDiscNote(summarizeDiscovery(result));
    } catch (e) {
      if (!mounted.current || discReq.current !== requestId) return;
      setDisc(null);
      setDiscNote(`Detection could not run: ${errText(e)}`);
    } finally {
      if (mounted.current && discReq.current === requestId) { discReq.current = null; setDiscRunning(false); }
    }
  }
  function cancelDetect() {
    const id = discReq.current;
    if (id) void call('connection:cancelDiscover', { requestId: id }).catch(() => undefined);
    setDiscNote('Cancelling…');
  }
  function usePick(role: 'chat' | 'embedding', id: string) {
    const cur = role === 'chat' ? draft.modelId : embedModel;
    const action = pickAction(cur, id);
    if (action === 'confirm') { setPendingPick({ role, id, current: cur }); return; }
    applyPick(role, id);
  }
  function applyPick(role: 'chat' | 'embedding', id: string) {
    if (role === 'chat') { set('modelId', id); setDiscNote(`Chat model set to ${id}. Nothing is saved until you press Save connection.`); }
    else { setEmbedModel(id); setDiscNote(`Embedding model field set to ${id}, for Test embedding. The Knowledge tab setting is unchanged.`); }
    setPendingPick(null);
  }

  /** Editing the server type away from what the provider speaks makes the provider Custom, with a visible note (never a saved mismatch). */
  function changeAdapter(next: AdapterType) {
    setAdapterTouched(true);
    const provider = draft.provider;
    if (!providerFitsAdapter(provider, next)) {
      const label = provider === UNASSIGNED_PROVIDER ? '' : getProvider(provider as ProviderId).label;
      setDraft((d) => ({ ...d, adapterType: next, provider: 'custom' }));
      setPresetNotice(`${label} does not use ${ADAPTER_INFO[next].label}, so the provider was changed to Custom. Nothing is saved until you press Save connection.`);
      setNotice(null);
      return;
    }
    set('adapterType', next);
  }
  const describePlan = (applied: string[]): string => (applied.length === 0 ? 'No fields were changed.' : `Filled: ${applied.join(', ')}.`);
  /** Applies the fill-empty part now; populated fields that differ wait for the user's confirmation. */
  function choosePreset(value: string) {
    if (!isProviderId(value)) { set('provider', UNASSIGNED_PROVIDER); setPresetNotice('Provider not assigned (shown as Custom / unknown). Your values are unchanged. Nothing is saved until you press Save connection.'); return; }
    const def = getProvider(value);
    const plan = planPresetFill(def, { name: draft.name, adapterType: draft.adapterType, adapterPopulated: saved !== null || adapterTouched, endpoint: draft.endpoint });
    if (plan.replaces.length > 0) { setPendingPreset({ id: value, plan }); return; }
    finishPreset(value, plan, false);
  }
  function finishPreset(id: ProviderId, plan: PresetPlan, includeReplaces: boolean) {
    const def = getProvider(id);
    const next = applyPresetPlan(draft, plan, includeReplaces);
    const changed = [...plan.fills, ...(includeReplaces ? plan.replaces : [])].map((c) => PRESET_FIELD_LABELS[c.field]);
    // Keeping a different server type means the provider cannot be this one: it becomes Custom instead of a saved mismatch.
    const fits = providerFitsAdapter(id, next.adapterType);
    setDraft({ ...next, provider: fits ? id : 'custom' });
    setNotice(null);
    if (changed.length > 0) setAdapterTouched(true);
    setPendingPreset(null);
    setPresetNotice(fits
      ? `${def.label} selected as the provider. ${describePlan(changed)} ${includeReplaces || plan.replaces.length === 0 ? '' : 'Your other values were kept. '}Nothing is saved until you press Save connection.`
      : `You kept the server type ${ADAPTER_INFO[next.adapterType].label}, which ${def.label} does not use, so the provider is set to Custom. Nothing is saved until you press Save connection.`);
  }

  async function save(): Promise<string | null> {
    setBusy('save'); setError(null); setNotice(null); lastError.current = null;
    try {
      const view = await call('connection:save', {
        ...(saved ? { id: saved.id, expectedRevision: saved.revision } : {}),
        name: draft.name, adapterType: draft.adapterType, provider: draft.provider, endpoint: draft.endpoint, modelId: draft.modelId,
        ...(draft.apiKey !== '' ? { apiKey: draft.apiKey } : {}),
        ...(draft.removeKey ? { removeCredential: true } : {})
      });
      await refresh();
      if (!mounted.current) return view.connection.id;
      setFormKey(view.connection.id);
      setDraft(fromView(view)); // also clears the typed key
      onSelect(view.connection.id);
      setNotice('Saved.');
      return view.connection.id;
    } catch (e) {
      lastError.current = errText(e);
      if (mounted.current) setError(errText(e)); // the typed values stay in the form
      return null;
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  async function test(id: string) {
    setTesting(id); setError(null); setNotice(null);
    try {
      await call('connection:test', { id });
    } catch (e) {
      if (mounted.current) setError(errText(e));
    } finally {
      await refresh().catch(() => undefined);
      if (mounted.current) setTesting(null);
    }
  }

  async function cancelTest(id: string) {
    try { await call('connection:cancelTest', { id }); } catch (e) { setError(errText(e)); }
  }

  /** A real request beyond the model list: one tiny generation request, or two fixed phrases to an embedding model. Fixed text only. */
  async function testCapability(id: string, kind: 'generation' | 'embedding') {
    setTesting(`${id}:${kind}`); setError(null); setNotice(null);
    try {
      if (kind === 'generation') await call('connection:testGeneration', { id });
      else await call('connection:testEmbedding', { id, modelId: embedModel.trim() });
    } catch (e) {
      if (mounted.current) setError(errText(e));
    } finally {
      await refresh().catch(() => undefined);
      if (mounted.current) setTesting(null);
    }
  }

  async function remove() {
    if (!saved) return;
    setBusy('delete'); setError(null);
    try {
      await call('connection:delete', { id: saved.id });
      await refresh();
      setConfirmDelete(false);
      onSelect(null);
    } catch (e) {
      setError(errText(e));
      setConfirmDelete(false);
    } finally {
      if (mounted.current) setBusy(null);
    }
  }

  // Leaving with unsaved edits asks first (Save / Discard / Stay); see ../app/navGuard.ts.
  useDirtyForm('grove-connection', saved ? `Connection “${saved.name}”` : 'New connection', dirty,
    async () => {
      if (!canSave) return keyProblem ?? (draft.name.trim() === '' ? 'Enter a name first.' : endpointCheck?.ok === false ? endpointCheck.message : 'Enter a valid server address first.');
      return (await save()) === null ? (lastError.current ?? 'The connection could not be saved.') : null;
    },
    () => { setDraft(current ? fromView(current) : blank()); setError(null); setNotice(null); setAdapterTouched(false); setPendingPreset(null); setPresetNotice(''); abortDetect(); if (selected === 'new') onSelect(null); });

  const status = current?.status ?? null;
  const capRunning = status ? Object.values(status.capabilities).some((c) => c.state === 'testing') : false;
  const isTesting = status?.state === 'testing' || capRunning || (current !== null && !!testing && testing.startsWith(current.connection.id));
  const storedKey = saved?.credential === 'stored';
  const keyMissing = saved?.credential === 'missing';
  const info = ADAPTER_INFO[draft.adapterType];
  const embCfg = embeddingView?.config ?? null;
  const embConn = embCfg?.connectionId ? connections.find((c) => c.connection.id === embCfg.connectionId)?.connection ?? null : null;
  const embeddingLinkText = ((): string => {
    if (embeddingView === null) return 'Checking the Knowledge tab setting…';
    if (!embCfg || embCfg.connectionId === null || !embConn) return 'Knowledge embedding is off, so nothing is indexed or searched.';
    if (saved && embConn.id === saved.id) return `The Knowledge tab uses “${embCfg.modelId}” on this connection for indexing and searching.`;
    return `The Knowledge tab uses “${embCfg.modelId}” on the connection “${embConn.name}”, not this one.`;
  })();

  return (
    <div className="grove-split">
      <section className="grove-list" aria-labelledby="conn-list-heading">
        <h2 id="conn-list-heading">Connections</h2>
        <button type="button" data-action="new-connection" onClick={() => { if (selected !== 'new') requestSwitch('grove-connection', () => onSelect('new')); }} aria-pressed={selected === 'new'}>New connection</button>
        {connections.length === 0 ? (
          <div className="empty" data-empty="connections">
            <p><strong>No model connections yet.</strong></p>
            <p className="muted">Connect a model running on this computer or an online service. Choose a provider, enter its address and select a chat model.</p>
            <p className="muted small">The app does not start, install or fetch models. Your books and writing work without a connection.</p>
          </div>
        ) : (
          <ul className="item-list" aria-label="Saved connections">
            {connections.map((v) => (
              <li key={v.connection.id}>
                <button type="button" className="list-item" aria-current={selected === v.connection.id ? 'true' : undefined} data-connection={v.connection.id} onClick={() => { if (selected !== v.connection.id) requestSwitch('grove-connection', () => onSelect(v.connection.id)); }}>
                  <strong>{v.connection.name}</strong>
                  <span className="muted small">{ADAPTER_INFO[v.connection.adapterType].label}{v.connection.modelId ? ` · ${v.connection.modelId}` : ''}</span>
                  <span className="list-meta"><DestinationBadge destination={v.connection.destination} /> <StatusPill state={v.status.state} /></span>
                </button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section className="grove-detail" aria-labelledby="conn-form-heading">
        {selected === null ? (
          <div className="empty grove-start"><h2 id="conn-form-heading">Bring your own AI</h2><p className="muted">Use an existing local model or your preferred online service.</p><ol><li>Create a connection and choose its provider.</li><li>Save an address and chat model.</li><li>Test generation, then choose it for an assistant.</li></ol><p className="muted small">Select a saved connection to edit or test it.</p></div>
        ) : (
          <form onSubmit={(e) => { e.preventDefault(); if (canSave) void save(); }} aria-describedby="conn-local-note" noValidate>
            <h2 id="conn-form-heading">{saved ? saved.name : 'New connection'}{dirty && <span className="muted small"> · unsaved changes</span>}</h2>
            <p id="conn-local-note" className="muted small">
              Choose a provider to fill its defaults. Local runtimes must already be running. Tests only contact the address you enter, when requested.
            </p>
            <div className="field-grid">
              <Field id="conn-preset" label="Provider" hint={presetDef ? presetDef.summary.replaceAll('Nocturne', 'Prose & Plunder') : draft.provider === UNASSIGNED_PROVIDER ? 'Choose a provider to fill its defaults, or enter your own values with Custom. Your provider choice is saved with this connection.' : 'Custom: enter your server address and model name.'}>
                <select id="conn-preset" data-field="preset" data-provider={draft.provider} value={draft.provider} aria-describedby="conn-preset-hint conn-preset-status" onChange={(e) => choosePreset(e.target.value)}>
                  <option value={UNASSIGNED_PROVIDER}>Custom / unknown (not assigned)</option>
                  {PROVIDERS.map((p) => <option key={p.id} value={p.id}>{p.label}</option>)}
                </select>
                <p id="conn-preset-status" role="status" aria-live="polite" className="muted small" data-preset-status>{presetNotice}</p>
                {presetDef && <p className="small" data-preset-note>{presetDef.note.replaceAll('Nocturne', 'Prose & Plunder')}</p>}
                {needKey && <p className="warn small" role="alert" data-preset-needs-key>{presetDef!.label} needs an API key. Enter one below before saving.</p>}
              </Field>
              <Field id="conn-name" label="Name">
                <input id="conn-name" type="text" value={draft.name} maxLength={MAX_CONNECTION_NAME} autoComplete="off" onChange={(e) => set('name', e.target.value)} />
              </Field>
              <Field id="conn-endpoint" label="Server address" hint={<>Example: {info.endpointExample}</>}>
                <input id="conn-endpoint" type="text" value={draft.endpoint} placeholder={info.endpointExample} spellCheck={false} autoComplete="off"
                  aria-invalid={endpointCheck?.ok === false} aria-describedby="conn-endpoint-where conn-endpoint-hint" onChange={(e) => set('endpoint', e.target.value)} />
                <div id="conn-endpoint-where" className="endpoint-where" aria-live="polite">
                  {endpointCheck === null && <span className="muted small">Enter the address to see where requests would go.</span>}
                  {endpointCheck?.ok === false && <span className="error small" role="alert" data-endpoint-error>{endpointCheck.message}</span>}
                  {endpointCheck?.ok && (
                    <>
                      <DestinationBadge destination={endpointCheck.destination} host={`${endpointCheck.host}:${endpointCheck.port}`} long />
                      {endpointCheck.warnings.map((w) => <p key={w} className="warn small">{w}</p>)}
                    </>
                  )}
                </div>
                <FieldHelp field="endpoint" presetId={preset} adapterType={draft.adapterType} />
              </Field>
              <Field id="conn-key" label={presetDef?.auth === 'required' && needKey ? 'API key (required)' : 'API key (optional)'} hint={
                credentialStore === null ? 'Checking whether this computer can protect keys…'
                  : credentialStore.available ? credentialStore.description
                    : 'This computer cannot protect API keys right now, so Prose & Plunder will not store one. Connections that need no key still work.'
              }>
                <input id="conn-key" type="password" value={draft.apiKey} maxLength={MAX_API_KEY} autoComplete="new-password" spellCheck={false}
                  disabled={credentialStore !== null && !credentialStore.available} data-secret-input
                  placeholder={storedKey ? 'A key is stored. Type to replace it.' : keyMissing ? 'The stored key is missing. Enter it again.' : ''}
                  onChange={(e) => { set('apiKey', e.target.value); if (e.target.value) set('removeKey', false); }} />
                {storedKey && (
                  <label className="inline-check">
                    <input type="checkbox" checked={draft.removeKey} onChange={(e) => { set('removeKey', e.target.checked); if (e.target.checked) set('apiKey', ''); }} /> Remove the stored key when I save
                  </label>
                )}
                {storedKey && !draft.removeKey && <span className="muted small" data-key-state="stored">A key is stored, protected by the operating system. It is never shown again.</span>}
                {keyMissing && <span className="warn small" data-key-state="missing">The key for this connection is missing. Enter it again to use it.</span>}
                {keyProblem && <span className="error small" role="alert">{keyProblem}</span>}
                <FieldHelp field="apiKey" presetId={preset} adapterType={draft.adapterType} />
              </Field>
            </div>

            <details className="pp-disclosure connection-discovery">
              <summary>Detect available models</summary>
            <DetectSection running={discRunning} canDetect={canDetect} whyNot={detectNote} result={disc?.result ?? null} stale={staleDisc} note={discNote}
              capabilities={status?.capabilities ?? null} adapterType={draft.adapterType} presetId={presetForRequest} savedTestsPossible={saved !== null} hasEverRun={hasRun}
              detectRef={detectRef} cancelRef={cancelRef} onDetect={() => void detect()} onCancel={cancelDetect} />
            </details>

            <fieldset className="model-group" data-model-group="chat">
              <legend>Chat model</legend>
              <p className="muted small">Writes the assistant&rsquo;s replies. Saved with this connection and used by assistants that choose it.</p>
              <div className="field-grid">
                <Field id="conn-model" label="Chat model" hint="The model name exactly as the server lists it. Type it, or choose it from the detected models below. No model is chosen for you.">
                  <input id="conn-model" type="text" value={draft.modelId} maxLength={MAX_MODEL_ID} spellCheck={false} autoComplete="off" onChange={(e) => set('modelId', e.target.value)} />
                  <PickControl role="chat" models={discModels} current={draft.modelId} result={freshDisc} onUse={(id) => usePick('chat', id)} />
                  <FieldHelp field="chatModel" presetId={preset} adapterType={draft.adapterType} />
                </Field>
              </div>
            </fieldset>

            <details className="pp-disclosure connection-advanced">
              <summary>Advanced configuration</summary>
              <div className="field-grid">
                <Field id="conn-adapter" label="Server type" hint={info.endpointHelp.replaceAll('Nocturne', 'Prose & Plunder')}>
                  <select id="conn-adapter" value={draft.adapterType} onChange={(e) => changeAdapter(e.target.value as AdapterType)}>
                    {ADAPTER_TYPES.map((t) => <option key={t} value={t}>{ADAPTER_INFO[t].label}</option>)}
                  </select>
                </Field>
              </div>
            <fieldset className="model-group" data-model-group="embedding">
              <legend>Embedding model</legend>
              <p className="muted small">Turns text into numbers so approved sources can be searched. It is a different kind of model from the chat model, so it is entered separately. It is not saved with this connection.</p>
              <div className="field-grid">
                <Field id="embed-test-model" label="Embedding model" hint="Used by Test embedding below. A chat model usually cannot embed, and a model listed by the server is not shown to embed until you test it. No model is chosen for you.">
                  <input id="embed-test-model" type="text" value={embedModel} spellCheck={false} autoComplete="off" maxLength={MAX_MODEL_ID}
                    aria-describedby="embed-test-model-hint embed-link-status" onChange={(e) => setEmbedModel(e.target.value)} />
                  <PickControl role="embedding" models={discModels} current={embedModel} result={freshDisc} onUse={(id) => usePick('embedding', id)} />
                  <p id="embed-link-status" role="status" aria-live="polite" className="small" data-embedding-link>{embeddingLinkText}</p>
                  {endpointCheck?.ok && <p className="small" data-embedding-destination>Embedding requests from this connection would go to <DestinationBadge destination={endpointCheck.destination} host={`${endpointCheck.host}:${endpointCheck.port}`} long /> Source text is sent only after you approve the source for an assistant and confirm this destination.</p>}
                  <button type="button" className="secondary" data-action="goto-knowledge" onClick={openKnowledge}>Choose the embedding model for Knowledge&hellip;</button>
                  <FieldHelp field="embeddingModel" presetId={preset} adapterType={draft.adapterType} />
                </Field>
              </div>
            </fieldset>
            </details>

            {error && <p role="alert" className="error" data-grove-error>{error}</p>}
            {notice && <p role="status" className="ok small" data-grove-notice>{notice}</p>}

            <div className="dialog-actions">
              <button type="submit" data-action="save-connection" disabled={!canSave}>{busy === 'save' ? 'Saving…' : 'Save connection'}</button>
              {saved && (
                isTesting
                  ? <button type="button" className="secondary" data-action="cancel-test" onClick={() => void cancelTest(saved.id)}>Cancel test</button>
                  : <button type="button" data-action="test-connection" disabled={dirty || !!busy} title={dirty ? 'Save your changes first: a test checks the saved connection.' : 'Asks the server which models it offers. This does not show that a model can generate text.'} onClick={() => void test(saved.id)}>Test connection (list models)</button>
              )}
              {saved && dirty && <button type="button" className="secondary" onClick={() => { setDraft(fromView(current!)); setError(null); setNotice(null); setPresetNotice(''); abortDetect(); }}>Discard changes</button>}
              {saved && <button type="button" className="danger" data-action="delete-connection" disabled={!!busy} onClick={() => setConfirmDelete(true)}>Delete</button>}
            </div>
            {saved && dirty && <p className="muted small">A test checks the saved connection. Save your changes first.</p>}

            {saved && status && (
              <details className="pp-disclosure connection-diagnostics">
              <summary>Connection tests &amp; diagnostics</summary>
              <div className="test-result" data-state={status.state} role="status" aria-live="polite" aria-label="Connection status">
                <h3>Server status <StatusPill state={status.state} /></h3>
                <p data-status-detail>{status.detail}</p>
                <dl className="facts">
                  {status.testedAt && <><dt>Tested</dt><dd>{new Date(status.testedAt).toLocaleTimeString()} ({status.durationMs ?? 0} ms{status.httpStatus ? `, HTTP ${status.httpStatus}` : ''})</dd></>}
                  {status.checkedVia && <><dt>Checked by</dt><dd>{status.checkedVia === 'list' ? 'reading the server\'s model list' : 'one minimal request (the server has no model list)'}</dd></>}
                  {status.errorCode && <><dt>Error code</dt><dd>{status.errorCode}</dd></>}
                  <dt>Sends to</dt><dd><DestinationBadge destination={saved.destination} host={hostOf(saved.endpoint)} long /></dd>
                </dl>
                {status.models.length > 0 && <p className="muted small" data-listed-count>The server listed {status.models.length} model{status.models.length === 1 ? '' : 's'}{status.modelsTruncated ? ' (first 200)' : ''}. Use Detect models above to choose one by name. A listed model is not shown to work until you run Test generation or Test embedding.</p>}
                <h3 id="capabilities-heading">What has been shown to work</h3>
                <p className="muted small">A model list only shows that the server answered. Generation and embeddings each need their own real request, sent when you press the button. They send only fixed test text, never your books or writing.</p>
                <CapabilityRows capabilities={status.capabilities}>
                  {(k) => k === 'generation' ? (
                    <div className="capability-actions">
                      <button type="button" data-action="test-generation" disabled={dirty || !!busy || !!testing || isTesting || saved.modelId === ''}
                        title={saved.modelId === '' ? 'Choose and save a model first.' : dirty ? 'Save your changes first.' : `Sends one tiny request to “${saved.modelId}” with a very small reply limit.`}
                        onClick={() => void testCapability(saved.id, 'generation')}>Test generation</button>
                    </div>
                  ) : k === 'embedding' ? (
                    <div className="capability-actions">
                      <button type="button" data-action="test-embedding" disabled={dirty || !!busy || !!testing || isTesting || embedModel.trim() === ''} aria-describedby="embed-test-hint"
                        title={embedModel.trim() === '' ? 'Enter an embedding model above first.' : dirty ? 'Save your changes first.' : `Sends two short fixed phrases (not your text) to “${embedModel.trim()}”.`}
                        onClick={() => void testCapability(saved.id, 'embedding')}>Test embedding</button>
                      <p id="embed-test-hint" className="muted small">Tests the embedding model named in the Embedding model field above, separately from the chat model &ldquo;{saved.modelId || 'none chosen'}&rdquo;. Knowledge keeps its own saved choice.</p>
                    </div>
                  ) : null}
                </CapabilityRows>
                <p className="muted small">Results exist only for this session. After a restart every connection shows &ldquo;Not tested&rdquo; until you test it again.</p>
              </div>
              </details>
            )}
          </form>
        )}
      </section>

      {pendingPreset && (
        <ModalDialog title={`Apply the ${getProvider(pendingPreset.id).label} preset?`} titleId="preset-confirm-title" onClose={() => { setPendingPreset(null); setPresetNotice('Preset not applied. Your values are unchanged.'); }}>
          <p>These fields already have values. Replacing them changes your form but saves nothing.</p>
          <ul data-preset-changes>
            {pendingPreset.plan.replaces.map((c) => (
              <li key={c.field}><strong>{PRESET_FIELD_LABELS[c.field]}</strong>: {describePresetValue(c.field, c.from)} → {describePresetValue(c.field, c.to)}</li>
            ))}
          </ul>
          {pendingPreset.plan.fills.length > 0 && <p className="muted small">Empty fields ({pendingPreset.plan.fills.map((c) => PRESET_FIELD_LABELS[c.field]).join(', ')}) will be filled either way.</p>}
          <div className="dialog-actions">
            <button type="button" data-action="preset-replace" onClick={() => finishPreset(pendingPreset.id, pendingPreset.plan, true)}>Replace these values</button>
            <button type="button" className="secondary" data-action="preset-fill-empty" onClick={() => finishPreset(pendingPreset.id, pendingPreset.plan, false)}>Keep my values, fill empty only</button>
            <button type="button" className="secondary" data-action="preset-cancel" onClick={() => { setPendingPreset(null); setPresetNotice('Preset not applied. Your values are unchanged.'); }}>Cancel</button>
          </div>
        </ModalDialog>
      )}
      {pendingPick && (
        <ModalDialog title={pendingPick.role === 'chat' ? 'Replace the chat model?' : 'Replace the embedding model?'} titleId="pick-confirm-title" onClose={() => { setPendingPick(null); setDiscNote('Model not changed.'); }}>
          <p>The {pendingPick.role} model field already contains a value. Choosing the detected model replaces it in the form only; nothing is saved.</p>
          <p data-pick-change><strong>{pendingPick.current}</strong> → <strong>{pendingPick.id}</strong></p>
          <div className="dialog-actions">
            <button type="button" data-action="pick-replace" onClick={() => applyPick(pendingPick.role, pendingPick.id)}>Replace</button>
            <button type="button" className="secondary" data-action="pick-keep" onClick={() => { setPendingPick(null); setDiscNote('Kept your value. Model not changed.'); }}>Keep mine</button>
          </div>
        </ModalDialog>
      )}
      {confirmDelete && saved && (
        <ModalDialog title={`Delete “${saved.name}”?`} titleId="delete-conn-title" onClose={() => setConfirmDelete(false)}>
          <p>The connection{saved.credential !== 'none' ? ' and its stored API key are' : ' is'} deleted. Assistants that used it are kept, without a connection. Nothing in your Library or writing changes.</p>
          <div className="dialog-actions">
            <button type="button" className="danger" data-action="confirm-delete-connection" disabled={busy === 'delete'} onClick={() => void remove()}>Delete connection</button>
            <button type="button" className="secondary" onClick={() => setConfirmDelete(false)}>Cancel</button>
          </div>
        </ModalDialog>
      )}
    </div>
  );
}
