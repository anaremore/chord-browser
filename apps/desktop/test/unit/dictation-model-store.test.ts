/** The speech model on this computer (S21 slice 4, main/dictation/model-store.ts): a made-up model of a few thousand bytes, real files, and a real server on this computer. */
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer, get, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DICTATION_MODEL_IDS, type SpeechModelState as ModelState } from '@chord/core';
import { PARAKEET, speechDownload } from '@chord/core/speech-models';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Answer, Ask } from '../../src/main/dictation/fetch-file';
import { tidyModels } from '../../src/main/dictation/model-files';
import { runModelJob, type ModelJob } from '../../src/main/dictation/model-job';
import { AGAIN_MS, GETS_ON, ModelStore, type ModelStoreDeps } from '../../src/main/dictation/model-store';
import { SMALL, SMALL_MODEL, speechModelId } from './small-speech-model';

/** Real files and real requests: a busy disk takes its time. */
vi.setConfig({ testTimeout: 60_000, hookTimeout: 60_000 });

const TOTAL = speechDownload(SMALL_MODEL);
const NAMES = Object.keys(SMALL.published);
let root: string;
let server: Server;
let origin: string;
let asked: string[];
/** What's served, and what happens to a request instead of that. */
let served: Record<string, Buffer>;
let instead: ((name: string, request: IncomingMessage, response: ServerResponse) => boolean) | null;
const stores: ModelStore[] = [];

beforeEach(async () => {
  root = join(mkdtempSync(join(tmpdir(), 'chord-store-')), 'speech-models');
  asked = [];
  served = { ...SMALL.published };
  instead = null;
  server = createServer((request, response) => {
    const name = request.url!.slice(1);
    const from = Number(/bytes=(\d+)-/.exec(request.headers.range ?? '')?.[1] ?? 0);
    asked.push(from > 0 ? `${name} from ${from}` : name);
    if (instead?.(name, request, response)) return;
    const file = served[name]!;
    response.writeHead(from > 0 ? 206 : 200, from > 0 ? { 'content-range': `bytes ${from}-${file.length - 1}/${file.length}` } : {}).end(file.subarray(from));
  });
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  vi.useRealTimers();
  await Promise.all(stores.splice(0).map((store) => store.stop()));
  server.closeAllConnections();
  server.close();
  rmSync(join(root, '..'), { recursive: true, force: true });
});

const ask: Ask = (url, from, signal) =>
  new Promise<Answer>((resolve, reject) => {
    const request = get(url, { signal, headers: from > 0 ? { range: `bytes=${from}-` } : {} }, (response) => resolve({ status: response.statusCode!, header: (name) => (response.headers[name] as string | undefined) ?? null, body: response, drop: () => void response.destroy() }));
    request.on('error', reject);
  });

/** A store on this folder, as a Chord that has just started has one; with what it told, and the jobs it gave. */
function store(more: Partial<ModelStoreDeps> = {}) {
  const told: ModelState[] = [];
  const jobs: ModelJob[] = [];
  const own: ModelStore = new ModelStore({
    root,
    model: SMALL_MODEL,
    address: (_model, name) => `${origin}/${name}`,
    allowed: (url) => url.startsWith(origin),
    ready: async () => undefined,
    ask,
    work: async (job, _signal, did) => (jobs.push(job), runModelJob(job, did)),
    free: async () => 1e12,
    gentle: false,
    endEngine: async () => true,
    changed: () => void told.push(own.state),
    ...more,
  });
  stores.push(own);
  const until = (is: ModelState['is']) => vi.waitFor(() => expect(own.state.is).toBe(is), { timeout: 30_000, interval: 5 });
  return { own, told, jobs, until };
}
const here = () => (existsSync(root) ? readdirSync(root).sort() : []);
const whole = () => expect(Object.fromEntries(readdirSync(join(root, SMALL_MODEL.id)).map((name) => [name, readFileSync(join(root, SMALL_MODEL.id, name))]))).toEqual(SMALL.files);
const part = `${SMALL_MODEL.id}.part`;

