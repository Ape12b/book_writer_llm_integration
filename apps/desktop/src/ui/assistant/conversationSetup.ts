import { DEFAULT_ASSISTANT_ID, type AssistantView, type ChatPlace, type NocturneCommands } from '@nocturne/domain';

export const conversationPlaceId = (place: ChatPlace): string => place.kind === 'book' ? place.itemId : place.kind === 'project' ? place.projectId : 'workspace';

/** Legacy source=true was automatic, so it is not an explicit opt-in for the new conversation flow. */
export function conversationOptions(saved: Record<string, unknown> | null | undefined, presets: readonly AssistantView[]) {
  if (saved?.schemaVersion !== 2) return { useSources: false, includeHistory: true, presetId: '' };
  const presetId = typeof saved.presetId === 'string' && saved.presetId !== DEFAULT_ASSISTANT_ID && presets.some(item => item.profile.id === saved.presetId) ? saved.presetId : '';
  return { useSources: saved.useSources === true, includeHistory: saved.includeHistory !== false, presetId };
}

/** Mark a menu action when queued; closing the pane abandons it without replaying it later. */
export function consumeActionNonce(session: { lastActionNonce: number | null }, nonce: number): boolean {
  if (!Number.isSafeInteger(nonce) || nonce < 0 || (session.lastActionNonce !== null && nonce <= session.lastActionNonce)) return false;
  session.lastActionNonce = nonce;
  return true;
}

/** An asynchronous send may clear only the exact composer/action version it submitted. */
export function canResetSubmittedDraft(sent: { revision: number; actionNonce: number | null }, current: { revision: number; actionNonce: number | null }): boolean {
  return sent.revision === current.revision && sent.actionNonce === current.actionNonce;
}

/** One named source only. Existing approved project parts are preserved and displayed before confirmation. */
export function selectionGrantRequest(view: AssistantView | null, place: ChatPlace): NocturneCommands['assistant:grant']['request'] | null {
  if (!view?.connection || place.kind === 'workspace') return null;
  const existing = place.kind === 'project' ? view.profile.grants.find(grant => grant.allowed && grant.kind === 'project' && grant.targetId === place.projectId) : null;
  return {
    profileId: view.profile.id,
    kind: place.kind === 'book' ? 'libraryItem' : 'project',
    targetId: conversationPlaceId(place),
    ...(place.kind === 'project' ? { parts: [...new Set([...(existing?.parts ?? []), 'manuscript' as const])] } : {}),
    confirmDestination: view.connection.destination
  };
}
