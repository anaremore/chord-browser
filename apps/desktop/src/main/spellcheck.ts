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

/** Whether spelling is to be on in each session, as the settings last applied to it say (off while its proxy is set). */
const spellingOn = new WeakMap<Session, boolean>();

/**
 * A session's languages set, its spelling then on or off as the settings say: Electron's setSpellCheckerLanguages turns
 * spelling on when it sets languages and off when it sets none (#481 r1, measured: a session with spelling off had it on
 * again after its turn; picking a language in Settings with spelling off did the same). From the settings, not as the
 * session had it: on Windows, Chromium turns a new session's spelling off itself when its languages are cleared before
 * its system spellchecker is up (#481 r2, Fable's N-A: 2 sessions of 3 left off).
 */
function setLanguages(ses: Session, languages: string[]): void {
  const on = spellingOn.get(ses) ?? ses.isSpellCheckerEnabled();
  ses.setSpellCheckerLanguages(languages);
  if (ses.isSpellCheckerEnabled() !== on) ses.setSpellCheckerEnabled(on);
}

/** Apply the spelling settings to a session; in Google-free mode, only dictionaries already downloaded. */
function applySpellcheck(ses: Session, settings: SpellcheckSettings, googleFree: boolean): void {
  setDictionarySource(googleFree);
  spellingOn.set(ses, settings.enabled);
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
  // Waiting for its turn (its languages cleared meanwhile): the turn sets what's wanted then (#481 r1, Fable's SF1).
  if (waiting.has(ses)) return;
  // Its download skipped in its turn (Google-free, or spelling off, then): tried now that it's wanted (#481 r1).
  if (skipped.has(ses) && settings.enabled && !googleFree) {
    skipped.delete(ses);
    enqueue(() => languagesAgain(ses));
    return;
  }
  if (languages.join() !== ses.getSpellCheckerLanguages().join()) setInTurn(ses);
}

/**
 * Spelling for a session once its proxy is in use (#464 r3). Chromium starts a session's dictionary download as the
 * session is made, and again when a text field asks; while Chord checks the session's proxy, that download goes to the
 * check proxy (main/proxy.ts) and fails, and turning spelling off and on doesn't try it again (measured): setting the
 * session's languages again does. So while `ready` (the session's `proxies.ready`) is pending, spelling is off in it;
 * once it resolves, the settings `settings()` gives then apply first (they set where dictionaries come from, app-wide),
 * then its languages are cleared (ending any download Chromium started as the session was made, #481 r1) and set back
 * in its turn, one session at a time (#476), whatever the settings: Chromium downloads whenever a session's languages
 * are set, spelling on or off (#481 r2), and in Google-free mode from nowhere (the source is offline), never Google's
 * CDN (#464 r3, the planner's check). A proxy that never takes leaves spelling
 * off in that session: `ready` resolves only once the proxy takes, and never rejects (main/proxy.ts, #325), so nothing
 * here is left unhandled. No wait (no proxy being set): the settings at once.
 */
export function applySpellcheckWhenReady(ses: Session, settings: () => { spellcheck: SpellcheckSettings; googleFree: boolean }, ready: Promise<void> | null): void {
  if (!ready) {
    const now = settings();
    return applySpellcheck(ses, now.spellcheck, now.googleFree);
  }
  spellingOn.set(ses, false);
  ses.setSpellCheckerEnabled(false);
  void ready.then(() => {
    const now = settings();
    if (systemManaged) return applySpellcheck(ses, now.spellcheck, now.googleFree);
    // Its own languages first, as applySpellcheck keeps them (what "System" goes back to), before they're cleared.
    if (!systemLanguages.has(ses)) systemLanguages.set(ses, ses.getSpellCheckerLanguages());
    waiting.add(ses);
    applySpellcheck(ses, now.spellcheck, now.googleFree);
    // Nothing downloads until its turn: one started as the session was made would write the shared file beside the
    // turn before (#481 r1, Fable's SF1: a second download in 23 of 60 launches, the file deleted in 3).
    setLanguages(ses, []);
    enqueue(() => backInTurn(ses, settings));
  });
}

