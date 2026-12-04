import { useEffect, useState } from 'react';
import '../public/shared/model-arrival.css';

/** Covers the iframe's first navigation; the scene owns its first-frame reveal. */
export function ModelArrival({ label, still = false }: { label: string; still?: boolean }) {
  const [hidden,setHidden]=useState(()=>document.hidden);
  useEffect(()=>{const update=()=>setHidden(document.hidden);document.addEventListener('visibilitychange',update);return()=>document.removeEventListener('visibilitychange',update);},[]);
  return <div className="model-arrival" data-still={still||hidden} role="status">
    <div className="model-arrival__mist" aria-hidden="true"><i/><i/><i/></div>
    <div className="model-arrival__center"><span className="model-arrival__seal" aria-hidden="true"/><p className="model-arrival__label">{label}</p></div>
  </div>;
}
