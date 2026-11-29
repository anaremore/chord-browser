/**
 * #464 r3: a session's spelling waits for its proxy. Chromium starts a dictionary download once spelling is on in a
 * session (a text field asks for it); while Chord checks a session's proxy (main/proxy.ts' check proxy), that
 * download goes to the check proxy and fails, and isn't tried again that run. So spelling is off in a session until
 * its proxy is in use, then follows the settings as they are then; a proxy that never takes keeps it off.
 */
import { DEFAULT_SETTINGS } from '@chord/core';
import { EventEmitter } from 'node:events';
import type { Session } from 'electron';
import { describe, expect, it, vi } from 'vitest';

/** What's done, in order, across the app: where dictionaries come from (app-wide) and a session's languages set. */
const log = vi.hoisted(() => [] as string[]);
vi.mock('electron', () => ({
  app: { isPackaged: false },
  session: { defaultSession: { setSpellCheckerDictionaryDownloadURL: vi.fn((url: string) => log.push(`source ${url}`)), availableSpellCheckerLanguages: [] } },
}));

const { applySpellcheck, applySpellcheckWhenReady } = await import('../../src/main/spellcheck');

/**
 * A session as Electron's: setting its languages starts each one's dictionary, and (unless `held`) Chromium says it's
 * initialized a moment later; `answer` says it for a held one (initialized, or the download failed).
 */
function fakeSession({ held = false } = {}) {
  const enabled: boolean[] = [];
  const languagesSet: string[][] = [];
  let languages = ['en-US'];
  const events = new EventEmitter();
  const session = Object.assign(events, {
    setSpellCheckerEnabled: vi.fn((on: boolean) => enabled.push(on)),
    getSpellCheckerLanguages: () => languages,
    availableSpellCheckerLanguages: ['en-US', 'fr'],
    setSpellCheckerLanguages: vi.fn((next: string[]) => {
      languagesSet.push(next);
      log.push(`languages ${next.join(',') || 'none'}`);
      languages = next;
      if (!held) for (const language of next) setTimeout(() => events.emit('spellcheck-dictionary-initialized', {}, language), 0);
    }),
  }) as unknown as Session;
  const answer = (event: 'initialized' | 'download-failure') => {
    for (const language of languages) events.emit(`spellcheck-dictionary-${event}`, {}, language);
  };
  return { session, enabled, languagesSet, answer };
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
    await vi.waitFor(() => expect(languagesSet).toEqual([[], ['en-US']]));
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
    await vi.waitFor(() => expect(log).toContain('languages none'));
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

// #476: Chromium keeps one dictionary file per language for the whole app, not one per session. Sessions whose proxies
// were set together (a launch with one saved) tried their downloads again together, all writing that one file; one
// read it mid-write, took it for broken and deleted it (measured: 3 of 12 launches ended with no dictionary). So one
// session's download is tried again at a time: the next once the one before has its dictionary, or its download failed.
describe('downloads tried again one session at a time (#476)', () => {
  it('two sessions ready together: the second’s languages are set again only once the first’s dictionary is in', async () => {
    const first = fakeSession({ held: true });
    const second = fakeSession({ held: true });
    let take!: () => void;
    const ready = new Promise<void>((resolve) => (take = resolve));
    applySpellcheckWhenReady(first.session, settings, ready);
    applySpellcheckWhenReady(second.session, settings, ready);
    take();
    await vi.waitFor(() => expect(first.languagesSet).toEqual([[], ['en-US']]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(second.languagesSet).toEqual([]);
    first.answer('initialized');
    await vi.waitFor(() => expect(second.languagesSet).toEqual([[], ['en-US']]));
    second.answer('initialized');
  });

  it('the first’s download failed: the second is tried then', async () => {
    const first = fakeSession({ held: true });
    const second = fakeSession({ held: true });
    applySpellcheckWhenReady(first.session, settings, Promise.resolve());
    applySpellcheckWhenReady(second.session, settings, Promise.resolve());
    await vi.waitFor(() => expect(first.languagesSet).toEqual([[], ['en-US']]));
    expect(second.languagesSet).toEqual([]);
    first.answer('download-failure');
    await vi.waitFor(() => expect(second.languagesSet).toEqual([[], ['en-US']]));
    second.answer('initialized');
  });

  it('a session Chromium never answers for: the next is tried after a wait, never held for good', async () => {
    vi.useFakeTimers();
    try {
      const first = fakeSession({ held: true });
      const second = fakeSession({ held: true });
      applySpellcheckWhenReady(first.session, settings, Promise.resolve());
      applySpellcheckWhenReady(second.session, settings, Promise.resolve());
      await vi.advanceTimersByTimeAsync(0);
      expect(first.languagesSet).toEqual([[], ['en-US']]);
      expect(second.languagesSet).toEqual([]);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(second.languagesSet).toEqual([[], ['en-US']]);
      second.answer('initialized');
    } finally {
      vi.useRealTimers();
    }
  });

  it('Google-free by the time its turn comes: not tried again', async () => {
    const first = fakeSession({ held: true });
    const second = fakeSession({ held: true });
    let current = { spellcheck: DEFAULT_SETTINGS.spellcheck, googleFree: false };
    applySpellcheckWhenReady(first.session, settings, Promise.resolve());
    applySpellcheckWhenReady(second.session, () => current, Promise.resolve());
    await vi.waitFor(() => expect(first.languagesSet).toEqual([[], ['en-US']]));
    current = { spellcheck: DEFAULT_SETTINGS.spellcheck, googleFree: true };
    first.answer('initialized');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(second.languagesSet).toEqual([]);
  });
});

// #481 r1 (Opus): a language picked in Settings is set in every session at once, so each downloads it into the one
// file too (measured: deleted in 4 of 6). That change goes in turn as well.
describe('a language picked in Settings: set one session at a time (#481 r1)', () => {
  it('the second session’s language is set only once the first’s dictionary is in, and it’s the one wanted then', async () => {
    const first = fakeSession({ held: true });
    const second = fakeSession({ held: true });
    const fr = { ...DEFAULT_SETTINGS.spellcheck, language: 'fr' };
    applySpellcheck(first.session, fr, false);
    applySpellcheck(second.session, fr, false);
    await vi.waitFor(() => expect(first.languagesSet).toEqual([['fr']]));
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(second.languagesSet).toEqual([]);
    // Back to English before its turn: the second is set to what's wanted then, never French first.
    applySpellcheck(second.session, { ...DEFAULT_SETTINGS.spellcheck, language: 'en-US' }, false);
    first.answer('initialized');
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(second.languagesSet).toEqual([]);
  });
});
