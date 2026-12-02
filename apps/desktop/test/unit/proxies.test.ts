/**
 * Every session gets the proxy it should before its first request
 * (main/proxy.ts): as it's made, and again after a change, with old
 * connections closed first; nothing at all while no proxy is set; and WebRTC
 * kept to the proxy in pages behind one.
 */
import { DEFAULT_SETTINGS, type ProxySettings } from '@chord/core';
import type { Session, WebContents } from 'electron';
import { describe, expect, it } from 'vitest';
import { Proxies, type ProxyOwner } from '../../src/main/proxy';
import { answerOf, isCheckProxy } from './proxy-fakes';

const SYSTEM = DEFAULT_SETTINGS.proxy;
const A: ProxySettings = { mode: 'server', server: { scheme: 'http', host: '10.0.0.2', port: 3128, bypass: [] }, pac: null };
const B: ProxySettings = { mode: 'server', server: { scheme: 'socks5', host: '10.0.0.3', port: 1080, bypass: [] }, pac: null };
const NONE: ProxySettings = { mode: 'none', server: null, pac: null };

/** A session that records what it's told, answering setProxy and closeAllConnections a tick later, as Electron does. */
function fakeSession(name: string) {
  const calls: string[] = [];
  /** Chord's check proxy set (#464), apart from the configs. */
  const checks = { count: 0 };
  let config: { mode: string; proxyRules?: string } | null = null;
  const session = {
    name,
    setProxy: (next: { mode: string; proxyRules?: string }) => {
      // Chord's check proxy, set before each config (#464), isn't what these tests are about.
      if (isCheckProxy(next)) checks.count++;
      else calls.push(`setProxy ${next.mode}${next.proxyRules ? ` ${next.proxyRules}` : ''}`);
      config = next;
      return new Promise<void>((resolve) => setTimeout(resolve, 1));
    },
    // The network service uses it once setProxy has answered (#462).
    resolveProxy: () => Promise.resolve(answerOf(config)),
    closeAllConnections: () => {
      calls.push('closeAllConnections');
      return new Promise<void>((resolve) => setTimeout(resolve, 1));
    },
  } as unknown as Session;
  return { session, calls, checks };
}

function fakeContents(session: Session) {
  const policies: string[] = [];
  const contents = { session, isDestroyed: () => false, setWebRTCIPHandlingPolicy: (policy: string) => policies.push(policy) } as unknown as WebContents;
  return { contents, policies };
}

/** Proxies with the proxy for every chord, and chords' own by their sign-ins, changeable. */
function setup(all: ProxySettings, own: Record<string, ProxySettings> = {}) {
  const settings = { all, own };
  const contents: WebContents[] = [];
  const proxies = new Proxies();
  const start = () => proxies.start({ proxyFor: (owner: ProxyOwner) => (owner && settings.own[owner]) || settings.all, contents: () => contents });
  return { proxies, settings, contents, start };
}

