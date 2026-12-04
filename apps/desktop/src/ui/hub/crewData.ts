export const CREW_IDS = ['captain', 'prisoner', 'banshee'] as const;
export type CrewId = typeof CREW_IDS[number];
export const isCrewId = (value: unknown): value is CrewId => typeof value === 'string' && CREW_IDS.some(id => id === value);

export const CREW_MEMBERS: readonly {
  id: CrewId; name: string; role: string; condition: string;
  story: readonly string[]; memory: string; model: string; poster: string;
}[] = [
  {
    id:'captain', name:'The Captain', role:'Former captain of the Bloodforger', condition:'Petrified',
    story:[
      'He lived on defiance: of kings, of the sea, and finally of the gods themselves. During a raid, he captured a man who claimed to know the way to a treasure under divine protection.',
      'Greed gave his defiance a destination. He took the treasure, and the curse caught him with his ambition still unspent. His body stands in stone. His defiance belongs to the ship’s history; he gives no commands now.'
    ],
    memory:'The former captain belongs to the ship’s history. You are the captain now.',
    model:'./crew/assets/captain.glb', poster:'./crew/assets/captain.jpg'
  },
  {
    id:'prisoner', name:'The Prisoner', role:'Keeper of the forbidden route', condition:'Petrified',
    story:[
      'Taken aboard during a raid, he professed knowledge of a treasure protected by the gods. He guided the crew toward it, though what he understood of its price remains uncertain.',
      'In the Brig, he spent his hours meditating and looking through the window at the sea. When the curse struck the living crew, it took him too: a final gesture held in stone.'
    ],
    memory:'The seated figure in the Brig belongs to his memories. The mat holds his practices; the window opens toward Wisdom and the whale’s guidance.',
    model:'./crew/assets/prisoner.glb', poster:'./crew/assets/prisoner.jpg'
  },
  {
    id:'banshee', name:'The Banshee', role:'Surviving spirit · Guide to the new captain', condition:'Petrified body · Surviving spirit',
    story:[
      'The curse took her body with the rest of the crew, holding it in stone. Her spirit escaped that stillness and remains aboard the Bloodforger as a wisp.',
      'She keeps the ship’s stories and guides its new captain through reading, writing and the unfinished voyage. The quiet glow beside your work is her surviving presence; the figure shown here is the body she left behind.'
    ],
    memory:'Her body remains in stone while her spirit guides the new captain. The whale leads the wider voyage. The possibility of lifting the curse remains unwritten.',
    model:'./crew/assets/banshee.glb', poster:'./crew/assets/banshee.jpg'
  }
];

export const SHIP_HISTORY = [
  'The Bloodforger once carried a living crew beneath an unyielding captain. A raid brought a prisoner aboard, and with him the promise of a treasure guarded by the gods.',
  'The captain followed that promise past every warning. The moment he seized the treasure, its curse turned the crew’s bodies to stone. Captain, prisoner and Banshee remain where the curse left them.',
  'The Banshee’s body was not spared, but her spirit endured as a wisp. Now a new captain boards the haunted vessel. Her surviving spirit offers guidance, while the whale leads the voyage beyond the ship.',
  'Practices and memories still surface aboard. The former captain is part of that history, not a voice directing the new captain’s work. The curse has not been declared eternal. Its ending, if there is one, remains unwritten.'
] as const;

export type CrewStatus = { character: CrewId; status: 'loading' | 'ready' | 'error'; message?: string };
/** The viewport may report only a known character and a bounded display status. */
export function readCrewStatus(value: unknown): CrewStatus | null {
  if (!value || typeof value !== 'object') return null;
  const data = value as Record<string, unknown>;
  if (data.type !== 'plunder:crew-status' || !isCrewId(data.character) || (data.status !== 'loading' && data.status !== 'ready' && data.status !== 'error')) return null;
  return { character:data.character, status:data.status as CrewStatus['status'],
    ...(typeof data.message === 'string' ? { message:data.message.slice(0,240) } : {}) };
}
