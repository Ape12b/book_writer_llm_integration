import { useEffect, useRef, useState, type FormEvent } from 'react';
import { matchLibrary, MAX_LIBRARIAN_QUERY, type LibraryEntry, type LibraryMatch } from '@nocturne/domain';
import { call } from '../app/api';
import { useApp } from '../app/AppState';
import { BansheeOrb, BansheeSoundControl } from '../assistant/BansheeOrb';
import { playBansheeChime, registerInlineBanshee, setBansheePhase, useBansheeState } from '../assistant/bansheeStore';

export const NONE_TEXT='Not on my shelves… yet.';
export const BANSHEE_REPLY='No, I do not have it. Why must you torment me so?';
export const BANSHEE_DURATION_MS=0;
interface SearchProps {go(path:string):void;onImport():void;onRevealBook(entry:LibraryEntry|null):void;active?:boolean;importLabel?:string;onDiscuss?():void}
export function GhostLibrarian({active=true,...props}:SearchProps) {
  const spirit=useBansheeState();
  useEffect(()=>active?registerInlineBanshee():undefined,[active]);
  if(!active)return null;
  return <section className="pp-librarian hold-quartermaster banshee-library" aria-label="Banshee library guide" data-video="false">
    <div className="banshee-identity"><BansheeOrb phase={spirit.phase}/><div><strong>Library guide</strong><small>Find a book · no model needed</small></div></div>
    <BansheeSoundControl/>
    {props.onDiscuss&&<button type="button" className="banshee-discuss" onClick={props.onDiscuss}>Discuss with Banshee</button>}
    <BansheeLibrarySearch {...props}/>
  </section>;
}
/** Local catalogue matching, independent of AI. External search retains its permission and reachability gates. */
export function BansheeLibrarySearch({go,onImport,onRevealBook,importLabel='Import a book'}:Omit<SearchProps,'active'>) {
  const app=useApp();
  const [text,setText]=useState(''),[matches,setMatches]=useState<LibraryMatch<LibraryEntry>[]|null>(null),[picked,setPicked]=useState('');
  const [query,setQuery]=useState(''),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
  const [available,setAvailable]=useState(false),[checking,setChecking]=useState(false),[opening,setOpening]=useState(false);
  const input=useRef<HTMLInputElement>(null),ticket=useRef(0),onlineTicket=useRef(0);
  const allowed=app.settings['library.internetSearchAllowed'];
  useEffect(()=>()=>{ticket.current++;onlineTicket.current++;onRevealBook(null);setBansheePhase('idle');},[]);
  useEffect(()=>{
    let alive=true;
    const check=async()=>{const mine=++onlineTicket.current;setAvailable(false);setChecking(false);if(!allowed||!navigator.onLine)return;
      setChecking(true);try{const result=await call('library:searchAvailability',{});if(alive&&mine===onlineTicket.current)setAvailable(result.available);}catch{}finally{if(alive&&mine===onlineTicket.current)setChecking(false);}};
    const offline=()=>{onlineTicket.current++;setAvailable(false);setChecking(false);};
    void check();addEventListener('online',check);addEventListener('offline',offline);
    return()=>{alive=false;onlineTicket.current++;removeEventListener('online',check);removeEventListener('offline',offline);};
  },[allowed]);
  const search=async(event?:FormEvent)=>{
    event?.preventDefault();const value=text.trim().replace(/\s+/g,' ');if(!value){setError('Type a title, author or tag.');input.current?.focus();return;}
    const mine=++ticket.current;setBusy(true);setError('');setNotice('');setMatches(null);setQuery(value);onRevealBook(null);setBansheePhase('working');void playBansheeChime(true);
    try{const rows=await call('library:list',{});if(mine!==ticket.current)return;const found=matchLibrary(value,rows);setMatches(found);setPicked(found[0]?.entry.id??'');onRevealBook(found[0]?.entry??null);setBansheePhase(found.length?'ready':'attention');}
    catch(reason){if(mine===ticket.current){setError(reason instanceof Error?reason.message:'The shelves could not be read.');setBansheePhase('attention');}}
    finally{if(mine===ticket.current)setBusy(false);}
  };
  const open=(entry:LibraryEntry)=>{ticket.current++;onRevealBook(null);go(`/library/read/${entry.id}`);};
  const web=async()=>{
    if(!allowed||!available||!query||opening)return;
    const mine=++ticket.current;setOpening(true);setNotice('');
    try{const result=await call('library:searchBooks',{query});if(mine===ticket.current){setNotice(result.opened?'Google Books is open in your browser.':'The online search could not be opened. Your library is still available.');if(!result.opened)setAvailable(false);}}
    catch{if(mine===ticket.current){setAvailable(false);setNotice('The online search is unavailable. Your library is still available.');}}
    finally{if(mine===ticket.current)setOpening(false);}
  };
  return <div className="banshee-library-search">
    <p className="muted">Search the books already aboard. AI is optional.</p>
    <form className="pp-librarian-form" onSubmit={event=>void search(event)} role="search">
      <label htmlFor="pp-librarian-input">Title, author or tag</label>
      <input id="pp-librarian-input" ref={input} value={text} maxLength={MAX_LIBRARIAN_QUERY} placeholder="Find a book…" onChange={event=>setText(event.target.value)}/>
      <button type="submit" disabled={busy} data-action="ask-librarian">{busy?'Searching…':'Search library'}</button>
    </form>
    {error&&<p role="alert" className="error">{error}</p>}
    <p role="status" data-testid="librarian-status">{busy?'Looking through the shelves…':matches?.length===0?NONE_TEXT:matches?`${matches.length} ${matches.length===1?'book matches':'books match'} “${query}”.`:''}</p>
    {matches&&matches.length>0&&<div className="pp-librarian-choose"><fieldset><legend>{matches.length===1?'Found on your shelves':'Choose a book'}</legend>
      {matches.map(match=><label key={match.entry.id} className="pp-librarian-choice"><input type="radio" name="banshee-book" checked={picked===match.entry.id} onChange={()=>{setPicked(match.entry.id);onRevealBook(match.entry);}}/><span><strong>{match.entry.title}</strong><span className="muted">{match.entry.author?` · ${match.entry.author}`:''}{match.kind==='similar'?' · Closest spelling match':''}</span></span></label>)}
      </fieldset><button type="button" data-action="librarian-open-selected" onClick={()=>{const entry=matches.find(match=>match.entry.id===picked)?.entry;if(entry)open(entry);}}>Open selected book</button></div>}
    {matches?.length===0&&<div className="pp-doorway" data-testid="spectral-doorway"><p>“{query}” isn’t in your library.</p>
      {allowed&&available&&<><p>Would you like to search the internet?</p><button type="button" data-action="doorway-google" disabled={opening} onClick={()=>void web()}>{opening?'Opening…':'Search the internet'}</button><p className="muted small">Opens Google Books using only your search words.</p></>}
      <button type="button" className="secondary" onClick={onImport}>{importLabel}</button><button type="button" className="secondary" onClick={()=>{setText('');setMatches(null);onRevealBook(null);input.current?.focus();}}>Try another search</button>
    </div>}
    {notice&&<p role="status">{notice}</p>}
    <details className="pp-disclosure"><summary>Online book search</summary>
      <label className="check"><input type="checkbox" role="switch" aria-label="Allow online book search" checked={allowed} disabled={checking} onChange={event=>{void app.setSetting('library.internetSearchAllowed',event.target.checked).catch(reason=>setError(reason instanceof Error?reason.message:'Preference could not be saved.'));}}/> Allow online book search</label>
    </details>
  </div>;
}
