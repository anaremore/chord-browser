/**
 * Seeded interleavings of a held frame (extensions/fresh-frames.ts) with a second actor: the extension's own page and a
 * site that shows it both send the frame places, while Chromium commits, fails, stops and finishes their navigations in
 * random orders, and main's scripts run late in whatever document the frame has by then. Checked after every step:
 * main never navigates from a document that isn't its extension's, nor anywhere its extension didn't ask for; and no
 * extension document ever commits in the frame's first window.
 */
import { EventEmitter } from 'node:events';
import { describe, it, vi } from 'vitest';
import { forSeeds, invariant, type Sim } from './sim-kit';

const frames = vi.hoisted(() => new Map<string, unknown>());
vi.mock('electron', () => ({ webFrameMain: { fromId: (processId: number, routingId: number) => frames.get(`${processId}:${routingId}`) } }));
const { FRESH_FRAME, freshExtensionFrames } = await import('../../src/main/extensions/fresh-frames');

const ID = 'a'.repeat(32);
const EXT = `chrome-extension://${ID}`;
const SITE = 'https://site.test';
const HOLDS = Symbol.for('chord.freshFrameHolds');

interface Doc {
  url: string;
  origin: string;
  /** Its window: the frame's first one (kept from its first document), or one of its own. */
  window: 'first' | 'own';
  navigateError?: () => void;
}
interface Navigation {
  n: number;
  url: string;
  initiator: string;
  byMain: boolean;
}

