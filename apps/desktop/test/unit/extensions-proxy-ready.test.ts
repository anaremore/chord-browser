/**
 * #468: an extension loads into its session only once that session's proxy has taken, or has failed and the session
 * is held (#331's block). Its worker's first fetch must never go out before the proxy is in place: a session made on
 * demand (reconcile, an install) loads extensions at once, and that was safe only because a worker starts more slowly
 * than session-created's synchronous setProxy. A proxy that fails never leaves a load waiting for good.
 */
import type { ProxySettings } from '@chord/core';
import type { Session } from 'electron';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: true }, BaseWindow: class {}, BrowserWindow: class {}, Menu: {}, nativeImage: {}, WebContentsView: class {} }));
vi.mock('@chord/chrome-extensions', () => ({ ElectronChromeExtensions: class {} }));

const { Proxies, proxies } = await import('../../src/main/proxy');
const { answerOf, isCheckProxy } = await import('./proxy-fakes');
const { ExtensionHost } = await import('../../src/main/extensions/host');

const A: ProxySettings = { mode: 'server', server: { scheme: 'http', host: '10.0.0.2', port: 3128, bypass: [] }, pac: null };

type Config = { mode: string; proxyRules?: string };

/**
 * A session as Electron's is (#464's order: Chord's check proxy, then the config wanted): the check proxy takes at
 * once; the config wanted answers when the test says (`answers`, one per set), or fails. resolveProxy answers the
 * config set last that took (proxy-fakes' answerOf).
 */
function fakeSession() {
  const answers: { resolve: () => void; reject: (e: Error) => void }[] = [];
  let inUse: Config | null = null;
  const session = {
    setProxy: (config: Config) => {
      if (isCheckProxy(config)) {
        inUse = config;
        return Promise.resolve();
      }
      return new Promise<void>((resolve, reject) =>
        answers.push({
          resolve: () => {
            inUse = config;
            resolve();
          },
          reject,
        }),
      );
    },
    closeAllConnections: () => Promise.resolve(),
    resolveProxy: () => Promise.resolve(answerOf(inUse)),
    webRequest: { onBeforeRequest: () => {} },
  } as unknown as Session;
  return { session, answers };
}

const flush = async () => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
};

describe('Proxies.takenOrHeld (#468)', () => {
  it('nothing being set: nothing to wait for', () => {
    const p = new Proxies();
    p.start({ proxyFor: () => ({ mode: 'system', server: null, pac: null }), contents: () => [] });
    const { session } = fakeSession();
    p.created(session);
    expect(p.takenOrHeld(session)).toBeNull();
  });

  it('being set: waits until it takes', async () => {
    const p = new Proxies();
    p.start({ proxyFor: () => A, contents: () => [] });
    const { session, answers } = fakeSession();
    p.created(session);
    const wait = p.takenOrHeld(session);
    expect(wait).not.toBeNull();
    let done = false;
    void wait!.then(() => (done = true));
    await vi.waitFor(() => expect(answers.length).toBe(1));
    expect(done).toBe(false);
    answers.at(-1)!.resolve();
    await vi.waitFor(() => expect(done).toBe(true));
    // Taken, never the held path (#471 r1, Fable's SF1).
    expect(p.blocked(session)).toBe(false);
    expect(p.ready(session)).toBeNull();
  });

  it('failing: waits only until the session is held (blocked), never for good', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const p = new Proxies();
    p.start({ proxyFor: () => A, contents: () => [] });
    const { session, answers } = fakeSession();
    p.created(session);
    const wait = p.takenOrHeld(session)!;
    let done = false;
    void wait.then(() => (done = true));
    await vi.waitFor(() => expect(answers.length).toBe(1));
    answers.at(-1)!.reject(new Error('net::ERR_INVALID_ARGUMENT'));
    await vi.waitFor(() => expect(done).toBe(true));
    expect(p.blocked(session)).toBe(true);
    p.stop();
  });
});

