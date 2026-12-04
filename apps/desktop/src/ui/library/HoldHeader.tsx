import type { ReactNode } from 'react';
import type { RoomId } from '@nocturne/domain';
import { Popover } from '../components/Primitives';
import { NavigationButton, NavigationIcon, type NavigationIconName } from '../components/Navigation';

const WORKSPACES: readonly {id:RoomId;name:string;icon:NavigationIconName}[]=[{id:'writing',name:'Write',icon:'write'},{id:'library',name:'Read',icon:'read'},{id:'tower',name:'Insights',icon:'insights'},{id:'grove',name:'AI Crew',icon:'crew'}];
export function WorkspaceMenu({onEnter,current}:{onEnter(room:RoomId):void;current?:RoomId|null}){
  return <Popover label="Navigate" closeOnAction className="pp-nav-popover" summaryClassName="pp-nav-button" icon={<NavigationIcon name="compass"/>} chevron={<NavigationIcon name="chevron"/>}>{WORKSPACES.map(room=><button key={room.id} type="button" className="pp-nav-menu-item" data-destination={room.id} aria-current={current===room.id?'page':undefined} onClick={()=>onEnter(room.id)}><NavigationIcon name={room.icon}/><span>{room.name}</span></button>)}</Popover>;
}
export function HoldHeader({ onReturn, navigationLabel = 'Workspace navigation', children }: { onReturn(): void; navigationLabel?: string; children?: ReactNode }) {
  return <header className="topbar hold-topbar pp-navigation-header">
    <button className="hold-wordmark" onClick={onReturn} aria-label="Prose & Plunder · Return to ship"><span className="hold-monogram" aria-hidden="true">P</span><span>Prose &amp; Plunder</span></button>
    <nav className="hold-header-actions pp-navigation-actions" aria-label={navigationLabel}>
      <NavigationButton icon="ship" className="academy-button" data-destination="academy" onClick={onReturn}>Return to ship</NavigationButton>
      {children}
    </nav>
  </header>;
}
