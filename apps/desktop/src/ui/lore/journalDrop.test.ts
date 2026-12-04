import { describe,expect,it } from 'vitest';
import { journalDropDestination, type JournalDropCandidate } from './journalDrop';

const id='20000000-0000-4000-8000-000000000001';
const scene:JournalDropCandidate={target:{kind:'document',id},rect:{left:160,right:420,top:535,bottom:565,width:260,height:30}};
describe('journal assignment drop geometry',()=>{
  it('resolves the same scene through a transient overlay at the measured destination',()=>{
    expect(journalDropDestination([scene],{x:222,y:550})).toEqual({kind:'document',id});
  });
  it('never chooses another row when the pointer is outside the destination',()=>{
    expect(journalDropDestination([scene],{x:222,y:565})).toBeNull();
    expect(journalDropDestination([scene],{x:159,y:550})).toBeNull();
  });
  it('rejects hidden, disabled, non-manuscript and invalid targets',()=>{
    const point={x:222,y:550};
    expect(journalDropDestination([{...scene,disabled:true}],point)).toBeNull();
    expect(journalDropDestination([{...scene,rect:{...scene.rect,height:0}}],point)).toBeNull();
    expect(journalDropDestination([{...scene,target:{kind:'lore',id}}],point)).toBeNull();
    expect(journalDropDestination([{...scene,target:{kind:'document',id:'invalid'}}],point)).toBeNull();
    expect(journalDropDestination([scene],{x:NaN,y:550})).toBeNull();
  });
  it('preserves a specific paragraph target instead of changing the entire chapter',()=>{
    expect(journalDropDestination([{...scene,target:{kind:'section',id,blockId:'paragraph_2'}}],{x:222,y:550})).toEqual({kind:'section',id,blockId:'paragraph_2'});
  });
});
