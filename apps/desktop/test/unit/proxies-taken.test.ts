/**
 * #462, #464: a session's proxy counts as applied only once Chromium's network service uses it. `setProxy` resolves
 * before the network service takes the config, so a session made just now could send its first request direct
 * (Chord's own search suggestions did, around a chord's proxy). Each try now sets a check proxy that answers nothing,
 * waits until `resolveProxy` answers it, sets the config wanted, waits until the answer is anything else, and only
 * then closes the old connections. One that never takes fails closed into #331's block.
 */
import type { ProxySettings } from '@chord/core';
import type { Session, WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHECK_PROXY, Proxies, seal, type ProxyOwner } from '../../src/main/proxy';
import { answerOf, isCheckProxy } from './proxy-fakes';

const A: ProxySettings = { mode: 'server', server: { scheme: 'http', host: '10.0.0.2', port: 3128, bypass: [] }, pac: null };
const B: ProxySettings = { mode: 'server', server: { scheme: 'socks5', host: '10.0.0.3', port: 1080, bypass: [] }, pac: null };
const SOCKS = B;
const HTTPS: ProxySettings = { mode: 'server', server: { scheme: 'https', host: 'proxy.example', port: 443, bypass: [] }, pac: null };
const NONE: ProxySettings = { mode: 'none', server: null, pac: null };
const PAC: ProxySettings = { mode: 'pac', server: null, pac: 'http://wpad.example/proxy.pac' };
const withBypass = (bypass: string[]): ProxySettings => ({ mode: 'server', server: { scheme: 'http', host: '10.0.0.2', port: 3128, bypass }, pac: null });

type Config = { mode: string; proxyRules?: string };

/**
 * A session as Electron's is: setProxy and closeAllConnections answer a tick later. Its network service takes each
 * config set only after `lag(config)` more resolveProxy asks (answering the one before till then; Infinity: never).
 * `answer` is what the network service says for a config once it's in use (a bypass rule naming the probe: DIRECT).
 */
function fakeSession(lag: (config: Config) => number = () => 0, answer: (config: Config) => string = answerOf) {
  const state = { log: [] as string[], asks: 0, blocking: false };
  let inUse: Config | null = null;
  let next: { config: Config; left: number } | null = null;
  const session = {
    setProxy: (config: Config) => {
      state.log.push(isCheckProxy(config) ? 'setProxy check' : `setProxy ${config.proxyRules ?? config.mode}`);
      next = { config, left: lag(config) };
      return new Promise<void>((resolve) => setTimeout(resolve, 1));
    },
    closeAllConnections: () => {
      state.log.push('closeAllConnections');
      return new Promise<void>((resolve) => setTimeout(resolve, 1));
    },
    resolveProxy: () => {
      state.asks++;
      if (state.log.at(-1) !== 'ask') state.log.push('ask');
      if (next && next.left-- <= 0) [inUse, next] = [next.config, null];
      return Promise.resolve(inUse ? (isCheckProxy(inUse) ? answerOf(inUse) : answer(inUse)) : 'DIRECT');
    },
    webRequest: {
      onBeforeRequest: (filter: unknown, listener?: unknown) => {
        state.blocking = typeof filter === 'object' && filter !== null && typeof listener === 'function';
      },
    },
  } as unknown as Session;
  return { session, state };
}

function setup(proxy: ProxySettings) {
  const settings = { proxy };
  const contents: WebContents[] = [];
  const proxies = new Proxies();
  proxies.start({ proxyFor: (_owner: ProxyOwner) => settings.proxy, contents: () => contents, changed: vi.fn() });
  return { proxies, settings };
}

