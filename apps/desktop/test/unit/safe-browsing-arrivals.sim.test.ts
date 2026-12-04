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

const SEEDS = Number(process.env['SEEDS'] ?? 1000);

interface Load {
  /** Where it went, and where it goes by now. */
  hops: string[];
  /** It's arriving: nothing ends it but a later page. */
  arriving: boolean;
  over: boolean;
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
  let frames: string[] = [];
  /** Every address that was on its way since it was last quiet, and whether that was ever more than one load. */
  let ways: string[] = [];
  let mixed = false;
  /** The last one that set out, till it's quiet. */
  let latest: Load | null = null;
  /** What the page that's there may have come by: with more than one load on its way, any of them. */
  let mayBe: string[] = [];
  let wrong: string | null = null;
  /** You visited it anyway. */
  const visited = new Set<string>();
  /** Its answer is in, and it's unsafe. */
  const isKnown = (url: string) => known.get(url) === true && !visited.has(new URL(url).host);
  let loads: Load[] = [];
  const at = () => entries[index]?.url ?? '';

  const guard: SafeBrowsingGuard = new SafeBrowsingGuard({
    state: () => ({ live: { n1: { threat } } }),
    dispatch: (c: { t: string; url: string }) => {
      if (c.t === 'tab.navigate') open(c.url);
    },
    enabled: () => true,
    check: ([url]: string[]) =>
      new Promise((done) =>
        setTimeout(() => {
          known.set(url!, unsafe(url!));
          done(unsafe(url!) ? { verdict: 'unsafe', kind: 'phishing' } : { verdict: 'safe' });
          // Asked before: the answer's in memory.
        }, known.has(url!) ? 0 : sim.rng.latency(400)),
      ),
    isTab: (c: unknown) => c === contents && !contents?.closing,
    handOver: () => undefined,
    madeBy: () => undefined,
    warn: (_id: string, t: PageThreat, nav: NavState | null) => {
      const last = nav?.entries.at(-1)?.url;
      sim.log(`  warned of ${t.url}${t.frameUrl ? ` for ${t.frameUrl}` : ''}, before it ${last ?? 'nothing'}`);
      invariant(threat === null, 'one warning at a time');
      // One that was found unsafe elsewhere is only warned of again.
      invariant(last !== t.url, `never back to itself: ${last}`);
      // Nothing harmless is warned of: it's there, it may have come by it, it's in it, or it's on its way.
      const about = t.frameUrl ?? t.url;
      const to = [...mayBe, ...frames, ...(latest?.hops ?? []), ...loads.flatMap((l) => l.hops)];
      if (!isKnown(about) || !to.includes(about)) wrong = `warned of ${about}, which has nothing to do with it`;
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
    mayBe = [];
    frames = [];
    loads = [];
    ways = [];
    mixed = false;
    latest = null;
    guard.attach(c as unknown as WebContents, 'n1' as never);
    const last = history.at(-1);
    if (last) start(last);
  }
  /** Nothing is on its way: a moment later it says so. */
  const quiet = (c: EventEmitter) =>
    void setTimeout(() => {
      if (contents !== c || loads.length > 0) return;
      ways = [];
      mixed = false;
      latest = null;
      sim.log('  quiet');
      c.emit('did-stop-loading');
    }, 1);
  const calledOff = (load: Load) => {
    load.over = true;
    loads = loads.filter((l) => l !== load);
    sim.log(`  called off: ${load.hops.at(-1)}`);
    contents!.emit('did-fail-provisional-load', {}, -3, '', load.hops.at(-1), true);
  };
  function start(url: string) {
    const c = contents;
    if (!c) return;
    // What isn't arriving yet makes way, mostly.
    for (const l of [...loads]) if (!l.arriving && sim.rng.chance(0.7)) calledOff(l);
    sim.log(`  sets out for ${url}`);
    const load: Load = { hops: [url], arriving: false, over: false };
    mixed ||= ways.length > 0;
    ways.push(url);
    latest = load;
    loads.push(load);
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
      mayBe = mixed ? [...ways] : load.hops;
      frames = [];
      sim.log(`  ${to} comes, by ${load.hops.join(' > ')}`);
      if (to.includes('error')) c.emit('did-fail-provisional-load', {}, -105, '', to, true);
      else c.emit('did-navigate', {}, to);
      quiet(c);
    };
    const response = () => {
      if (!here()) return;
      if (load.hops.length < 3 && sim.rng.chance(0.2)) {
        const to = some();
        load.hops.push(to);
        ways.push(to);
        sim.log(`  ${load.hops.join(' > ')}`);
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
    wrong: () => wrong,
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
      frames.push(url);
      contents.emit('did-start-navigation', { url, isMainFrame: false, isSameDocument: false });
    },
    queued: (url: string, ms: number) => {
      if (!contents) return open(url);
      const c = contents;
      guard.navigationQueued(c as unknown as WebContents);
      setTimeout(() => void (contents === c && start(url)), ms);
    },
    safety: () => guard.back('n1' as never),
    anyway: () => {
      if (threat) visited.add(new URL(threat.frameUrl ?? threat.url).host);
      guard.proceed('n1' as never);
    },
    /** Another that's on its way is called off: the page's own doing, or yours. */
    off: () => {
      const going = loads.filter((l) => !l.arriving);
      if (contents && going.length > 0) calledOff(sim.rng.pick(going));
    },
    /** The page that's there is one whose answer is in, and unsafe, or it has such a frame. */
    shown: () => Boolean(contents && doc > 0 && [...(came?.hops ?? []), ...frames].some(isKnown)),
    make,
  };
}

describe('which page an answer is about, in any order', () => {
  it('one that’s known to be unsafe is never there, and a warning only goes by your answer', { timeout: Math.max(30_000, SEEDS * 4) }, async () => {
    await forSeeds(SEEDS, async (sim) => {
      const w = world(sim);
      w.make(['https://one.test/']);
      // What's asked as it arrives is answered from memory, a moment later.
      let last = false;
      const check = (when: string) => {
        invariant(w.wrong() === null, `${when}: ${w.wrong()}`);
        const now = w.shown();
        invariant(!(now && last), `${when}: ${w.url()} is there, and known to be unsafe`);
        last = now;
      };
      for (let step = 0; step < 18 && !w.closed(); step++) {
        const op = sim.rng.pick(['open', 'open', 'queued', 'page goes', 'page goes', 'page goes', 'off', 'push', 'frame', 'answer', 'answer', 'wait', 'wait'] as const);
        sim.log(`${step} ${op} at ${w.url()}, warning ${w.threat()?.url ?? 'none'}`);
        const warned = w.threat();
        if (op === 'open') w.open(w.some());
        else if (op === 'queued') w.queued(w.some(), sim.rng.latency(300));
        else if (op === 'page goes') w.start(w.some());
        else if (op === 'push') w.push(`${w.url()}#${step}`);
        else if (op === 'frame') w.frame(w.some());
        else if (op === 'off') w.off();
        else if (op === 'answer' && sim.rng.chance(0.8)) w.safety();
        else if (op === 'answer' && warned) {
          w.anyway();
          invariant(w.threat() === null && w.here(), 'visited anyway: its page is made');
        }
        if (warned && !['open', 'queued', 'answer'].includes(op)) invariant(w.threat() === warned && !w.here(), 'the warning stays, with no page');
        for (let ms = sim.rng.latency(op === 'wait' ? 800 : 60), gone = 0; gone < ms; gone += 5) {
          await sim.advance(5);
          check(`${gone} ms after ${op}`);
        }
      }
      await sim.settle();
      check('in the end');
      invariant(w.threat() === null || !w.here(), 'a warning has no page behind it');
    });
  });
});

/** Pages that open one another, of the same site or not, send one another on, and are loaded again: each with who wrote what's in it. */
interface Made {
  id: string;
  c: EventEmitter;
  gone: boolean;
  /** Every address that what's there came by, or that whoever wrote it did. */
  by: string[];
  url: string;
  entries: { url: string; by: string[] }[];
  index: number;
  load: { url: string; by: string[]; written: boolean; to?: number } | null;
}

describe('whose a page’s content is', () => {
  it('a page that an unsafe one wrote goes with it, and one that’s nothing to do with it doesn’t', { timeout: Math.max(30_000, SEEDS * 4) }, async () => {
    await forSeeds(SEEDS, async (sim) => {
      const pages: Made[] = [];
      const makers = new Map<object, object>();
      const originOf = (url: string) => new URL(url).origin;
      let blobs = 0;
      const guard = new SafeBrowsingGuard({
        state: () => ({ live: {} }),
        enabled: () => true,
        isTab: () => true,
        check: ([url]: string[]) => new Promise((done) => setTimeout(() => done(url!.includes('bad') ? { verdict: 'unsafe', kind: 'phishing' } : { verdict: 'safe' }), sim.rng.latency(300))),
        madeBy: (c: object) => makers.get(c),
        pageOf: (frame: { page: object }) => frame.page,
        warn: (id: string, threat: PageThreat) => {
          const p = pages.find((one) => one.id === id)!;
          sim.log(`  ${id} is warned of ${threat.url}`);
          if (!unclear && ![...p.by, ...(p.load?.by ?? [])].includes(threat.url)) wrong = `${id} has nothing to do with ${threat.url}`;
          p.gone = true;
        },
      } as never);
      let wrong: string | null = null;
      // Known, and left so: one that had gone on to another address and was called off for the next may still count for that one.
      let unclear = false;
      const make = (maker?: Made) => {
        const p: Made = { id: `n${pages.length}`, c: new EventEmitter(), gone: false, by: [...(maker?.by ?? [])], url: '', entries: [], index: -1, load: null };
        Object.assign(p.c, {
          session: { isPersistent: () => true },
          isDestroyed: () => p.gone,
          getURL: () => p.url,
          stop: () => undefined,
          isLoading: () => p.load !== null,
          navigationHistory: { getActiveIndex: () => p.index, getAllEntries: () => p.entries.map(({ url }) => ({ url, title: '' })) },
        });
        if (maker) makers.set(p.c, maker.c);
        pages.push(p);
        sim.log(`  ${p.id}, by ${maker?.id ?? 'you'}`);
        guard.attach(p.c as unknown as WebContents, p.id as never);
      };
      const sets = (p: Made, load: NonNullable<Made['load']>, by?: Made) => {
        const before = p.load;
        p.load = null;
        unclear ||= (before?.by.length ?? 0) > 1 && !before!.written;
        if (before) p.c.emit('did-fail-provisional-load', {}, -3, '', before.url, true);
        p.load = load;
        sim.log(`  ${p.id} sets out for ${load.url}, by ${by?.id ?? 'nobody'}`);
        p.c.emit('did-start-navigation', { url: load.url, isMainFrame: true, isSameDocument: false, ...(by ? { initiator: { page: by.c } } : {}) });
      };
      make();
      const PAGES = ['https://one.test/', 'https://one.test/bad', 'https://two.test/', 'https://bad.test/'];
      for (let step = 0; step < 24 && wrong === null; step++) {
        const live = pages.filter((p) => !p.gone);
        if (live.length === 0) break;
        const p = sim.rng.pick(live);
        const op = sim.rng.pick(['fetch', 'blob', 'blob', 'blank', 'comes', 'comes', 'comes', 'redirect', 'off', 'make', 'again', 'again', 'wait'] as const);
        sim.log(`${step} ${op} ${p.id}`);
        if (op === 'make' && pages.length < 4) make(p);
        if (op === 'fetch') {
          const url = sim.rng.pick(PAGES);
          sets(p, { url, by: [url], written: false }, p);
        }
        if (op === 'blob' || op === 'blank') {
          const by = sim.rng.pick(live);
          if (op === 'blob' && !/^(blob:)?https:/.test(by.url)) continue;
          sets(p, { url: op === 'blank' ? 'about:blank' : `blob:${originOf(by.url)}/${++blobs}`, by: [...by.by], written: true }, by);
        }
        // A reload, or a step in its history: nobody is named.
        if (op === 'again' && p.entries.length > 0) {
          const to = sim.rng.chance(0.5) ? p.index : sim.rng.int(p.entries.length);
          const entry = p.entries[to]!;
          // Not modeled: what another site's page wrote, gone back to from here (the guard can't know), and a blank page (it comes back empty).
          if (entry.url === 'about:blank' || (entry.url.startsWith('blob:') && (p.url === '' || originOf(p.url) !== originOf(entry.url)))) continue;
          const by = entry.url.startsWith('blob:') ? [...entry.by] : [entry.url];
          sets(p, { url: entry.url, by, written: !entry.url.startsWith('https:'), to });
        }
        if (op === 'redirect' && p.load && !p.load.written) {
          const to = sim.rng.pick(PAGES);
          p.load.url = to;
          p.load.by.push(to);
          p.c.emit('did-redirect-navigation', { url: to, isMainFrame: true, isSameDocument: false });
        }
        if (op === 'off' && p.load) {
          const { url } = p.load;
          p.load = null;
          p.c.emit('did-fail-provisional-load', {}, -3, '', url, true);
          p.c.emit('did-stop-loading');
        }
        if (op === 'comes' && p.load) {
          const { url, by, to } = p.load;
          p.load = null;
          Object.assign(p, { url, by });
          if (to === undefined) p.entries = [...p.entries.slice(0, p.index + 1), { url, by }];
          else p.entries[to] = { url, by };
          p.index = to ?? p.index + 1;
          sim.log(`  ${p.id} is ${url}, by ${by.join(' > ')}`);
          p.c.emit('did-navigate', {}, url);
          p.c.emit('did-stop-loading');
        }
        await sim.advance(sim.rng.latency(op === 'wait' ? 600 : 60));
      }
      await sim.settle();
      invariant(wrong === null, wrong ?? '');
      for (const p of pages) invariant(p.gone || !p.by.some((url) => url.includes('bad')), `${p.id} is there, by ${p.by.join(' > ')}`);
    });
  });
});
