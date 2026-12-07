/**
 * Seeded interleavings of a held frame (extensions/fresh-frames.ts) with a second actor: the extension's own page and a
 * site that shows it both send the frame places, while Chromium commits, fails, stops and finishes their navigations in
 * random orders, and main's scripts run late, in whatever document of the same origin the frame has by then (one of
 * another origin is in another process). The site sometimes knows the
 * blank page's own address. A navigation that has begun to commit can't be aborted by a later one. Checked after every
 * step: main never navigates from a document that isn't its extension's, nor anywhere its extension didn't ask for; no
 * extension document ever commits in the frame's first window; and main never stops a navigation that took the place of
 * the frame's started blank page (Chromium dies). At the end: unless a site, a stop or a failure came after its
 * extension last sent it somewhere, the frame is there.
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
  /** The frame's initial empty document (the Navigation API has no entries there). */
  initial?: boolean;
  navigateError?: () => void;
}
interface Navigation {
  n: number;
  url: string;
  initiator: string;
  byMain: boolean;
  /** It has begun to commit: a later navigation doesn't abort it. */
  committing?: boolean;
}

async function run(sim: Sim) {
  const contents = Object.assign(new EventEmitter(), {
    getType: () => 'window',
    session: { extensions: { getExtension: (id: string) => (id === ID ? { manifest: {} } : null), getAllExtensions: () => [{ id: ID }] } },
  });
  // The frame's first document: blank, of the extension (its parent made it).
  let doc: Doc = { url: 'about:blank', origin: EXT, window: 'first', initial: true };
  let initial = true;
  let navs: Navigation[] = [];
  let count = 0;
  /** Where its extension asked it to go (main may only send it to one of these). */
  const asked = new Set<string>();
  let finishOwed = false;
  /** The last place its extension sent it, and whether a site, a stop or a failure came after. */
  let lastAsk = `${EXT}/a.html`;
  let disturbed = false;
  /** The blank page's address in main's latest hold (a site sometimes knows it). */
  let leaked: string | undefined;
  const frame = {
    frameTreeNodeId: 7,
    detached: false,
    get origin() {
      return doc.origin;
    },
    get url() {
      return doc.url;
    },
    executeJavaScript: (code: string) => {
      // It goes to the frame's document of now: it runs there, or in one that came meanwhile in the same process (of the
      // same origin). One of another origin is in another process (site isolation): it never gets there.
      const sentTo = doc.origin;
      return new Promise<void>((done) => {
        setTimeout(() => {
          if (doc.origin === sentTo) runScript(code);
          else sim.log(`  main's script for a document of ${sentTo} is lost (now ${doc.origin})`);
          done();
        }, sim.rng.latency(30));
      });
    },
  };
  frames.clear();
  frames.set('1:2', frame);
  freshExtensionFrames(contents as never);

  const extensionUrl = (url: string) => url.startsWith(EXT);
  const held = () => (globalThis as Record<symbol, WeakMap<object, (id: number) => boolean>>)[HOLDS]!.get(contents)!(7);
  /** A navigation of the frame starts: what Chromium tells main, and what main does with it. */
  const start = (url: string, initiator: string, byMain: boolean) => {
    // Another one aborts the ones before it, but not one that has begun to commit.
    const supersedesBlank = navs.some((old) => old.byMain && old.url.startsWith('about:') && !old.committing);
    for (const old of navs.filter((o) => !o.committing)) {
      sim.log(`  abort #${old.n} ${old.url}`);
      contents.emit('did-fail-provisional-load', {}, -3, 'ABORTED', old.url, false, 1, 2);
      if (old.byMain) doc.navigateError?.();
    }
    navs = navs.filter((o) => o.committing);
    const n = ++count;
    const details = { url, isMainFrame: false, isSameDocument: false, frame, initiator: { origin: initiator }, prevented: false, preventDefault: () => void (details.prevented = true) };
    contents.emit('did-start-navigation', details);
    if (!url.startsWith('about:')) contents.emit('will-frame-navigate', details);
    sim.log(`start #${n} ${url} by ${initiator}${byMain ? ' (main)' : ''}${details.prevented ? ': stopped' : ''}`);
    invariant(!(details.prevented && supersedesBlank), `main stops ${url}, which took the place of the frame's blank page (Chromium dies)`);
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
        if (url.startsWith(FRESH_FRAME)) leaked = url;
        // A document that has started a navigation of its own to a blank page doesn't keep its window for the next (measured
        // in the container, without fresh-frames.ts).
        if (url.startsWith('about:')) initial = false;
        // Where it goes on to, only ever from its extension's document. Its blank page's address (its hold's script, run
        // late in a document another origin put there) only once that's no use: the frame isn't held any more.
        if (url.startsWith(FRESH_FRAME)) invariant(at.origin === EXT || !held(), `a held frame's blank page's address is heard by a document of ${at.origin}`);
        else invariant(at.origin === EXT, `main navigates from a document of ${at.origin} (it'd hear where to: ${url})`);
        invariant(url.startsWith(FRESH_FRAME) || asked.has(url), `main sends the frame to ${url}, which its extension didn't ask for`);
        start(url, at.origin, true);
      },
    };
    const navigation = { currentEntry: at.initial ? null : {}, addEventListener: (_type: string, fn: () => void) => void (at.navigateError = fn) };
    new Function('location', 'navigation', 'frameElement', code)(location, navigation, { dispatchEvent: () => true });
  };
  const ready = () => {
    if (navs[0]) navs[0].committing = true;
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
    disturbed = true;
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
    disturbed = true;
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
    lastAsk = url;
    disturbed = false;
    start(url, EXT, false);
  };
  const siteGoes = () => {
    disturbed = true;
    start(sim.rng.pick([`${EXT}/not-for-sites.html`, FRESH_FRAME, leaked ?? FRESH_FRAME, `${SITE}/own`]), SITE, false);
  };

  // Its page sends it to one of its documents first, as it's put in the page.
  asked.add(`${EXT}/a.html`);
  start(`${EXT}/a.html`, EXT, false);
  for (let step = 0; step < 40; step++) {
    const op = sim.rng.pick([commit, commit, ready, finish, finish, fail, extensionGoes, extensionGoes, siteGoes, stop, () => sim.advance(sim.rng.latency(40))]);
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
  if (!navs.length && !finishOwed && !disturbed) invariant(doc.url === lastAsk, `the frame ends on ${doc.url}, not where its extension last sent it (${lastAsk})`);
}

describe('a held frame, the extension and a site both sending it places', () => {
  it('main never navigates from another origin’s document, nor anywhere its extension didn’t ask; no extension document in a first window; nothing stopped that took a started blank page’s place; it ends where its extension last sent it', async () => {
    await forSeeds(600, run);
  });
});
