/** Only what's shown in a page is loaded in one (load-gate.ts, #712): anything else would open another program in the page's name. */
import { describe, expect, it, vi } from 'vitest';
import { gateLoads, handedOver } from '../../src/main/load-gate';

const session = (...kinds: string[]) => ({ protocol: { isProtocolHandled: (kind: string) => kinds.includes(kind) } }) as never;

describe('an address handed to another program', () => {
  it.each<[string, boolean]>([
    ['https://example.com/a', false],
    ['HTTP://example.com', false],
    ['file:///home/me/a.html', false],
    ['about:blank', false],
    ['data:text/html,hi', false],
    ['blob:https://example.com/1', false],
    ['chrome-extension://abcdefghijklmnopabcdefghijklmnop/options.html', false],
    ['chrome://gpu', false],
    ['view-source:https://example.com', false],
    ['View-Source:https://example.com', false],
    // Not readable: it fails by itself, and nothing is asked.
    ['', false],
    ['example.com', false],
    ['zoommtg://zoom.us/join?confno=1', true],
    ['mailto:a@example.com', true],
    ['  MAILTO:a@example.com', true],
    ['ma\tilto:a@example.com', true],
    ['shell:startup', true],
    ['javascript:alert(1)', true],
    ['chord://shell/index.html', true],
    ['view-source:mailto:a@example.com', true],
    ['view-source:view-source:https://example.com', true],
    ['view-source:', true],
    ['x:y', true],
  ])('%j: %s', (url, over) => {
    expect(handedOver(url, session())).toBe(over);
  });

  it('Chord’s own, where it’s registered (its own pages’ session), isn’t', () => {
    expect(handedOver('chord://shell/index.html', session('chord'))).toBe(false);
    expect(handedOver('zoommtg:x', session('chord'))).toBe(true);
  });
});

it('a page loads the one kind as it’s given, and refuses the other as a load that failed', async () => {
  const loadURL = vi.fn(async () => undefined);
  const contents = { session: session(), loadURL };
  gateLoads(contents as never);
  const load = contents.loadURL as unknown as (url: string, options?: object) => Promise<void>;
  await load('https://example.com', { userAgent: 'x' });
  expect(loadURL.mock.calls).toEqual([['https://example.com', { userAgent: 'x' }]]);
  await expect(load('mailto:a@example.com')).rejects.toThrow(/mailto:/);
  expect(loadURL).toHaveBeenCalledOnce();
});