it('the list: each model’s folder is named by its files’ hashes, and what’s split and what’s used as it is makes all of it', () => {
  for (const model of [PARAKEET, SMALL_MODEL]) {
    expect(model.id).toBe(speechModelId(model.files));
    const asTheyAre = model.source.files.filter(({ name }) => name !== model.split!.from).map(({ name, sha256 }) => ({ name, sha256 }));
    expect(model.files.filter(({ name }) => name !== model.split!.graph && name !== model.split!.data).map(({ name, sha256 }) => ({ name, sha256 }))).toEqual(asTheyAre);
  }
  expect(speechDownload(PARAKEET)).toBe(670_576_784);
  expect(PARAKEET.source.commit).toMatch(/^[0-9a-f]{40}$/);
});

it('nothing is asked for until you say so; then it’s fetched, made ready, and there', async () => {
  const s = store();
  expect([s.own.state, asked, here()]).toEqual([{ is: 'none' }, [], []]);
  s.own.start();
  expect(s.own.state).toEqual({ is: 'fetching', have: 0, total: TOTAL });
  s.own.start();
  await s.until('ready');
  whole();
  expect([here(), asked]).toEqual([[SMALL_MODEL.id], NAMES]);
  // Making it ready says how far it is, and never goes back.
  const done = s.told.flatMap((t) => (t.is === 'making' ? [t.done] : []));
  expect([done[0], done.at(-1)! > 0.9, done.every((d, i) => i === 0 || d > done[i - 1]!)]).toEqual([0, true, true]);
  expect(s.told.map((t) => t.is).filter((is, i, all) => is !== all[i - 1])).toEqual(['fetching', 'making', 'ready']);
  // And it's there for the next Chord, which asks nobody.
  expect([store().own.state, asked.length]).toEqual([{ is: 'ready' }, NAMES.length]);
  s.own.start();
  expect(s.own.state.is).toBe('ready');
});

