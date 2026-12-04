// What the sidebar remembers while the app is open (a draft question, the running request, the way back after opening a citation).
// The optional preset, history/source options and sidebar position are saved in workspace state; a half-written
// question is kept in memory so that leaving and coming back does not lose it. Nothing here is sent anywhere.
import type { ChatMode } from '@nocturne/domain';
import type { ReadingSelection } from '../capture/captureLogic';

export interface SidebarSession {
  draft: string;
  mode: ChatMode;
  /** The request being followed (it keeps running in the main process even when the sidebar is not on screen). */
  runId: string | null;
  /** The last request, for Retry. */
  lastQuestion: string;
  /** Where "Back" goes after a citation was opened inside the same page. */
  backTo: { label: string; kind: 'document'; documentId: string } | { label: string; kind: 'reader'; itemId: string; locator: unknown } | null;
  /** Edited text of a suggestion that is being reviewed, by proposal id. */
  editedProposals: Record<string, string>;
  /** NF-10: the place in the book each answer was about, by answer id (only for answers asked in this run of the app). */
  answerReading: Record<string, ReadingSelection>;
  /** A menu action is consumed once, even when its inline pane is closed and reopened. */
  lastActionNonce: number | null;
}

const sessions = new Map<string, SidebarSession>();

export function sessionFor(key: string): SidebarSession {
  let s = sessions.get(key);
    if (!s) { s = { draft: '', mode: 'ask', runId: null, lastQuestion: '', backTo: null, editedProposals: {}, answerReading: {}, lastActionNonce: null }; sessions.set(key, s); }
  return s;
}
