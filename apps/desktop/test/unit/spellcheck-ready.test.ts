/**
 * #464 r3: a session's spelling waits for its proxy. Chromium starts a dictionary download once spelling is on in a
 * session (a text field asks for it); while Chord checks a session's proxy (main/proxy.ts' check proxy), that
 * download goes to the check proxy and fails, and isn't tried again that run. So spelling is off in a session until
 * its proxy is in use, then follows the settings as they are then; a proxy that never takes keeps it off.
 */
import { DEFAULT_SETTINGS } from '@chord/core';
import type { Session } from 'electron';
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ app: { isPackaged: false }, session: { defaultSession: { setSpellCheckerDictionaryDownloadURL: vi.fn(), availableSpellCheckerLanguages: [] } } }));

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