describe('stopped, and going on', () => {
  /** The second file never ends, after this much of it. */
  const hangs = (after: number) => {
    instead = (name, _request, response) => {
      if (name !== 'decoder.int8.onnx') return false;
      response.writeHead(200).write(SMALL.published[name]!.subarray(0, after));
      return true;
    };
  };
  const first = SMALL.published['encoder.int8.onnx']!.length;

  it('Chord quits in the middle: what’s there stays, nothing is asked for at the next start, and Continue goes on from there', async () => {
    hangs(1000);
    const s = store();
    s.own.start();
    await vi.waitFor(() => expect(statSync(join(root, part, 'decoder.int8.onnx')).size).toBe(1000), { timeout: 30_000 });
    await s.own.stop();
    expect(s.own.state).toEqual({ is: 'stopped', why: 'you', have: first + 1000, total: TOTAL });
    asked = [];
    instead = null;
    const next = store();
    expect([next.own.state, asked]).toEqual([{ is: 'stopped', why: 'you', have: first + 1000, total: TOTAL }, []]);
    next.own.start();
    await next.until('ready');
    whole();
    expect(asked).toEqual(['decoder.int8.onnx from 1000', 'joiner.int8.onnx', 'tokens.txt']);
  });

  it('you cancel: nothing of it stays, and it can start again', async () => {
    hangs(1000);
    const s = store();
    s.own.start();
    await vi.waitFor(() => expect(asked).toContain('decoder.int8.onnx'), { timeout: 30_000 });
    await s.own.cancel();
    expect([s.own.state, here()]).toEqual([{ is: 'none' }, []]);
    instead = null;
    s.own.start();
    await s.until('ready');
    // A finished one isn't cancelled.
    await s.own.cancel();
    whole();
  });

  it('Chord killed at each step: it goes on, or starts over, and is never half there', async () => {
    const all = join(root, part);
    const put = (folder: string, list: Record<string, Buffer>, names = Object.keys(list)) => {
      mkdirSync(folder, { recursive: true });
      for (const name of names) writeFileSync(join(folder, name), list[name]!);
    };
    const { 'encoder.onnx': graph, 'encoder.data': data, ...rest } = SMALL.files;
    const steps: [string, () => void, ModelState['is']][] = [
      ['the folder only', () => mkdirSync(all, { recursive: true }), 'none'],
      ['all of it fetched', () => put(all, SMALL.published), 'stopped'],
      ['split half way', () => (put(all, SMALL.published), put(join(all, 'made'), { 'encoder.data': data!.subarray(0, 100) })), 'stopped'],
      ['split, and nothing moved', () => (put(all, SMALL.published), put(join(all, 'made'), { 'encoder.onnx': graph!, 'encoder.data': data! })), 'stopped'],
      ['some moved', () => (put(all, SMALL.published, ['encoder.int8.onnx', 'tokens.txt']), put(join(all, 'made'), { 'encoder.onnx': graph!, 'encoder.data': data!, 'decoder.int8.onnx': rest['decoder.int8.onnx']! })), 'stopped'],
      ['in place, and what’s left not away yet', () => (put(join(root, SMALL_MODEL.id), SMALL.files), put(all, SMALL.published, ['encoder.int8.onnx'])), 'ready'],
      ['a file longer than it can be', () => put(all, { 'encoder.int8.onnx': Buffer.alloc(90_000) }), 'stopped'],
      ['a folder with one file missing', () => put(join(root, SMALL_MODEL.id), SMALL.files, Object.keys(SMALL.files).slice(1)), 'none'],
    ];
    for (const [what, make, is] of steps) {
      rmSync(root, { recursive: true, force: true });
      make();
      const s = store();
      expect(s.own.state.is, what).toBe(is);
      if (is === 'ready') continue;
      s.own.start();
      await s.until('ready');
      whole();
      expect(here(), what).toEqual([SMALL_MODEL.id]);
    }
  });

  it('a connection that breaks is tried again three times, a little later each time', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    let breaks = true;
    instead = (_name, _request, response) => (breaks ? (response.destroy(), true) : false);
    const s = store();
    s.own.start();
    // Real requests between the clock's steps: until one has broken, only the wait for the next is left.
    const broken = async (n: number) => {
      for (const since = performance.now(); performance.now() - since < 30_000 && !(asked.length === n && vi.getTimerCount() === (n > AGAIN_MS.length ? 0 : 1) && (n <= AGAIN_MS.length || s.own.state.is === 'stopped')); ) await new Promise<void>((done) => setImmediate(done));
      expect(asked).toHaveLength(n);
    };
    await broken(1);
    for (const [i, wait] of AGAIN_MS.entries()) {
      await vi.advanceTimersByTimeAsync(wait - 1);
      expect(asked).toHaveLength(i + 1);
      await vi.advanceTimersByTimeAsync(1);
      await broken(i + 2);
    }
    await vi.advanceTimersByTimeAsync(60_000);
    expect([asked.length, s.own.state]).toEqual([AGAIN_MS.length + 1, { is: 'stopped', why: 'broke', have: 0, total: TOTAL }]);
    breaks = false;
    vi.useRealTimers();
    s.own.start();
    await s.until('ready');
  });

  it('one that gets on has three more tries each time: a long download over a line that keeps breaking', { timeout: 90_000 }, async () => {
    const bytes = Buffer.alloc(GETS_ON * 6 + 1000, 5);
    const file = { name: 'all', size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') };
    const long = { ...SMALL_MODEL, source: { ...SMALL_MODEL.source, files: [file] }, split: null, files: [{ ...file, parts: [] }] };
    const froms: number[] = [];
    const breaks: Ask = async (_url, from) => {
      froms.push(from);
      const body = (async function* () {
        yield bytes.subarray(from, from + GETS_ON);
        if (from + GETS_ON < bytes.length) throw new Error('gone');
      })();
      return { status: from > 0 ? 206 : 200, header: (name) => (name === 'content-length' ? String(bytes.length - from) : `bytes ${from}-${bytes.length - 1}/${bytes.length}`), body, drop: () => undefined };
    };
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval'] });
    const s = store({ model: long, ask: breaks });
    s.own.start();
    const over = () => s.own.state.is === 'ready' || s.own.state.is === 'stopped';
    // Only the wait for the next try is left when one has broken (a request has two of its own): it's always the first wait.
    for (const since = performance.now(); performance.now() - since < 60_000 && !over(); ) {
      if (vi.getTimerCount() === 1) await vi.advanceTimersByTimeAsync(AGAIN_MS[0]!);
      await new Promise<void>((done) => setImmediate(done));
    }
    expect([s.own.state, froms]).toEqual([{ is: 'ready' }, Array.from({ length: 7 }, (_, n) => n * GETS_ON)]);
    expect(readFileSync(join(root, long.id, 'all')).equals(bytes)).toBe(true);
  });

  it('told to stop while it waits for its next try, or for a proxy that can’t be set: at once', async () => {
    instead = (_name, _request, response) => (response.destroy(), true);
    const s = store();
    s.own.start();
    await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 30_000 });
    await new Promise((done) => setTimeout(done, 30));
    await s.own.stop();
    expect([s.own.state.is, asked.length]).toEqual(['stopped', 1]);
    asked = [];
    const held = store({ ready: () => new Promise(() => undefined) });
    held.own.start();
    await new Promise((done) => setTimeout(done, 30));
    await held.own.stop();
    expect([held.own.state, asked]).toEqual([{ is: 'stopped', why: 'you', have: 0, total: TOTAL }, []]);
  });

  it('the proxy is asked about before each request: each file, each new try', async () => {
    let ready = 0;
    let broke = 0;
    instead = (name, _request, response) => name === NAMES[1] && broke++ === 0 && (response.destroy(), true);
    const s = store({ ready: async () => void ready++ });
    s.own.start();
    await s.until('ready');
    expect([asked.length, ready]).toEqual([NAMES.length + 1, NAMES.length + 1]);
  });

  it('a proxy that can’t be set for a moment is tried again, as a connection is', { timeout: 15_000 }, async () => {
    let tries = 0;
    const s = store({ ready: async () => (tries++ === 0 ? Promise.reject(new Error('not now')) : undefined) });
    s.own.start();
    await vi.waitFor(() => expect(s.own.state.is).toBe('ready'), { timeout: 30_000 });
    expect(asked).toEqual(NAMES);
  });

  it('a proxy that never answers whether it’s set: after a while that’s said, and it doesn’t start by itself later', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const answers: (() => void)[] = [];
    const s = store({ ready: () => new Promise((done) => void answers.push(done)) });
    s.own.start();
    // (The folder is made in real time.)
    while (answers.length === 0) await new Promise<void>((done) => setImmediate(done));
    let seconds = 0;
    for (; seconds < 1000 && s.own.state.is !== 'stopped'; seconds++) {
      await vi.advanceTimersByTimeAsync(1000);
      await new Promise<void>((done) => setImmediate(done));
    }
    expect(s.own.state).toMatchObject({ is: 'stopped', why: 'proxy' });
    expect(seconds).toBeLessThan(200);
    for (const answer of answers) answer();
    await vi.advanceTimersByTimeAsync(100_000);
    expect([asked, s.own.state.is]).toEqual([[], 'stopped']);
  });

  it('a proxy that can’t be set: nothing goes out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const s = store({ ready: async () => Promise.reject(new Error('no proxy')) });
    s.own.start();
    for (let i = 0; i < 20_000 && s.own.state.is !== 'stopped'; i++) {
      await vi.advanceTimersByTimeAsync(1000);
      await new Promise<void>((done) => setImmediate(done));
    }
    expect([asked, s.own.state.is]).toEqual([[], 'stopped']);
  });
});

