import { describe, expect, it } from 'vitest';
import { packagedUserDataDir, rendererDevUrl } from './runtime-paths';

describe('packaged build runtime paths', () => {
  it('ignores ELECTRON_RENDERER_URL in a packaged build', () => {
    expect(rendererDevUrl(true, { ELECTRON_RENDERER_URL: 'http://evil.example/' })).toBeUndefined();
  });
  it('honors it only for an unpackaged run, and treats empty as unset', () => {
    expect(rendererDevUrl(false, { ELECTRON_RENDERER_URL: 'http://localhost:5173/' })).toBe('http://localhost:5173/');
    expect(rendererDevUrl(false, { ELECTRON_RENDERER_URL: '' })).toBeUndefined();
    expect(rendererDevUrl(false, {})).toBeUndefined();
  });
  it('keeps the installed profile apart from the development profile', () => {
    const dir = packagedUserDataDir('C:\\Users\\x\\AppData\\Roaming');
    expect(dir.endsWith('Nocturne')).toBe(true);
    expect(dir).not.toMatch(/@nocturne/);
  });
});
