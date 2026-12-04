import { describe, expect, it } from 'vitest';
import { advanceSession, guidanceFor, REFLECTIONS, timeLabel } from './practices';
describe('meditation timekeeping', () => {
  it('clamps at the end and cannot keep running after completion', () => {
    const finished = advanceSession({duration:60,elapsed:59.8,running:true,complete:false}, .5);
    expect(finished).toEqual({duration:60,elapsed:60,running:false,complete:true});
    expect(advanceSession(finished,100)).toBe(finished);
  });
  it('does not advance paused time or subtract a clock discontinuity', () => {
    const paused = {duration:180,elapsed:27,running:false,complete:false};
    expect(advanceSession(paused,55)).toBe(paused);
    expect(advanceSession({...paused,running:true},-5).elapsed).toBe(27);
    expect(timeLabel(60)).toBe('1:00');expect(timeLabel(.2)).toBe('0:01');expect(timeLabel(-10)).toBe('0:00');
  });
  it('gives the short recording enough space between its three prompts', () => {
    expect(guidanceFor(1).map(g=>g.at)).toEqual([0,.35,.78]);
    expect(guidanceFor(3)).toHaveLength(6);expect(guidanceFor(5)).toHaveLength(6);
  });
});
describe('curated reflections',()=>{
  it('keeps canonical text, meaning, source and editorial reflection distinct',()=>{
    for(const v of REFLECTIONS){expect(v.original.length).toBeGreaterThan(40);expect(v.source).toMatch(/Dhammapada|Bhagavad Gītā/);expect(v.url).toMatch(/^https:\/\//);expect(v.meaning).not.toEqual(v.question);}
    expect(new Set(REFLECTIONS.map(v=>v.id)).size).toBe(REFLECTIONS.length);
  });
});
