import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { meditationElapsed, meditationPlan } from './meditationPlan';
describe('duration-specific meditation plans',()=>{
  it('keeps meaningful silence in a one-minute session',()=>{
    expect(meditationPlan(1)).toEqual({total:60,opening:30,silence:10,closing:20,track:'1'});
    expect(meditationPlan(5)).toMatchObject({total:300,opening:75,silence:180,closing:45});
    expect(meditationPlan(15)).toMatchObject({total:900,opening:75,silence:780,closing:45});
  });
  it('does not impose an ending on Timeless',()=>{
    expect(meditationPlan('Timeless')).toMatchObject({total:null,closing:0,silence:null});
    expect(meditationElapsed(1000,90,161000,null)).toBe(250);
    expect(meditationElapsed(1000,20,161000,60)).toBe(60);
  });
  it('validates actual baked cues and the requested script ending',()=>{
    const base=new URL('../public/meditation/',import.meta.url);
    const manifest=JSON.parse(readFileSync(new URL('manifest.json',base),'utf8'));
    for(const minutes of [1,5,15]){
      const row=manifest[String(minutes)];
      expect(row.total).toBe(minutes*60);
      expect(row.cues.filter((c:{type:string})=>c.type==='gong')).toHaveLength(2);
      expect(row.cues.at(-1).at+row.cues.at(-1).duration).toBeCloseTo(minutes*60,2);
      expect(row.cues.filter((c:{at:number})=>c.at>=row.opening&&c.at<row.total-row.closing)).toHaveLength(0);
    }
    expect(manifest.timeless.cues.filter((c:{type:string})=>c.type==='gong')).toHaveLength(1);
    const script=readFileSync(new URL('timeless.txt',base),'utf8').trim();
    expect(script.endsWith('Nothing else you need to do right now. Stay here as long as you need to.')).toBe(true);
  });
});