describe('what came is wrong', () => {
  const changed = (name: string) => {
    const bytes = Buffer.from(SMALL.published[name]!);
    bytes[1000 % bytes.length]! ^= 1;
    return bytes;
  };
  it.each(NAMES)('a byte of %s changed on the way: that file is fetched once more', async (name) => {
    served[name] = changed(name);
    const s = store({
      work: async (job) => {
        const answer = await runModelJob(job);
        served = { ...SMALL.published };
        return answer;
      },
    });
    s.own.start();
    await s.until('ready');
    whole();
    expect(asked).toEqual([...NAMES, name]);
  });

  it('wrong again: that’s what they have there. It stops, says so, and none of it is used or kept', async () => {
    served['joiner.int8.onnx'] = changed('joiner.int8.onnx');
    const s = store();
    s.own.start();
    await s.until('stopped');
    expect(s.own.state).toMatchObject({ why: 'wrong', have: TOTAL - SMALL.published['joiner.int8.onnx']!.length });
    expect([s.jobs.some((job) => job.op === 'split'), here()]).toEqual([false, [part]]);
    expect(asked.filter((name) => name === 'joiner.int8.onnx')).toHaveLength(2);
  });

  it('it isn’t there any more', async () => {
    instead = (_name, _request, response) => (response.writeHead(404).end(), true);
    const s = store();
    s.own.start();
    await s.until('stopped');
    expect([s.own.state, asked]).toEqual([{ is: 'stopped', why: 'no', have: 0, total: TOTAL }, [NAMES[0]]]);
  });

  it('what’s made of it is wrong, or the split fails: not used', async () => {
    for (const spoil of [(job: ModelJob) => void (job.op === 'split' && writeFileSync(job.graph, 'something else')), (job: ModelJob) => { if (job.op === 'split') throw new Error('no'); }]) {
      rmSync(root, { recursive: true, force: true });
      const s = store({ work: async (job) => { const answer = await runModelJob(job); try { spoil(job); } catch { return { failed: 'no' }; } return answer; } });
      s.own.start();
      await s.until('stopped');
      expect([s.own.state, existsSync(s.own.folder), existsSync(join(root, part, 'made'))]).toEqual([expect.objectContaining({ why: 'wrong' }), false, false]);
    }
  });
});

