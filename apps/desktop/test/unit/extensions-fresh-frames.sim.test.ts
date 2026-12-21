/**
 * Seeded interleavings of a held frame (extensions/fresh-frames.ts) with a second actor: the extension's own page and a
 * site that shows it both send the frame places, while Chromium commits, fails, stops and finishes their navigations in
 * random orders, and main's scripts run late, in the document they were sent to (or one that kept its window), if
 * it's still there. The site sometimes knows the
 * blank page's own address. A navigation that has begun to commit can't be aborted by a later one, and main's step on from
 * the blank page, asked for while another's is on its way, sometimes never starts (#974). Checked after every
 * step: main never navigates from a document that isn't its extension's, nor anywhere its extension didn't ask for; no
 * extension document ever commits in the frame's first window; and main never stops a navigation that took the place of
 * the frame's started blank page (Chromium dies). At the end: unless a site, a stop or a failure came after its
 * extension last sent it somewhere, the frame is there; and unless a stop, a navigation gone with no event or a site
 * sending it there came, it's never left on main's blank page (#974).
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
const OTHER_SITE = 'https://other.test';
const HOLDS = Symbol.for('chord.freshFrameHolds');

interface Doc {
  url: string;
  origin: string;
  /** Its window: the frame's first one (kept from its first document), or one of its own. */
  window: 'first' | 'own';
  /** The frame's initial empty document (the Navigation API has no entries there). */
  initial?: boolean;
  /** A non-web-accessible extension document that committed while main couldn't stop its start. */
  disallowed?: boolean;
  navigateError?: () => void;
}
interface Navigation {
  n: number;
  url: string;
  initiator: string | null;
  hops: string[];
  byMain: boolean;
  /** The frame's first document's own (no one's), of its extension's origin. */
  first?: boolean;
  /** It has begun to commit: a later navigation doesn't abort it. */
  committing?: boolean;
  /** The document that started it, if the frame's own (main's script there): a commit of another drops it. */
  fromDoc?: Doc;
}

const isAllowedExtensionNav = (url: string, initiator: string | null, hops: readonly string[]): boolean => {
  if (!url.startsWith(EXT)) return true;
  if (initiator === null) return false;
  const war = url === `${EXT}/war.html`;
  if (initiator !== EXT && !(war && initiator === SITE)) return false;
  return hops.every((hop) => hop === EXT || (war && hop === SITE));
};

/**
 * One seed's run; `measured` starts it as macOS CI was measured to (#974): `lost`, its step on from its blank page never starts;
 * `first`, its first blank document is reported once it's held; `over`, its blank page comes over the page it was sent to.
 */
