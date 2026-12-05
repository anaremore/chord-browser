/**
 * The microphone, open for one dictation (S21; plan.md: *The microphone*). It's in a view of its own, never shown, made for one
 * dictation and closed at its end: a permission that's been used stops nothing, and closing the view does, in about 5 ms
 * (measured, evidence.md).
 *
 * - **Its session allows one thing, once:** sound alone, asked by that view's main frame at that address. It's a session of its own with
 *   the engine page's walls (walls.ts), so Chord's other pages still may use nothing, and this one can send nothing anywhere.
 * - **The system is asked first,** where it has a say (macOS, Windows), so a no is said as one.
 * - What the view sends goes to the session (session.ts), unchecked but for its kind; the samples' shape and length are checked there.
 */
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { MessageChannelMain, systemPreferences, WebContentsView, type Session, type WebContents } from 'electron';
import type { Proxies } from '../proxy';
import { CHORD_SCHEME } from '../urls';
import type { Capture, Heard } from './session';
import { answer, headersWith, WALLED_PREFERENCES, WalledSession, wallIn, type Answers, type Asked } from './walls';

const ORIGIN = `${CHORD_SCHEME}://dictation`;
const PAGE = '<!doctype html><title>Chord Dictation</title><script src="/capture.js"></script>';

/** The view's own files, in the app (dictation/build.ts makes them). */
export const MICROPHONE_FILES: readonly string[] = ['capture.js', 'worklet.js'];

const HEADERS = headersWith(["default-src 'none'", "script-src 'self'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'"].join('; '));

/** The view that may ask for the microphone now. It's used up by asking, whatever is asked for. */
let waiting: WebContents | null = null;

/** Sound alone, once, by the view made for it, at its own address. */
export function mayUseMicrophone({ contents, permission, mainFrame, url, types }: Asked): boolean {
  if (!contents || contents !== waiting) return false;
  waiting = null;
  return permission === 'media' && mainFrame && url === `${ORIGIN}/` && types.length === 1 && types[0] === 'audio';
}

const walled = new WalledSession('chord-dictation-microphone', mayUseMicrophone);

/** As long as a name is, in letters as you see them. */
const NAME = 60;
/** And in what's stored: joiners make one letter of as many as you like. */
const UNITS = 2 * NAME;
/** Marks on one letter: more than a real name has, fewer than piles up over the lines around it. */
const MARKS = 2;
const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
/** A space, or a joiner with nothing to join on that side. */
const LOOSE_END = /[\s\u200c\u200d]+$/u;
/**
 * What you'd know it by: `Default - Yeti Nano (046d:0ab7)` is *Yeti Nano*. Empty where it says only that it's the default one (Linux). A device
 * says its name itself, so it's one line, no longer than a name, with no marks above or below the text around it, and no letter cut from its mark.
 */
export function microphoneName(label: string): string {
  const name = label
    // (Not the joiners: some letters and emoji are made with them. One at a time is all they take.)
    .replace(/(?:(?![\u200c\u200d])[\p{C}\p{Z}])+/gu, ' ')
    .replace(/([\u200c\u200d])[\u200c\u200d]+/gu, '$1')
    .replace(new RegExp(`(\\p{M}{${MARKS}})\\p{M}+`, 'gu'), '$1')
    .trim()
    .replace(/^(?:Default|Communications) -(?: |$)/, '')
    // A mark or joiner with no letter of its own sits on what's before the name.
    .replace(/^[\s\p{M}\u200c\u200d]+/u, '')
    .replace(LOOSE_END, '')
    .replace(/ \((?:Built-in|Virtual|Bluetooth|[0-9a-f]{4}:[0-9a-f]{4})\)$/i, '')
    .replace(LOOSE_END, '');
  if (/^(?:default|communications)?$/i.test(name)) return '';
  // Whole letters only, and a last one that's too long isn't there at all.
  let cut = '';
  let count = 0;
  for (const { segment } of letters.segment(name)) {
    if (count === NAME || cut.length + segment.length > UNITS) break;
    cut += segment;
    count++;
  }
  if (cut.length === name.length) return name;
  cut = cut.replace(LOOSE_END, '');
  return cut && `${cut}…`;
}
const named = (data: unknown): data is { named: string } => typeof data === 'object' && data !== null && 'named' in data && typeof data.named === 'string';

/** Whether the system lets Chord use the microphone; macOS asks you the first time. Linux has no such setting. */
export async function systemAllows(platform = process.platform): Promise<boolean> {
  if (platform !== 'darwin' && platform !== 'win32') return true;
  const status = systemPreferences.getMediaAccessStatus('microphone');
  if (status === 'denied' || status === 'restricted') return false;
  return platform === 'win32' || status === 'granted' || systemPreferences.askForMediaAccess('microphone');
}

export interface MicrophoneOptions {
  /** The folder with MICROPHONE_FILES. */
  app: string;
  proxies: Proxies;
  allows?: () => Promise<boolean>;
}

export function openMicrophone({ app, proxies, allows = systemAllows }: MicrophoneOptions, heard: Heard): Capture {
  const { port1: port, port2: theirs } = new MessageChannelMain();
  /** The view too, which nothing else holds: let go of, it's collected, and its page goes with it. */
  let page: { view: WebContentsView; contents: WebContents; ses: Session } | null = null;
  let closed = false;

  const close = () => {
    if (closed) return;
    closed = true;
    port.close();
    if (!page) return;
    if (waiting === page.contents) waiting = null;
    if (!page.contents.isDestroyed()) page.contents.close();
    void page.ses.clearStorageData().catch(() => undefined);
  };
  const gone = () => {
    if (!closed) heard.failed('gone');
  };
  port.on('message', ({ data }: { data: unknown }) => {
    if (closed) return;
    if (data instanceof Int16Array) heard.samples(data);
    else if (named(data)) heard.named(microphoneName(data.named));
    else if (data === 'open') heard.started();
    else if (data === 'finished') heard.finished();
    else if (data === 'refused' || data === 'missing') heard.failed(data);
    // It says it's been unplugged, or something it can't say.
    else heard.failed('gone');
  });
  port.on('close', gone);

  const open = async () => {
    const allowed = await allows();
    // Closed while the system asked.
    if (closed) return;
    if (!allowed) return heard.failed('refused');
    const list: Answers = new Map([[`${ORIGIN}/`, () => Promise.resolve(answer(HEADERS, PAGE, 'text/html', PAGE.length))]]);
    for (const name of MICROPHONE_FILES) list.set(`${ORIGIN}/${name}`, () => readFile(join(app, name)).then((file) => answer(HEADERS, new Uint8Array(file), 'text/javascript', file.length)));
    const ses = await walled.ready(proxies, list);
    // Or since.
    if (closed) return;
    const view = new WebContentsView({ webPreferences: { ...WALLED_PREFERENCES, session: ses, preload: join(app, '../../preload/dictation-port.cjs') } });
    const contents = view.webContents;
    page = { view, contents, ses };
    wallIn(contents);
    contents.on('render-process-gone', gone);
    contents.on('destroyed', gone);
    await contents.loadURL(`${ORIGIN}/`);
    if (closed) return;
    waiting = contents;
    contents.postMessage('port', null, [theirs]);
    port.start();
  };
  // No view could be made: the same to you as one that died.
  open().catch(gone);

  return {
    finish: () => {
      if (!closed) port.postMessage('finish');
    },
    close,
  };
}