async function run(sim: Sim) {
  const contents = Object.assign(new EventEmitter(), {
    getType: () => 'window',
    session: { extensions: { getExtension: (id: string) => (id === ID ? { manifest: {} } : null), getAllExtensions: () => [{ id: ID }] } },
  });
  // The frame's first document: blank, of the extension (its parent made it).
  let doc: Doc = { url: 'about:blank', origin: EXT, window: 'first' };
  let initial = true;
  let navs: Navigation[] = [];
  let count = 0;
  /** Where its extension asked it to go (main may only send it to one of these). */
  const asked = new Set<string>();
  let finishOwed = false;
  const frame = {
    frameTreeNodeId: 7,
    detached: false,
    get origin() {
      return doc.origin;
    },
    get url() {
      return doc.url;
    },
    executeJavaScript: (code: string) =>
      new Promise<void>((done) => {
        setTimeout(() => {
          runScript(code);
          done();
        }, sim.rng.latency(30));
      }),
  };
  frames.clear();
  frames.set('1:2', frame);
  freshExtensionFrames(contents as never);

  const extensionUrl = (url: string) => url.startsWith(EXT);
  const held = () => (globalThis as Record<symbol, WeakMap<object, (id: number) => boolean>>)[HOLDS]!.get(contents)!(7);
  /** A navigation of the frame starts: what Chromium tells main, and what main does with it. */
  const start = (url: string, initiator: string, byMain: boolean) => {
    // Another one aborts the ones before it.
    for (const old of navs) {
      sim.log(`  abort #${old.n} ${old.url}`);
      contents.emit('did-fail-provisional-load', {}, -3, 'ABORTED', old.url, false, 1, 2);
      if (old.byMain) doc.navigateError?.();
    }
    navs = [];
    const n = ++count;
    const details = { url, isMainFrame: false, isSameDocument: false, frame, initiator: { origin: initiator }, prevented: false, preventDefault: () => void (details.prevented = true) };
    contents.emit('did-start-navigation', details);
    if (!url.startsWith('about:')) contents.emit('will-frame-navigate', details);
    sim.log(`start #${n} ${url} by ${initiator}${byMain ? ' (main)' : ''}${details.prevented ? ': stopped' : ''}`);
    if (details.prevented) return contents.emit('did-fail-provisional-load', {}, -3, 'ABORTED', url, false, 1, 2);
    // Chromium's own rule: a site can't reach a page of the extension that it doesn't make reachable.
    if (extensionUrl(url) && initiator !== EXT) return sim.log(`  #${n} blocked by Chromium`);
    navs.push({ n, url, initiator, byMain });
  };
  /** A script main runs in the frame, in the document it has now. */
  const runScript = (code: string) => {
    const at = doc;
    sim.log(`  main runs in ${at.url} (${at.origin}): ${code.includes('dispatchEvent') && !code.includes('replace') ? 'tells' : 'navigates'}`);
    const location = {
      href: at.url,
      replace: (url: string) => {
        // Where it goes on to, only ever from its extension's document. Its blank page's address (its hold's script, run
        // late in a document another origin put there) only once that's no use: the frame isn't held any more.
        if (url.startsWith(FRESH_FRAME)) invariant(at.origin === EXT || !held(), `a held frame's blank page's address is heard by a document of ${at.origin}`);
        else invariant(at.origin === EXT, `main navigates from a document of ${at.origin} (it'd hear where to: ${url})`);
        invariant(url.startsWith(FRESH_FRAME) || asked.has(url), `main sends the frame to ${url}, which its extension didn't ask for`);
        start(url, at.origin, true);
      },
    };
    const navigation = { addEventListener: (_type: string, fn: () => void) => void (at.navigateError = fn) };
    new Function('location', 'navigation', 'frameElement', code)(location, navigation, { dispatchEvent: () => true });
  };
  const commit = () => {
    const nav = navs.shift();
    if (!nav) return;
    const origin = nav.url.startsWith('about:') ? nav.initiator : /^[a-z-]+:\/\/[^/?#]+/.exec(nav.url)![0];
    // A first window is kept for the next document of its origin.
    const window = initial && origin === doc.origin ? 'first' : 'own';
    invariant(!(extensionUrl(nav.url) && window === 'first'), `${nav.url} commits in the frame's first window`);
    doc = { url: nav.url, origin, window };
    initial = false;
    sim.log(`commit #${nav.n} ${nav.url} (${origin}, ${window} window)`);
    contents.emit('did-frame-navigate', {}, nav.url, 200, 'OK', false, 1, 2);
    finishOwed = true;
  };
  const fail = () => {
    const nav = navs.shift();
    if (!nav) return;
    sim.log(`fail #${nav.n} ${nav.url}`);
    contents.emit('did-fail-provisional-load', {}, -105, 'FAILED', nav.url, false, 1, 2);
    if (nav.byMain) doc.navigateError?.();
  };
  const finish = () => {
    if (!finishOwed) return;
    finishOwed = false;
    sim.log(`finish ${doc.url}`);
    contents.emit('did-frame-finish-load', {}, false, 1, 2);
  };
  const stop = () => {
    sim.log('stop');
    for (const nav of navs) {
      contents.emit('did-fail-provisional-load', {}, -3, 'ABORTED', nav.url, false, 1, 2);
      if (nav.byMain) doc.navigateError?.();
    }
    navs = [];
    contents.emit('did-stop-loading');
  };

  const extensionGoes = () => {
    const url = sim.rng.pick([`${EXT}/a.html`, `${EXT}/b.html?x`, `${SITE}/elsewhere`, 'about:blank']);
    asked.add(url);
    start(url, EXT, false);
  };
  const siteGoes = () => start(sim.rng.pick([`${EXT}/not-for-sites.html`, FRESH_FRAME, `${SITE}/own`]), SITE, false);

  // Its page sends it to one of its documents first, as it's put in the page.
  asked.add(`${EXT}/a.html`);
  start(`${EXT}/a.html`, EXT, false);
  for (let step = 0; step < 40; step++) {
    const op = sim.rng.pick([commit, commit, finish, finish, fail, extensionGoes, siteGoes, stop, () => sim.advance(sim.rng.latency(40))]);
    await op();
    await sim.advance(0);
  }
  // Everything run out: Chromium finishes what it has, main's scripts run.
  for (let i = 0; i < 20 && (navs.length || finishOwed || vi.getTimerCount()); i++) {
    commit();
    finish();
    await sim.settle(1_000);
  }
  // Nothing in flight: no frame is still held.
  const holds = (globalThis as Record<symbol, WeakMap<object, (id: number) => boolean>>)[HOLDS]!;
  if (!navs.length && !finishOwed) invariant(!holds.get(contents)!(7) || doc.url.startsWith(FRESH_FRAME), 'a frame on no blank page of its is still held');
}

describe('a held frame, the extension and a site both sending it places', () => {
  it('main never navigates from another origin’s document, nor anywhere its extension didn’t ask; no extension document in a first window', async () => {
    await forSeeds(400, run);
  });
});
