// Lookout presentations of the app's existing counts, goals and lore. All work offline, with no graph module.
// NF-11 (relationship graphs) and NF-12 (temporal analysis) are DEFERRED: nothing is registered for them and no placeholder is shown. See modules.ts.
import { LorePanel } from './LorePanel';
import type { TowerModule, TowerModuleRegistry } from './modules';
import { WordsPanel } from './WordsPanel';
import { CaptainLogPanel } from './CaptainLogPanel';

export const WORDS_MODULE: TowerModule = {
  id: 'words',
  label: 'The Voyage',
  description: 'Your manuscript, chapter by chapter.',
  order: 10,
  available: () => ({ available: true }),
  component: WordsPanel
};

export const LORE_MODULE: TowerModule = {
  id: 'lore',
  label: 'Star Chart',
  description: 'The people, places and lore in your story.',
  order: 30,
  available: () => ({ available: true }),
  component: LorePanel
};

export const CAPTAIN_LOG_MODULE: TowerModule = {
  id: 'captains-log',
  label: 'Captain’s Log',
  description: 'Your commitments and current bearing.',
  order: 20,
  available: () => ({ available: true }),
  component: CaptainLogPanel
};

export function registerBuiltinTowerModules(registry: TowerModuleRegistry): void {
  registry.register(WORDS_MODULE);
  registry.register(CAPTAIN_LOG_MODULE);
  registry.register(LORE_MODULE);
}
