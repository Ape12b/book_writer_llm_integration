/** The four academy destinations. Order is the required keyboard order. */
export const ROOM_IDS = ['library', 'writing', 'tower', 'grove'] as const;
export type RoomId = (typeof ROOM_IDS)[number];

export interface RoomInfo {
  id: RoomId;
  name: string;
  purpose: string;
}

export const ROOMS: readonly RoomInfo[] = [
  { id: 'library', name: 'Library', purpose: 'Store and read imported books and your own writing.' },
  { id: 'writing', name: 'Writing Hall', purpose: 'Develop your manuscript, lore and brainstorming notes.' },
  { id: 'tower', name: 'Astronomy Tower', purpose: 'Explore story entities and relationships as constellations.' },
  { id: 'grove', name: 'Grove', purpose: 'Configure local and online assistants, knowledge sources and RAG.' }
];