describe('room', () => {
  /** A disk of this size, with what's really there taken off. */
  const disk = (size: number) => async () => size - (existsSync(root) ? readdirSync(root, { recursive: true, withFileTypes: true }).reduce((sum, at) => sum + (at.isFile() ? statSync(join(at.parentPath, at.name)).size : 0), 0) : 0);
  const EXTRA = SMALL.files['encoder.data']!.length + SMALL.files['encoder.onnx']!.length;

  it('ended as it was split, with just room for it: what was made isn’t in the way of making it again', async () => {
    for (const [name, bytes] of Object.entries(SMALL.published)) {
      mkdirSync(join(root, part), { recursive: true });
      writeFileSync(join(root, part, name), bytes);
    }
    mkdirSync(join(root, part, 'made'));
    for (const name of ['encoder.data', 'encoder.onnx']) writeFileSync(join(root, part, 'made', name), Buffer.alloc(SMALL.files[name]!.length, 7));
    const s = store({ free: disk(TOTAL + EXTRA + 200_000_000) });
    s.own.start();
    await s.until('ready');
    whole();
    expect(asked).toEqual([]);
  });

  it('the disk is full with most of it here: how much is said, and it can be removed', async () => {
    let disks = disk(TOTAL + EXTRA + 200_000_000);
    const s = store({ free: () => disks() });
    disks = disk(TOTAL + EXTRA + 200_000_000 - 1);
    mkdirSync(join(root, part), { recursive: true });
    writeFileSync(join(root, part, NAMES[0]!), SMALL.published[NAMES[0]!]!);
    s.own.start();
    await s.until('room');
    expect(s.own.state).toMatchObject({ is: 'room', have: SMALL.published[NAMES[0]!]!.length });
    await s.own.cancel();
    expect([s.own.state, here()]).toEqual([{ is: 'none' }, []]);
  });

  it('the disk fills as it comes: said as that, with how much it needs', async () => {
    const s = store({ ask: async () => Promise.reject(Object.assign(new Error('full'), { code: 'ENOSPC' })) });
    s.own.start();
    await s.until('room');
    expect(s.own.state).toMatchObject({ needs: TOTAL + 200_000_000 + SMALL.files['encoder.onnx']!.length + SMALL.files['encoder.data']!.length });
  });

  it('too little: said before anything is asked for, with how much; and again before the split', async () => {
    const needs = TOTAL + SMALL.files['encoder.data']!.length + SMALL.files['encoder.onnx']!.length + 200_000_000;
    const s = store({ free: async () => needs - 1 });
    s.own.start();
    await s.until('room');
    expect([s.own.state, asked]).toEqual([{ is: 'room', needs, have: 0 }, []]);
    const just = store({ free: async () => needs });
    just.own.start();
    await just.until('ready');
    rmSync(root, { recursive: true, force: true });
    let looks = 0;
    const later = store({ free: async () => (looks++ === 0 ? 1e12 : 1000) });
    later.own.start();
    await later.until('room');
    expect([later.jobs.some((job) => job.op === 'split'), existsSync(join(root, part))]).toEqual([false, true]);
  });

  it('the disk fills in the split: said as that, and what was fetched stays', async () => {
    const s = store({ work: async (job) => (job.op === 'split' ? { failed: 'ENOSPC' } : runModelJob(job)) });
    s.own.start();
    await s.until('room');
    expect(store().own.state).toEqual({ is: 'stopped', why: 'you', have: TOTAL, total: TOTAL });
  });
});

it('what a Chord that was killed had made is made again, with nothing of it left', async () => {
  mkdirSync(join(root, part, 'made'), { recursive: true });
  writeFileSync(join(root, part, 'made', 'stray'), 'x');
  const s = store();
  s.own.start();
  await s.until('ready');
  whole();
});

