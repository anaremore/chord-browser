/**
 * #464 r3: a session's spelling waits for its proxy. Chromium starts a dictionary download once spelling is on in a
 * session (a text field asks for it); while Chord checks a session's proxy (main/proxy.ts' check proxy), that
 * download goes to the check proxy and fails, and isn't tried again that run. So spelling is off in a session until
 * its proxy is in use, then follows the settings as they are then; a proxy that never takes keeps it off.
 *
 * #476, #481: Chromium keeps one dictionary file per language for the whole app, so sessions download in turn, one at
 * a time. Each test has the module afresh: the turns are the module's, and one test's must never hold the next's.
 */
import { DEFAULT_SETTINGS } from '@chord/core';
import { EventEmitter } from 'node:events';
import type { Session } from 'electron';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type * as SpellcheckModule from '../../src/main/spellcheck';

/** What's done, in order, across the app: where dictionaries come from (app-wide) and a session's languages set. */
const log = vi.hoisted(() => [] as string[]);
vi.mock('electron', () => ({
  app: { isPackaged: false },
  session: { defaultSession: { setSpellCheckerDictionaryDownloadURL: vi.fn((url: string) => log.push(`source ${url}`)), availableSpellCheckerLanguages: [] } },
}));

type Spellcheck = typeof SpellcheckModule;
let applySpellcheckWhenReady: Spellcheck['applySpellcheckWhenReady'];
let DOWNLOAD_TURN_MS: number;

/**
 * spellcheck.ts reads the platform as it loads (macOS: the system's spellchecker, no downloads). These rows are of the
 * downloads, so each loads it as on Linux, whichever machine runs them (#614: all 16 failed on a Mac); the macOS row
 * loads it as on macOS.
 */
const platform = Object.getOwnPropertyDescriptor(process, 'platform')!;
async function load(os: NodeJS.Platform = 'linux') {
  vi.resetModules();
  Object.defineProperty(process, 'platform', { ...platform, value: os });
  ({ applySpellcheckWhenReady, DOWNLOAD_TURN_MS } = await import('../../src/main/spellcheck'));
}

beforeEach(async () => {
  log.length = 0;
  await load();
});

