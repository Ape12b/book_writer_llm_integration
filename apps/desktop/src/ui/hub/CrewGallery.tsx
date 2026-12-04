import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import type { RoomId } from '@nocturne/domain';
import { Button, Drawer } from '../components/Primitives';
import { HoldHeader, WorkspaceMenu } from '../library/HoldHeader';
import { NavigationButton } from '../components/Navigation';
import { CREW_IDS, CREW_MEMBERS, SHIP_HISTORY, type CrewId, type CrewStatus } from './crewData';
import { CrewViewport } from './CrewViewport';
import { BansheeOrb } from '../assistant/BansheeOrb';
import { openBanshee, playBansheeChime } from '../assistant/bansheeStore';
import { useApp } from '../app/AppState';
import './crew-gallery.css';

const CREW_TABS = [...CREW_IDS, 'bloodforger'] as const;
type CrewTab = typeof CREW_TABS[number];

export function CrewGallery({ reduced, onClose, onEnter, onPreferences }: {
  reduced:boolean; onClose():void; onEnter(room:RoomId):void; onPreferences():void;
}) {
  const app=useApp();
  const [greeting,setGreeting]=useState(false);
  const [tab,setTab]=useState<CrewTab>('captain');
  const [selected,setSelected]=useState<CrewId>('captain');
  const [status,setStatus]=useState<CrewStatus>({character:'captain',status:'loading'});
  const [filmError,setFilmError]=useState(false);
  const [hidden,setHidden]=useState(()=>document.hidden);
  const film=useRef<HTMLVideoElement>(null);
  const storyOpen=tab==='bloodforger';
  const member=CREW_MEMBERS.find(item=>item.id===selected)!;
  useEffect(()=>{const clip=film.current;return()=>clip?.pause();},[storyOpen]);
  useEffect(()=>{
    const visibility=()=>{setHidden(document.hidden);if(document.hidden)film.current?.pause();};
    document.addEventListener('visibilitychange',visibility);
    return()=>document.removeEventListener('visibilitychange',visibility);
  },[]);
  const choose=(id:CrewTab)=>{
    if(id===tab)return;
    film.current?.pause();setFilmError(false);setGreeting(false);
    if(id!=='bloodforger'&&id!==selected){
      setStatus({character:id,status:'loading'});setSelected(id);
    }
    setTab(id);
  };
  const keyTab=(event:KeyboardEvent<HTMLButtonElement>,index:number)=>{
    const next=event.key==='ArrowRight'?CREW_TABS[(index+1)%CREW_TABS.length]
      :event.key==='ArrowLeft'?CREW_TABS[(index+CREW_TABS.length-1)%CREW_TABS.length]
      :event.key==='Home'?CREW_TABS[0]:event.key==='End'?CREW_TABS[CREW_TABS.length-1]:null;
    if(next){event.preventDefault();choose(next);document.getElementById('crew-tab-'+next)?.focus();}
  };
  const askBanshee=()=>{
    onClose();
    requestAnimationFrame(()=>openBanshee({mode:'discuss',...(app.activeProject?{place:{kind:'project' as const,projectId:app.activeProject.id},placeTitle:app.activeProject.title}:{})}));
  };
  return <Drawer open onClose={onClose} title="Echoes of the Cursed" id="cursed-crew-gallery" className="crew-gallery"
    header={<HoldHeader onReturn={onClose}><WorkspaceMenu onEnter={onEnter}/><NavigationButton icon="preferences" onClick={onPreferences}>Preferences</NavigationButton></HoldHeader>}>
    <div className="crew-introduction"><div><h2 id="cursed-crew-gallery-heading">Echoes of the Cursed</h2><p>The souls of the Bloodforger</p></div><span>Return to ship · Esc</span></div>
    <div className="crew-tabs" role="tablist" aria-label="The Cursed Crew">
      {CREW_MEMBERS.map((item,index)=><button type="button" role="tab" key={item.id} id={'crew-tab-'+item.id}
        aria-selected={tab===item.id} aria-controls="crew-character-panel" tabIndex={tab===item.id?0:-1}
        onClick={()=>choose(item.id)} onKeyDown={event=>keyTab(event,index)}><span>{item.name}</span><small>{item.condition}</small></button>)}
      <button type="button" role="tab" className="crew-bloodforger-tab" id="crew-tab-bloodforger" aria-selected={storyOpen}
        aria-controls="crew-character-panel" tabIndex={storyOpen?0:-1} onClick={()=>choose('bloodforger')} onKeyDown={event=>keyTab(event,3)}>
        <span>Bloodforger</span><small>Watch the story so far</small>
      </button>
    </div>
    <section className={'crew-layout'+(storyOpen?' crew-film-layout':'')} id="crew-character-panel" role="tabpanel" aria-labelledby={'crew-tab-'+tab}>
      <div className="crew-display" data-character={selected} hidden={storyOpen}>
        <CrewViewport character={selected} reduced={reduced} paused={hidden||storyOpen} onStatus={next=>{if(next.character===selected)setStatus(next);}}/>
        <div className="crew-display-caption"><span>{selected==='banshee'?'Petrified body · Spirit survives':'Held in stone'}</span>
          <span role="status" aria-live="polite" className="crew-load-status" data-status={status.status}>
            {status.status==='loading'?'Summoning '+member.name.toLowerCase()+'…':status.status==='error'?'3D unavailable · You can retry below':''}
          </span>
        </div>
        {selected==='banshee'&&!storyOpen&&<div className="crew-surviving-spirit">
          <button type="button" onClick={()=>{setGreeting(true);void playBansheeChime(true);}} aria-label="Greet the Banshee spirit" aria-expanded={greeting} aria-controls="crew-spirit-greeting"><BansheeOrb phase={greeting?'ready':'idle'}/></button>
          <div id="crew-spirit-greeting" className="crew-spirit-greeting" hidden={!greeting}>
            <p role="status">Hello, Captain! I survive as a spirit. How can I be of help?</p>
            <button type="button" onClick={askBanshee}>Ask the Banshee <span aria-hidden="true">→</span></button>
          </div>
        </div>}
      </div>
      {storyOpen?<>
        <div className="crew-film-stage"><video ref={film} controls playsInline preload="none" onError={()=>setFilmError(true)}>
          <source src="./crew/assets/origin.mp4" type="video/mp4"/>Your browser cannot play this film.
        </video><p className="crew-film-caption">The supplied origin film · 24 seconds</p>
          {filmError&&<p role="alert">The film could not be played. The ship’s history is available alongside it.</p>}
        </div>
        <div className="crew-story"><p className="crew-story-eyebrow">Watch the story so far</p><h3>Bloodforger</h3>
          <div className="crew-biography">{SHIP_HISTORY.map(text=><p key={text}>{text}</p>)}</div>
          <p className="crew-film-note">This early concept film is preserved as supplied. The account above reflects the current story.</p>
          <Button className="crew-return" variant="quiet" onClick={onClose}>Return to ship <span aria-hidden="true">→</span></Button>
        </div>
      </>:<>
        <div className="crew-story" key={selected}>
          <p className="crew-story-eyebrow">{member.role}</p><h3>{member.name}</h3>
          <p className={'crew-condition '+(selected==='banshee'?'crew-condition-spectral':'')}><i aria-hidden="true"/>{member.condition}</p>
          <div className="crew-biography">{member.story.map(text=><p key={text}>{text}</p>)}</div>
          <Button className="crew-return" variant="quiet" onClick={onClose}>Return to ship <span aria-hidden="true">→</span></Button>
        </div>
      </>}
    </section>
  </Drawer>;
}

