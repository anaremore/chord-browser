/**
 * Which page an answer is about (main/safe-browsing/guard.ts), through random orders of loads that overtake one another, as measured in
 * Chord's own build: a load that's arriving still arrives once a later one has started, and the later one may never come.
 */
import { EventEmitter } from 'node:events';
import type { PageThreat } from '@chord/core';
import type { NavState } from '@chord/data';
import type { WebContents } from 'electron';
import { describe, it } from 'vitest';
import { SafeBrowsingGuard } from '../../src/main/safe-browsing/guard';
import { forSeeds, invariant, type Sim } from './sim-kit';

interface Load {
  /** Where it went, and where it goes by now. */
  hops: string[];
  /** It's arriving: nothing ends it but a later page. */
  arriving: boolean;
  over: boolean;
  /** One of its answers is in, and it's unsafe. */
  known: boolean;
}

function world(sim: Sim) {
  const session = { isPersistent: () => true };
  /** Every address' answer, once it's in. */
  const known = new Map<string, boolean>();
  const unsafe = (url: string) => url.includes('bad');
  let contents: (EventEmitter & { gone: boolean; closing: boolean }) | null = null;
  let threat: PageThreat | null = null;
  let kept: NavState | null = null;
  let closed = false;
  let entries: { url: string; doc: number }[] = [];
  let index = -1;
  let doc = 0;
  let docs = 0;
  /** What the page that's there came by, and its frames. */
  let came: Load | null = null;
  let frames: { known: boolean }[] = [];
  /** Whose address is being checked. */
  let asked: { known: boolean } = { known: false };
  let loads: Load[] = [];
  const at = () => entries[index]?.url ?? '';

  const guard: SafeBrowsingGuard = new SafeBrowsingGuard({
    state: () => ({ live: { n1: { threat } } }),
    dispatch: (c: { t: string; url: string }) => {
      if (c.t === 'tab.navigate') open(c.url);
    },
    enabled: () => true,
    check: ([url]: string[]) => {
      const about = asked;
      return new Promise((done) =>
        setTimeout(() => {
          known.set(url!, unsafe(url!));
          if (unsafe(url!)) about.known = true;
          done(unsafe(url!) ? { verdict: 'unsafe', kind: 'phishing' } : { verdict: 'safe' });
          // Asked before: the answer's in memory.
        }, known.has(url!) ? 0 : sim.rng.latency(400)),
      );
    },
    isTab: (c: unknown) => c === contents && !contents?.closing,
    handOver: () => undefined,
    madeBy: () => undefined,
    warn: (_id: string, t: PageThreat, nav: NavState | null) => {
      const last = nav?.entries.at(-1)?.url;
      sim.log(`  warned of ${t.url}${t.frameUrl ? ` for ${t.frameUrl}` : ''}, before it ${last ?? 'nothing'}`);
      invariant(threat === null, 'one warning at a time');
      // One that was found unsafe elsewhere is only warned of again.
      invariant(last !== t.url, `never back to itself: ${last}`);
      threat = t;
      kept = nav;
      close();
    },
    wake: () => {
      threat = null;
      make(kept!.entries.map((e) => e.url));
    },
    before: () => kept,
    sessionOf: () => session,
    closeTab: () => {
      closed = true;
      close();
    },
  } as never);

  /** It goes a moment later, and says a few things on its way out. */
  function close() {
    const c = contents;
    if (!c) return;
    c.closing = true;
    contents = null;
    loads = [];
    setTimeout(() => (c.gone = true), sim.rng.latency(50));
  }
  function make(history: string[]) {
    const c = Object.assign(new EventEmitter(), {
      gone: false,
      closing: false,
      session,
      isDestroyed: (): boolean => c.gone,
      getURL: at,
      isLoading: () => loads.length > 0,
      stop: () => void (loads = loads.filter((l) => l.arriving)),
      navigationHistory: { getActiveIndex: () => index, getAllEntries: () => entries.map(({ url }) => ({ url, title: '' })) },
    });
    contents = c;
    entries = history.slice(0, -1).map((url) => ({ url, doc: ++docs }));
    index = entries.length - 1;
    doc = 0;
    came = null;
    frames = [];
    loads = [];
    guard.attach(c as unknown as WebContents, 'n1' as never);
    const last = history.at(-1);
    if (last) start(last);
  }
  /** Nothing is on its way: a moment later it says so. */
  const quiet = (c: EventEmitter) =>
    void setTimeout(() => {
      if (contents === c && loads.length === 0) c.emit('did-stop-loading');
    }, 1);
  function start(url: string) {
    const c = contents;
    if (!c) return;
    // What isn't arriving yet makes way, mostly.
    for (const l of loads) if (!l.arriving && sim.rng.chance(0.7)) l.over = true;
    loads = loads.filter((l) => !l.over);
    const load: Load = { hops: [url], arriving: false, over: false, known: false };
    loads.push(load);
    asked = load;
    c.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: false });
    const here = () => contents === c && !load.over && loads.includes(load);
    const arrive = () => {
      if (!here()) return;
      // Those before it won't come any more, mostly.
      for (const l of loads.slice(0, loads.indexOf(load))) if (sim.rng.chance(0.7)) l.over = true;
      load.over = true;
      loads = loads.filter((l) => !l.over);
      const to = load.hops.at(-1)!;
      doc = ++docs;
      entries = [...entries.slice(0, index + 1), { url: to, doc }];
      index = entries.length - 1;
      came = load;
      asked = load;
      frames = [];
      if (to.includes('error')) c.emit('did-fail-provisional-load', {}, -105, '', to, true);
      else c.emit('did-navigate', {}, to);
      quiet(c);
    };
    const response = () => {
      if (!here()) return;
      if (load.hops.length < 3 && sim.rng.chance(0.2)) {
        const to = some();
        load.hops.push(to);
        asked = load;
        c.emit('did-redirect-navigation', { url: to, isMainFrame: true, isSameDocument: false });
        return void setTimeout(response, sim.rng.latency(200));
      }
      const url = load.hops.at(-1)!;
      // Nothing comes: a download, or called off.
      if (url.includes('empty')) {
        loads = loads.filter((l) => l !== load);
        if (sim.rng.chance(0.5)) c.emit('did-fail-provisional-load', {}, -3, '', url, true);
        return quiet(c);
      }
      load.arriving = true;
      setTimeout(arrive, sim.rng.chance(0.3) ? sim.rng.int(700) : 1);
    };
    if (!url.includes('never')) setTimeout(response, sim.rng.latency(300));
  }
  const PAGES = ['https://one.test/', 'https://two.test/', 'https://bad-one.test/', 'https://bad-two.test/', 'https://bad-one.test/more', 'https://one.test/error', 'https://bad-two.test/error', 'https://one.test/empty', 'https://one.test/never'];
  const some = () => sim.rng.pick(PAGES);
  /** The address bar: over a warning, a new page. */
  function open(url: string) {
    if (closed) return;
    if (!contents) {
      threat = null;
      make(kept ? [...kept.entries.map((e) => e.url), url] : [url]);
    } else start(url);
  }
  return {
    some,
    open,
    start,
    closed: () => closed,
    threat: () => threat,
    url: at,
    here: () => contents !== null,
    push: (url: string) => {
      if (!contents || doc === 0) return;
      entries = [...entries.slice(0, index + 1), { url, doc }];
      index = entries.length - 1;
      contents.emit('did-start-navigation', { url, isMainFrame: true, isSameDocument: true });
    },
    frame: (url: string) => {
      if (!contents || doc === 0) return;
      asked = { known: false };
      frames.push(asked);
      contents.emit('did-start-navigation', { url, isMainFrame: false, isSameDocument: false });
    },
    queued: (url: string, ms: number) => {
      if (!contents) return open(url);
      const c = contents;
      guard.navigationQueued(c as unknown as WebContents);
      setTimeout(() => void (contents === c && start(url)), ms);
    },
    safety: () => guard.back('n1' as never),
    anyway: () => guard.proceed('n1' as never),
    /** The page that's there is one whose answer is in, and unsafe, or it has such a frame. */
    shown: () => Boolean(contents && doc > 0 && (came?.known || frames.some((f) => f.known))),
    make,
  };
}

