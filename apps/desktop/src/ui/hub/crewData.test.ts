import { describe, expect, it } from 'vitest';
import { isCrewId, readCrewStatus } from './crewData';

describe('crew viewer status boundary', () => {
  it('allows only known character IDs and never treats paths or object keys as a character', () => {
    expect(['captain', 'prisoner', 'banshee'].every(isCrewId)).toBe(true);
    for (const value of [null, undefined, 1, {}, ['captain'], 'Captain', '../captain', 'constructor', '__proto__', '']) expect(isCrewId(value)).toBe(false);
  });
  it('rejects unrelated messages and malformed states instead of accepting coercible values', () => {
    const valid = { type:'plunder:crew-status', character:'captain', status:'ready' };
    expect(readCrewStatus(valid)).toEqual({ character:'captain', status:'ready' });
    for (const value of [null, [], 4, 'ready', { ...valid, type:'plunder:ship-enter' }, { ...valid, character:'outsider' }, { ...valid, status:'complete' }, { ...valid, status:['ready'] }, { ...valid, status:{ toString:() => 'ready' } }]) expect(readCrewStatus(value)).toBeNull();
  });
  it('returns only display status fields and bounds optional messages from the viewer', () => {
    const status = readCrewStatus({ type:'plunder:crew-status', character:'banshee', status:'error', message:'x'.repeat(500), navigate:'/unexpected', model:'https://outside.example/character.glb' });
    expect(status).toEqual({ character:'banshee', status:'error', message:'x'.repeat(240) });
    expect(readCrewStatus({ type:'plunder:crew-status', character:'prisoner', status:'loading', message:{ html:'<b>not a message</b>' } })).toEqual({ character:'prisoner', status:'loading' });
  });
});