afterEach(() => {
  Object.defineProperty(process, 'platform', platform);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

/**
 * A session as Electron's: setting its languages starts each one's dictionary, and (unless `held`) Chromium says it's
 * initialized a moment later; `answer` says it for a held one (initialized, or the download failed). `throws`: setting
 * these languages throws.
 */
function fakeSession({ held = false, throws = '' } = {}) {
  const enabled: boolean[] = [];
  const languagesSet: string[][] = [];
  let languages = ['en-US'];
  const events = new EventEmitter();
  let on = true;
  const session = Object.assign(events, {
    setSpellCheckerEnabled: vi.fn((next: boolean) => {
      enabled.push(next);
      on = next;
    }),
    isSpellCheckerEnabled: () => on,
    getSpellCheckerLanguages: () => languages,
    availableSpellCheckerLanguages: ['en-US', 'fr'],
    setSpellCheckerLanguages: vi.fn((next: string[]) => {
      if (throws && next.join() === throws) throw new Error('Electron couldn’t set them');
      languagesSet.push(next);
      log.push(`languages ${next.join(',') || 'none'}`);
      languages = next;
      // As Electron's does: spelling on with languages, off with none (electron_api_session.cc).
      on = next.length > 0;
      if (!held) for (const language of next) setTimeout(() => events.emit('spellcheck-dictionary-initialized', {}, language), 0);
    }),
  }) as unknown as Session;
  const answer = (event: 'initialized' | 'download-failure') => {
    for (const language of languages) events.emit(`spellcheck-dictionary-${event}`, {}, language);
  };
  return { session, enabled, languagesSet, answer, isOn: () => on, chromiumTurnsOff: () => void (on = false) };
}

const settings = () => ({ spellcheck: DEFAULT_SETTINGS.spellcheck, googleFree: false });
/** Settings applied to a session with nothing to wait for (a change in Settings, applied to each session as it is). */
const applySpellcheck = (ses: Session, spellcheck: typeof DEFAULT_SETTINGS.spellcheck, googleFree: boolean) => applySpellcheckWhenReady(ses, () => ({ spellcheck, googleFree }), null);
const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

describe('macOS: the system’s spellchecker (#614)', () => {
  it('once its proxy is ready: spelling as the settings say, and no dictionary source, languages or turns', async () => {
    await load('darwin');
    const { session, languagesSet, isOn } = fakeSession();
    applySpellcheckWhenReady(session, settings, Promise.resolve());
    expect(isOn()).toBe(false);
    await vi.waitFor(() => expect(isOn()).toBe(DEFAULT_SETTINGS.spellcheck.enabled));
    await settle();
    expect(languagesSet).toEqual([]);
    expect(log).toEqual([]);
  });
});

describe('spelling waits for the session’s proxy (#464 r3)', () => {
  it('its proxy still being set: spelling off now, and on only once the proxy is in use', async () => {
    const { session, enabled, isOn } = fakeSession();
    let take!: () => void;
    const ready = new Promise<void>((resolve) => (take = resolve));
    applySpellcheckWhenReady(session, settings, ready);
    expect(enabled).toEqual([false]);
    expect(isOn()).toBe(false);
    take();
    await vi.waitFor(() => expect(isOn()).toBe(DEFAULT_SETTINGS.spellcheck.enabled));
  });

  it('once ready, its languages are cleared (its own download ends) and set again in its turn: a download that failed in the check is tried now', async () => {
    const { session, languagesSet } = fakeSession();
    let take!: () => void;
    const ready = new Promise<void>((resolve) => (take = resolve));
    applySpellcheckWhenReady(session, settings, ready);
    expect(languagesSet).toEqual([]);
    take();
    await vi.waitFor(() => expect(languagesSet).toEqual([[], ['en-US']]));
  });

  it('Google-free at ready time (turned on while the proxy was being set): the source goes offline first, and its languages come back in turn, each waiting for its download to fail (#464 r3, #481 r2)', async () => {
    const first = fakeSession({ held: true });
    const second = fakeSession({ held: true });
    let current = { spellcheck: DEFAULT_SETTINGS.spellcheck, googleFree: false };
    let take!: () => void;
    const ready = new Promise<void>((resolve) => (take = resolve));
    applySpellcheckWhenReady(first.session, () => current, ready);
    applySpellcheckWhenReady(second.session, () => current, ready);
    current = { spellcheck: DEFAULT_SETTINGS.spellcheck, googleFree: true };
    take();
    await vi.waitFor(() => expect(first.languagesSet).toEqual([[], ['en-US']]));
    expect(log[0]).toBe('source http://127.0.0.1:9/');
    await settle();
    expect(second.languagesSet).toEqual([[]]);
    // Offline, the download fails at once: the next goes then.
    first.answer('download-failure');
    await vi.waitFor(() => expect(second.languagesSet).toEqual([[], ['en-US']]));
  });

  it('online at ready time: the source is set before any of its languages are, never after', async () => {
    const { session } = fakeSession();
    let take!: () => void;
    const ready = new Promise<void>((resolve) => (take = resolve));
    // The source as an earlier apply left it: offline (Google-free), so this apply sets it online again.
    applySpellcheckWhenReady(session, () => ({ spellcheck: DEFAULT_SETTINGS.spellcheck, googleFree: true }), null);
    applySpellcheckWhenReady(session, settings, ready);
    log.length = 0;
    take();
    await vi.waitFor(() => expect(log).toContain('languages en-US'));
    const source = log.findIndex((l) => l.startsWith('source '));
    expect(source).toBeGreaterThanOrEqual(0);
    expect(log.indexOf('languages none')).toBeGreaterThan(source);
  });

  it('spelling off at ready time: its languages come back in its turn, and spelling stays off (Electron turns it on with languages set)', async () => {
    const { session, languagesSet, isOn } = fakeSession({ held: true });
    applySpellcheckWhenReady(session, () => ({ spellcheck: { ...DEFAULT_SETTINGS.spellcheck, enabled: false }, googleFree: false }), Promise.resolve());
    await vi.waitFor(() => expect(languagesSet).toEqual([[], ['en-US']]));
    expect(isOn()).toBe(false);
  });

  // #481 r2 (Fable's SF-A): Chromium downloads whenever a session's languages are set, spelling on or off. So with
  // spelling off the turns still wait, or every session would download at once, as in #476.
  it('spelling off, three sessions: one download at a time all the same', async () => {
    const off = () => ({ spellcheck: { ...DEFAULT_SETTINGS.spellcheck, enabled: false }, googleFree: false });
    const sessions = [fakeSession({ held: true }), fakeSession({ held: true }), fakeSession({ held: true })];
    for (const s of sessions) applySpellcheckWhenReady(s.session, off, Promise.resolve());
    await vi.waitFor(() => expect(sessions[0]!.languagesSet).toEqual([[], ['en-US']]));
    await settle();
    expect(sessions.slice(1).map((s) => s.languagesSet)).toEqual([[[]], [[]]]);
    sessions[0]!.answer('initialized');
    await vi.waitFor(() => expect(sessions[1]!.languagesSet).toEqual([[], ['en-US']]));
    await settle();
    expect(sessions[2]!.languagesSet).toEqual([[]]);
    sessions[1]!.answer('initialized');
    await vi.waitFor(() => expect(sessions[2]!.languagesSet).toEqual([[], ['en-US']]));
    expect(sessions.map((s) => s.isOn())).toEqual([false, false, false]);
  });

  // #481 r2 (Fable's N-A): on Windows, Chromium turns a new session's spelling off if its languages are cleared before
  // its system spellchecker is up. Its turn sets spelling as the settings say, not as it found it.
  it('spelling on in the settings, turned off by Chromium while it waited: on again after its turn', async () => {
    const first = fakeSession({ held: true });
    const second = fakeSession({ held: true });
    applySpellcheckWhenReady(first.session, settings, Promise.resolve());
    applySpellcheckWhenReady(second.session, settings, Promise.resolve());
    await vi.waitFor(() => expect(second.languagesSet).toEqual([[]]));
    second.chromiumTurnsOff();
    first.answer('initialized');
    await vi.waitFor(() => expect(second.languagesSet).toEqual([[], ['en-US']]));
    expect(second.isOn()).toBe(DEFAULT_SETTINGS.spellcheck.enabled);
  });

  it('spelling on: still on after its languages are cleared and set back (Electron turns it off with none set)', async () => {
    const first = fakeSession({ held: true });
    const second = fakeSession({ held: true });
    applySpellcheckWhenReady(first.session, settings, Promise.resolve());
    applySpellcheckWhenReady(second.session, settings, Promise.resolve());
    await vi.waitFor(() => expect(second.languagesSet).toEqual([[]]));
    expect(second.isOn()).toBe(DEFAULT_SETTINGS.spellcheck.enabled);
    first.answer('initialized');
    await vi.waitFor(() => expect(second.languagesSet).toEqual([[], ['en-US']]));
    expect(second.isOn()).toBe(DEFAULT_SETTINGS.spellcheck.enabled);
  });

  it('a language picked in Settings with spelling off: set, and spelling stays off', async () => {
    const { session, languagesSet, isOn } = fakeSession();
    applySpellcheck(session, { ...DEFAULT_SETTINGS.spellcheck, enabled: false, language: 'fr' }, false);
    await vi.waitFor(() => expect(languagesSet).toEqual([['fr']]));
    expect(isOn()).toBe(false);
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
  it('two sessions ready together: the second’s languages are cleared at once (its own download ends), and set again only once the first’s dictionary is in', async () => {
    const first = fakeSession({ held: true });
    const second = fakeSession({ held: true });
    let take!: () => void;
    const ready = new Promise<void>((resolve) => (take = resolve));
    applySpellcheckWhenReady(first.session, settings, ready);
    applySpellcheckWhenReady(second.session, settings, ready);
    take();
    await vi.waitFor(() => expect(first.languagesSet).toEqual([[], ['en-US']]));
    // #481 r1 (Fable's SF1): the download Chromium started as the second's session was made doesn't run on meanwhile.
    expect(second.languagesSet).toEqual([[]]);
    await settle();
    expect(second.languagesSet).toEqual([[]]);
    first.answer('initialized');
    await vi.waitFor(() => expect(second.languagesSet).toEqual([[], ['en-US']]));
  });

  it('the first’s download failed: the second is tried then', async () => {
    const first = fakeSession({ held: true });
    const second = fakeSession({ held: true });
    applySpellcheckWhenReady(first.session, settings, Promise.resolve());
    applySpellcheckWhenReady(second.session, settings, Promise.resolve());
    await vi.waitFor(() => expect(first.languagesSet).toEqual([[], ['en-US']]));
    expect(second.languagesSet).toEqual([[]]);
    first.answer('download-failure');
    await vi.waitFor(() => expect(second.languagesSet).toEqual([[], ['en-US']]));
  });

  it('a session Chromium never answers for: the next is tried just after DOWNLOAD_TURN_MS, never held for good', async () => {
    vi.useFakeTimers();
    const first = fakeSession({ held: true });
    const second = fakeSession({ held: true });
    applySpellcheckWhenReady(first.session, settings, Promise.resolve());
    applySpellcheckWhenReady(second.session, settings, Promise.resolve());
    await vi.advanceTimersByTimeAsync(0);
    expect(first.languagesSet).toEqual([[], ['en-US']]);
    expect(DOWNLOAD_TURN_MS).toBe(15_000);
    await vi.advanceTimersByTimeAsync(DOWNLOAD_TURN_MS - 1);
    expect(second.languagesSet).toEqual([[]]);
    await vi.advanceTimersByTimeAsync(2);
    expect(second.languagesSet).toEqual([[], ['en-US']]);
  });

  it('Google-free by the time its turn comes: its languages come back with no download; turned off again, its download is tried then', async () => {
    const first = fakeSession({ held: true });
    const second = fakeSession({ held: true });
    let current = { spellcheck: DEFAULT_SETTINGS.spellcheck, googleFree: false };
    applySpellcheckWhenReady(first.session, settings, Promise.resolve());
    applySpellcheckWhenReady(second.session, () => current, Promise.resolve());
    await vi.waitFor(() => expect(first.languagesSet).toEqual([[], ['en-US']]));
    current = { spellcheck: DEFAULT_SETTINGS.spellcheck, googleFree: true };
    first.answer('initialized');
    await vi.waitFor(() => expect(second.languagesSet).toEqual([[], ['en-US']]));
    second.answer('download-failure');
    // Google-free off again (Settings applies to every session): the download it skipped is tried now.
    applySpellcheck(second.session, DEFAULT_SETTINGS.spellcheck, false);
    await vi.waitFor(() => expect(second.languagesSet).toEqual([[], ['en-US'], [], ['en-US']]));
  });

  it('waiting twice (the settings changed while its proxy was being set): its languages come back once, and the next isn’t held', async () => {
    const first = fakeSession({ held: true });
    const second = fakeSession();
    const ready = Promise.resolve();
    applySpellcheckWhenReady(first.session, settings, ready);
    applySpellcheckWhenReady(first.session, settings, ready);
    applySpellcheckWhenReady(second.session, settings, ready);
    await vi.waitFor(() => expect(first.languagesSet).toEqual([[], [], ['en-US']]));
    first.answer('initialized');
    await vi.waitFor(() => expect(second.languagesSet).toEqual([[], ['en-US']]));
    expect(first.languagesSet).toEqual([[], [], ['en-US']]);
  });

  it('a session whose turn throws doesn’t stop the next (#481 r1)', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const first = fakeSession({ throws: 'en-US' });
    const second = fakeSession();
    applySpellcheckWhenReady(first.session, settings, Promise.resolve());
    applySpellcheckWhenReady(second.session, settings, Promise.resolve());
    await vi.waitFor(() => expect(second.languagesSet).toEqual([[], ['en-US']]));
  });

  it('a language picked in Settings while a session waits for its turn: nothing set then, and the turn sets the one picked (#481 r1)', async () => {
    const first = fakeSession({ held: true });
    const second = fakeSession({ held: true });
    applySpellcheckWhenReady(first.session, settings, Promise.resolve());
    applySpellcheckWhenReady(second.session, settings, Promise.resolve());
    await vi.waitFor(() => expect(second.languagesSet).toEqual([[]]));
    applySpellcheck(second.session, { ...DEFAULT_SETTINGS.spellcheck, language: 'fr' }, false);
    await settle();
    expect(second.languagesSet).toEqual([[]]);
    first.answer('initialized');
    await vi.waitFor(() => expect(second.languagesSet).toEqual([[], ['fr']]));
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
    await settle();
    expect(second.languagesSet).toEqual([]);
    // Back to English before its turn: the second is set to what's wanted then, never French first.
    applySpellcheck(second.session, { ...DEFAULT_SETTINGS.spellcheck, language: 'en-US' }, false);
    first.answer('initialized');
    await settle();
    expect(second.languagesSet).toEqual([]);
  });
});
