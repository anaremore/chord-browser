/**
 * Spelling in text fields (ARCHITECTURE.md §9). On Windows and Linux,
 * Chromium checks spelling with Hunspell dictionaries it downloads the first
 * time a language is used; macOS uses its own spellchecker, which chooses its
 * languages itself. Suggestions and "Add to dictionary" are at the top of the
 * right-click menu (context-menu.ts).
 */
import type { SpellcheckSettings } from '@chord/core';
import { app, session, type Session } from 'electron';

/**
 * Where Hunspell dictionaries come from: Chromium's own default, a Google
 * CDN (seen in a net log, 2026-10-23). One constant, so the Google-free mode
 * (ROADMAP Phase 3) can point it somewhere else.
 */
const SPELLCHECK_DICTIONARIES_URL = 'https://redirector.gvt1.com/edgedl/chrome/dict/';

/**
 * Google-free mode's dictionary "server": port 9 on this computer, a port
 * Chromium refuses to connect to (its restricted-ports list), so a dictionary
 * that isn't downloaded yet fails at once and nothing leaves the computer.
 * Dictionaries already downloaded keep working, and so does the system's own
 * spellchecker (macOS always; Windows for the languages it checks itself).
 */
const SPELLCHECK_OFFLINE_URL = 'http://127.0.0.1:9/';

/**
 * Development and E2E only: a local server with pinned dictionaries in place of Google's CDN
 * (test/e2e/dictionaries.ts), so tests never download one, nor see that download in what they record.
 * Google-free mode still points at SPELLCHECK_OFFLINE_URL.
 */
const onlineSource = (!app.isPackaged && process.env['CHORD_E2E_SPELLCHECK_DICTIONARIES']) || SPELLCHECK_DICTIONARIES_URL;

/** macOS checks spelling with the system's own spellchecker: no dictionaries, no language choice. */
const systemManaged = process.platform === 'darwin';

/** Each session's languages before Chord changed anything: what "System" goes back to. */
const systemLanguages = new WeakMap<Session, string[]>();
/** Where dictionaries download from now. */
let dictionarySource: string | null = null;

/** The dictionaries Chord can offer in Settings (none on macOS). */
export function spellcheckLanguages(): string[] {
  return systemManaged ? [] : [...session.defaultSession.availableSpellCheckerLanguages];
}

/**
 * Where dictionaries download from. Electron keeps one place for the whole
 * app, whichever session sets it, and a session starts downloading its saved
 * languages as soon as spelling is on in it. So this is set before any
 * session exists (offline, until the saved settings are read), then from the
 * settings, and before every change to a session's spelling.
 */
export function setDictionarySource(googleFree: boolean): void {
  if (systemManaged) return;
  const source = googleFree ? SPELLCHECK_OFFLINE_URL : onlineSource;
  if (source === dictionarySource) return;
  session.defaultSession.setSpellCheckerDictionaryDownloadURL(source);
  dictionarySource = source;
}

/** Apply the spelling settings to a session; in Google-free mode, only dictionaries already downloaded. */
export function applySpellcheck(ses: Session, settings: SpellcheckSettings, googleFree: boolean): void {
  setDictionarySource(googleFree);
  ses.setSpellCheckerEnabled(settings.enabled);
  if (systemManaged) return;
  if (!systemLanguages.has(ses)) systemLanguages.set(ses, ses.getSpellCheckerLanguages());
  const available = new Set(ses.availableSpellCheckerLanguages);
  const wanted = settings.language && available.has(settings.language) ? [settings.language] : systemLanguages.get(ses)!;
  // Electron throws for a language it has no dictionary for.
  const languages = wanted.filter((language) => available.has(language));
  if (languages.length === 0) return;
  // What's wanted now, even if it's what the session has: a change queued before this one is then set to it, not to the older.
  wantedLanguages.set(ses, languages);
  if (languages.join() !== ses.getSpellCheckerLanguages().join()) setInTurn(ses);
}

