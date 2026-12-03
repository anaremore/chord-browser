// Throwaway (#724): the model that writes as you talk, in Chord's real engine page, with the sound arriving as it does from a microphone: how long
// each step's words take, what it costs, its memory, and typing in a window beside it.
import { readFile } from 'node:fs/promises';
import { cpus, totalmem } from 'node:os';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { NEMOTRON } from '@chord/core/speech-models';
import { app, BrowserWindow, ipcMain, webContents } from 'electron';
import { DictationEngine } from '../apps/desktop/src/main/dictation/engine';
import { startEnginePage } from '../apps/desktop/src/main/dictation/page';
import { stepCame, stepEnd, stepSound } from '../apps/desktop/src/main/dictation/steps';
import { readTokens, toWords } from '../apps/desktop/src/main/dictation/words';
import { registerSchemes } from '../apps/desktop/src/main/schemes';
import { Proxies } from '../apps/desktop/src/main/proxy';

const here = process.env['MEASURE']!;
app.enableSandbox();
registerSchemes();
app.setPath('userData', join(here, 'profile'));
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const now = () => performance.timeOrigin + performance.now();
const at = (list: number[], q: number) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))] ?? NaN;
const f = (n: number) => n.toFixed(0);
const spread = (list: number[]) => `${f(at(list, 0.5))} / ${f(at(list, 0.95))} / ${f(Math.max(...list))}`;

void app.whenReady().then(async () => {
  const model = join(here, 'model');
  const tokens = readTokens(await readFile(join(model, 'tokens.txt'), 'utf8'));
  const window = new BrowserWindow({ width: 900, height: 600, webPreferences: { preload: join(here, 'typing-preload.cjs'), backgroundThrottling: false } });
  await window.loadFile(join(here, 'typing.html'));
  window.focus();
  const painted: number[] = [];
  let sent = 0;
  let waiting = false;
  ipcMain.on('painted', (_event, time: number) => void (painted.push(time - sent), (waiting = false)));
  const typing = async (work: Promise<unknown>) => {
    painted.length = 0;
    let busy = true;
    void work.finally(() => (busy = false));
    const loop = monitorEventLoopDelay({ resolution: 5 });
    loop.enable();
    while (busy) {
      if (!waiting) {
        waiting = true;
        sent = now();
        window.webContents.sendInputEvent({ type: 'char', keyCode: 'a' });
      }
      await wait(50);
    }
    loop.disable();
    return `a key painted after ${spread(painted)} ms; main late by ${f(loop.percentile(99) / 1e6 - 5)} (99%) / ${f(loop.max / 1e6 - 5)} ms`;
  };
  const page = () => webContents.getAllWebContents().find((c) => c.getURL().startsWith('chord://dictation-engine'));
  const memory = () => {
    const pid = page()?.getOSProcessId();
    const m = app.getAppMetrics().find((p) => p.pid === pid);
    return m ? { mb: Math.round((m.memory.privateBytes ?? m.memory.workingSetSize) / 1024), peak: Math.round(m.memory.peakWorkingSetSize / 1024), cpu: m.cpu.cumulativeCPUUsage ?? 0 } : null;
  };
  console.log(`RESULT ${process.platform} ${process.arch}: ${cpus()[0]!.model.trim()}, ${cpus().length} logical processors, ${(totalmem() / 2 ** 30).toFixed(1)} GB, held to ${process.env['HELD'] ?? 'none'}; each as middle / 95% / most`);
  const wav = await readFile(join(here, 'speech.wav'));
  const sound = wav.subarray(wav.indexOf('data') + 8);
  const rate = wav.readUInt32LE(24);
  const source = new Int16Array(sound.buffer.slice(sound.byteOffset, sound.byteOffset + (sound.length & ~1)));
  const once = Int16Array.from({ length: Math.floor((source.length * 16_000) / rate) }, (_, i) => source[Math.floor((i * rate) / 16_000)]!);
  // Half a minute of it, over and over with half a second between.
  const samples = new Int16Array(30 * 16_000);
  for (let i = 0; i < samples.length; i += once.length + 8000) samples.set(once.subarray(0, samples.length - i), i);
  const copy = (from: number, to: number) => samples.slice(from, to);
  await typing(wait(3000));
  console.log(`RESULT nothing else: ${await typing(wait(8000))}`);
  for (const threads of (process.env['THREADS'] ?? '2,3').split(',').map(Number)) {
    const engine = new DictationEngine(
      {
        start: (said, ended) => startEnginePage({ app: join(here, 'out/main/dictation-engine'), model: { pinned: NEMOTRON, folder: model }, threads, proxies: new Proxies() }, said, ended),
        lowMemory: () => false,
        words: (said) => toWords(said, tokens),
      },
      'steps',
    );
    let most = 0;
    const watch = setInterval(() => (most = Math.max(most, memory()?.mb ?? 0)), 100);
    const steps: { late: number; took: number; text: string }[] = [];
    let first = 0;
    let after = 0;
    let usual: ReturnType<typeof memory> = null;
    let cpu = 0;
    /** One dictation as it happens: the engine loads as you start to talk, and each step comes when it has been said. `talk` s of it. */
    const dictate = async (session: number, talk: number) => {
      const length = talk * 16_000;
      const began = now();
      const mark = memory();
      engine.warm(session);
      const answers: Promise<unknown>[] = [];
      let last = 0;
      for (let n = 0; stepCame(n, length, true); n++) {
        const due = began + Math.min(stepEnd(n), length) / 16;
        await wait(Math.max(0, due - now()));
        const given = now();
        answers.push(
          engine.write({ session, piece: n, ...stepSound(n, length, copy) }).then(({ text }) => {
            last = now();
            steps.push({ late: last - given, took: 0, text });
            if (n === 0) first = last - began;
          }),
        );
      }
      engine.finish(session);
      await Promise.all(answers);
      after = last - (began + length / 16);
      usual = memory();
      cpu = ((usual?.cpu ?? 0) - (mark?.cpu ?? 0)) / ((last - began) / 1000);
    };
    const cold = await typing(dictate(1, 10));
    console.log(`RESULT ${threads} threads, the first time: first words ${f(first)} ms after you start, the last ${f(after)} ms after you let go; steps ${spread(steps.map((s) => s.late))} ms; ${cold}`);
    console.log(`RESULT   ${steps.map((s) => s.text).join('')}`);
    const ends: number[] = [];
    for (const [i, talk] of [30, 1, 2, 3.3, 5, 7.7].entries()) {
      steps.length = 0;
      const felt = await typing(dictate(2 + i, talk));
      ends.push(after);
      if (i > 0) continue;
      console.log(`RESULT ${threads} threads, 30 s, loaded: first words ${f(first)} ms after you start, the last ${f(after)} ms after you let go; each step ${spread(steps.map((s) => s.late))} ms; ${cpu.toFixed(2)} processors busy; ${felt}`);
    }
    console.log(`RESULT ${threads} threads: the last words after you let go, 30 / 1 / 2 / 3.3 / 5 / 7.7 s of talk: ${ends.map(f).join(' / ')} ms`);
    console.log(`RESULT ${threads} threads: the page's process ${usual ? (usual as { mb: number }).mb : '?'} MB settled, ${most} MB the most`);
    clearInterval(watch);
    await engine.stop();
    await wait(500);
  }
  app.exit(0);
}).catch((error) => (console.log('RESULT threw', error), app.exit(1)));