/** Whether `p` has resolved once the work queued so far (and `ms` more) has run. */
async function resolvedAfter(p: Promise<unknown> | null, ms = 0): Promise<boolean> {
  if (!p) return true;
  let done = false;
  void p.then(() => (done = true));
  await vi.advanceTimersByTimeAsync(ms);
  return done;
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe('a proxy counts as applied only once the network service uses it (#462, #464)', () => {
  it('in this order: the check proxy, until it’s answered; the config, until the answer is another; then the connections close (B1)', async () => {
    const { proxies } = setup(A);
    const made = fakeSession(() => 2);
    proxies.created(made.session);
    expect(await resolvedAfter(proxies.ready(made.session), 1_000)).toBe(true);
    expect(made.state.log).toEqual(['setProxy check', 'ask', 'setProxy http://10.0.0.2:3128', 'ask', 'closeAllConnections']);
  });

  it('a session made just now: its first request waits until the network service answers the config, not when setProxy resolves', async () => {
    const { proxies } = setup(A);
    // The check proxy at once, the config only after 3 asks.
    const made = fakeSession((c) => (isCheckProxy(c) ? 0 : 3));
    proxies.created(made.session);
    const ready = proxies.ready(made.session);
    expect(await resolvedAfter(ready, 8)).toBe(false);
    expect(made.state.log).not.toContain('closeAllConnections');
    expect(await resolvedAfter(ready, 1_000)).toBe(true);
    expect(proxies.blocked(made.session)).toBe(false);
  });

  it('a PAC file’s config, whose answer can’t be known ahead: waited for all the same, until the answer isn’t the check proxy’s (S2)', async () => {
    const { proxies } = setup(PAC);
    const made = fakeSession((c) => (isCheckProxy(c) ? 0 : 3));
    proxies.created(made.session);
    const ready = proxies.ready(made.session);
    expect(await resolvedAfter(ready, 8)).toBe(false);
    expect(await resolvedAfter(ready, 1_000)).toBe(true);
    expect(made.state.log.filter((l) => l.startsWith('setProxy'))).toEqual(['setProxy check', 'setProxy pac_script']);
  });

  it('a network service that never takes it: the session stays held and blocked, never let through direct', async () => {
    const { proxies } = setup(A);
    let never = true;
    const made = fakeSession((c) => (isCheckProxy(c) ? 0 : never ? Infinity : 0));
    proxies.created(made.session);
    const ready = proxies.ready(made.session);
    expect(await resolvedAfter(ready, 5_000)).toBe(false);
    expect(proxies.blocked(made.session)).toBe(true);
    expect(made.state.blocking).toBe(true);
    expect(proxies.failing().map((f) => f.owner)).toEqual([null]);
    // It takes later (tried again): the wait resolves, the block goes.
    never = false;
    expect(await resolvedAfter(ready, 60_000)).toBe(true);
    expect(proxies.blocked(made.session)).toBe(false);
  });

  it.each<[string, ProxySettings]>([
    ['an HTTPS proxy', HTTPS],
    ['a SOCKS5 proxy', SOCKS],
    ['no proxy (direct)', NONE],
  ])('%s: taken once its answer comes, whatever it is but the check proxy’s', async (_name, proxy) => {
    const { proxies } = setup(proxy);
    const made = fakeSession((c) => (isCheckProxy(c) ? 0 : 1));
    proxies.created(made.session);
    expect(await resolvedAfter(proxies.ready(made.session), 1_000)).toBe(true);
    expect(made.state.asks).toBeGreaterThanOrEqual(2);
  });

  // S1: bypass rules Chromium matches as globs (a * anywhere) or by scheme and port. None needs reading any more: a
  // rule naming the probe answers DIRECT, which isn't the check proxy's answer, so the config is taken.
  it.each(['*proxy*', 'chord*', '*-check.*', '*.*', '*.inv*', '*:8080', 'http://*', 'https://*', '*', '<local>', '.invalid'])(
    'a bypass rule (%s), whether it names the probe or not: taken, never held for good',
    async (rule) => {
      const { proxies } = setup(withBypass([rule]));
      const made = fakeSession(() => 0, () => 'DIRECT');
      proxies.created(made.session);
      expect(await resolvedAfter(proxies.ready(made.session), 1_000)).toBe(true);
      expect(made.state.asks).toBeGreaterThanOrEqual(2);
      expect(proxies.blocked(made.session)).toBe(false);
    },
  );

  it('a try for a config no longer wanted stops asking, so the newer one takes at once (Opus’s N2)', async () => {
    const { proxies, settings } = setup(A);
    // A never takes; B at once.
    const made = fakeSession((c) => (isCheckProxy(c) || c.proxyRules?.startsWith('socks5') ? 0 : Infinity));
    proxies.created(made.session);
    await vi.advanceTimersByTimeAsync(20);
    settings.proxy = B;
    proxies.sync();
    expect(await resolvedAfter(proxies.ready(made.session), 300)).toBe(true);
  });

  it('the check proxy is an address, never a name: a request landing on it looks nothing up on this computer (#464 r2, Fable’s SF1)', () => {
    const host = new URL(CHECK_PROXY.proxyRules).hostname;
    expect(host).toMatch(/^\d+\.\d+\.\d+\.\d+$/);
  });

  it('the check proxy takes loopback addresses too, so none goes direct meanwhile (#464 r2, Fable’s N1)', () => {
    expect((CHECK_PROXY as { proxyBypassRules?: string }).proxyBypassRules).toBe('<-loopback>');
  });

  it('A, then B, then A again while A’s first try is under way: A is set once, never the check proxy again after it took (#464 r2, Fable’s N2)', async () => {
    const { proxies, settings } = setup(A);
    const made = fakeSession((c) => (isCheckProxy(c) ? 1 : 1));
    proxies.created(made.session);
    settings.proxy = B;
    proxies.sync();
    settings.proxy = A;
    proxies.sync();
    expect(await resolvedAfter(proxies.ready(made.session), 1_000)).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(made.state.log.filter((l) => l === 'setProxy check')).toHaveLength(1);
    expect(made.state.log.filter((l) => l.startsWith('setProxy http'))).toEqual(['setProxy http://10.0.0.2:3128']);
  });

  it('Fable’s sequence: a try that fails while a newer one for the same config waits takes; its retry timer is gone with it (#464 r2, N4)', async () => {
    const { proxies, settings } = setup(A);
    vi.spyOn(console, 'error').mockImplementation(() => {});
    // The first check proxy never takes (try 1 fails after about 1.5 s); every later set takes at once.
    let sets = 0;
    const made = fakeSession((c) => (isCheckProxy(c) && ++sets === 1 ? Infinity : 0));
    proxies.created(made.session);
    // B, then A again: B's try, then a second A try, queue behind the first.
    await vi.advanceTimersByTimeAsync(20);
    settings.proxy = B;
    proxies.sync();
    settings.proxy = A;
    proxies.sync();
    // Try 1 fails (its 1 s retry armed), B is skipped, the second A try takes.
    expect(await resolvedAfter(proxies.ready(made.session), 1_700)).toBe(true);
    expect(proxies.failing()).toEqual([]);
    // Nothing left waiting to set the check proxy and A again a second later.
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a failed try’s next one, waiting, is dropped once a try takes: nothing is set and closed again after (Fable)', async () => {
    const { proxies } = setup(A);
    let never = true;
    const made = fakeSession((c) => (isCheckProxy(c) ? 0 : never ? Infinity : 0));
    proxies.created(made.session);
    // Fails (about 1.5 s of asking); the next try waits 1 s.
    await vi.advanceTimersByTimeAsync(1_600);
    expect(proxies.failing()).toHaveLength(1);
    never = false;
    proxies.retry(null);
    expect(await resolvedAfter(proxies.ready(made.session), 300)).toBe(true);
    const sets = made.state.log.filter((l) => l.startsWith('setProxy')).length;
    await vi.advanceTimersByTimeAsync(5_000);
    expect(made.state.log.filter((l) => l.startsWith('setProxy')).length).toBe(sets);
  });

  it('quitting while a try asks: it stops, says nothing, and nothing is counted as failing (#464 r2, Opus’s nit)', async () => {
    const { proxies } = setup(A);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const made = fakeSession((c) => (isCheckProxy(c) ? 0 : Infinity));
    proxies.created(made.session);
    await vi.advanceTimersByTimeAsync(20);
    proxies.stop();
    await vi.advanceTimersByTimeAsync(5_000);
    expect(error).not.toHaveBeenCalled();
    expect(proxies.failing()).toEqual([]);
    expect(proxies.blocked(made.session)).toBe(false);
  });

  it('an ask that never answers (a PAC file’s host stalls): the try fails closed in 10 s, so launch never waits on it', async () => {
    const { proxies } = setup(PAC);
    const made = fakeSession();
    (made.session as unknown as { resolveProxy: () => Promise<string> }).resolveProxy = () => new Promise(() => {});
    proxies.created(made.session);
    const failingOrSettled = proxies.settledOrFailing();
    expect(await resolvedAfter(failingOrSettled, 10_500)).toBe(true);
    expect(proxies.blocked(made.session)).toBe(true);
  });
});

describe('a session that reaches nothing (S21: the speech engine’s)', () => {
  it('made in `exempt`: no proxy from the settings, then, when they change, or to its pages’ WebRTC', async () => {
    const { proxies, settings } = setup(A);
    const made = fakeSession();
    expect(
      proxies.exempt(() => {
        // Electron says so inside session.fromPartition.
        proxies.created(made.session);
        return made.session;
      }),
    ).toBe(made.session);
    const contents = { session: made.session, setWebRTCIPHandlingPolicy: vi.fn() } as unknown as WebContents;
    proxies.contentsCreated(contents);
    settings.proxy = NONE;
    proxies.sync();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(made.state.log).toEqual([]);
    expect(contents.setWebRTCIPHandlingPolicy).not.toHaveBeenCalled();
    expect([proxies.ready(made.session), proxies.settled()]).toEqual([null, null]);
    // The next one is as any other, also after one that couldn't be made.
    expect(() => proxies.exempt(() => { throw new Error('no'); })).toThrow('no');
    settings.proxy = A;
    const other = fakeSession();
    proxies.created(other.session);
    expect(proxies.ready(other.session)).not.toBeNull();
  });

  it('sealed once the network service answers with the proxy that isn’t there; never if it doesn’t', async () => {
    const made = fakeSession(() => 3);
    const sealed = vi.fn();
    void seal(made.session).then(sealed);
    await vi.advanceTimersByTimeAsync(2);
    expect(sealed).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(sealed).toHaveBeenCalled();
    expect(made.state.log).toEqual(['setProxy check', 'ask']);
    const never = seal(fakeSession(() => Infinity).session).then(() => 'sealed', () => 'refused');
    await vi.advanceTimersByTimeAsync(10_000);
    expect(await never).toBe('refused');
  });
});