describe('two sessions being set at once (#590)', () => {
  /** Two sessions, both behind A, each answering when the test says. */
  async function two() {
    const p = new Proxies();
    p.start({ proxyFor: () => A, contents: () => [] });
    const one = fakeSession();
    const other = fakeSession();
    p.created(one.session);
    p.created(other.session);
    await vi.waitFor(() => expect([one.answers.length, other.answers.length]).toEqual([1, 1]));
    return { p, one, other };
  }
  const watch = (wait: Promise<void> | null) => {
    const state = { done: false };
    void wait!.then(() => (state.done = true));
    return state;
  };

  it('a session’s wait (an extension’s load) isn’t let go when another session’s proxy takes: only when its own does', async () => {
    const { p, one, other } = await two();
    const wait = watch(p.takenOrHeld(one.session));
    other.answers.at(-1)!.resolve();
    await vi.waitFor(() => expect(p.ready(other.session)).toBeNull());
    await flush();
    expect(wait.done).toBe(false);
    one.answers.at(-1)!.resolve();
    await vi.waitFor(() => expect(wait.done).toBe(true));
  });

  it('launch waits for every session: one taking isn’t enough', async () => {
    const { p, one, other } = await two();
    const launch = watch(p.settledOrFailing());
    one.answers.at(-1)!.resolve();
    await vi.waitFor(() => expect(p.ready(one.session)).toBeNull());
    await flush();
    expect(launch.done).toBe(false);
    other.answers.at(-1)!.resolve();
    await vi.waitFor(() => expect(launch.done).toBe(true));
  });
});

describe('takenOrHeld’s invariants (#471 r1, Fable’s N4)', () => {
  it('a newer config wanted while it waits: it waits on, until the newer one takes', async () => {
    const settings = { proxy: A };
    const p = new Proxies();
    p.start({ proxyFor: () => settings.proxy, contents: () => [] });
    const { session, answers } = fakeSession();
    p.created(session);
    const wait = p.takenOrHeld(session)!;
    let done = false;
    void wait.then(() => (done = true));
    await vi.waitFor(() => expect(answers.length).toBe(1));
    settings.proxy = { mode: 'server', server: { scheme: 'socks5', host: '10.0.0.3', port: 1080, bypass: [] }, pac: null };
    p.sync();
    // The first answers: not the one wanted now.
    answers[0]!.resolve();
    await flush();
    expect(done).toBe(false);
    await vi.waitFor(() => expect(answers.length).toBeGreaterThan(1));
    answers.at(-1)!.resolve();
    await vi.waitFor(() => expect(done).toBe(true));
  });

  it('failing: by the time the wait ends, the session’s block is on', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const p = new Proxies();
    p.start({ proxyFor: () => A, contents: () => [] });
    const { session, answers } = fakeSession();
    p.created(session);
    let blockedThen: boolean | null = null;
    void p.takenOrHeld(session)!.then(() => (blockedThen = p.blocked(session)));
    await vi.waitFor(() => expect(answers.length).toBe(1));
    answers.at(-1)!.reject(new Error('net::ERR_INVALID_ARGUMENT'));
    await vi.waitFor(() => expect(blockedThen).toBe(true));
    p.stop();
  });
});

describe('ExtensionHost.load waits for its session’s proxy (#468)', () => {
  it('loads only once the proxy has taken or the session is held; at once with nothing to wait for', async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    const waiting = vi.spyOn(proxies, 'takenOrHeld').mockReturnValueOnce(gate).mockReturnValueOnce(null);
    const loadExtension = vi.fn(async () => ({ id: 'ext' }));
    const host = Object.assign(Object.create(ExtensionHost.prototype) as object, { session: { extensions: { loadExtension } }, loads: new Map(), asked: new Map(), cameMeanwhile: [], mine: new Set(), again: new Set(), loadsUnderWay: 0 }) as unknown as InstanceType<typeof ExtensionHost>;
    const loading = host.load('/x/ext');
    await flush();
    expect(loadExtension).not.toHaveBeenCalled();
    release();
    await loading;
    expect(loadExtension).toHaveBeenCalledTimes(1);
    await host.load('/x/ext');
    expect(loadExtension).toHaveBeenCalledTimes(2);
    // Its own session's wait, never another's (#471 r1, Fable's SF3).
    expect(waiting).toHaveBeenCalledWith(host.session);
    waiting.mockRestore();
  });
});
