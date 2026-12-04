import { randomUUID } from 'node:crypto';
import {
  AppError, DEFAULT_ASSISTANT_ID, DESTINATION_RANK, MAX_CONNECTIONS, MAX_GRANTS_PER_PROFILE, MAX_PROFILES, MAX_PROFILE_NAME, STARTER_PROFILES, checkEndpoint, cleanApiKey,
  UNASSIGNED_PROVIDER, isStoredProvider, providerFitsAdapter, cleanGrantParts, credentialProblem, isDestination, isGrantKind, isUuid, leavesThisComputer, resolveScope, validateConnectionInput, validateProfileInput,
  type AdapterType, type AssistantProfile, type AssistantView, type Connection, type CredentialState, type Destination, type GrantKind, type GrantPart,
  type ProfileInput, type ScopeResolution, type SourceGrant
} from '@nocturne/domain';
import type { CredentialVault } from './credentials';
import { type Db, type Row, all, get, now, run, transaction } from './db';

/** Where requests to this stored endpoint would go. An address that no longer validates is treated as the most distant one. */
function destinationOf(adapterType: AdapterType, endpoint: string): Destination {
  const c = checkEndpoint(adapterType, endpoint);
  return c.ok ? c.destination : 'online';
}

function rowToConnection(r: Row, credential: CredentialState): Connection {
  const adapterType = r.adapter_type as AdapterType;
  return {
    id: r.id as string,
    name: r.name as string,
    adapterType,
    provider: isStoredProvider(r.provider) ? r.provider : UNASSIGNED_PROVIDER,
    endpoint: r.endpoint as string,
    destination: destinationOf(adapterType, r.endpoint as string),
    modelId: r.model_id as string,
    credential,
    createdAt: r.created_at as string,
    updatedAt: r.updated_at as string,
    revision: Number(r.revision)
  };
}

export interface ConnectionSaveInput {
  id?: string;
  expectedRevision?: number;
  name: unknown;
  adapterType: unknown;
  /** Saved provider identity. Omitted: an existing connection keeps its provider and a new one is `unassigned`. */
  provider?: unknown;
  endpoint: unknown;
  modelId?: unknown;
  /** Write-only. Encrypted by the operating system before anything is written. */
  apiKey?: unknown;
  removeCredential?: boolean;
}

const originOf = (endpoint: string): string => {
  try { return new URL(endpoint).origin; } catch { return endpoint; }
};

/** Connections: rows in the catalog, keys in the vault. A key never touches the database. */
export class ConnectionService {
  constructor(private readonly db: Db, private readonly vault: CredentialVault) {}

  private credentialState(r: Row): CredentialState {
    if (Number(r.has_credential) !== 1) return 'none';
    return this.vault.has(r.id as string) ? 'stored' : 'missing';
  }

  list(): Connection[] {
    return all(this.db, 'SELECT * FROM connections ORDER BY lower(name)').map((r) => rowToConnection(r, this.credentialState(r)));
  }

  get(id: string): Connection {
    if (!isUuid(id)) throw new AppError('VALIDATION', 'Invalid connection id');
    const r = get(this.db, 'SELECT * FROM connections WHERE id = ?', id);
    if (!r) throw new AppError('NOT_FOUND', 'Connection not found');
    return rowToConnection(r, this.credentialState(r));
  }

  /** The decrypted API key for a main-process request, or null when none is stored. Throws when the stored key is unreadable. */
  apiKey(id: string): Promise<string | null> {
    return this.vault.get(id);
  }

