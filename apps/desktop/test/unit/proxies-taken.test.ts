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
import { Proxies, type ProxyOwner } from '../../src/main/proxy';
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