it('stopped in the middle of a job, which then fails for it: you stopped it', async () => {
  const s = store({ work: (_job, signal) => new Promise((_done, fail) => signal.addEventListener('abort', () => fail(new Error('ended')))) });
  s.own.start();
  await s.until('making');
  await s.own.stop();
  expect(s.own.state).toMatchObject({ is: 'stopped', why: 'you', have: TOTAL });
});

it('an earlier Chord’s model goes once this one is there, not before; one nobody here knows stays', async () => {
  for (const name of ['1111111111111111', '1111111111111111.part', '2222222222222222']) mkdirSync(join(root, name), { recursive: true });
  served['joiner.int8.onnx'] = Buffer.alloc(2000, 9);
  const s = store({ retired: ['1111111111111111'] });
  s.own.start();
  await s.until('stopped');
  expect(here()).toContain('1111111111111111');
  served = { ...SMALL.published };
  s.own.start();
  await s.until('ready');
  expect(here()).toEqual([SMALL_MODEL.id, '2222222222222222'].sort());
});

it('on a computer with few processors it rests as long as it works', async () => {
  const rests = vi.spyOn(globalThis, 'setTimeout');
  const folder = mkdtempSync(join(tmpdir(), 'chord-job-'));
  for (const [name, bytes] of Object.entries(SMALL.published)) writeFileSync(join(folder, name), bytes);
  const jobs = (gentle: boolean): ModelJob[] => [
    { op: 'check', files: SMALL_MODEL.source.files.map(({ name, size, sha256 }) => ({ path: join(folder, name), size, sha256 })), gentle },
    { op: 'split', from: join(folder, 'encoder.int8.onnx'), graph: join(folder, 'g'), data: join(folder, 'd'), gentle },
  ];
  for (const [i, job] of jobs(false).entries()) expect(await runModelJob(job), String(i)).toEqual({ wrong: [] });
  expect(rests).not.toHaveBeenCalled();
  for (const job of jobs(true)) {
    rests.mockClear();
    expect(await runModelJob(job)).toEqual({ wrong: [] });
    expect(rests).toHaveBeenCalled();
  }
  rests.mockRestore();
  rmSync(folder, { recursive: true, force: true });
});