/**
 * The sessions' turns, one at a time (#476, #481). Chromium keeps one dictionary file per language for the whole app
 * (userData/Dictionaries), not one per session: sessions downloading together (their proxies set together at a launch
 * with one saved, or a language picked in Settings) each wrote that one file, and one that read it mid-write took it
 * for broken and deleted it (measured: 3 launches of 12, and 4 Settings changes of 6, ended with no dictionary, though
 * each session said its own was in). In turn, the first downloads it; the next starts once the one before says its
 * dictionary is in, or failed, or after DOWNLOAD_TURN_MS, and then usually finds the file and reads it. Not always: a
 * turn that ran out its DOWNLOAD_TURN_MS can still be writing when the next starts, and a session that never waited
 * (no proxy being set as it was made) downloads as Chromium starts it, outside the turns. A turn that throws is
 * logged, and the next goes on.
 */
let turns: Promise<void> = Promise.resolve();
/** How long one session's turn waits for Chromium to say its dictionaries are in, or failed: never the next held for good. */
export const DOWNLOAD_TURN_MS = 15_000;
/** What each session's languages are to be, for its turn (the latest asked, so a quick second change is the one set). */
const wantedLanguages = new WeakMap<Session, string[]>();
/** Sessions whose languages are cleared until their turn (applySpellcheckWhenReady). */
const waiting = new WeakSet<Session>();
/** Sessions whose turn found spelling off, or Google-free, then: tried again once spelling is wanted online. */
const skipped = new WeakSet<Session>();

function enqueue(turn: () => Promise<void> | void): void {
  turns = turns.then(turn).catch((error: unknown) => console.error('Spelling: a session’s dictionary turn failed:', error));
}

/**
 * A waiting session's turn: its languages back, always (spelling off or Google-free still keep the list), and the next
 * turn only once Chromium says its dictionary is in or failed. Chromium downloads whenever languages are set, spelling
 * on or off, so with spelling off a turn that didn't wait let every session download at once again (#481 r2, Fable's
 * SF-A: 3–4 downloads and no file in 2 launches of 5). Google-free: the source is offline, so it fails at once. Off or
 * Google-free, the session is marked to try again once spelling is wanted online. Not macOS.
 */
function backInTurn(ses: Session, settings: () => { spellcheck: SpellcheckSettings; googleFree: boolean }): Promise<void> | void {
  waiting.delete(ses);
  const languages = wantedLanguages.get(ses) ?? systemLanguages.get(ses) ?? [];
  // Back already (a second wait queued for it, the settings changed while its proxy was being set): nothing to set,
  // and nothing Chromium would answer for.
  if (languages.length === 0 || languages.join() === ses.getSpellCheckerLanguages().join()) return;
  const now = settings();
  if (!now.spellcheck.enabled || now.googleFree) skipped.add(ses);
  return inTurn(ses, languages, () => setLanguages(ses, languages));
}

/**
 * A session's languages changed (Settings → Spelling's language, or "Same as your computer"): set in its turn, since
 * each session downloads a new language into the same file (#481 r1, Opus). Set then to what's wanted then; nothing if
 * that's what it has.
 */
function setInTurn(ses: Session): void {
  enqueue(() => {
    const now = wantedLanguages.get(ses);
    if (!now || waiting.has(ses) || now.join() === ses.getSpellCheckerLanguages().join()) return;
    return inTurn(ses, now, () => setLanguages(ses, now));
  });
}

/** The languages set again (none, then the same): Chromium tries a download it skipped or that failed. */
function languagesAgain(ses: Session): Promise<void> | void {
  const languages = wantedLanguages.get(ses) ?? ses.getSpellCheckerLanguages();
  if (languages.length === 0 || waiting.has(ses)) return;
  return inTurn(ses, languages, () => {
    setLanguages(ses, []);
    setLanguages(ses, languages);
  });
}

/** `set` run; resolves once each of `languages` says its dictionary is in or its download failed, or DOWNLOAD_TURN_MS. */
function inTurn(ses: Session, languages: readonly string[], set: () => void): Promise<void> {
  return new Promise<void>((resolve, reject) => {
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
    try {
      set();
    } catch (error) {
      clearTimeout(timer);
      ses.off('spellcheck-dictionary-initialized', answered);
      ses.off('spellcheck-dictionary-download-failure', answered);
      reject(error);
    }
  });
}
