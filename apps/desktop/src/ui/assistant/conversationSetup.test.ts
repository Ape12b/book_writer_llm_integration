import { describe, expect, it } from 'vitest';
import { DEFAULT_ASSISTANT_ID, type AssistantView } from '@nocturne/domain';
import { canResetSubmittedDraft, consumeActionNonce, conversationOptions, conversationPlaceId, selectionGrantRequest } from './conversationSetup';

const preset = { profile: { id: 'preset-a' } } as AssistantView;
const base = { profile: { id: DEFAULT_ASSISTANT_ID } } as AssistantView;
function view() {
  return {
    profile: { id: DEFAULT_ASSISTANT_ID, grants: [
      { allowed: true, kind: 'project', targetId: 'story', parts: ['lore', 'notes'] },
      { allowed: true, kind: 'project', targetId: 'other', parts: ['lore'] }
    ] },
    connection: { destination: 'online' }
  } as unknown as AssistantView;
}

describe('conversation defaults and menu actions', () => {
  it('does not restore the old automatically enabled source retrieval or mandatory profile', () => {
    expect(conversationOptions({ profileId: 'preset-a', useSources: true }, [preset])).toEqual({ presetId: '', useSources: false, includeHistory: true });
    expect(conversationOptions(null, [preset, base])).toEqual({ presetId: '', useSources: false, includeHistory: true });
  });
  it('restores only versioned explicit options and falls back safely when a preset was deleted', () => {
    expect(conversationOptions({ schemaVersion: 2, presetId: 'preset-a', useSources: true, includeHistory: false }, [preset])).toEqual({ presetId: 'preset-a', useSources: true, includeHistory: false });
    expect(conversationOptions({ schemaVersion: 2, presetId: 'deleted' }, [preset])).toEqual({ presetId: '', useSources: false, includeHistory: true });
    expect(conversationOptions({ schemaVersion: 2, presetId: DEFAULT_ASSISTANT_ID }, [base])).toEqual({ presetId: '', useSources: false, includeHistory: true });
  });
  it('consumes selection actions when queued, rejecting reopening and older requests', () => {
    const session = { lastActionNonce: null as number | null };
    expect(consumeActionNonce(session, 4)).toBe(true);
    expect(consumeActionNonce(session, 4)).toBe(false);
    expect(consumeActionNonce(session, 3)).toBe(false);
    expect(consumeActionNonce(session, NaN)).toBe(false);
    expect(consumeActionNonce(session, 5)).toBe(true);
    expect(session.lastActionNonce).toBe(5);
  });
  it('keeps project, book and workspace conversation keys distinct', () => {
    expect(conversationPlaceId({ kind: 'project', projectId: 'story' })).toBe('story');
    expect(conversationPlaceId({ kind: 'book', itemId: 'book' })).toBe('book');
    expect(conversationPlaceId({ kind: 'workspace' })).toBe('workspace');
  });
  it('clears only an unchanged draft from the action actually submitted', () => {
    const sent = { revision: 4, actionNonce: 10 };
    expect(canResetSubmittedDraft(sent, { revision: 4, actionNonce: 10 })).toBe(true);
    expect(canResetSubmittedDraft(sent, { revision: 5, actionNonce: 10 })).toBe(false); // New typing or mode change.
    expect(canResetSubmittedDraft(sent, { revision: 6, actionNonce: 10 })).toBe(false); // Typing then undoing to the same text still wins.
    expect(canResetSubmittedDraft(sent, { revision: 4, actionNonce: 11 })).toBe(false); // A second Explain is queued.
    expect(canResetSubmittedDraft({ revision: 4, actionNonce: null }, { revision: 4, actionNonce: 11 })).toBe(false);
    expect(canResetSubmittedDraft({ revision: 4, actionNonce: null }, { revision: 4, actionNonce: null })).toBe(true);
  });
});

describe('inline source confirmation', () => {
  it('confirms exactly the current source and destination while preserving displayed project parts', () => {
    expect(selectionGrantRequest(view(), { kind: 'project', projectId: 'story' })).toEqual({ profileId: DEFAULT_ASSISTANT_ID, kind: 'project', targetId: 'story', parts: ['lore', 'notes', 'manuscript'], confirmDestination: 'online' });
  });
  it('adds manuscript permission without copying permissions from other projects', () => {
    expect(selectionGrantRequest(view(), { kind: 'project', projectId: 'new-story' })?.parts).toEqual(['manuscript']);
    const revoked = view(); revoked.profile.grants[0]!.allowed = false;
    expect(selectionGrantRequest(revoked, { kind: 'project', projectId: 'story' })?.parts).toEqual(['manuscript']);
  });
  it('uses a book-only grant and offers no meaningless workspace or disconnected grant', () => {
    expect(selectionGrantRequest(view(), { kind: 'book', itemId: 'book' })).toEqual({ profileId: DEFAULT_ASSISTANT_ID, kind: 'libraryItem', targetId: 'book', confirmDestination: 'online' });
    expect(selectionGrantRequest(view(), { kind: 'workspace' })).toBeNull();
    const disconnected = view(); disconnected.connection = null;
    expect(selectionGrantRequest(disconnected, { kind: 'book', itemId: 'book' })).toBeNull();
  });
});
