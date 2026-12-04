// The Tower module registry (NF-03, refinement task 19) and the module-boundary rules: analytics never imports a graph or temporal module.
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TowerModuleRegistry, type TowerModule } from './modules';

const ctx = { projectId: 'p0000000-0000-4000-8000-000000000001' };
const mod = (id: string, order: number, available = true, label = id): TowerModule => ({
  id, label, description: `${id} view`, order, available: () => (available ? { available: true } : { available: false, reason: 'Needs something' }), component: () => null
});

describe('TowerModuleRegistry', () => {
  it('lists modules by order, then id', () => {
    const r = new TowerModuleRegistry();
    r.register(mod('lore', 20)); r.register(mod('words', 10)); r.register(mod('alpha', 20));
    expect(r.list(ctx).map((l) => l.module.id)).toEqual(['words', 'alpha', 'lore']);
  });
  it('refuses a repeated id, a malformed id and an empty label (nothing is replaced silently)', () => {
    const r = new TowerModuleRegistry();
    r.register(mod('words', 10));
    expect(() => r.register(mod('words', 11))).toThrow(/already registered/);
    expect(() => r.register(mod('Words', 11))).toThrow(/Invalid Tower module id/);
    expect(() => r.register(mod('w', 11))).toThrow(/Invalid Tower module id/);
    expect(() => r.register(mod('has space', 11))).toThrow(/Invalid Tower module id/);
    expect(() => r.register(mod('ok-id', 11, true, '  '))).toThrow(/needs a label/);
    expect(r.list(ctx)).toHaveLength(1);
  });
  it('reports availability, and a module whose check throws is unavailable rather than dropped', () => {
    const r = new TowerModuleRegistry();
    r.register(mod('words', 10)); r.register(mod('later', 30, false));
    r.register({ ...mod('broken', 40), available: () => { throw new Error('boom'); } });
    const l = r.list(ctx);
    expect(l.map((x) => [x.module.id, x.availability.available])).toEqual([['words', true], ['later', false], ['broken', false]]);
    expect(l[1]!.availability.reason).toBe('Needs something');
    expect(l[2]!.availability.reason).toMatch(/could not check/);
  });
  it('resolves the tab: the wanted one if available, else the first available, else none', () => {
    const r = new TowerModuleRegistry();
    r.register(mod('words', 10)); r.register(mod('lore', 20)); r.register(mod('later', 30, false));
    expect(r.resolveTab('lore', ctx)).toBe('lore');
    expect(r.resolveTab('later', ctx)).toBe('words');
    expect(r.resolveTab('gone', ctx)).toBe('words');
    expect(r.resolveTab(null, ctx)).toBe('words');
    expect(new TowerModuleRegistry().resolveTab('words', ctx)).toBeNull();
  });
  it('a module can be unregistered, and a later module registers without any change to the registry', () => {
    const r = new TowerModuleRegistry();
    r.register(mod('words', 10));
    r.register(mod('future-view', 99));
    expect(r.get('future-view')?.label).toBe('future-view');
    expect(r.unregister('future-view')).toBe(true);
    expect(r.unregister('future-view')).toBe(false);
  });
});

describe('the built-in registry presents existing counts, commitments and lore', () => {
  it('registers three offline presentations and no relationship graphs or temporal analysis', async () => {
    const { towerRegistry } = await import('./registry');
    const l = towerRegistry.list(ctx);
    expect(l.map((x) => x.module.id)).toEqual(['words', 'captains-log', 'lore']);
    expect(l.every((x) => x.availability.available)).toBe(true);
    expect(l.map((x) => x.module.label.toLowerCase()).join(' ')).not.toMatch(/graph|constellation|relationship|timeline|temporal/);
  });
});

describe('module boundary: analytics does not import graph or temporal code', () => {
  const dir = __dirname;
  const files = readdirSync(dir).filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\.ts$/.test(f));
  const importsOf = (src: string): string[] => [...src.matchAll(/(?:from|import)\s+['"]([^'"]+)['"]/g)].map((m) => m[1]!);
  it('no file of the Tower folder imports a graph, constellation, relationship or temporal module', () => {
    expect(files.length).toBeGreaterThan(10);
    const bad: string[] = [];
    for (const f of files) for (const i of importsOf(readFileSync(join(dir, f), 'utf8'))) if (/graph|constellation|relationship|temporal/i.test(i)) bad.push(`${f} -> ${i}`);
    expect(bad).toEqual([]);
  });
  it('the Tower folder imports no storage package (it consumes typed query results only)', () => {
    const bad: string[] = [];
    for (const f of files) for (const i of importsOf(readFileSync(join(dir, f), 'utf8'))) if (/@nocturne\/storage|better-sqlite|node:sqlite|electron/.test(i)) bad.push(`${f} -> ${i}`);
    expect(bad).toEqual([]);
  });
  it('the domain analytics modules do not import graph or temporal code either', () => {
    const domain = join(dir, '..', '..', '..', '..', '..', 'packages', 'domain', 'src');
    const bad: string[] = [];
    for (const f of ['counting.ts', 'mention-index.ts', 'mention-evidence.ts']) for (const i of importsOf(readFileSync(join(domain, f), 'utf8'))) if (/graph|constellation|temporal/i.test(i)) bad.push(`${f} -> ${i}`);
    expect(bad).toEqual([]);
  });
});