async function run(sim: Sim, measured?: 'lost' | 'first' | 'over') {
  const contents = Object.assign(new EventEmitter(), {
    getType: () => 'window',
    isLoading: () => navs.length > 0 || finishOwed,
    session: {
      extensions: {
        getExtension: (id: string) =>
          id === ID ? { manifest: { manifest_version: 3, web_accessible_resources: [{ resources: ['war.html'], matches: [`${SITE}/*`] }] } } : null,
        getAllExtensions: () => [{ id: ID }],
      },
    },
  });
  // The frame's first document: blank, of the extension (its parent made it).
  let doc: Doc = { url: 'about:blank', origin: EXT, window: 'first', initial: true };
  let initial = true;
  let navs: Navigation[] = [];
  let count = 0;
  /** Where its extension (or an allowed WAR caller) asked it to go, plus about:blank for blanking a disallowed commit. */
  const asked = new Set<string>();
  let finishOwed = false;
  /** The last place its extension sent it, and whether a site, a stop or a failure came after. */
  let lastAsk = `${EXT}/a.html`;
  let disturbed = false;
  /** How many times its extension has sent it somewhere. */
  let lastAsks = 0;
  /**
   * Whether the frame may be left on a blank page of main's: a stop; main's step on replaced once it had started; a navigation
   * gone with no event (a download), main's step on lost to it or not; or a site sending it there, or its page having come first.
   */
  let mayStayBlank = false;
  /** The blank page's address in main's latest hold (a site sometimes knows it). */
  let leaked: string | undefined;
  /** The next step on, asked for while another navigation is on its way, never starts (the measured run). */
  let loseStep = false;
  /** Main's scripts on their way to the frame. */
  let scripts = 0;
  /** The extension's document it's in: main sends it on from there, if it can't from the frame. */
  const parent = {
    origin: EXT,
    frames: [] as object[],
    executeJavaScript: (code: string) =>
      new Promise<void>((done) => {
        const asks = lastAsks;
        setTimeout(() => {
          const location = {
            get href() {
              if (doc.origin !== EXT) throw new Error('SecurityError');
              return doc.url;
            },
            replace: (url: string) => {
              invariant(asked.has(url), `main sends the frame to ${url} from its parent, which wasn't allowed`);
              // Its extension sent it elsewhere while main's script was on its way: it may end where main sent it (a stated limit).
              if (lastAsks !== asks) disturbed = true;
              start(url, EXT, false);
            },
          };
          new Function('frames', code)({ length: 1, 0: { location } });
          done();
        }, sim.rng.latency(30));
      }),
  };
  const frame = {
    frameTreeNodeId: 7,
    detached: false,
    parent,
    get origin() {
      return doc.origin;
    },
    get url() {
      return doc.url;
    },
    executeJavaScript: (code: string) => {
      // It goes to the frame's document of now (each document has a frame host of its own; measured in the container): it
      // runs there, or in one that came meanwhile in that same window (its first). Not in any other.
      const sentTo = doc;
      scripts++;
      return new Promise<void>((done) => {
        setTimeout(() => {
          scripts--;
          if (doc === sentTo || (sentTo.initial && doc.window === 'first')) runScript(code);
          else sim.log(`  main's script for ${sentTo.url} is lost (now ${doc.url})`);
          // Main hears it ran a moment later: other events can come first.
          setTimeout(done, sim.rng.latency(20));
        }, sim.rng.latency(30));
      });
    },
  };
  parent.frames.push(frame);
  frames.clear();
  frames.set('1:2', frame);
  freshExtensionFrames(contents as never);

  const extensionUrl = (url: string) => url.startsWith(EXT);
  const held = () => (globalThis as Record<symbol, WeakMap<object, (id: number) => boolean>>)[HOLDS]!.get(contents)!(7);
  const syncAllowed = (): boolean => {
    const event: { senderFrame: object | null; returnValue: unknown } = { senderFrame: frame, returnValue: undefined };
    contents.emit('ipc-message-sync', event, 'crx-frame-allowed');
    return event.returnValue === true;
  };
  /** A navigation of the frame starts: what Chromium tells main, and what main does with it. */
  const start = (url: string, initiator: string | null, byMain: boolean, first = false) => {
    // Another one aborts the ones before it, but not one that has begun to commit. (Electron reports no failure of one
    // aborted, stopped or replaced; the document that started it hears navigateerror.)
    // (Any other about: one on its way is #978.)
    const supersedesBlank = navs.some((old) => old.byMain && old.url.startsWith(FRESH_FRAME) && !old.committing);
    for (const old of navs.filter((o) => !o.committing)) {
      sim.log(`  abort #${old.n} ${old.url}`);
      if (old.byMain) doc.navigateError?.();
      // Main's step on, started, then replaced: it goes where that one does, or nowhere.
      if (old.byMain && !old.url.startsWith('about:')) mayStayBlank = true;
      // Its extension's, aborted by the blanking of a disallowed document: not where it ends.
      if (!old.byMain && byMain && url === 'about:blank') disturbed = true;
    }
    navs = navs.filter((o) => o.committing);
    const n = ++count;
    // Main's script's navigation: the frame's own document starts it.
    const details = {
      url,
      isMainFrame: false,
      isSameDocument: false,
      frame,
      initiator: byMain ? frame : initiator === null ? null : { origin: initiator },
      prevented: false,
      preventDefault: () => void (details.prevented = true),
    };
    contents.emit('did-start-navigation', details);
    if (!url.startsWith('about:')) contents.emit('will-frame-navigate', details);
    sim.log(`start #${n} ${url} by ${initiator ?? 'detached'}${byMain ? ' (main)' : ''}${details.prevented ? ': stopped' : ''}`);
    invariant(!(details.prevented && supersedesBlank), `main stops ${url}, which took the place of the frame's blank page (Chromium dies)`);
    if (details.prevented) return;
    navs.push({ n, url, initiator, hops: [], byMain, first, fromDoc: byMain ? doc : undefined });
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
        const blankingDisallowed = url === 'about:blank' && (at.disallowed === true || at.url.startsWith(FRESH_FRAME));
        invariant(url.startsWith(FRESH_FRAME) || blankingDisallowed || asked.has(url), `main sends the frame to ${url}, which wasn't allowed`);
        // Its step on from its blank page, asked for while another frame's navigation of it is on its way: sometimes it never
        // starts (measured on macOS CI, #974).
        if (!url.startsWith('about:') && navs.some((o) => !o.byMain) && (loseStep || sim.rng.chance(0.5))) {
          loseStep = false;
          return void sim.log(`  main's ${url} never starts (another is on its way)`);
        }
        start(url, at.origin, true);
      },
    };
    const navigation = { currentEntry: at.initial ? null : {}, addEventListener: (_type: string, fn: () => void) => void (at.navigateError = fn) };
    new Function('location', 'navigation', 'frameElement', code)(location, navigation, { dispatchEvent: () => true });
  };
  const ready = () => {
    const next = navs.find((o) => !o.committing);
    if (next) next.committing = true;
  };
  const commit = () => {
    const nav = navs.shift();
    if (!nav) return;
    const origin = nav.first ? EXT : nav.url.startsWith('about:') ? (nav.initiator ?? 'null') : /^[a-z-]+:\/\/[^/?#]+/.exec(nav.url)![0];
    // A first window is kept for the next document of its origin.
    const window = initial && origin === doc.origin ? 'first' : 'own';
    invariant(!(extensionUrl(nav.url) && window === 'first'), `${nav.url} commits in the frame's first window`);
    const old = doc;
    const legit = isAllowedExtensionNav(nav.url, nav.initiator, nav.hops);
    doc = { url: nav.url, origin, window, disallowed: !legit };
    if (nav.initiator !== EXT && !nav.first) disturbed = true;
    // (Its first blank document keeps being that: no entries there, and what main sent it runs there.)
    if (nav.first) doc.initial = true;
    // One its old document started is gone with it, unless it has begun to commit: that one still comes (measured on macOS CI, #974).
    for (const gone of navs.filter((o) => o.fromDoc === old && !o.committing)) sim.log(`  #${gone.n} ${gone.url} dropped (its document is gone)`);
    navs = navs.filter((o) => o.fromDoc !== old || o.committing);
    initial = nav.first === true && initial;
    // A site's page at a blank page's address may stay; another document ends what might have left it on one before.
    if (!nav.url.startsWith(FRESH_FRAME)) mayStayBlank = false;
    else if (!nav.byMain || old.origin !== EXT) mayStayBlank = true;
    sim.log(`commit #${nav.n} ${nav.url} (${origin}, ${window} window${legit ? '' : ', disallowed'})`);
    if (extensionUrl(nav.url)) {
      const preloadAllowed = syncAllowed();
      invariant(preloadAllowed === legit, `crx-frame-allowed answered ${preloadAllowed} for ${legit ? 'allowed' : 'disallowed'} ${nav.url}`);
      // Preload's stopDisallowedFrame replaces disallowed extension commits at document_start.
      if (!preloadAllowed) start('about:blank', EXT, true);
    }
    contents.emit('did-frame-navigate', {}, nav.url, 200, 'OK', false, 1, 2);
    finishOwed = true;
  };
  const fail = () => {
    const nav = navs.shift();
    if (!nav) return;
    disturbed = true;
    sim.log(`fail #${nav.n} ${nav.url}`);
    // Its error page comes, whoever sent it there, with no commit told, and only then is it reported, twice (Electron 45.8.2's
    // electron_api_web_contents.cc; measured on macOS CI). One of an about: address, which can't fail so, comes to nothing.
    if (nav.url.startsWith('about:')) return void (mayStayBlank = true);
    const old = doc;
    doc = { url: nav.url, origin: 'null', window: 'own' };
    initial = false;
    navs = navs.filter((o) => o.fromDoc !== old || o.committing);
    sim.log(`  its error page is in ${old.url}'s place`);
    contents.emit('did-fail-provisional-load', {}, -105, 'FAILED', nav.url, false, 1, 2);
    contents.emit('did-fail-load', {}, -105, 'FAILED', nav.url, false, 1, 2);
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
    // Stopped while held (its extension's navigation is stopped too), or with main's step on from its blank page on its way: it may stay.
    if (held() || (doc.url.startsWith(FRESH_FRAME) && scripts > 0) || navs.some((o) => o.byMain)) mayStayBlank = true;
    for (const nav of navs) if (nav.byMain) doc.navigateError?.();
    navs = [];
    contents.emit('did-stop-loading');
  };
  /** Nothing loading (none on its way, the last load finished): the page stops loading. */
  const idle = () => {
    if (navs.length || finishOwed) return;
    sim.log('stops loading');
    contents.emit('did-stop-loading');
  };
  /** The next navigation turns out a download or a 204: it's gone, and no event says so. */
  const vanish = () => {
    const nav = navs[0];
    if (!nav || nav.url.startsWith('about:')) return;
    navs.shift();
    disturbed = true;
    mayStayBlank = true;
    sim.log(`#${nav.n} ${nav.url} vanishes (a download, a 204)`);
  };
  /** The next navigation is redirected (a site's, or its extension's). */
  const redirect = () => {
    const nav = navs[0];
    if (!nav || nav.committing || nav.url.startsWith('about:')) return;
    disturbed = true;
    const prevOrigin = nav.url.startsWith(EXT) ? EXT : new URL(nav.url).origin;
    const url = sim.rng.pick([`${EXT}/a.html`, `${EXT}/war.html`, `${EXT}/redirected.html`, `${SITE}/moved`, `${OTHER_SITE}/moved`]);
    if (isAllowedExtensionNav(url, nav.initiator, [...nav.hops, prevOrigin])) asked.add(url);
    const details = {
      url,
      isMainFrame: false,
      isSameDocument: false,
      frame,
      initiator: nav.initiator === null ? null : { origin: nav.initiator },
      prevented: false,
      preventDefault: () => void (details.prevented = true),
    };
    contents.emit('will-redirect', details);
    sim.log(`#${nav.n} ${nav.url} redirected to ${url}${details.prevented ? ': stopped' : ''}`);
    invariant(!(details.prevented && navs.some((o) => o.byMain && o.url.startsWith('about:'))), 'main stops a redirect while the blank page is on its way');
    if (details.prevented) return void navs.shift();
    nav.hops.push(prevOrigin);
    nav.url = url;
  };

  const extensionGoes = () => {
    const url = sim.rng.pick([`${EXT}/a.html`, `${EXT}/b.html?x`, `${SITE}/elsewhere`, 'about:blank']);
    asked.add(url);
    lastAsk = url;
    lastAsks++;
    disturbed = false;
    start(url, EXT, false);
  };
  const siteGoes = () => {
    disturbed = true;
    const initiator = sim.rng.pick([SITE, OTHER_SITE, null]);
    const url = sim.rng.pick([`${EXT}/not-for-sites.html`, `${EXT}/war.html`, 'about:blank', FRESH_FRAME, leaked ?? FRESH_FRAME, `${SITE}/own`, `${OTHER_SITE}/own`]);
    if (url === `${EXT}/war.html` && initiator === SITE) asked.add(url);
    start(url, initiator, false);
  };

  // Its page sends it to one of its documents first, as it's put in the page.
  asked.add(`${EXT}/a.html`);
  start(`${EXT}/a.html`, EXT, false);
  // As measured on macOS CI (#974), then fewer steps of all sorts. (Random orders alone don't notice one of these three gone.)
  if (measured === 'lost') {
    // Its blank page begins to commit, a site's navigation of the frame starts after it, the blank page comes and loads, main's step
    // on is asked for while the site's is on its way (and never starts), and the site's then fails.
    loseStep = true;
    await sim.advance(100);
    ready();
    start(`${EXT}/not-for-sites.html`, SITE, false);
    commit();
    finish();
    for (let i = 0; i < 100 && loseStep; i++) await sim.advance(1);
    invariant(!loseStep, 'the measured run lost no step on');
    if (sim.rng.chance(0.5)) await sim.advance(60);
    fail();
    await sim.settle(1_000);
    invariant(navs.some((o) => o.url === lastAsk), `after the measured race, main's step on isn't sent again (the frame is on ${doc.url})`);
  } else if (measured === 'first') {
    // Held, then the frame's first document's commit starts and comes, before its hold's step has run there.
    start('about:blank', null, false, true);
    commit();
    if (sim.rng.chance(0.5)) finish();
    await sim.advance(100);
    commit();
    finish();
    await sim.settle(1_000);
    invariant(navs.some((o) => o.url === lastAsk), `its first blank document ended its hold (the frame is on ${doc.url})`);
  } else if (measured === 'over') {
    // Its extension sends it to a site's page, which begins to commit; so does its blank page; the site's comes, then its blank page.
    lastAsk = `${SITE}/elsewhere`;
    asked.add(lastAsk);
    start(lastAsk, EXT, false);
    ready();
    await sim.advance(100);
    ready();
    commit();
    if (sim.rng.chance(0.5)) finish();
    commit();
    finish();
    await sim.settle(1_000);
    invariant(navs.some((o) => o.url === lastAsk), `its blank page came over ${lastAsk}, and it isn't sent on again (the frame is on ${doc.url})`);
  }
  for (let step = 0; step < (measured ? 10 : 40); step++) {
    const op = sim.rng.pick([commit, commit, ready, finish, finish, fail, vanish, redirect, idle, extensionGoes, extensionGoes, siteGoes, stop, () => sim.advance(sim.rng.latency(40))]);
    await op();
    await sim.advance(0);
  }
  // Everything run out: Chromium finishes what it has, main's scripts run.
  for (let i = 0; i < 20 && (navs.length || finishOwed || vi.getTimerCount()); i++) {
    commit();
    finish();
    await sim.settle(1_000);
    idle();
  }
  idle();
  await sim.settle(1_000);
  // Nothing in flight: no frame is still held, and no disallowed extension document stays committed.
  const holds = (globalThis as Record<symbol, WeakMap<object, (id: number) => boolean>>)[HOLDS]!;
  if (!navs.length && !finishOwed) {
    invariant(!doc.disallowed, `disallowed document ${doc.url} stayed committed`);
    // (An error page that came while it was held leaves it held, there: a stated limit.)
    invariant(!holds.get(contents)!(7) || doc.url.startsWith(FRESH_FRAME) || doc.origin === 'null', 'a frame on no blank page of its is still held');
  }
  // Nothing in flight, and nothing that could leave it there: never on a blank page of main's (#974).
  if (!navs.length && !finishOwed && !mayStayBlank) invariant(!doc.url.startsWith(FRESH_FRAME), `the frame is left on its blank page ${doc.url}`);
  if (!navs.length && !finishOwed && !disturbed) invariant(doc.url === lastAsk, `the frame ends on ${doc.url}, not where its extension last sent it (${lastAsk})`);
}

describe('a held frame, the extension and sites sending it places', () => {
  it('main never navigates from another origin’s document, nor anywhere unauthorized; no extension document in a first window; crx-frame-allowed stops every disallowed commit; nothing stopped that took a started blank page’s place; it ends where its extension last sent it', async () => {
    await forSeeds(1000, (sim) => run(sim));
  });

  it.each([
    ['lost', 'its step on from its blank page never started, and a site’s navigation left its error page there: sent on from its parent'],
    ['first', 'its first blank document, reported once it’s held, doesn’t end its hold'],
    ['over', 'its blank page comes over the page its extension sent it to: on to there again'],
  ] as const)('as measured on macOS CI (#974): %s: %s', async (measured, _what) => {
    await forSeeds(100, (sim) => run(sim, measured));
  });
});
