import type { CSSProperties, ReactNode } from 'react';
import { artUrl, type ArtId } from './artIds';
import './pp.css';

/** TEMPORARY placeholder art (inline SVG / CSS). Marked data-art="temporary" so reviews and tests can tell it from real art. */
const FALLBACKS: Record<ArtId, ReactNode> = {
  harbour_backdrop: <svg viewBox="0 0 160 90" preserveAspectRatio="xMidYMid slice"><defs><linearGradient id="pp-sky" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#0b1622" /><stop offset="1" stopColor="#1b3a47" /></linearGradient><radialGradient id="pp-moon"><stop offset="0" stopColor="#e9e3cf" stopOpacity=".28" /><stop offset="1" stopColor="#e9e3cf" stopOpacity="0" /></radialGradient></defs><rect width="160" height="90" fill="url(#pp-sky)" /><circle cx="30" cy="16" r="26" fill="url(#pp-moon)" /><path d="M0 62q20-5 40 0t40 0 40 0 40 0V90H0Z" fill="#0d2230" /><path d="M0 72q20-4 40 0t40 0 40 0 40 0V90H0Z" fill="#08131d" /></svg>,
  librarian_idle: <svg viewBox="0 0 96 128"><ellipse cx="48" cy="40" rx="17" ry="20" fill="#bfeee8" opacity=".55" /><path d="M20 126c0-40 10-68 28-68s28 28 28 68Z" fill="#5fd1c4" opacity=".4" /><circle cx="42" cy="38" r="2.5" fill="#08111b" /><circle cx="54" cy="38" r="2.5" fill="#08111b" /></svg>,
  librarian_searching: <svg viewBox="0 0 96 128"><ellipse cx="48" cy="40" rx="17" ry="20" fill="#bfeee8" opacity=".55" /><path d="M20 126c0-40 10-68 28-68s28 28 28 68Z" fill="#5fd1c4" opacity=".4" /><circle cx="42" cy="38" r="2.5" fill="#08111b" /><circle cx="54" cy="38" r="2.5" fill="#08111b" /><circle cx="76" cy="70" r="9" fill="none" stroke="#e0c27a" strokeWidth="3" /></svg>,
  librarian_found: <svg viewBox="0 0 96 128"><ellipse cx="48" cy="40" rx="17" ry="20" fill="#bfeee8" opacity=".6" /><path d="M20 126c0-40 10-68 28-68s28 28 28 68Z" fill="#5fd1c4" opacity=".45" /><path d="M40 40q3 4 6 0M50 40q3 4 6 0" stroke="#08111b" strokeWidth="2" fill="none" /><rect x="60" y="64" width="22" height="28" rx="2" fill="#e0c27a" /></svg>,
  librarian_shriek: <svg viewBox="0 0 96 128"><ellipse cx="48" cy="40" rx="19" ry="22" fill="#bfeee8" opacity=".7" /><path d="M16 126c0-40 12-68 32-68s32 28 32 68Z" fill="#5fd1c4" opacity=".5" /><circle cx="41" cy="36" r="4" fill="#08111b" /><circle cx="55" cy="36" r="4" fill="#08111b" /><ellipse cx="48" cy="50" rx="6" ry="9" fill="#08111b" /></svg>,
  spectral_doorway: <svg viewBox="0 0 90 120"><path d="M10 118V50a35 35 0 0 1 70 0v68Z" fill="#08111b" stroke="#5fd1c4" strokeWidth="3" /><path d="M22 118V52a23 23 0 0 1 46 0v66Z" fill="#5fd1c4" opacity=".25" /></svg>,
  zombie_pirate: <svg viewBox="0 0 64 96"><path d="M12 22 32 6l20 16-6 4H18Z" fill="#263040" stroke="#b8934a" strokeWidth="2" /><ellipse cx="32" cy="38" rx="13" ry="15" fill="#8aa88a" /><circle cx="27" cy="36" r="3" fill="#08111b" /><circle cx="38" cy="36" r="3" fill="#08111b" /><path d="M14 94c0-28 8-40 18-40s18 12 18 40Z" fill="#1c2430" /></svg>,
  monk_cutout: <svg viewBox="0 0 64 96"><circle cx="32" cy="18" r="11" fill="#d9b48a" /><path d="M10 94c2-34 8-62 22-62s20 28 22 62Z" fill="#c4772e" /><path d="M24 40l8 20 8-20" stroke="#8a4a1a" strokeWidth="3" fill="none" /></svg>,
  lantern: <svg viewBox="0 0 40 64"><path d="M20 2v8M12 10h16l3 6H9ZM9 16h22l-2 34H11Z" fill="#1b2a36" stroke="#b8934a" strokeWidth="2.5" /><ellipse cx="20" cy="33" rx="7" ry="11" fill="#f3d98b" /><ellipse cx="20" cy="33" rx="3" ry="6" fill="#fff6d0" /><path d="M10 54h20l2 6H8Z" fill="#b8934a" /></svg>,
  decay_tarnished: <span className="pp-overlay pp-overlay-tarnished" />,
  decay_mouldy: <span className="pp-overlay pp-overlay-mouldy" />,
  decay_haunted: <span className="pp-overlay pp-overlay-haunted" />,
  emblem_tarnish: <span className="pp-overlay pp-overlay-emblem-tarnish" />,
  emblem_seepage: <span className="pp-overlay pp-overlay-emblem-seepage" />
};

export interface ArtProps {
  id: ArtId;
  /** Empty (decorative) by default. Text and controls are never part of art. */
  alt?: string;
  className?: string;
  style?: CSSProperties;
}
/** Renders the real file when it exists at the stated path, otherwise the temporary fallback. The wrapper is the same either way. */
export function Art({ id, alt = '', className, style }: ArtProps) {
  const url = artUrl(id);
  const label = alt ? { role: 'img' as const, 'aria-label': alt } : { 'aria-hidden': true as const };
  return (
    <span className={`pp-art pp-art-${id}${className ? ` ${className}` : ''}`} style={style} data-art={url ? 'file' : 'temporary'} data-art-id={id} {...label}>
      {url ? <img src={url} alt="" draggable={false} /> : FALLBACKS[id]}
    </span>
  );
}