  async save(input: ConnectionSaveInput): Promise<Connection> {
    const v = validateConnectionInput({ name: input.name, adapterType: input.adapterType, provider: input.provider, endpoint: input.endpoint, modelId: input.modelId });
    const existing = input.id === undefined ? null : get(this.db, 'SELECT * FROM connections WHERE id = ?', input.id);
    if (input.id !== undefined) {
      if (!isUuid(input.id)) throw new AppError('VALIDATION', 'Invalid connection id');
      if (!existing) throw new AppError('NOT_FOUND', 'Connection not found');
      if (input.expectedRevision !== Number(existing.revision)) {
        throw new AppError('CONFLICT', 'This connection changed since it was opened. Reload it and try again.', { currentRevision: Number(existing.revision) });
      }
    } else {
      const n = Number(get(this.db, 'SELECT COUNT(*) AS n FROM connections')!.n);
      if (n >= MAX_CONNECTIONS) throw new AppError('VALIDATION', `At most ${MAX_CONNECTIONS} connections can be saved.`);
    }
    if (input.removeCredential !== undefined && typeof input.removeCredential !== 'boolean') throw new AppError('VALIDATION', 'Invalid request');
    const newKey = input.apiKey === undefined || input.apiKey === '' ? null : cleanApiKey(input.apiKey);
    if (newKey !== null && input.removeCredential) throw new AppError('VALIDATION', 'Choose either a new key or removing the stored key, not both.');
    const hadKey = existing ? Number(existing.has_credential) === 1 : false;
    const keepsKey = newKey !== null || (hadKey && !input.removeCredential);
    if (keepsKey) {
      const problem = credentialProblem(v.info);
      if (problem) throw new AppError('VALIDATION', problem, { field: 'endpoint' });
    }
    // A stored key must not follow the address to another server without the user entering it again.
    if (existing && hadKey && !input.removeCredential && newKey === null && originOf(existing.endpoint as string) !== originOf(v.endpoint)) {
      throw new AppError('VALIDATION', 'The server address changed. Enter the API key again for the new address, or remove the stored key.', { field: 'apiKey', kind: 'origin_changed' });
    }
    const id = existing ? (existing.id as string) : randomUUID();
    let staged = false;
    if (newKey !== null) {
      const sealed = await this.vault.seal(newKey); // refuses (and stores nothing) when the OS cannot protect the key
      this.vault.stage(id, sealed);
      staged = true;
    }
    try {
      transaction(this.db, () => {
        const clash = get(this.db, 'SELECT id FROM connections WHERE lower(name) = lower(?)', v.name);
        if (clash && clash.id !== id) throw new AppError('CONFLICT', 'A connection with this name already exists.', { field: 'name' });
        const ts = now();
        if (!existing) {
          run(this.db, 'INSERT INTO connections (id,name,adapter_type,provider,endpoint,model_id,has_credential,created_at,updated_at,revision) VALUES (?,?,?,?,?,?,?,?,?,1)',
            id, v.name, v.adapterType, v.provider ?? UNASSIGNED_PROVIDER, v.endpoint, v.modelId, keepsKey ? 1 : 0, ts, ts);
        } else {
          // An omitted provider keeps the saved one, but it must still fit a changed server type (never silently re-assigned).
          const provider = v.provider ?? (isStoredProvider(existing.provider) ? existing.provider : UNASSIGNED_PROVIDER);
          if (!providerFitsAdapter(provider, v.adapterType)) {
            throw new AppError('VALIDATION', 'The provider does not match the server type. Choose a matching provider or Custom.', { field: 'provider', kind: 'provider_mismatch' });
          }
          const changed = run(this.db, 'UPDATE connections SET name=?, adapter_type=?, provider=?, endpoint=?, model_id=?, has_credential=?, updated_at=?, revision=revision+1 WHERE id=? AND revision=?',
            v.name, v.adapterType, provider, v.endpoint, v.modelId, keepsKey ? 1 : 0, ts, id, Number(existing.revision));
          if (changed !== 1) throw new AppError('CONFLICT', 'This connection changed since it was opened. Reload it and try again.');
        }
      });
    } catch (err) {
      if (staged) this.vault.discardStaged(id);
      throw err;
    }
    if (staged) this.vault.commit(id);
    else if (!keepsKey && existing) this.vault.remove(id);
    return this.get(id);
  }

  /** Removes the connection and its key. Assistants that used it stay and show "no connection". */
  async delete(id: string): Promise<{ assistantsUpdated: number }> {
    this.get(id);
    const assistantsUpdated = transaction(this.db, () => {
      const n = run(this.db, 'UPDATE assistant_profiles SET connection_id = NULL, updated_at = ?, revision = revision + 1 WHERE connection_id = ?', now(), id);
      // The embedding service lost its connection: nothing may be sent, and anything in flight is invalidated by the new revision.
      run(this.db, 'UPDATE embedding_settings SET revision = revision + 1, updated_at = ? WHERE connection_id = ?', now(), id);
      run(this.db, 'DELETE FROM connections WHERE id = ?', id);
      return n;
    });
    this.vault.remove(id);
    return { assistantsUpdated };
  }

