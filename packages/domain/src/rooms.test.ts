import { describe, expect, it } from 'vitest';
import { ROOMS, ROOM_IDS, isCommandName } from './index';

describe('domain basics', () => {
  it('keeps the required keyboard order of rooms', () => {
    expect(ROOM_IDS).toEqual(['library', 'writing', 'tower', 'grove']);
    expect(ROOMS.map((r) => r.id)).toEqual([...ROOM_IDS]);
  });
  it('rejects unknown IPC commands', () => {
    expect(isCommandName('app:info')).toBe(true);
    expect(isCommandName('fs:read')).toBe(false);
  });
});