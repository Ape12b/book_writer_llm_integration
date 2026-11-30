// The Tower modules that ship with the app: Words and Lore usage. Both work offline, with no LLM and no graph module.
// NF-11 (relationship graphs) and NF-12 (temporal analysis) are DEFERRED: nothing is registered for them and no placeholder is shown. See modules.ts.
import { LorePanel } from './LorePanel';
import type { TowerModule, TowerModuleRegistry } from './modules';
import { WordsPanel } from './WordsPanel';

export const WORDS_MODULE: TowerModule = {
  id: 'words',
  label: 'Words',
  description: 'Words per act, chapter and scene, with the project total.',
  order: 10,
  available: () => ({ available: true }),
  component: WordsPanel
};

export const LORE_MODULE: TowerModule = {
  id: 'lore',
  label: 'Lore usage',
  description: 'How often each lore entry is mentioned, with the passages behind each count.',
  order: 20,
  available: () => ({ available: true }),
  component: LorePanel
};

export function registerBuiltinTowerModules(registry: TowerModuleRegistry): void {
  registry.register(WORDS_MODULE);
  registry.register(LORE_MODULE);
}
