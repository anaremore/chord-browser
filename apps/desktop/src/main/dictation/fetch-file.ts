/**
 * One published file of a speech model, fetched to one place on disk (S21 slice 4; threat-checklist.md, D3 to D7). What it is, is decided
 * by its hash, after (models.ts): this decides where it may come from, how much of it there can be, and when it's over.
 *
 * - **Redirects are followed here, one at a time,** and each address has to be allowed. Hugging Face answers with one today: to
 *   `us.aws.cdn.hf.co` for the big files and to `huggingface.co` for the small one (seen 2026-12-03).
 * - **It goes on from what's there** only with a `206` from exactly that byte, of a file of the pinned size. A `200` is the whole file, so
 *   it starts over.
 * - **What's here isn't given up for something else:** a `200` has to say the pinned length first.
 * - **Never more than the pinned size,** whatever is sent.
 */
import { constants } from 'node:fs';
import { open } from 'node:fs/promises';

/** An answer to one request, its redirect not followed. */
export interface Answer {
  status: number;
  /** A header's value; null when there's none. */
  header(name: string): string | null;
  body: AsyncIterable<Uint8Array>;
  /** Nothing more of it is wanted. */
  drop(): void;
}

/** Asks for an address, from byte `from` on (0: all of it). */
export type Ask = (url: string, from: number, signal: AbortSignal) => Promise<Answer>;

/** How it ended: `done`, all of it's there; `stopped`, by the signal; `broke`, worth another try; `no`, it isn't to be had; `full`, the disk is. */
export type Fetched = 'done' | 'stopped' | 'broke' | 'no' | 'full';

export interface FetchFile {
  url: string;
  path: string;
  size: number;
  /** How much of it is there. */
  have: number;
  ask: Ask;
  /** Whether an address may be asked: the first, and each it's sent on to. */
  allowed(url: string): boolean;
  signal: AbortSignal;
  /** How much of it is there now. */
  got(have: number): void;
}

/** The file itself, never what a link there leads to. (Windows has no such way to open one.) */
const OWN = constants.O_NOFOLLOW ?? 0;
const REDIRECTS = 5;
/** Nothing for this long: it broke. */
export const SILENT_MS = 30_000;
/** Less than this much in this long, as well: someone with a really slow line goes on with *Continue*. */
export const SLOW_MS = 120_000;
export const SLOW_BYTES = 10 * 1024 * (SLOW_MS / 1000);

/** Only Hugging Face's own names, with https, and nobody's name or port in it. */
export function ofHuggingFace(url: string): boolean {
  let at: URL;
  try {
    at = new URL(url);
  } catch {
    return false;
  }
  const own = ['huggingface.co', 'hf.co'].some((host) => at.hostname === host || at.hostname.endsWith(`.${host}`));
  return own && at.protocol === 'https:' && at.port === '' && at.username === '' && at.password === '';
}

const REDIRECT = new Set([301, 302, 303, 307, 308]);

export async function fetchFile({ url, path, size, have, ask, allowed, signal, got }: FetchFile): Promise<Fetched> {
  const ended = new AbortController();
  let answer: Answer | null = null;
  const stop = () => {
    ended.abort();
    answer?.drop();
  };
  signal.addEventListener('abort', stop, { once: true });
  const over = (how: Fetched): Fetched => (signal.aborted ? 'stopped' : how);
  let quiet: ReturnType<typeof setTimeout> | undefined;
  const heard = () => {
    clearTimeout(quiet);
    quiet = setTimeout(stop, SILENT_MS);
  };
  let lately = 0;
  const slow = setInterval(() => {
    if (lately < SLOW_BYTES) stop();
    lately = 0;
  }, SLOW_MS);
  try {
    if (signal.aborted) return 'stopped';
    heard();
    for (let at = url, hops = 0; ; hops++) {
      if (hops > REDIRECTS || !allowed(at)) return 'no';
      answer = await ask(at, have, ended.signal);
      heard();
      if (!REDIRECT.has(answer.status)) break;
      const to = answer.header('location');
      answer.drop();
      if (!to || !URL.canParse(to, at)) return 'no';
      at = new URL(to, at).href;
    }
    const { status } = answer;
    // Not there, or not for us; a server in trouble, or too many at once, may be better in a moment.
    if (status >= 500 || status === 408 || status === 429) return over('broke');
    if (status !== 200 && !(have > 0 && status === 206)) return 'no';
    if (status === 206 && answer.header('content-range') !== `bytes ${have}-${size - 1}/${size}`) return 'no';
    // All of it over again, or a page that isn't it: told by its length, before what's here makes way. Without one, only where nothing is.
    const length = answer.header('content-length');
    if (status === 200 && length !== String(size) && (length !== null || have > 0)) return over('broke');
    const from = status === 206 ? have : 0;
    const file = await open(path, OWN | (from > 0 ? constants.O_RDWR : constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC));
    try {
      let at = from;
      got(at);
      for await (const bytes of answer.body) {
        heard();
        if (at + bytes.length > size) return 'no';
        // A disk that's nearly full may take only some of them, and say so with the next.
        for (let done = 0; done < bytes.length; ) done += (await file.write(bytes, done, bytes.length - done, at + done)).bytesWritten;
        at += bytes.length;
        lately += bytes.length;
        got(at);
      }
      if (ended.signal.aborted) return over('broke');
      if (at < size) return 'broke';
      await file.sync();
      return 'done';
    } finally {
      await file.close();
    }
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    return over(code === 'ENOSPC' || code === 'EDQUOT' ? 'full' : 'broke');
  } finally {
    clearTimeout(quiet);
    clearInterval(slow);
    signal.removeEventListener('abort', stop);
    answer?.drop();
  }
}
