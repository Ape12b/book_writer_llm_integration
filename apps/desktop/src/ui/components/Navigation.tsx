import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';
import './navigation.css';

export type NavigationIconName = 'ship' | 'compass' | 'breath' | 'preferences' | 'write' | 'read' | 'insights' | 'crew' | 'chevron' | 'pause' | 'play';
// Shared monoline paths from the approved navigation workbench; reading keeps the existing open-book metaphor.
const ICONS: Record<NavigationIconName,ReactNode> = {
  ship:<><path d="M3 16h18l-2 4H5l-2-4Z"/><path d="M9 16V5l5 3v8"/><path d="M14 16V7l4 2.5V16"/><path d="M2 20c2 1 4 1 6 0s4-1 6 0 4 1 6 0"/></>,
  compass:<><circle cx="12" cy="12" r="9"/><polygon points="15.5 8.5 13.5 13.5 8.5 15.5 10.5 10.5 15.5 8.5"/></>,
  breath:<><circle cx="12" cy="7.5" r="2.2"/><path d="M8.2 18.5c0-3.2 1.7-5.5 3.8-5.5s3.8 2.3 3.8 5.5"/><path d="M6.2 19.5c2.4-.8 9.2-.8 11.6 0"/><path d="M9.2 3.6c1.7-.9 3.9-.9 5.6 0"/></>,
  preferences:<><circle cx="12" cy="12" r="3.2"/><circle cx="12" cy="12" r="6.8" strokeDasharray="3 2.5"/><path d="M12 2.5v2.7M12 18.8v2.7M2.5 12h2.7M18.8 12h2.7M5.3 5.3l1.9 1.9M16.8 16.8l1.9 1.9M18.7 5.3l-1.9 1.9M7.2 16.8l-1.9 1.9"/></>,
  write:<path d="M17 3a2.85 2.83 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>,
  read:<><path d="M12 5c-3-2-6-2-10-1v15c4-1 7-1 10 1 3-2 6-2 10-1V4c-4-1-7-1-10 1Z"/><path d="M12 5v15"/></>,
  insights:<><circle cx="6" cy="6" r="2.5"/><circle cx="18" cy="8" r="2.5"/><circle cx="12" cy="18" r="2.5"/><path d="M8.2 7.2l7.5 1.1M7.3 8.1l3.6 7.8M16.5 10.1l-3.2 5.8"/></>,
  crew:<><circle cx="12" cy="12" r="3"/><path d="M4 9c3-3 5 2 8 0s5-3 8 0"/><path d="M4 15c3-3 5 2 8 0s5-3 8 0"/></>,
  chevron:<polyline points="6 9 12 15 18 9"/>,
  pause:<path d="M8 5v14M16 5v14"/>,
  play:<path d="m8 5 11 7-11 7Z"/>
};

export function NavigationIcon({name}:{name:NavigationIconName}) {
  return <svg className={`pp-nav-icon${name==='chevron'?' pp-nav-chevron':''}`} viewBox="0 0 24 24" aria-hidden="true" focusable="false" fill="none" stroke="currentColor" strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round">{ICONS[name]}</svg>;
}

export const NavigationButton=forwardRef<HTMLButtonElement,ButtonHTMLAttributes<HTMLButtonElement>&{icon:NavigationIconName}>(function NavigationButton({icon,className='',children,type='button',...props},ref){
  return <button ref={ref} type={type} className={`pp-nav-button ${className}`} {...props}><NavigationIcon name={icon}/><span className="pp-nav-label">{children}</span></button>;
});