  /** Startup cleanup: key files without a connection and half-written key files. */
  sweepSecrets(): number {
    return this.vault.sweep(new Set(all(this.db, 'SELECT id FROM connections').map((r) => r.id as string)));
  }
}

// ---------------------------------------------------------------------------------------------------------------------

export interface ProfileSaveInput extends Partial<ProfileInput> {
  id?: string;
  expectedRevision?: number;
}
export interface GrantInput {
  profileId: string;
  kind: unknown;
  targetId: unknown;
  parts?: unknown;
  /** Required when the assistant's connection leaves this computer; must name that destination. */
  confirmDestination?: unknown;
}

/** What a source is allowed to be asked for when a request is built. */
export interface SourceRequest {
  kind: GrantKind;
  targetId: string;
  /** For a project: which part is being read. */
  part?: GrantPart;
}

export class AssistantRepository {
  constructor(private readonly db: Db) {}

  private grantTitle(kind: GrantKind, targetId: string): string | null {
    const r = kind === 'project'
      ? get(this.db, 'SELECT title FROM projects WHERE id = ? AND deleted_at IS NULL', targetId)
      : get(this.db, "SELECT title FROM library_items WHERE id = ? AND kind = 'imported' AND deleted_at IS NULL", targetId);
    return r ? (r.title as string) : null;
  }

  private rowToGrant(r: Row): SourceGrant {
    const kind = r.kind as GrantKind;
    let parts: GrantPart[] = [];
    try { parts = cleanGrantParts(kind, JSON.parse(r.parts_json as string)); } catch { parts = []; }
    return {
      id: r.id as string,
      profileId: r.profile_id as string,
      kind,
      targetId: r.target_id as string,
      targetTitle: this.grantTitle(kind, r.target_id as string),
      parts,
      allowed: Number(r.allowed) === 1,
      confirmedDestination: isDestination(r.confirmed_destination) ? r.confirmed_destination : 'loopback',
      embeddingConfirmedDestination: isDestination(r.embedding_confirmed_destination) ? r.embedding_confirmed_destination : 'loopback',
      createdAt: r.created_at as string,
      updatedAt: r.updated_at as string,
      revision: Number(r.revision)
    };
  }

  private rowToProfile(r: Row): AssistantProfile {
    return {
      id: r.id as string,
      name: r.name as string,
      role: r.role as string,
      instructions: r.instructions as string,
      connectionId: (r.connection_id as string | null) ?? null,
      modelId: r.model_id as string,
      temperature: r.temperature === null ? null : Number(r.temperature),
      maxOutputTokens: r.max_output_tokens === null ? null : Number(r.max_output_tokens),
      grants: all(this.db, 'SELECT * FROM source_grants WHERE profile_id = ? ORDER BY created_at, id', r.id as string).map((g) => this.rowToGrant(g)),
      createdAt: r.created_at as string,
      updatedAt: r.updated_at as string,
      revision: Number(r.revision)
    };
  }

  list(): AssistantProfile[] {
    return all(this.db, 'SELECT * FROM assistant_profiles ORDER BY lower(name), id').map((r) => this.rowToProfile(r));
  }

  get(id: string): AssistantProfile {
    if (!isUuid(id)) throw new AppError('VALIDATION', 'Invalid assistant id');
    const r = get(this.db, 'SELECT * FROM assistant_profiles WHERE id = ?', id);
    if (!r) throw new AppError('NOT_FOUND', 'Assistant not found');
    return this.rowToProfile(r);
  }

  private connectionRow(id: string | null): Row | undefined {
    return id === null ? undefined : get(this.db, 'SELECT * FROM connections WHERE id = ?', id);
  }

  /** Where this assistant's requests would go, or null without a usable connection. */
  destinationFor(profile: AssistantProfile): Destination | null {
    const c = this.connectionRow(profile.connectionId);
    return c ? destinationOf(c.adapter_type as AdapterType, c.endpoint as string) : null;
  }

