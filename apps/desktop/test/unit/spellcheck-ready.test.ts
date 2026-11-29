/**
 * #464 r3: a session's spelling waits for its proxy. Chromium starts a dictionary download once spelling is on in a
 * session (a text field asks for it); while Chord checks a session's proxy (main/proxy.ts' check proxy), that
 * download goes to the check proxy and fails, and isn't tried again that run. So spelling is off in a session until
 * its proxy is in use, then follows the settings as they are then; a proxy that never takes keeps it off.
 */
import { DEFAULT_SETTINGS } from '@chord/core';
import type { Session } from 'electron';
import { describe, expect, it, vi } from 'vitest';

/** What's done, in order, across the app: where dictionaries come from (app-wide) and a session's languages set. */
const log = vi.hoisted(() => [] as string[]);
vi.mock('electron', () => ({
  app: { isPackaged: false },
  session: { defaultSession: { setSpellCheckerDictionaryDownloadURL: vi.fn((url: string) => log.push(`source ${url}`)), availableSpellCheckerLanguages: [] } },
}));

const { applySpellcheckWhenReady } = await import('../../src/main/spellcheck');

function fakeSession() {
  const enabled: boolean[] = [];
  const languagesSet: string[][] = [];
  let languages = ['en-US'];
  const session = {
    setSpellCheckerEnabled: vi.fn((on: boolean) => enabled.push(on)),
    getSpellCheckerLanguages: () => languages,
    availableSpellCheckerLanguages: ['en-US'],
    setSpellCheckerLanguages: vi.fn((next: string[]) => {
      languagesSet.push(next);
      log.push(`languages ${next.join(',') || 'none'}`);
      languages = next;
    }),
  } as unknown as Session;
  return { session, enabled, languagesSet };
}

const settings = () => ({ spellcheck: DEFAULT_SETTINGS.spellcheck, googleFree: false });

describe('spelling waits for the session’s proxy (#464 r3)', () => {
  it('its proxy still being set: spelling off now, and on only once the proxy is in use', async () => {
    const { session, enabled } = fakeSession();
    let take!: () => void;
    const ready = new Promise<void>((resolve) => (take = resolve));
    applySpellcheckWhenReady(session, settings, ready);
    expect(enabled).toEqual([false]);
    take();
    await ready;
    await Promise.resolve();
    expect(enabled).toEqual([false, DEFAULT_SETTINGS.spellcheck.enabled]);
  });

  it('once ready, its languages are set again (none, then its own): a dictionary download that failed in the check is tried now', async () => {
    const { session, languagesSet } = fakeSession();
    let take!: () => void;
    const ready = new Promise<void>((resolve) => (take = resolve));
    applySpellcheckWhenReady(session, settings, ready);
    expect(languagesSet).toEqual([]);
    take();
    await ready;
    await Promise.resolve();
    expect(languagesSet).toEqual([[], ['en-US']]);
  });

  it('Google-free at ready time (turned on while the proxy was being set): the source goes offline first, and no download is tried again (#464 r3, the planner’s check)', async () => {
    const { session, languagesSet } = fakeSession();
    let current = { spellcheck: DEFAULT_SETTINGS.spellcheck, googleFree: false };
    let take!: () => void;
    const ready = new Promise<void>((resolve) => (take = resolve));
    applySpellcheckWhenReady(session, () => current, ready);
    current = { spellcheck: DEFAULT_SETTINGS.spellcheck, googleFree: true };
    log.length = 0;
    take();
    await ready;
    await Promise.resolve();
    expect(languagesSet).toEqual([]);
    expect(log[0]).toBe('source http://127.0.0.1:9/');
  });

  it('online at ready time: the source is set before the languages are set again, never after', async () => {
    const { session } = fakeSession();
    let take!: () => void;
    const ready = new Promise<void>((resolve) => (take = resolve));
    // The source as an earlier apply left it: offline (Google-free), so this apply sets it online again.
    applySpellcheckWhenReady(session, () => ({ spellcheck: DEFAULT_SETTINGS.spellcheck, googleFree: true }), null);
    applySpellcheckWhenReady(session, settings, ready);
    log.length = 0;
    take();
    await ready;
    await Promise.resolve();
    const source = log.findIndex((l) => l.startsWith('source '));
    const reset = log.indexOf('languages none');
    expect(source).toBeGreaterThanOrEqual(0);
    expect(reset).toBeGreaterThan(source);
  });

  it('spelling off at ready time: no download tried again', async () => {
    const { session, languagesSet } = fakeSession();
    let take!: () => void;
    const ready = new Promise<void>((resolve) => (take = resolve));
    applySpellcheckWhenReady(session, () => ({ spellcheck: { ...DEFAULT_SETTINGS.spellcheck, enabled: false }, googleFree: false }), ready);
    take();
    await ready;
    await Promise.resolve();
    expect(languagesSet).toEqual([]);
  });

  it('no wait: nothing set again (nothing failed in a check)', () => {
    const { session, languagesSet } = fakeSession();
    applySpellcheckWhenReady(session, settings, null);
    expect(languagesSet).toEqual([]);
  });

  it('a proxy that never takes: spelling stays off', async () => {
    const { session, enabled } = fakeSession();
    applySpellcheckWhenReady(session, settings, new Promise<void>(() => {}));
    await Promise.resolve();
    expect(enabled).toEqual([false]);
  });

  it('no proxy being set (nothing to wait for): the settings at once', () => {
    const { session, enabled } = fakeSession();
    applySpellcheckWhenReady(session, settings, null);
    expect(enabled).toEqual([DEFAULT_SETTINGS.spellcheck.enabled]);
  });

  it('the settings changed while it waited: the ones it finds once ready, never the old ones', async () => {
    const { session, enabled } = fakeSession();
    let current = { spellcheck: { ...DEFAULT_SETTINGS.spellcheck, enabled: true }, googleFree: false };
    let take!: () => void;
    const ready = new Promise<void>((resolve) => (take = resolve));
    applySpellcheckWhenReady(session, () => current, ready);
    current = { spellcheck: { ...DEFAULT_SETTINGS.spellcheck, enabled: false }, googleFree: false };
    take();
    await ready;
    await Promise.resolve();
    expect(enabled.at(-1)).toBe(false);
  });
});
