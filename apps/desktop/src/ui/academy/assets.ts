// Scene art is imported from the repository's design/layers folder so it is bundled by Vite and
// resolved by URL at runtime (never by working directory or absolute path).
import skyBase from '../../../../../design/layers/sky/sky-base.png?url';
import aurora1 from '../../../../../design/layers/sky/aurora-01.png?url';
import aurora2 from '../../../../../design/layers/sky/aurora-02.png?url';
import aurora3 from '../../../../../design/layers/sky/aurora-03.png?url';
import aurora4 from '../../../../../design/layers/sky/aurora-04.png?url';
import clouds from '../../../../../design/layers/sky/clouds.png?url';
import mountains from '../../../../../design/layers/02-mountains.png?url';
import water from '../../../../../design/layers/03-water.png?url';
import terrain from '../../../../../design/layers/04-terrain.png?url';
import buildings from '../../../../../design/layers/05-buildings.png?url';
import owlSprites from '../../../../../design/layers/owl/owl-sprites.png?url';
import catForms from '../../../../../design/layers/cat/cat-forms.png?url';
import catBurst from '../../../../../design/layers/cat/transformation-burst.png?url';

/**
 * 06-animals.png is intentionally not used: the owl and cat are drawn by independent animated
 * renderers, and rendering the combined layer too would show duplicate creatures.
 */
export const SCENE_ASSETS = {
  skyBase, auroraFrames: [aurora1, aurora2, aurora3, aurora4] as const, clouds,
  mountains, water, terrain, buildings, owlSprites, catForms, catBurst
};