  view(profile: AssistantProfile): AssistantView {
    const c = this.connectionRow(profile.connectionId);
    const destination = c ? destinationOf(c.adapter_type as AdapterType, c.endpoint as string) : null;
    return {
      profile,
      connection: c ? { id: c.id as string, name: c.name as string, adapterType: c.adapter_type as AdapterType, destination: destination!, endpoint: c.endpoint as string, modelId: c.model_id as string } : null,
      effectiveModelId: profile.modelId !== '' ? profile.modelId : c ? (c.model_id as string) : '',
      scope: resolveScope(profile.grants, destination)
    };
  }

  viewById(id: string): AssistantView {
    return this.view(this.get(id));
  }

  listViews(): AssistantView[] {
    return this.list().map((p) => this.view(p));
  }

  /** A stable app-wide assistant, independent of optional reusable instruction presets.
   * Static configuration only: never tests/starts models, reads secrets or grants source access.
   */
  ensureDefault(connections:readonly Connection[],preferredConnectionId:string|null=null,failedConnectionIds:readonly string[]=[]):AssistantView {
    return transaction(this.db,()=>{
      const row=get(this.db,'SELECT * FROM assistant_profiles WHERE id=?',DEFAULT_ASSISTANT_ID);
      const current=row?this.rowToProfile(row):null;
      const usable=(connection:Connection,override='')=>connection.credential!=='missing'&&(override||connection.modelId).trim()!==''&&checkEndpoint(connection.adapterType,connection.endpoint).ok;
      const configured=this.list().filter(p=>p.id!==DEFAULT_ASSISTANT_ID&&p.modelId.trim()!=='').sort((a,b)=>b.updatedAt.localeCompare(a.updatedAt)||a.id.localeCompare(b.id));
      const candidate=(connection:Connection)=>{
        const modelId=connection.modelId.trim()!==''?'':configured.find(p=>p.connectionId===connection.id)?.modelId??(current?.connectionId===connection.id?current.modelId:'');
        return usable(connection,modelId)?{connection,modelId}:null;
      };
      const candidates=connections.map(candidate).filter((c):c is NonNullable<typeof c>=>c!==null);
      const preferred=candidates.find(c=>c.connection.id===preferredConnectionId);
      const bound=candidates.find(c=>c.connection.id===current?.connectionId);
      const ordered=[...candidates].sort((a,b)=>b.connection.updatedAt.localeCompare(a.connection.updatedAt)||b.connection.createdAt.localeCompare(a.connection.createdAt)||a.connection.id.localeCompare(b.connection.id));
      const notFailed=(c:typeof ordered[number])=>!failedConnectionIds.includes(c.connection.id);
      // An explicit choice is respected. Otherwise preserve a usable binding,
      // favoring alternatives over a failure already observed in this session.
      const chosen=preferred??(bound&&notFailed(bound)?bound:undefined)??ordered.find(notFailed)??bound??ordered[0];
      if(!current){
        const ts=now();
        run(this.db,'INSERT INTO assistant_profiles (id,name,role,instructions,connection_id,model_id,temperature,max_output_tokens,created_at,updated_at,revision) VALUES (?,?,?,?,?,?,NULL,NULL,?,?,1)',DEFAULT_ASSISTANT_ID,'Banshee','','',chosen?.connection.id??null,chosen?.modelId??'',ts,ts);
      }else if(chosen&&(chosen.connection.id!==current.connectionId||chosen.modelId!==current.modelId)){
        // Keep instructions and source grants. Their existing destination checks still apply.
        run(this.db,'UPDATE assistant_profiles SET connection_id=?,model_id=?,updated_at=?,revision=revision+1 WHERE id=?',chosen.connection.id,chosen.modelId,now(),current.id);
      }
      return this.viewById(DEFAULT_ASSISTANT_ID);
    });
  }