describe('taking it away', () => {
  it('it goes, whole or half done, and an earlier Chord’s with it; nothing else that’s there does, and never through a link', async () => {
    const [old, linked, file, unknown] = ['1111111111111111', '2222222222222222', '3333333333333333', '0123456789abcdef'];
    const s = store({ retired: [old, linked, file] });
    s.own.start();
    await s.until('ready');
    for (const name of [old, `${old}.part`, part, unknown, 'mine']) mkdirSync(join(root, name));
    const outside = join(root, '..', 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'letter'), 'mine');
    symlinkSync(outside, join(root, linked), 'junction');
    writeFileSync(join(root, file), 'a file');
    expect(await s.own.remove()).toBe(true);
    expect([s.own.state, here()]).toEqual([{ is: 'none' }, [unknown, linked, file, 'mine'].sort()]);
    expect(readFileSync(join(outside, 'letter'), 'utf8')).toBe('mine');
  });

  it('the engine doesn’t go: nothing is taken', async () => {
    const s = store({ endEngine: async () => false });
    s.own.start();
    await s.until('ready');
    expect(await s.own.remove()).toBe(false);
    whole();
    expect(s.own.state).toEqual({ is: 'ready', stays: true });
  });

  it('you cancel, and at once want it again: that waits for nothing, and nothing of it is deleted under it', async () => {
    instead = () => true;
    const s = store();
    s.own.start();
    await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 30_000 });
    const cancelled = s.own.cancel();
    // Two presses, and both again: not while it's still being taken away.
    s.own.start();
    void s.own.cancel();
    expect(await s.own.remove()).toBe(false);
    expect(s.own.state.is).toBe('fetching');
    await cancelled;
    expect([s.own.state, here(), asked.length]).toEqual([{ is: 'none' }, [], 1]);
    instead = null;
    s.own.start();
    await s.until('ready');
    whole();
    expect(asked).toHaveLength(1 + NAMES.length);
  });

  it('what’s left of one that was stopped goes, and a start in that moment does nothing', async () => {
    mkdirSync(join(root, part), { recursive: true });
    writeFileSync(join(root, part, NAMES[0]!), 'some of it');
    const s = store();
    expect(s.own.state.is).toBe('stopped');
    const cancelled = s.own.cancel();
    s.own.start();
    await cancelled;
    expect([s.own.state, here(), asked]).toEqual([{ is: 'none' }, [], []]);
  });

  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('out of the way at once, also where a file in it can’t be deleted: never half of a model', async () => {
    const s = store();
    s.own.start();
    await s.until('ready');
    chmodSync(s.own.folder, 0o500);
    expect([await s.own.remove(), s.own.state]).toEqual([true, { is: 'none' }]);
    const [left, ...more] = here();
    expect([left?.startsWith(SMALL_MODEL.id), left?.endsWith('.gone'), more]).toEqual([true, true, []]);
    chmodSync(join(root, left!), 0o700);
    await tidyModels(root);
    expect(here()).toEqual([]);
  });

  // (A folder that can't be written in: root may all the same, and Windows has no such thing.)
  it.skipIf(process.platform === 'win32' || process.getuid?.() === 0)('it can’t be taken away: all of it stays, and that’s said; later it can', { timeout: 20_000 }, async () => {
    const s = store();
    s.own.start();
    await s.until('ready');
    chmodSync(root, 0o500);
    try {
      expect([await s.own.remove(), s.own.state]).toEqual([false, { is: 'ready', stays: true }]);
      whole();
      // Damaged, and it can't go: not said as gone.
      writeFileSync(join(s.own.folder, 'tokens.txt'), 'another list');
      expect([await s.own.suspect(), s.own.ready]).toEqual([false, true]);
    } finally {
      chmodSync(root, 0o700);
    }
    expect([await s.own.remove(), s.own.state, here()]).toEqual([true, { is: 'none' }, []]);
  });

  it('what a Chord that was ended hadn’t deleted yet goes with the next, and what a finished one was made of; nothing else does', async () => {
    const id = DICTATION_MODEL_IDS.live;
    const gone = [`${id}-0123abcd.gone`, `${id}.part-0123abcd.gone`, '0123456789abcdef-00000000.gone'];
    const stays = [`${DICTATION_MODEL_IDS.after}.part`, 'mine.gone', `${id}-0123abcd.gone2`, '0123456789abcdef.part', id];
    for (const name of [...gone, ...stays, `${id}.part`]) {
      mkdirSync(join(root, name), { recursive: true });
      for (const file of Object.keys(SMALL.files)) writeFileSync(join(root, name, file), file);
    }
    const outside = join(root, '..', 'outside');
    mkdirSync(outside);
    writeFileSync(join(outside, 'letter'), 'mine');
    const link = `${id}-99999999.gone`;
    symlinkSync(outside, join(root, link), 'junction');
    await tidyModels(root);
    expect(here()).toEqual([...stays, link].sort());
    expect(readFileSync(join(outside, 'letter'), 'utf8')).toBe('mine');
    await tidyModels(join(root, 'none'));
  });

  it('a link where Chord writes: what it leads to isn’t touched', async () => {
    const outside = join(root, '..', 'outside');
    mkdirSync(outside);
    const letters = NAMES.map((name) => join(outside, name));
    for (const path of letters) writeFileSync(path, 'mine');
    const same = () => expect(letters.map((path) => readFileSync(path, 'utf8'))).toEqual(letters.map(() => 'mine'));
    mkdirSync(root);
    for (const name of [part, SMALL_MODEL.id]) symlinkSync(outside, join(root, name), 'junction');
    const s = store();
    s.own.start();
    await s.until('ready');
    whole();
    same();
    await s.own.remove();
    if (process.platform === 'win32') return;
    // (Links to files take a right there.)
    mkdirSync(join(root, part));
    NAMES.forEach((name, i) => symlinkSync(letters[i]!, join(root, part, name)));
    const again = store();
    expect(again.own.state.is).toBe('none');
    again.own.start();
    await again.until('ready');
    whole();
    same();
  });

  it('twice at once, and while it’s being fetched: once, and nothing starts meanwhile', async () => {
    instead = () => true;
    let go = () => undefined as void;
    const s = store({ endEngine: () => new Promise((done) => (go = () => done(true))) });
    s.own.start();
    await vi.waitFor(() => expect(asked).toHaveLength(1), { timeout: 30_000 });
    const first = s.own.remove();
    expect(await s.own.remove()).toBe(false);
    // What it says changes once it's gone.
    await new Promise((done) => setTimeout(done, 50));
    s.own.start();
    // And nothing behind it, either.
    await new Promise((done) => setTimeout(done, 150));
    expect([s.own.state.is, asked.length, here()]).toEqual(['fetching', 1, [part]]);
    go();
    expect(await first).toBe(true);
    expect([s.own.state, here()]).toEqual([{ is: 'none' }, []]);
  });
});