describe('which page an answer is about, in any order', () => {
  it('one that’s known to be unsafe is never there, and a warning only goes by your answer', { timeout: 30_000 }, async () => {
    await forSeeds(Number(process.env['SEEDS'] ?? 1000), async (sim) => {
      const w = world(sim);
      w.make(['https://one.test/']);
      // What's asked as it arrives is answered from memory, a moment later.
      let last = false;
      const check = (when: string) => {
        const now = w.shown();
        invariant(!(now && last), `${when}: ${w.url()} is there, and known to be unsafe`);
        last = now;
      };
      let visited = false;
      for (let step = 0; step < 18 && !w.closed(); step++) {
        const op = sim.rng.pick(['open', 'open', 'queued', 'page goes', 'page goes', 'page goes', 'push', 'frame', 'answer', 'answer', 'wait', 'wait'] as const);
        sim.log(`${step} ${op} at ${w.url()}, warning ${w.threat()?.url ?? 'none'}`);
        const warned = w.threat();
        if (op === 'open') w.open(w.some());
        else if (op === 'queued') w.queued(w.some(), sim.rng.latency(300));
        else if (op === 'page goes') w.start(w.some());
        else if (op === 'push') w.push(`${w.url()}#${step}`);
        else if (op === 'frame') w.frame(w.some());
        else if (op === 'answer' && sim.rng.chance(0.9)) w.safety();
        else if (op === 'answer' && warned) {
          visited = true;
          break;
        }
        if (warned && !['open', 'queued', 'answer'].includes(op)) invariant(w.threat() === warned && !w.here(), 'the warning stays, with no page');
        for (let ms = sim.rng.latency(op === 'wait' ? 800 : 60), gone = 0; gone < ms; gone += 5) {
          await sim.advance(5);
          check(`${gone} ms after ${op}`);
        }
      }
      if (visited) return;
      await sim.settle();
      check('in the end');
      invariant(w.threat() === null || !w.here(), 'a warning has no page behind it');
    });
  });
});
