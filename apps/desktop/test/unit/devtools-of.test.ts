/**
 * #923 (r3, S2): a page that isn't a tab's has its DevTools in the DevTools session of the chord whose sign-ins it has
 * (Browser.toggleDevtoolsOf), never in the page's own session.
 */
import { expect, it, vi } from 'vitest';

const opened = vi.hoisted(() => [] as unknown[]);
vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : any), has: () => true });
});
vi.mock('../../src/main/devtools', async (original) => ({
  ...(await original<object>()),
  toggleDevtoolsWindow: (_page: unknown, session: unknown) => void opened.push(session),
}));
const { Browser } = await import('../../src/main/browser');

function browser(chords: Record<string, { profileId: string; proxy?: unknown }>) {
  const b = Object.create(Browser.prototype) as InstanceType<typeof Browser>;
  Object.assign(b, { options: { profileOf: () => 'work', devtoolsSession: (profileId: string | null) => ({ devtools: profileId }) }, store: { state: { chords } } });
  return b;
}
const page = { isDestroyed: () => false, session: { profiles: 'the page’s own' } };

it.each<[string, Record<string, { profileId: string; proxy?: unknown }>, unknown]>([
  ['a chord of its sign-ins: the shared DevTools session', { a: { profileId: 'work' } }, { devtools: null }],
  ['one of them with a proxy: that chord’s', { a: { profileId: 'work' }, b: { profileId: 'work', proxy: { url: 'x' } } }, { devtools: 'work' }],
  ['none: the shared one', {}, { devtools: null }],
])('%s, never the page’s', (_what, chords, session) => {
  opened.length = 0;
  browser(chords).toggleDevtoolsOf(page as never);
  expect(opened).toEqual([session]);
  expect(opened[0]).not.toBe(page.session);
});