describe('the engine couldn’t load it', () => {
  it.each(Object.keys(SMALL.files))('%s was changed, with its size the same: the model goes, and it’s said', async (name) => {
    const s = store();
    s.own.start();
    await s.until('ready');
    const bytes = Buffer.from(SMALL.files[name]!);
    bytes[0]! ^= 1;
    writeFileSync(join(s.own.folder, name), bytes);
    expect(await s.own.suspect()).toBe(true);
    expect([s.own.state, here()]).toEqual([{ is: 'damaged' }, []]);
    s.own.start();
    await s.until('ready');
    whole();
  });

  it('it’s right, or it can’t be read now, or the engine won’t go: it stays', async () => {
    const s = store();
    s.own.start();
    await s.until('ready');
    expect(await s.own.suspect()).toBe(false);
    const unread = store({ work: async () => ({ failed: 'EACCES' }) });
    expect(await unread.own.suspect()).toBe(false);
    writeFileSync(join(s.own.folder, 'tokens.txt'), Buffer.alloc(SMALL.files['tokens.txt']!.length));
    const held = store({ endEngine: async () => false });
    expect(await held.own.suspect()).toBe(false);
    expect([s.own.state.is, readdirSync(s.own.folder).length]).toEqual(['ready', 5]);
  });

  it('*Cancel*, which is for a download, doesn’t stop it being looked at', async () => {
    let look = () => undefined as void;
    let stopped = false;
    const s = store();
    s.own.start();
    await s.until('ready');
    const other = store({ work: (_job, signal) => new Promise((done) => ((look = () => done({ wrong: ['x'] })), signal.addEventListener('abort', () => (stopped = true)))) });
    const damaged = other.own.suspect();
    await other.own.cancel();
    look();
    expect([await damaged, stopped]).toEqual([true, false]);
  });

  it('its folder is a link of yours, and a file there was changed: that isn’t Chord’s to take away, and it isn’t said to be gone', async () => {
    const s = store();
    s.own.start();
    await s.until('ready');
    const mine = join(root, '..', 'mine');
    renameSync(s.own.folder, mine);
    symlinkSync(mine, s.own.folder, 'junction');
    writeFileSync(join(mine, 'tokens.txt'), 'another list');
    expect([await s.own.suspect(), s.own.state, readdirSync(mine).length]).toEqual([false, { is: 'ready' }, 5]);
    expect([await s.own.remove(), s.own.state]).toEqual([false, { is: 'ready', stays: true }]);
  });

  it('it’s being removed: it isn’t looked at; removed while it’s looked at: gone, and not damaged', async () => {
    let look = () => undefined as void;
    let go = () => undefined as void;
    const s = store();
    s.own.start();
    await s.until('ready');
    const jobs: string[] = [];
    const other = store({ work: (_job, signal) => new Promise((done) => (jobs.push('looked'), (look = () => done({ wrong: ['x'] })), signal.addEventListener('abort', () => done({ wrong: ['x'] })))), endEngine: () => new Promise((done) => (go = () => done(true))) });
    const looked = other.own.suspect();
    const removed = other.own.remove();
    look();
    await new Promise((done) => setTimeout(done, 20));
    expect(await other.own.suspect()).toBe(false);
    go();
    expect([await looked, await removed, other.own.state, jobs.length]).toEqual([false, true, { is: 'none' }, 1]);
  });

  it('one of its files is gone by now: that’s damage too', async () => {
    const s = store();
    s.own.start();
    await s.until('ready');
    rmSync(join(s.own.folder, 'joiner.int8.onnx'));
    expect([await s.own.suspect(), s.own.state]).toEqual([true, { is: 'damaged' }]);
  });

  it('there’s none', async () => {
    const s = store();
    expect([await s.own.suspect(), s.own.state]).toEqual([false, { is: 'none' }]);
  });
});
