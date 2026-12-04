/** Safe Browsing (safe-browsing/guard.ts) on a page that another extension tries to send elsewhere (own-loads.ts): the page that stays is still the one that's checked. */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { onlyOwnLoads } from '../../src/main/own-loads';
import { SafeBrowsingGuard } from '../../src/main/safe-browsing/guard';
import { fakePage } from './own-loads.fake';

beforeEach(() => void vi.useFakeTimers());
afterEach(() => void vi.useRealTimers());

const FLAGGED = 'https://flagged.test/';

/** An agent's tab with Safe Browsing on it, whose answers come as `answer` is called. */
function setup() {
  const live: { threat: { url: string } | null } = { threat: null };
  const asked: string[] = [];
  let answer: (verdict: object) => void = () => undefined;
  const page = fakePage();
  onlyOwnLoads(page.contents);
  const guard = new SafeBrowsingGuard({
    state: () => ({ live: { n1: live } }),
    warn: (_id: string, threat: { url: string }) => void (live.threat = threat),
    enabled: () => true,
    check: (urls: string[]) => (asked.push(...urls), new Promise((resolve) => (answer = resolve))),
    isTab: () => true,
    handOver: () => undefined,
    openerOf: () => undefined,
  } as never);
  guard.attach(page.contents, 'n1' as never);
  return { page, live, asked, unsafe: () => answer({ verdict: 'unsafe', kind: 'phishing' }) };
}

it.each(['sent elsewhere', 'loaded again'])('a page being checked, %s by an extension, refused: its answer still counts', async (how) => {
  const { page, live, asked, unsafe } = setup();
  void page.contents.loadURL(FLAGGED);
  await vi.runAllTimersAsync();
  if (how === 'sent elsewhere') page.extension.update('https://elsewhere.test/');
  // Its request is paused and dropped in an agent's tab: it's only its start that counts here.
  else page.contents.emit('did-start-navigation' as never, { url: FLAGGED, isMainFrame: true, isSameDocument: false } as never);
  expect(asked).toEqual([FLAGGED]);
  unsafe();
  await vi.advanceTimersByTimeAsync(0);
  expect(live.threat?.url).toBe(FLAGGED);
});
