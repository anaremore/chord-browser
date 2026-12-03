// Throwaway (#803): main's event loop and typing while a made-up model as big as the real one is fetched from this computer, checked and split.
import { spawn } from 'node:child_process';
import { availableParallelism, cpus } from 'node:os';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { monitorEventLoopDelay } from 'node:perf_hooks';
import { app, BrowserWindow, ipcMain } from 'electron';
import type { SpeechModel } from '@chord/core/speech-models';
import { SpeechModels, speechSource } from '../apps/desktop/src/main/dictation/models';
import { Proxies } from '../apps/desktop/src/main/proxy';

const here = process.env['MEASURE']!;
app.enableSandbox();
app.setPath('userData', join(here, 'profile'));
const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const now = () => performance.timeOrigin + performance.now();
const at = (list: number[], q: number) => [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * q))] ?? NaN;
const f = (n: number) => n.toFixed(0);
void app.whenReady().then(async () => {
  const window = new BrowserWindow({ width: 900, height: 600, webPreferences: { preload: join(here, 'typing-preload.cjs'), backgroundThrottling: false } });
  await window.loadFile(join(here, 'typing.html'));
  window.focus();
  let sent = 0;
  let waiting = false;
  const painted: number[] = [];
  ipcMain.on('painted', (_event, time: number) => void (painted.push(time - sent), (waiting = false)));
  const typing = async (while_: () => boolean) => {
    painted.length = 0;
    const loop = monitorEventLoopDelay({ resolution: 5 });
    loop.enable();
    const began = now();
    while (while_()) {
      if (!waiting) {
        waiting = true;
        sent = now();
        window.webContents.sendInputEvent({ type: 'char', keyCode: 'a' });
      }
      await wait(50);
    }
    loop.disable();
    return `${((now() - began) / 1000).toFixed(1)} s; a key painted after ${f(at(painted, 0.5))} / ${f(at(painted, 0.95))} / ${f(Math.max(...painted))} ms; main late by ${f(loop.percentile(50) / 1e6 - 5)} / ${f(loop.percentile(99) / 1e6 - 5)} / ${f(loop.max / 1e6 - 5)} ms (50, 99%, most)`;
  };
  console.log(`RESULT ${process.platform} ${process.arch}: ${cpus()[0]!.model.trim()}, ${availableParallelism()} processors`);
  const until = now() + 8000;
  await typing(() => now() < until - 5000);
  console.log(`RESULT nothing else: ${await typing(() => now() < until)}`);
  const model = JSON.parse(readFileSync(join(here, 'big/model.json'), 'utf8')) as SpeechModel;
  for (const rate of [0, 20]) {
    const server = spawn(process.env['NODE']!, [join(here, 'serve.mjs'), join(here, 'big'), String(rate)], { stdio: ['ignore', 'pipe', 'inherit'] });
    const port = await new Promise<string>((done) => server.stdout.once('data', (d: Buffer) => done(d.toString().trim())));
    const root = join(here, `models-${rate}`);
    const models: SpeechModels = new SpeechModels({ root, worker: join(here, 'worker.mjs'), writes: () => false, endEngine: async () => true, here: () => undefined, changed: () => void changes++, model: () => model, source: speechSource(new Proxies(), `http://127.0.0.1:${port}`) });
    let changes = 0;
    let peak = 0;
    const watch = setInterval(() => (peak = Math.max(peak, process.memoryUsage().rss)), 100);
    const before = process.memoryUsage().rss;
    await models.act('live', 'download');
    console.log(`RESULT fetching 660 MB ${rate ? `at ${rate} MB/s` : 'as fast as it goes'}: ${await typing(() => models.states.live.is === 'fetching')}; told ${changes} times`);
    console.log(`RESULT making it ready: ${await typing(() => models.states.live.is === 'making')}; now ${JSON.stringify(models.states.live)}; main's memory ${f(before / 1e6)}, at most ${f(peak / 1e6)} MB`);
    clearInterval(watch);
    server.kill();
    rmSync(root, { recursive: true, force: true });
  }
  app.exit(0);
}).catch((error) => (console.log('RESULT threw', error), app.exit(1)));