  create(raw: ProfileSaveInput): AssistantProfile {
    const v = validateProfileInput(raw as Record<string, unknown>);
    return transaction(this.db, () => {
      if (Number(get(this.db, 'SELECT COUNT(*) AS n FROM assistant_profiles WHERE id<>?',DEFAULT_ASSISTANT_ID)!.n) >= MAX_PROFILES) throw new AppError('VALIDATION', `At most ${MAX_PROFILES} assistants can be saved.`);
      if (v.connectionId !== null && !this.connectionRow(v.connectionId)) throw new AppError('NOT_FOUND', 'The chosen connection no longer exists.', { field: 'connectionId' });
      const id = randomUUID();
      const ts = now();
      run(this.db, 'INSERT INTO assistant_profiles (id,name,role,instructions,connection_id,model_id,temperature,max_output_tokens,created_at,updated_at,revision) VALUES (?,?,?,?,?,?,?,?,?,?,1)',
        id, v.name, v.role, v.instructions, v.connectionId, v.modelId, v.temperature, v.maxOutputTokens, ts, ts);
      return this.get(id);
    });
  }

  update(id: string, expectedRevision: number, raw: ProfileSaveInput): AssistantProfile {
    const v = validateProfileInput(raw as Record<string, unknown>);
    return transaction(this.db, () => {
      const cur = this.get(id);
      if (cur.revision !== expectedRevision) throw new AppError('CONFLICT', 'This assistant changed since it was opened. Reload it and try again.', { currentRevision: cur.revision });
      if (v.connectionId !== null && !this.connectionRow(v.connectionId)) throw new AppError('NOT_FOUND', 'The chosen connection no longer exists.', { field: 'connectionId' });
      // Moving to a connection that is further away never widens what the assistant may send: grants keep the distance
      // the user confirmed, so they become inactive until `confirmScope` is called (G04).
      run(this.db, 'UPDATE assistant_profiles SET name=?, role=?, instructions=?, connection_id=?, model_id=?, temperature=?, max_output_tokens=?, updated_at=?, revision=revision+1 WHERE id=?',
        v.name, v.role, v.instructions, v.connectionId, v.modelId, v.temperature, v.maxOutputTokens, now(), id);
      return this.get(id);
    });
  }

  /** Copies the profile. Source approvals are NOT copied: the copy has to be approved again. */
  duplicate(id: string): AssistantProfile {
    const p = this.get(id);
    const suffix = 'Copy of ';
    const name = (suffix + p.name).slice(0, MAX_PROFILE_NAME);
    return this.create({ name, role: p.role, instructions: p.instructions, connectionId: p.connectionId, modelId: p.modelId, temperature: p.temperature, maxOutputTokens: p.maxOutputTokens });
  }

  delete(id: string): void {
    transaction(this.db, () => {
      this.get(id);
      run(this.db, 'DELETE FROM source_grants WHERE profile_id = ?', id);
      run(this.db, 'DELETE FROM assistant_profiles WHERE id = ?', id);
    });
  }

  /** Creates the starter assistants that are not there yet (by name). No connection, no sources. */
  addStarters(): AssistantProfile[] {
    return transaction(this.db, () => {
      const have = new Set(this.list().map((p) => p.name.toLowerCase()));
      const out: AssistantProfile[] = [];
      for (const s of STARTER_PROFILES) {
        if (have.has(s.name.toLowerCase())) continue;
        out.push(this.create({ name: s.name, role: s.role, instructions: s.instructions }));
      }
      return out;
    });
  }

