import { useState } from 'react';
import './opening.css';
export function Opening({ onStart, reduced = false }: { onStart(): void; reduced?: boolean }) {
  const [failed, setFailed] = useState(false);
  return <section className="story-opening" aria-label="Prose &amp; Plunder opening screen">
    <iframe title="Prose &amp; Plunder · Board the ship" src={`./whale/index.html?intro=1&autoplay=1${reduced ? '&still=1' : ''}`} sandbox="allow-scripts allow-same-origin" onError={() => setFailed(true)} />
    {failed && <div className="opening-fallback"><h1>Prose &amp; Plunder</h1><img src="./whale/assets/ship-sketch.svg" alt="Gold engraving of a three-masted pirate ship" /></div>}
    <button className="opening-board" onClick={onStart}>Board the ship</button>
  </section>;
}