/**
 * Spelling for a session once its proxy is in use (#464 r3). Chromium starts a session's dictionary download as the
 * session is made, and again when a text field asks; while Chord checks the session's proxy, that download goes to the
 * check proxy (main/proxy.ts) and fails, and turning spelling off and on doesn't try it again (measured): setting the
 * session's languages again does. So while `ready` (the session's `proxies.ready`) is pending, spelling is off in it;
 * once it resolves, the settings `settings()` gives then apply first (they set where dictionaries come from, app-wide),
 * and only then, with spelling on and not in Google-free mode, its languages are set again (none, then its own) so a
 * download that failed is tried now: never from Google's CDN in Google-free mode (#464 r3, the planner's check). A proxy
 * that never takes leaves spelling off in that session: `ready` resolves only once the proxy takes, and never rejects
 * (main/proxy.ts, #325), so nothing here is left unhandled. No wait (no proxy being set): the settings at once.
 */
export function applySpellcheckWhenReady(ses: Session, settings: () => { spellcheck: SpellcheckSettings; googleFree: boolean }, ready: Promise<void> | null): void {
  if (!ready) {
    const now = settings();
    return applySpellcheck(ses, now.spellcheck, now.googleFree);
  }
  ses.setSpellCheckerEnabled(false);
  void ready.then(() => {
    const now = settings();
    applySpellcheck(ses, now.spellcheck, now.googleFree);
    if (now.spellcheck.enabled && !now.googleFree)
      downloadAgain(ses, () => {
        const then = settings();
        return then.spellcheck.enabled && !then.googleFree;
      });
  });
}

/**
 * The sessions whose downloads are tried again, one at a time (#476). Chromium keeps one dictionary file per language
 * for the whole app (userData/Dictionaries), not one per session: sessions whose proxies were set together (a launch
 * with one saved) tried theirs again together, each writing that one file, and one that read it mid-write took it
 * for broken and deleted it (measured: 3 launches of 12 ended with no dictionary, though each session said its own
 * was in). One at a time, the next finds the file whole and reads it, writing nothing.
 */
let downloads: Promise<void> = Promise.resolve();
/** How long one session's turn waits for Chromium to say its dictionaries are in, or failed: never the next held for good. */
const DOWNLOAD_TURN_MS = 15_000;

/**
 * A session's languages set again (none, then the same): Chromium tries a dictionary download that failed. In its turn
 * (`downloads`), and only if `still` says it's still wanted then (spelling on, not Google-free). Not macOS.
 */
function downloadAgain(ses: Session, still: () => boolean): void {
  if (systemManaged) return;
  // Its own languages first, as applySpellcheck keeps them: what "System" goes back to.
  if (!systemLanguages.has(ses)) systemLanguages.set(ses, ses.getSpellCheckerLanguages());
  downloads = downloads.then(() => (still() ? languagesAgain(ses) : undefined));
}

/** What each session's languages are to be, for its turn (the latest asked, so a quick second change is the one set). */
const wantedLanguages = new WeakMap<Session, string[]>();

/**
 * A session's languages changed (Settings → Spelling's language, or "Same as your computer"): set in its turn, as a
 * download tried again is, since each session downloads a new language into the same file (#481 r1, Opus: deleted in
 * 4 of 6 changes). Set then to what's wanted then; nothing if that's what it has.
 */
function setInTurn(ses: Session): void {
  downloads = downloads.then(() => {
    const now = wantedLanguages.get(ses);
    if (!now || now.join() === ses.getSpellCheckerLanguages().join()) return;
    return inTurn(ses, now, () => ses.setSpellCheckerLanguages(now));
  });
}

/** The languages set again (none, then the same). */
function languagesAgain(ses: Session): Promise<void> {
  const languages = ses.getSpellCheckerLanguages();
  if (languages.length === 0) return Promise.resolve();
  return inTurn(ses, languages, () => {
    ses.setSpellCheckerLanguages([]);
    ses.setSpellCheckerLanguages(languages);
  });
}

/** `set` run; resolves once each of `languages` says its dictionary is in or its download failed, or DOWNLOAD_TURN_MS. */
function inTurn(ses: Session, languages: readonly string[], set: () => void): Promise<void> {
  return new Promise<void>((resolve) => {
    const left = new Set(languages);
    const answered = (_event: unknown, language: string) => {
      left.delete(language);
      if (left.size === 0) done();
    };
    const done = () => {
      clearTimeout(timer);
      ses.off('spellcheck-dictionary-initialized', answered);
      ses.off('spellcheck-dictionary-download-failure', answered);
      resolve();
    };
    const timer = setTimeout(done, DOWNLOAD_TURN_MS);
    ses.on('spellcheck-dictionary-initialized', answered);
    ses.on('spellcheck-dictionary-download-failure', answered);
    set();
  });
}
