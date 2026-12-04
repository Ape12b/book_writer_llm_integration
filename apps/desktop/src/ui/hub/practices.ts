/** Curated canonical verses. Meanings and prompts are original paraphrases, not attributed translations. */
export const REFLECTIONS = [
  { id: 'compassion', virtue: 'Compassion', tradition: 'Buddhism · Pāli', source: 'Dhammapada 5',
    original: 'Na hi verena verāni sammantīdha kudācanaṃ; averena ca sammanti, esa dhammo sanantano.',
    meaning: 'Hostility does not resolve hostility. Freedom from hostility is the enduring way to end it.',
    question: 'Where could you respond with care instead of returning hurt?',
    url: 'https://www.accesstoinsight.org/tipitaka/kn/dhp/dhp.01.budd.html' },
  { id: 'patience', virtue: 'Steady effort', tradition: 'Hinduism · Sanskrit', source: 'Bhagavad Gītā 2.47',
    original: 'कर्मण्येवाधिकारस्ते मा फलेषु कदाचन। मा कर्मफलहेतुर्भूर्मा ते सङ्गोऽस्त्वकर्मणि॥',
    transliteration: 'Karmaṇy evādhikāras te mā phaleṣu kadācana; mā karma-phala-hetur bhūr mā te saṅgo ’stv akarmaṇi.',
    meaning: 'Attend to the action that is yours to do without clinging to its reward. Letting go of the reward is not a reason to abandon action.',
    question: 'What small action can you take today without demanding a particular outcome?',
    url: 'https://www.holy-bhagavad-gita.org/chapter/2/verse/47/' },
  { id: 'equanimity', virtue: 'Equanimity', tradition: 'Hinduism · Sanskrit', source: 'Bhagavad Gītā 2.48',
    original: 'योगस्थः कुरु कर्माणि सङ्गं त्यक्त्वा धनञ्जय। सिद्ध्यसिद्ध्योः समो भूत्वा समत्वं योग उच्यते॥',
    transliteration: 'Yoga-sthaḥ kuru karmāṇi saṅgaṃ tyaktvā dhanañjaya; siddhy-asiddhyoḥ samo bhūtvā samatvaṃ yoga ucyate.',
    meaning: 'Act with steadiness, releasing attachment and meeting success and failure with an even mind. This balance is called yoga.',
    question: 'How might you give your full care to the next step while holding its outcome lightly?',
    url: 'https://www.holy-bhagavad-gita.org/chapter/2/verse/48/' },
  { id: 'truth', virtue: 'Truthfulness', tradition: 'Buddhism · Pāli', source: 'Dhammapada 224',
    original: 'Saccaṃ bhaṇe na kujjheyya, dajjā appampi yācito; etehi tīhi ṭhānehi, gacche devāna santike.',
    meaning: 'Speak truthfully, do not give in to anger, and share what you can, even when you have little. The verse connects these practices with a heavenly destination.',
    question: 'What would an honest, gentle and generous response look like right now?',
    url: 'https://www.accesstoinsight.org/tipitaka/kn/dhp/dhp.17.budd.html' }
] as const;

export type SessionState = { duration: number; elapsed: number; running: boolean; complete: boolean };
export function advanceSession(state: SessionState, delta: number): SessionState {
  if (!state.running) return state;
  const elapsed = Math.min(state.duration, state.elapsed + Math.max(0, delta));
  return { ...state, elapsed, complete: elapsed >= state.duration, running: elapsed < state.duration };
}
export function timeLabel(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}
export const GUIDANCE = [
  { at: 0, text: 'Let this be a small pause. Find a comfortable position. Let your shoulders soften. Keep your breath easy and natural.' },
  { at: .16, text: 'Notice the next breath arriving, and the next breath leaving. There is nothing to force, and nothing to achieve.' },
  { at: .36, text: 'Listen to the waves. When a thought arrives, notice it gently, then return to the feeling of breathing.' },
  { at: .59, text: 'Let your attention rest here. If it wanders, beginning again is part of the practice.' },
  { at: .79, text: 'Feel the support beneath you. Let the next few breaths move at their own pace.' },
  { at: .94, text: 'Notice the room around you. When you are ready, carry a little of this steadiness into your next step.' }
] as const;
export function guidanceFor(minutes: number): readonly { at: number; text: string }[] {
  return minutes === 1 ? [
    { ...GUIDANCE[0], at: 0 }, { ...GUIDANCE[2], at: .35 }, { ...GUIDANCE[5], at: .78 }
  ] : GUIDANCE;
}
