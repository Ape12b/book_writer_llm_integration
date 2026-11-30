import { describe, expect, it } from 'vitest';
import { listHelpLinks } from '@nocturne/ai';
import { createExternalLinkGate } from './external-links';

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
