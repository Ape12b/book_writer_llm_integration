import { SCENE_ASSETS } from '../assets';
import { SceneClock, browserHost, type ClockHost, type ClockState } from './clock';
import { createCat } from './cat';
import { createOwl } from './owl';
import { createWater } from './water';

export interface SceneSlots {
  sky: HTMLElement;
  water: HTMLElement;
  animals: HTMLElement;
  stage: HTMLElement;
}
export type SceneStatus = 'loading' | 'ready' | 'failed';
export interface ScenePrefs {
  paused: boolean;
  reducedMotion: boolean;
  speed: number;
}

/** Aurora blends continuously 1->2->3->4->1 over 24 seconds (same math as the inspector). */
export function auroraWeights(seconds: number): number[] {
  const phase = (((seconds % 24) + 24) % 24) / 6, index = Math.floor(phase), u = phase - index, eased = u * u * (3 - 2 * u);
  const w = [0, 0, 0, 0];
  w[index] = 1 - eased;
  w[(index + 1) % 4] = eased;
  return w;
}

/**
 * Lifecycle-managed academy animation. mount() builds sky/water/animal layers into the given slots and
 * starts the shared clock; dispose() cancels the frame loop and every listener and observer.
 * Animation failure never throws into routing: status becomes 'failed' and static art remains.
 */
export class AcademyScene {
  private clock: SceneClock | null = null;
  private frames: HTMLImageElement[] = [];
  private cloudBelt: HTMLElement | null = null;
  private owl: ReturnType<typeof createOwl> | null = null;
  private cat: ReturnType<typeof createCat> | null = null;
  private water: ReturnType<typeof createWater> | null = null;
  private nodes: Node[] = [];
  private resizeObserver: ResizeObserver | null = null;
  private stageWidth = 1672;
  private disposed = false;
  private lastWaterFrame = -1;

  constructor(
    private readonly slots: SceneSlots,
    private readonly onStatus: (s: SceneStatus) => void,
    private readonly host: ClockHost = browserHost
  ) {}

  mount(initial: ScenePrefs): void {
    const { sky, water, animals, stage } = this.slots;
    const preloads: Promise<unknown>[] = [];
    const img = (src: string, cls: string): HTMLImageElement => {
      const el = new Image();
      el.src = src; el.alt = ''; el.className = cls; el.setAttribute('aria-hidden', 'true');
      preloads.push(el.decode());
      return el;
    };
    const base = img(SCENE_ASSETS.skyBase, 'scene-img');
    const ribbons = document.createElement('div');
    ribbons.className = 'aurora-stack';
    this.frames = SCENE_ASSETS.auroraFrames.map((u) => img(u, 'scene-img sky-frame'));
    ribbons.append(...this.frames);
    const clouds = document.createElement('div');
    clouds.className = 'cloud-belt';
    clouds.style.backgroundImage = `url('${SCENE_ASSETS.clouds}')`;
    const cloudProbe = new Image(); cloudProbe.src = SCENE_ASSETS.clouds; preloads.push(cloudProbe.decode());
    this.cloudBelt = clouds;
    sky.append(base, ribbons, clouds);

    this.owl = createOwl(SCENE_ASSETS.owlSprites);
    this.cat = createCat(SCENE_ASSETS.catForms, SCENE_ASSETS.catBurst);
    this.water = createWater(SCENE_ASSETS.water);
    preloads.push(this.owl.loaded, this.cat.loaded, this.water.loaded);
    water.append(this.water.canvas);
    animals.append(this.cat.canvas, this.owl.canvas);
    this.nodes = [base, ribbons, clouds, this.water.canvas, this.cat.canvas, this.owl.canvas];

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver((entries) => {
        const w = entries[0]?.contentRect.width;
        if (w) this.stageWidth = w;
      });
      this.resizeObserver.observe(stage);
    }
    this.stageWidth = stage.clientWidth || 1672;

    this.clock = new SceneClock(this.host, (elapsed, state) => this.render(elapsed, state));
    this.clock.update({ ...initial, ready: false });
    this.onStatus('loading');
    Promise.all(preloads).then(
      () => {
        if (this.disposed) return;
        this.clock?.update({ ready: true });
        this.onStatus('ready');
      },
      () => {
        if (this.disposed) return;
        this.onStatus('failed'); // animation layers stay static; routing is unaffected
      }
    );
  }

  setPrefs(p: ScenePrefs): void {
    this.clock?.update(p);
  }

  private render(elapsed: number, state: ClockState): void {
    if (this.disposed) return;
    const still = state.reducedMotion;
    const t = still ? 0 : elapsed;
    const weights = auroraWeights(t);
    this.frames.forEach((f, i) => (f.style.opacity = String(weights[i])));
    if (this.cloudBelt) this.cloudBelt.style.backgroundPositionX = `${((t / 100) % 1) * this.stageWidth}px`;
    if (!state.ready) return;
    this.owl?.draw(t);
    this.cat?.draw(t, !still);
    const frame = Math.floor(t * 30);
    if (this.water && (this.lastWaterFrame !== frame || still)) {
      this.water.draw(t, 0.8, !still);
      this.lastWaterFrame = frame;
    }
  }

  dispose(): void {
    this.disposed = true;
    this.clock?.dispose();
    this.clock = null;
    this.resizeObserver?.disconnect();
    this.resizeObserver = null;
    for (const n of this.nodes) n.parentNode?.removeChild(n);
    this.nodes = [];
    this.frames = [];
    this.owl = this.cat = this.water = null;
  }
}