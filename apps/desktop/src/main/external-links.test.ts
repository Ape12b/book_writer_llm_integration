import { describe, expect, it } from 'vitest';
import { listHelpLinks } from '@nocturne/ai';
import { createExternalLinkGate, testOpener } from './external-links';

describe('external link gate', () => {
  it('passes only the registered address to the opener, never the renderer string', () => {
    const opened: string[] = [];
    const gate = createExternalLinkGate((u) => { opened.push(u); });
    const link = listHelpLinks().find((l) => l.url.includes('#')) ?? listHelpLinks()[0]!;
    expect(gate.handle(link.url.split('#')[0])).toBe(true);
    expect(opened).toEqual([link.url]);
  });

  it('refuses unregistered addresses and does not call the opener', () => {
    const opened: string[] = [];
    const gate = createExternalLinkGate((u) => { opened.push(u); });
    for (const u of ['https://example.com/', 'http://lmstudio.ai/docs/developer/core/server', 'https://lmstudio.ai/docs/developer/core/server?x=1', 'file:///C:/x', undefined]) {
      expect(gate.handle(u)).toBe(false);
    }
    expect(opened).toEqual([]);
  });

  it('survives an opener that throws or rejects', async () => {
    const url = listHelpLinks()[0]!.url;
    expect(createExternalLinkGate(() => { throw new Error('boom'); }).handle(url)).toBe(true);
    expect(createExternalLinkGate(() => Promise.reject(new Error('boom'))).handle(url)).toBe(true);
    await new Promise((r) => setTimeout(r, 10));
  });
});

describe('book search gate', () => {
  const good = 'https://www.google.com/search?tbm=bks&q=moby+dick';
  it('opens a validated Books address and reports success', async () => {
    const opened: string[] = [];
    expect(await createExternalLinkGate((u) => { opened.push(u); }).openBooksSearch(good)).toBe(true);
    expect(opened).toEqual([good]);
  });
  it('refuses other hosts, schemes and help pages without calling the opener', async () => {
    const opened: string[] = [];
    const gate = createExternalLinkGate((u) => { opened.push(u); });
    for (const u of ['https://evil.example/search?tbm=bks&q=x', 'http://www.google.com/search?tbm=bks&q=x', listHelpLinks()[0]!.url, 'file:///C:/x', 7, undefined]) {
      expect(await gate.openBooksSearch(u)).toBe(false);
    }
    expect(opened).toEqual([]);
  });
  it('the help allowlist still refuses a Books address', () => {
    expect(createExternalLinkGate(() => undefined).handle(good)).toBe(false);
  });
  it('returns false (never throws) when the browser cannot be opened', async () => {
    expect(await createExternalLinkGate(() => { throw new Error('offline'); }).openBooksSearch(good)).toBe(false);
    expect(await createExternalLinkGate(() => Promise.reject(new Error('offline'))).openBooksSearch(good)).toBe(false);
  });
  it('the test opener is inert in a packaged build and without a log path', () => {
    const lines: string[] = [];
    expect(testOpener(true, { NOCTURNE_TEST_OPENER_LOG: 'x' }, () => undefined)).toBeNull();
    expect(testOpener(false, {}, () => undefined)).toBeNull();
    const o = testOpener(false, { NOCTURNE_TEST_OPENER_LOG: 'x' }, (_f, l) => lines.push(l))!;
    o('https://a'); expect(lines).toEqual(['https://a\n']);
    expect(() => testOpener(false, { NOCTURNE_TEST_OPENER_LOG: 'x', NOCTURNE_TEST_OPENER_FAIL: '1' }, () => undefined)!('u')).toThrow();
  });
});