import { describe, expect, it } from 'vitest';
import type { GoalRecord } from '@nocturne/domain';
import { goalTarget } from './goalTarget';

const goal = (kind: GoalRecord['kind'], target: number, archivedAt?: string): GoalRecord => ({ id:kind, projectId:'project', kind, target, daysOfWeek:[1,3,5], dueTime:'20:00', createdAt:'2026-12-01T00:00:00Z', updatedAt:'2026-12-01T00:00:00Z', revision:1, archivedAt });

describe('Lookout configured goal target', () => {
  it('uses the saved writing target, rather than comparing the manuscript total with a daily goal', () => {
    const result = goalTarget([goal('focusedWriting',20), goal('newWords',750)]);
    expect(result).toMatchObject({ amount:750, unit:'words', goal:{kind:'newWords',dueTime:'20:00',daysOfWeek:[1,3,5]} });
  });
  it('supports other configured goal units and excludes archived schedules', () => {
    expect(goalTarget([goal('newWords',750,'2026-12-02T00:00:00Z'),goal('focusedWriting',20)])).toMatchObject({amount:20,unit:'minutes'});
    expect(goalTarget([goal('explicit',0)])).toMatchObject({amount:1,unit:'session'});
  });
  it('does not invent a target when no active goal is configured or records are unavailable', () => {
    expect(goalTarget(null)).toBeNull(); expect(goalTarget([])).toBeNull();
    expect(goalTarget([goal('research',3,'2026-12-02T00:00:00Z')])).toBeNull();
  });
});