  grant(input: GrantInput): AssistantProfile {
    if (!isGrantKind(input.kind)) throw new AppError('VALIDATION', 'Choose a project or a book to approve.');
    if (!isUuid(input.targetId)) throw new AppError('VALIDATION', 'Invalid source.');
    const kind = input.kind;
    const targetId = input.targetId;
    const parts = cleanGrantParts(kind, input.parts);
    return transaction(this.db, () => {
      const profile = this.get(input.profileId);
      if (kind === 'libraryItem') {
        const li = get(this.db, 'SELECT kind FROM library_items WHERE id = ? AND deleted_at IS NULL', targetId);
        if (!li) throw new AppError('NOT_FOUND', 'This book is not in the Library.');
        if (li.kind !== 'imported') throw new AppError('VALIDATION', 'Written works are approved as a project, not as a Library book.');
      } else if (this.grantTitle('project', targetId) === null) {
        throw new AppError('NOT_FOUND', 'This project does not exist.');
      }
      const dest = this.destinationFor(profile);
      if (dest !== null && leavesThisComputer(dest) && input.confirmDestination !== dest) {
        throw new AppError('PERMISSION', `This assistant's connection ${dest === 'online' ? 'sends data over the internet' : 'sends data to another device on your network'}. Confirm the destination before approving sources.`,
          { kind: 'confirmation_required', destination: dest });
      }
      const confirmed: Destination = dest ?? 'loopback';
      const ts = now();
      const existing = get(this.db, 'SELECT id, allowed FROM source_grants WHERE profile_id = ? AND kind = ? AND target_id = ?', profile.id, kind, targetId);
      if (existing) {
        // Approving again after a revoke starts from nothing: the embedding confirmation has to be given again.
        const wasRevoked = Number(existing.allowed) !== 1;
        run(this.db, `UPDATE source_grants SET parts_json=?, allowed=1, confirmed_destination=?, ${wasRevoked ? "embedding_confirmed_destination='loopback', " : ''}updated_at=?, revision=revision+1 WHERE id=?`, JSON.stringify(parts), confirmed, ts, existing.id as string);
      } else {
        if (profile.grants.length >= MAX_GRANTS_PER_PROFILE) throw new AppError('VALIDATION', `At most ${MAX_GRANTS_PER_PROFILE} sources can be approved for one assistant.`);
        run(this.db, 'INSERT INTO source_grants (id,profile_id,kind,target_id,parts_json,allowed,confirmed_destination,created_at,updated_at,revision) VALUES (?,?,?,?,?,1,?,?,?,1)',
          randomUUID(), profile.id, kind, targetId, JSON.stringify(parts), confirmed, ts, ts);
      }
      run(this.db, 'UPDATE assistant_profiles SET updated_at=?, revision=revision+1 WHERE id=?', ts, profile.id);
      return this.get(profile.id);
    });
  }

  private grantRow(grantId: string): Row {
    if (!isUuid(grantId)) throw new AppError('VALIDATION', 'Invalid approval id');
    const r = get(this.db, 'SELECT * FROM source_grants WHERE id = ?', grantId);
    if (!r) throw new AppError('NOT_FOUND', 'Approval not found');
    return r;
  }

  /** Withdraws an approval. It takes effect immediately for every later request; the record stays as history. */
  revoke(grantId: string): AssistantProfile {
    return transaction(this.db, () => {
      const g = this.grantRow(grantId);
      const ts = now();
      run(this.db, 'UPDATE source_grants SET allowed=0, updated_at=?, revision=revision+1 WHERE id=?', ts, grantId);
      run(this.db, 'UPDATE assistant_profiles SET updated_at=?, revision=revision+1 WHERE id=?', ts, g.profile_id as string);
      return this.get(g.profile_id as string);
    });
  }

  /** Deletes the record of an approval (revoked or not). */
  forgetGrant(grantId: string): AssistantProfile {
    return transaction(this.db, () => {
      const g = this.grantRow(grantId);
      run(this.db, 'DELETE FROM source_grants WHERE id = ?', grantId);
      run(this.db, 'UPDATE assistant_profiles SET updated_at=?, revision=revision+1 WHERE id=?', now(), g.profile_id as string);
      return this.get(g.profile_id as string);
    });
  }

  /** The user confirms that the approved sources may travel to the connection's current destination. `destination` must still be the connection's (the user confirms what they saw). */
  confirmScope(profileId: string, destination: unknown): AssistantProfile {
    if (!isDestination(destination)) throw new AppError('VALIDATION', 'Invalid destination.');
    return transaction(this.db, () => {
      const profile = this.get(profileId);
      const dest = this.destinationFor(profile);
      if (dest === null) throw new AppError('VALIDATION', 'This assistant has no connection to confirm.');
      if (dest !== destination) throw new AppError('CONFLICT', 'The assistant\'s connection changed since you looked at it. Review it again.', { kind: 'destination_changed', destination: dest });
      const ts = now();
      for (const g of profile.grants) {
        if (!g.allowed || DESTINATION_RANK[g.confirmedDestination] >= DESTINATION_RANK[dest]) continue;
        run(this.db, 'UPDATE source_grants SET confirmed_destination=?, updated_at=?, revision=revision+1 WHERE id=?', dest, ts, g.id);
      }
      run(this.db, 'UPDATE assistant_profiles SET updated_at=?, revision=revision+1 WHERE id=?', ts, profile.id);
      return this.get(profileId);
    });
  }

