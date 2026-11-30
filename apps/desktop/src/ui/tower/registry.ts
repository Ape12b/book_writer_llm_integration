// The application's one Tower module registry, with the built-in modules registered. A later module registers itself here (see modules.ts).
import { registerBuiltinTowerModules } from './builtinModules';
import { TowerModuleRegistry } from './modules';

export const towerRegistry = new TowerModuleRegistry();
registerBuiltinTowerModules(towerRegistry);
