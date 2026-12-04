/** One file of a speech model, fetched (S21 slice 4, main/dictation/fetch-file.ts): against a real server on this computer, through Node's own client. */
import { mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, get, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fetchFile, ofHuggingFace, SILENT_MS, SLOW_BYTES, SLOW_MS, type Answer, type Ask, type FetchFile } from '../../src/main/dictation/fetch-file';

const FILE = Buffer.from(Array.from({ length: 5000 }, (_, i) => i % 251));
let folder: string;
let path: string;
let server: Server;
let origin: string;
let asked: { url: string; range: string | undefined }[];
let answers: (request: IncomingMessage, response: ServerResponse) => void;
beforeEach(async () => {
  folder = mkdtempSync(join(tmpdir(), 'chord-fetch-'));
  path = join(folder, 'file');
  asked = [];
  server = createServer((request, response) => {
    asked.push({ url: request.url!, range: request.headers.range });
    answers(request, response);
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(() => {
  vi.useRealTimers();
  server.closeAllConnections();
  server.close();
  rmSync(folder, { recursive: true, force: true });
});

/** As Electron's request is, with the redirect left to the one who asks. */
const ask: Ask = (url, from, signal) =>
  new Promise<Answer>((resolve, reject) => {
    const request = get(url, { signal, headers: from > 0 ? { range: `bytes=${from}-` } : {} }, (response) => {
      const header = (name: string) => (response.headers[name] as string | undefined) ?? null;
      resolve({ status: response.statusCode!, header, body: response, drop: () => void response.destroy() });
    });
    request.on('error', reject);
  });
const fetched = (more: Partial<FetchFile> = {}) => {
  const got: number[] = [];
  const signal = new AbortController().signal;
  return fetchFile({ url: `${origin}/file`, path, size: FILE.length, have: 0, ask, allowed: () => true, signal, got: (have) => void got.push(have), ...more }).then((how) => ({ how, got }));
};
const whole = (_: unknown, response: ServerResponse) => void response.writeHead(200, { 'content-length': FILE.length }).end(FILE);
const rest = (from: number, range = `bytes ${from}-${FILE.length - 1}/${FILE.length}`) => (_: unknown, response: ServerResponse) => void response.writeHead(206, { 'content-range': range }).end(FILE.subarray(from));
const there = () => readFileSync(path);

it('all of it, and how much is there as it comes', async () => {
  answers = whole;
  const { how, got } = await fetched();
  expect([how, there().equals(FILE), got[0], got.at(-1)]).toEqual(['done', true, 0, FILE.length]);
  expect(asked).toEqual([{ url: '/file', range: undefined }]);
});

it.skipIf(process.platform === 'win32')('a link was put where it goes: what that leads to isn’t written', async () => {
  answers = whole;
  const letter = join(folder, 'letter');
  writeFileSync(letter, 'mine');
  symlinkSync(letter, path);
  for (const have of [0, 10]) expect((await fetched({ have })).how).toBe('broke');
  expect(readFileSync(letter, 'utf8')).toBe('mine');
});

describe('going on where it was', () => {
  beforeEach(() => writeFileSync(path, FILE.subarray(0, 2000)));

  it('from exactly there', async () => {
    answers = rest(2000);
    const { how, got } = await fetched({ have: 2000 });
    expect([how, there().equals(FILE), got[0], asked]).toEqual(['done', true, 2000, [{ url: '/file', range: 'bytes=2000-' }]]);
  });

  it('the whole file instead: it starts over, and nothing of what was there is left', async () => {
    writeFileSync(path, Buffer.alloc(4000, 7));
    answers = whole;
    const { how, got } = await fetched({ have: 4000 });
    expect([how, there().equals(FILE), got[0]]).toEqual(['done', true, 0]);
  });

  it('a page instead of it, with a `200`: what’s here stays, and it’s tried again', async () => {
    for (const answer of [
      (_: unknown, r: ServerResponse) => void r.writeHead(200, { 'content-length': 5 }).end('sorry'),
      // No length: it may be anything.
      (_: unknown, r: ServerResponse) => void (r.writeHead(200), r.write('sor'), r.end('ry')),
    ]) {
      answers = answer;
      expect((await fetched({ have: 2000 })).how).toBe('broke');
      expect(there().equals(FILE.subarray(0, 2000))).toBe(true);
    }
  });

  it.each([
    ['another start', rest(1999, `bytes 1999-${FILE.length - 1}/${FILE.length}`)],
    ['another size', rest(2000, 'bytes 2000-5999/6000')],
    ['an end before the file’s', rest(2000, `bytes 2000-3000/${FILE.length}`)],
    ['no size at all', rest(2000, `bytes 2000-${FILE.length - 1}/*`)],
    ['no word of what it is', (_: unknown, r: ServerResponse) => void r.writeHead(206).end(FILE.subarray(2000))],
    ['416', (_: unknown, r: ServerResponse) => void r.writeHead(416).end()],
  ])('%s: none of it is written', async (_what, answer) => {
    answers = answer;
    expect((await fetched({ have: 2000 })).how).toBe('no');
    expect(there().equals(FILE.subarray(0, 2000))).toBe(true);
  });

  it('part of a file nobody asked a part of', async () => {
    answers = rest(0);
    expect((await fetched()).how).toBe('no');
  });
});

describe('where it may come from', () => {
  it.each([
    ['https://huggingface.co/a/resolve/b/c', true],
    ['https://us.aws.cdn.hf.co/x?sig=1', true],
    ['https://cdn-lfs.huggingface.co/x', true],
    ['https://HF.CO/x', true],
    ['http://huggingface.co/a', false],
    ['https://hf.co.example/a', false],
    ['https://evil-hf.co/a', false],
    ['https://hf.co./a', false],
    ['https://huggingface.co:8443/a', false],
    ['https://you@huggingface.co/a', false],
    ['https://huggingface.co@evil.example/a', false],
    ['https://127.0.0.1/a', false],
    ['https://evil.example/huggingface.co', false],
    ['file:///huggingface.co', false],
    ['huggingface.co', false],
    ['', false],
  ])('%s: %s', (url, may) => expect(ofHuggingFace(url)).toBe(may));

  it('each step is asked about before it’s taken, a relative one by where it leads; five at most', async () => {
    const seen: string[] = [];
    const allowed = (url: string) => (seen.push(url.replace(origin, '')), !url.endsWith('/outside'));
    answers = (request, response) => {
      const next = { '/file': '/b/c', '/b/c': 'd', '/b/d': `${origin}/last` }[request.url!];
      if (next) return void response.writeHead(307, { location: next }).end();
      whole(request, response);
    };
    expect((await fetched({ allowed })).how).toBe('done');
    expect(seen).toEqual(['/file', '/b/c', '/b/d', '/last']);
    answers = (request, response) => void response.writeHead(302, { location: '/outside' }).end();
    asked = [];
    expect((await fetched({ allowed })).how).toBe('no');
    expect(asked.map((a) => a.url), 'never asked').toEqual(['/file']);
    asked = [];
    answers = (request, response) => void response.writeHead(302, { location: `${request.url}x` }).end();
    expect((await fetched()).how).toBe('no');
    expect(asked).toHaveLength(6);
    for (const location of ['http://[', undefined]) {
      answers = (_, response) => void response.writeHead(302, location ? { location } : {}).end();
      expect((await fetched()).how).toBe('no');
    }
    expect((await fetched({ allowed: () => false })).how, 'the first one too').toBe('no');
  });

  it('what’s asked for stays the same over a redirect: from where it was', async () => {
    writeFileSync(path, FILE.subarray(0, 2000));
    answers = (request, response) => (request.url === '/file' ? void response.writeHead(302, { location: '/last' }).end() : rest(2000)(request, response));
    expect((await fetched({ have: 2000 })).how).toBe('done');
    expect(asked.map((a) => a.range)).toEqual(['bytes=2000-', 'bytes=2000-']);
  });
});

describe('how it ends', () => {
  it.each([
    [404, 'no'],
    [401, 'no'],
    [403, 'no'],
    [204, 'no'],
    [500, 'broke'],
    [503, 'broke'],
    [429, 'broke'],
    [408, 'broke'],
  ])('%s: %s, with nothing written', async (status, how) => {
    answers = (_, response) => void response.writeHead(status).end(status === 204 ? undefined : 'a page about it');
    expect((await fetched()).how).toBe(how);
    expect(() => statSync(path)).toThrow();
  });

  it('more than it can be: no more than that is ever written', async () => {
    answers = (_, response) => void response.writeHead(200).end(Buffer.concat([FILE, FILE]));
    expect((await fetched()).how).toBe('no');
    expect(statSync(path).size).toBeLessThanOrEqual(FILE.length);
  });

  it('cut off in the middle: what came is there', async () => {
    answers = (_, response) => void response.writeHead(200, { 'content-length': FILE.length }).write(FILE.subarray(0, 3000), () => void setTimeout(() => response.destroy(), 50));
    const { how, got } = await fetched();
    expect([how, there().equals(FILE.subarray(0, got.at(-1)!)), got.at(-1)]).toEqual(['broke', true, 3000]);
  });

  it('shorter than it is, and no more comes', async () => {
    answers = (_, response) => void response.writeHead(200).end(FILE.subarray(0, 3000));
    expect((await fetched()).how).toBe('broke');
  });

  it('nobody’s there', async () => {
    server.close();
    server.closeAllConnections();
    expect((await fetched()).how).toBe('broke');
  });

  it('told to stop: before it, while it’s asked, and in the middle', async () => {
    const before = new AbortController();
    before.abort();
    answers = whole;
    expect((await fetched({ signal: before.signal })).how).toBe('stopped');
    expect(asked).toEqual([]);
    for (const answer of [() => undefined, (_: unknown, response: ServerResponse) => void response.writeHead(200).write(FILE.subarray(0, 1000))]) {
      const stop = new AbortController();
      answers = (request, response) => (answer(request, response), void setTimeout(() => stop.abort(), 20));
      expect((await fetched({ signal: stop.signal })).how).toBe('stopped');
    }
    expect(there().equals(FILE.subarray(0, 1000))).toBe(true);
  });

  it('no room: said, and not tried again', async () => {
    answers = whole;
    const body = (async function* () {
      yield FILE.subarray(0, 10);
      throw Object.assign(new Error('no space left'), { code: 'ENOSPC' });
    })();
    expect((await fetched({ ask: async () => ({ status: 200, header: () => null, body, drop: () => undefined }) })).how).toBe('full');
  });
});

describe('too slow', () => {
  /** Sends this much every second, until it's dropped. */
  const trickle = (bytes: number): Ask => async (_url, _from, signal) => {
    const body = (async function* () {
      while (!signal.aborted) {
        await new Promise<void>((done) => setTimeout(done, 1000));
        if (bytes > 0) yield Buffer.alloc(bytes);
      }
    })();
    return { status: 200, header: () => null, body, drop: () => undefined };
  };
  /**
   * Real work between the clock's steps (a file is opened, written and closed), until it's done. However long that takes: on a busy machine a
   * close can outlast any number of turns, and then a download that has ended would look as if it hadn't.
   */
  const settled = async (is: () => boolean) => {
    const until = performance.now() + 10_000;
    while (!is()) {
      if (performance.now() > until) throw new Error('The file work between two seconds of the clock took over ten seconds');
      await new Promise<void>((done) => setImmediate(done));
    }
  };
  /** How it ended within this long, by the clock; undefined if it hadn't. */
  const endsAfter = async (ask: Ask, ms: number, answers = true) => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    let how: string | undefined;
    let got = -1;
    let steps = 0;
    /** What it gave the answer to end it by: it's aborted as it decides it has ended, by the clock and not by the file. */
    let gave: AbortSignal | undefined;
    const done = new AbortController();
    const counted: Ask = async (...args) => {
      gave = args[2];
      const answer = await ask(...args);
      const body = (async function* () {
        for await (const bytes of answer.body) {
          yield bytes;
          steps++;
        }
      })();
      return { ...answer, body };
    };
    const fetching = fetchFile({ url: `${origin}/file`, path, size: 1e9, have: 0, ask: counted, allowed: () => true, signal: done.signal, got: (have) => void (got = have) }).then((f) => void (how ??= f));
    if (answers) await settled(() => got === 0);
    for (let at = 0; at < ms && !how; at += 1000) {
      const before = steps;
      await vi.advanceTimersByTimeAsync(1000);
      // What came in that second is written, or it has ended, or decided to.
      if (sends) await settled(() => steps > before || how !== undefined || gave?.aborted === true);
      else await settled(() => how !== undefined || vi.getTimerCount() > 0);
    }
    // It decided in time: how it ended, once its file is closed and the answer is over, however long that takes.
    if (gave?.aborted) {
      const until = performance.now() + 10_000;
      while (how === undefined) {
        if (performance.now() > until) throw new Error('It ended, and didn’t say how within ten seconds');
        await vi.advanceTimersByTimeAsync(100);
        await new Promise<void>((next) => setImmediate(next));
      }
    } else if (!vi.getTimerCount()) await settled(() => how !== undefined);
    const was = how;
    done.abort();
    await vi.advanceTimersByTimeAsync(1000);
    await fetching;
    return was;
  };
  let sends = false;
  it('nothing at all for half a minute', async () => {
    sends = false;
    expect(await endsAfter(trickle(0), SILENT_MS - 2000)).toBeUndefined();
    expect(await endsAfter(trickle(0), SILENT_MS + 3000)).toBe('broke');
    // Not even an answer.
    const never: Ask = (_url, _from, signal) => new Promise((_done, refuse) => signal.addEventListener('abort', () => refuse(new Error('aborted'))));
    expect(await endsAfter(never, SILENT_MS + 3000, false)).toBe('broke');
  });
  it('a little every second is too little, after two minutes; enough goes on', { timeout: 20_000 }, async () => {
    sends = true;
    const enough = SLOW_BYTES / (SLOW_MS / 1000);
    expect(enough).toBe(10 * 1024);
    expect(await endsAfter(trickle(1), SLOW_MS - 2000)).toBeUndefined();
    expect(await endsAfter(trickle(enough / 2), SLOW_MS + 4000)).toBe('broke');
    expect(await endsAfter(trickle(enough * 2), 2 * SLOW_MS + 4000)).toBeUndefined();
    // Fast for a while, and then not: what came before doesn't count for the next two minutes.
    let seconds = 0;
    const fades: Ask = async (...args) => {
      const answer = await trickle(1)(...args);
      const body = (async function* () {
        for await (const bytes of answer.body) yield seconds++ < 100 ? Buffer.alloc(enough * 20) : bytes;
      })();
      return { ...answer, body };
    };
    expect(await endsAfter(fades, 2 * SLOW_MS + 4000)).toBe('broke');
  });
});