describe('Proxies', () => {
  it('with the system’s proxy (Electron’s own), never touches a session: nothing set, nothing to wait for', async () => {
    const { proxies, start } = setup(SYSTEM);
    const early = fakeSession('default');
    proxies.created(early.session);
    start();
    const later = fakeSession('chord-updates');
    proxies.created(later.session);
    const profile = fakeSession('persist:default');
    proxies.make('default', () => (proxies.created(profile.session), profile.session));
    expect([early.calls, later.calls, profile.calls]).toEqual([[], [], []]);
    expect(proxies.ready(later.session)).toBeNull();
    expect(proxies.settled()).toBeNull();
  });

  it('sets the proxy for every chord on each session as it’s made, and its first request waits until that’s done', async () => {
    const { proxies, start } = setup(A);
    start();
    const made = fakeSession('chord-updates');
    // session-created fires inside fromPartition: the check proxy is set before the session is handed back (nothing can
    // go direct from it), and the proxy wanted once the network service answers that (#464).
    proxies.created(made.session);
    expect(made.checks.count).toBe(1);
    expect(made.calls).toEqual([]);
    const ready = proxies.ready(made.session);
    expect(ready).not.toBeNull();
    await ready;
    expect(proxies.ready(made.session)).toBeNull();
    // Made just now, its connections are closed too: the round trip before the network service is asked (#462).
    expect(made.calls).toEqual(['setProxy fixed_servers http://10.0.0.2:3128', 'closeAllConnections']);
  });

  it('gives sessions made before the settings were read (Chord’s UI, Electron’s default) theirs once they are', async () => {
    const { proxies, start } = setup(A);
    const ui = fakeSession('chord-ui');
    proxies.created(ui.session);
    expect(ui.calls).toEqual([]);
    start();
    await proxies.settled();
    expect(ui.calls).toEqual(['setProxy fixed_servers http://10.0.0.2:3128', 'closeAllConnections']);
  });

  it.each<[string, ProxyOwner, Record<string, ProxySettings>, string[]]>([
    ['a chord with its own proxy: its own', 'p-lab', { 'p-lab': B }, ['setProxy fixed_servers socks5://10.0.0.3:1080']],
    ['a chord with its own sign-ins but no proxy of its own: the one for every chord', 'p-quiet', { 'p-lab': B }, ['setProxy fixed_servers http://10.0.0.2:3128']],
    ['shared sign-ins: the one for every chord', 'default', { 'p-lab': B }, ['setProxy fixed_servers http://10.0.0.2:3128']],
    ['a private window: the one for every chord', 'private-w2', { 'p-lab': B }, ['setProxy fixed_servers http://10.0.0.2:3128']],
  ])('makes a profile’s session with its proxy, once: %s', async (_name, owner, own, calls) => {
    const { proxies, start } = setup(A, own);
    start();
    const made = fakeSession(String(owner));
    // As session.fromPartition does: session-created fires while it's made.
    proxies.make(owner, () => {
      proxies.created(made.session);
      return made.session;
    });
    // The check proxy at once, as it's made (#464); its own once that's answered, then its connections close.
    expect(made.checks.count).toBe(1);
    await proxies.settled();
    expect(made.calls).toEqual([...calls, 'closeAllConnections']);
  });

  it('after a change, sets each session that should change, closes its connections, and only then lets requests go', async () => {
    const { proxies, settings, start } = setup(A, { 'p-lab': B });
    start();
    const shared = fakeSession('persist:default');
    const lab = fakeSession('persist:p-lab');
    proxies.make('default', () => (proxies.created(shared.session), shared.session));
    proxies.make('p-lab', () => (proxies.created(lab.session), lab.session));
    await proxies.settled();
    shared.calls.length = 0;
    lab.calls.length = 0;

    settings.all = NONE;
    proxies.sync();
    // Lab keeps its own proxy: untouched.
    expect(lab.calls).toEqual([]);
    expect(proxies.ready(lab.session)).toBeNull();
    const ready = proxies.ready(shared.session)!;
    expect(ready).not.toBeNull();
    // What was done by the time requests could go: set, then closed (#464: last, once the network service uses it).
    let doneThen: string[] | null = null;
    void ready.then(() => (doneThen = [...shared.calls]));
    await new Promise((r) => setTimeout(r, 1));
    expect(doneThen).toBeNull();
    await ready;
    expect(doneThen).toEqual(['setProxy direct', 'closeAllConnections']);

    // The same again changes nothing.
    proxies.sync();
    expect(shared.calls).toHaveLength(2);
  });

  it('runs a change made during another after it, so the older one’s closing never cuts the newer one’s requests', async () => {
    const { proxies, settings, start } = setup(A);
    start();
    const made = fakeSession('persist:default');
    proxies.created(made.session);
    await proxies.settled();
    made.calls.length = 0;
    settings.all = B;
    proxies.sync();
    settings.all = NONE;
    proxies.sync();
    await proxies.settled();
    // B, no longer wanted while it was on the check proxy, stops before it's set (#464, Opus's N2): direct alone.
    expect(made.calls).toEqual(['setProxy direct', 'closeAllConnections']);
  });

  it('keeps WebRTC to the proxy in pages behind one, and lets it be again without', async () => {
    const { proxies, settings, contents, start } = setup(SYSTEM);
    start();
    const made = fakeSession('persist:default');
    proxies.created(made.session);
    const before = fakeContents(made.session);
    proxies.contentsCreated(before.contents);
    contents.push(before.contents);
    expect(before.policies).toEqual([]);

    settings.all = A;
    proxies.sync();
    expect(before.policies).toEqual(['disable_non_proxied_udp']);
    const page = fakeContents(made.session);
    proxies.contentsCreated(page.contents);
    expect(page.policies).toEqual(['disable_non_proxied_udp']);
    contents.push(page.contents);

    // A configuration file is a proxy too; no proxy, or the system's, isn't.
    settings.all = { mode: 'pac', server: null, pac: 'http://wpad.example/proxy.pac' };
    proxies.sync();
    expect(page.policies).toEqual(['disable_non_proxied_udp']);
    settings.all = NONE;
    proxies.sync();
    // Strict until the direct config has taken: never looser than what's in place (Opus's N2 on #331).
    expect(page.policies).toEqual(['disable_non_proxied_udp']);
    await proxies.settled();
    expect(page.policies).toEqual(['disable_non_proxied_udp', 'default']);
  });

  it('forgets a private window’s session with it', async () => {
    const { proxies, settings, start } = setup(A);
    start();
    const made = fakeSession('chord-private-w2');
    proxies.make('private-w2', () => (proxies.created(made.session), made.session));
    await proxies.settled();
    proxies.forget(made.session);
    settings.all = B;
    proxies.sync();
    expect(made.calls).toEqual(['setProxy fixed_servers http://10.0.0.2:3128', 'closeAllConnections']);
  });
});