  /**
   * The sources this assistant may use right now, with this connection. This is the check that retrieval and sending call
   * (Tasks 12 and 13); it reads the stored state each time, so a revoke or a changed connection applies immediately.
   */
  effectiveScope(profileId: string): ScopeResolution {
    return this.viewById(profileId).scope;
  }

  /**
   * The user confirms that the assistant's approved sources may be sent to the EMBEDDING service at `destination`, which must still
   * be that service's current destination (the user confirms what they saw). Raises only `embedding_confirmed_destination`; the
   * approvals for the chat model are not touched, so this never widens what a chat model may receive.
   */
  confirmEmbeddingDestination(profileId: string, destination: unknown, current: Destination | null): AssistantProfile {
    if (!isDestination(destination)) throw new AppError('VALIDATION', 'Invalid destination.');
    return transaction(this.db, () => {
      const profile = this.get(profileId);
      if (current === null) throw new AppError('VALIDATION', 'No embedding service is configured, so there is nothing to confirm.', { kind: 'embedding_not_configured' });
      if (current !== destination) throw new AppError('CONFLICT', 'The embedding service changed since you looked at it. Review it again.', { kind: 'destination_changed', destination: current });
      const ts = now();
      for (const g of profile.grants) {
        if (!g.allowed || DESTINATION_RANK[g.embeddingConfirmedDestination] >= DESTINATION_RANK[current]) continue;
        run(this.db, 'UPDATE source_grants SET embedding_confirmed_destination=?, updated_at=?, revision=revision+1 WHERE id=?', current, ts, g.id);
      }
      run(this.db, 'UPDATE assistant_profiles SET updated_at=?, revision=revision+1 WHERE id=?', ts, profile.id);
      return this.get(profileId);
    });
  }

  /**
   * The check that must pass IMMEDIATELY BEFORE any source text is sent to the embedding service (G04, G10). It reads the stored
   * state each time. Passes only when the assistant may use this source and part with its current chat connection AND the user
   * confirmed that the source may travel as far as `embeddingDestination`. With no embedding service configured nothing may be sent.
   */
  authorizeSend(profileId: string, req: SourceRequest, embeddingDestination: Destination | null): SourceGrant {
    if (embeddingDestination === null) throw new AppError('PERMISSION', 'No embedding service is configured, so nothing is sent.', { kind: 'embedding_not_configured' });
    const g = this.authorize(profileId, req);
    if (DESTINATION_RANK[embeddingDestination] > DESTINATION_RANK[g.embeddingConfirmedDestination]) {
      throw new AppError('PERMISSION', `This source has not been confirmed for the embedding service's destination (${embeddingDestination === 'online' ? 'the internet' : 'another device on your network'}). Confirm it first.`,
        { kind: 'embedding_confirmation_required', destination: embeddingDestination });
    }
    return g;
  }

  /** Throws PERMISSION unless the assistant may read this source (and part) with its current connection. */
  authorize(profileId: string, req: SourceRequest): SourceGrant {
    const scope = this.effectiveScope(profileId);
    const g = scope.effective.find((x) => x.kind === req.kind && x.targetId === req.targetId);
    if (!g) {
      const pending = scope.needsConfirmation.some((x) => x.kind === req.kind && x.targetId === req.targetId);
      throw new AppError('PERMISSION', pending
        ? 'This source was approved for a nearer destination. Confirm the assistant\'s current destination first.'
        : 'This assistant has not been approved to use this source.', { kind: pending ? 'confirmation_required' : 'not_approved' });
    }
    if (req.kind === 'project' && req.part !== undefined && !g.parts.includes(req.part)) {
      throw new AppError('PERMISSION', 'This assistant has not been approved to use this part of the project.', { kind: 'part_not_approved' });
    }
    return g;
  }
}
