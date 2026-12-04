import { useState } from 'react';
import { REFLECTIONS } from './practices';
import { HubDialog } from './HubDialog';
export function Reflection({ onClose }: { onClose(): void }) {
  const [index, setIndex] = useState(0); const verse = REFLECTIONS[index]!;
  return <HubDialog title="The monk · A seed of insight" onClose={onClose} side>
    <p className="hub-muted">Choose a quality to sit with. These are selected verses, never generated scripture.</p>
    <div className="hub-virtues" aria-label="Virtue">{REFLECTIONS.map((v, i) => <button key={v.id} onClick={() => setIndex(i)} aria-pressed={i === index}>{v.virtue}</button>)}</div>
    <p className="hub-eyebrow">{verse.tradition}</p><h3>{verse.source}</h3>
    <blockquote className="hub-verse">{verse.original}</blockquote>
    {'transliteration' in verse && <p className="hub-transliteration">{verse.transliteration}</p>}
    <p className="hub-caption">Meaning · original English paraphrase</p><p>{verse.meaning}</p>
    <div className="hub-reflection-prompt"><span className="hub-eyebrow">CARRY THIS WITH YOU</span><p>{verse.question}</p></div>
    <details><summary>Source and translation note</summary><p className="hub-caption">{verse.source} · {verse.url}</p><p className="hub-caption">Sanskrit verses and Pāli romanization are canonical text. The English meanings and prompts here are editorial paraphrases. Buddhist verses are gāthās; the Gītā verses are ślokas. No AI service is called.</p></details>
    <button className="hub-gold" onClick={() => setIndex((index + 1) % REFLECTIONS.length)}>Another reflection ↗</button>
  </HubDialog>;
}
