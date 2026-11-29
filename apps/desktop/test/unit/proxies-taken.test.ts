/**
 * #462: a session's proxy counts as applied only once Chromium's network service uses it. `setProxy` resolves before
 * the network service takes the config, so a session made just now could send its first request direct (Chord's own
 * search suggestions did, around a chord's proxy). Every try now closes the old connections and asks `resolveProxy`
 * for a probe address until the answer is the config wanted; one that never matches fails closed into #331's block.
 */
import type { ProxySettings } from '@chord/core';
import type { Session, WebContents } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Proxies, type ProxyOwner } from '../../src/main/proxy';

const A: ProxySettings = { mode: 'server', server: { scheme: 'http', host: '10.0.0.2', port: 3128, bypass: [] }, pac: null };
const SOCKS: ProxySettings = { mode: 'server', server: { scheme: 'socks5', host: '10.0.0.3', port: 1080, bypass: [] }, pac: null };
const HTTPS: ProxySettings = { mode: 'server', server: { scheme: 'https', host: 'proxy.example', port: 443, bypass: [] }, pac: null };
const NONE: ProxySettings = { mode: 'none', server: null, pac: null };
const PAC: ProxySettings = { mode: 'pac', server: null, pac: 'http://wpad.example/proxy.pac' };

/** What Chromium answers for a config, as a PAC string. */
const answerFor = (config: { mode: string; proxyRules?: string } | null): string => {
  if (!config || config.mode === 'direct' || config.mode === 'system') return 'DIRECT';
  if (config.mode === 'pac_script') return 'PROXY pac.example:8080';
  const [scheme, hostPort] = config.proxyRules!.split('://');
  return `${scheme === 'http' ? 'PROXY' : scheme!.toUpperCase()} ${hostPort}`;
};

/**
 * A session as Electron's is: setProxy and closeAllConnections answer a tick later. Its network service takes the
 * config only after `lag` more resolveProxy answers (the old route till then), or never (`lag` Infinity).
 */
function fakeSession(lag = 0) {
  const state = { lag, calls: [] as string[], probes: [] as string[], blocking: false, taken: null as { mode: string; proxyRules?: string } | null };
  let wanted: { mode: string; proxyRules?: string } | null = null;
  const session = {
    setProxy: (config: { mode: string; proxyRules?: string }) => {
      state.calls.push(`setProxy ${config.proxyRules ?? config.mode}`);
      wanted = config;
      return new Promise<void>((resolve) => setTimeout(resolve, 1));
    },
    closeAllConnections: () => {
      state.calls.push('closeAllConnections');
      return new Promise<void>((resolve) => setTimeout(resolve, 1));
    },
    resolveProxy: (url: string) => {
      state.probes.push(url);
      if (state.lag > 0) state.lag--;
      else state.taken = wanted;
      return Promise.resolve(answerFor(state.taken));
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

describe('a proxy counts as applied only once the network service uses it (#462)', () => {
  it('a session made just now: its first request waits until resolveProxy answers the proxy, not when setProxy resolves', async () => {
    const { proxies } = setup(A);
    const made = fakeSession(2);
    proxies.created(made.session);
    const ready = proxies.ready(made.session);
    expect(ready).not.toBeNull();
    // setProxy and the connections' close answered; the network service still says DIRECT.
    expect(await resolvedAfter(ready, 3)).toBe(false);
    expect(made.state.calls).toEqual(['setProxy http://10.0.0.2:3128', 'closeAllConnections']);
    // It does once it answers the proxy.
    expect(await resolvedAfter(ready, 500)).toBe(true);
    expect(made.state.probes.length).toBe(3);
    expect(proxies.blocked(made.session)).toBe(false);
  });

  it('a network service that never takes it: the session stays held and blocked, never let through direct', async () => {
    const { proxies } = setup(A);
    const made = fakeSession(Infinity);
    proxies.created(made.session);
    const ready = proxies.ready(made.session);
    expect(await resolvedAfter(ready, 5_000)).toBe(false);
    expect(proxies.blocked(made.session)).toBe(true);
    expect(made.state.blocking).toBe(true);
    expect(proxies.failing().map((f) => f.owner)).toEqual([null]);
    // It takes later (tried again): the wait resolves, the block goes.
    made.state.lag = 0;
    expect(await resolvedAfter(ready, 60_000)).toBe(true);
    expect(proxies.blocked(made.session)).toBe(false);
  });

  // Direct answers as the old route (no system proxy here) does: nothing tells them apart, and either goes nowhere else.
  it.each<[string, ProxySettings, number]>([
    ['an HTTPS proxy', HTTPS, 2],
    ['a SOCKS5 proxy', SOCKS, 2],
    ['no proxy (direct)', NONE, 1],
  ])('%s: the answer it waits for is that config’s', async (_name, proxy, probes) => {
    const { proxies } = setup(proxy);
    const made = fakeSession(1);
    proxies.created(made.session);
    expect(await resolvedAfter(proxies.ready(made.session), 500)).toBe(true);
    expect(made.state.probes.length).toBe(probes);
  });

  it('a probe address a bypass rule names is never the one asked about: it would answer DIRECT, and the session stay held', async () => {
    const { proxies } = setup({ mode: 'server', server: { scheme: 'http', host: '10.0.0.2', port: 3128, bypass: ['*.invalid'] }, pac: null });
    const made = fakeSession(0);
    proxies.created(made.session);
    expect(await resolvedAfter(proxies.ready(made.session), 500)).toBe(true);
    expect(made.state.probes.every((url) => !new URL(url).hostname.endsWith('.invalid'))).toBe(true);
  });

  it('a PAC script, whose answer can’t be known ahead: one resolveProxy after the close, as the sync point', async () => {
    const { proxies } = setup(PAC);
    const made = fakeSession(0);
    proxies.created(made.session);
    expect(await resolvedAfter(proxies.ready(made.session), 500)).toBe(true);
    expect(made.state.calls).toEqual(['setProxy pac_script', 'closeAllConnections']);
    expect(made.state.probes.length).toBe(1);
  });
});
