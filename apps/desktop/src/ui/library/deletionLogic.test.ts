import {describe,expect,it} from 'vitest';
import {projectBook} from './deletionLogic';

describe('writing project deletion target',()=>{
  const a={id:'book-a',kind:'authored' as const,projectId:'project-a'};
  const b={id:'book-b',kind:'authored' as const,projectId:'project-b'};
  const imported={id:'external-book',kind:'imported' as const,projectId:null};
  it('finds only the requested authored work regardless of selection or list order',()=>{
    expect(projectBook([b,imported,a],'project-a')).toBe(a);
    expect(projectBook([a,imported,b],'project-b')).toBe(b);
  });
  it('never falls back to an imported or unrelated book when a project is missing',()=>{
    expect(()=>projectBook([imported,b],'project-a')).toThrow('safely');
    expect(()=>projectBook([{...imported,projectId:'project-a'}],'project-a')).toThrow('safely');
  });
  it('refuses ambiguous duplicate authored entries rather than guessing',()=>{
    expect(()=>projectBook([a,{...a,id:'different-book'}],'project-a')).toThrow('safely');
  });
});