describe('a route that changed (#467): its session’s pages load again', () => {
  const setupRerouted = (all: ProxySettings) => {
    const settings = { all };
    const rerouted: string[] = [];
    const proxies = new Proxies();
    proxies.start({ proxyFor: () => settings.all, contents: () => [], rerouted: (ses) => void rerouted.push((ses as unknown as { name: string }).name) });
    const s = fakeSession('persist:default');
    proxies.make('default', () => (proxies.created(s.session), s.session));
    return { proxies, settings, rerouted, s };
  };

  it('set as the session is made (its pages wait at the gate): no reroute', async () => {
    const { proxies, rerouted } = setupRerouted(A);
    await proxies.settled();
    expect(rerouted).toEqual([]);
  });

  it('none, then a proxy; then another; then none again: each change once, after it took', async () => {
    const { proxies, settings, rerouted } = setupRerouted(SYSTEM);
    await proxies.settled();
    expect(rerouted).toEqual([]);
    for (const next of [A, B, NONE]) {
      settings.all = next;
      // None before the change has taken (round 1 of #525, N4: the count taken first).
      const before = rerouted.length;
      proxies.sync();
      expect(rerouted).toHaveLength(before);
      await proxies.settled();
      expect(rerouted).toHaveLength(before + 1);
    }
    expect(rerouted).toEqual(['persist:default', 'persist:default', 'persist:default']);
  });

  it('A, then B taking, then A again before B was settled: a reroute all the same (round 1 of #525, N1)', async () => {
    const { proxies, settings, rerouted, s } = setupRerouted(A);
    await proxies.settled();
    // As B's try closes the old connections (B in place), A is wanted again: B's try ends unsettled, A's sets A.
    const close = s.session.closeAllConnections.bind(s.session);
    let swapped = false;
    (s.session as unknown as { closeAllConnections: () => Promise<void> }).closeAllConnections = async () => {
      await close();
      if (swapped) return;
      swapped = true;
      settings.all = A;
      proxies.sync();
    };
    settings.all = B;
    proxies.sync();
    await proxies.settled();
    await proxies.settled();
    expect(swapped).toBe(true);
    // Pages may have opened something on B: their route changed, though it ends where it began.
    expect(rerouted).toEqual(['persist:default']);
  });

  it('the same config again, and a change undone before it took: no reroute', async () => {
    const { proxies, settings, rerouted } = setupRerouted(A);
    await proxies.settled();
    proxies.sync();
    settings.all = B;
    proxies.sync();
    settings.all = A;
    proxies.sync();
    await proxies.settled();
    expect(rerouted).toEqual([]);
  });

  it('a session made before the settings were read, with the system’s: then one set as it starts: a later change is a reroute either way, the first never', async () => {
    for (const first of [SYSTEM, A]) {
      const settings = { all: first };
      const rerouted: string[] = [];
      const proxies = new Proxies();
      const s = fakeSession('persist:default');
      proxies.make('default', () => (proxies.created(s.session), s.session));
      proxies.start({ proxyFor: () => settings.all, contents: () => [], rerouted: (ses) => void rerouted.push((ses as unknown as { name: string }).name) });
      await proxies.settled();
      expect(rerouted).toEqual([]);
      settings.all = B;
      proxies.sync();
      await proxies.settled();
      expect(rerouted).toEqual(['persist:default']);
    }
  });
});
