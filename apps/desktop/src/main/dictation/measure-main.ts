/**
 * `--measure-dictation --speech-model=<folder> --sound=<wav> --out=<file>`: how long the speech engine takes for pieces of 1 to 10 s,
 * with 1 to 4 threads, and the processor it uses (#724). The real page, with no window, no microphone and no network. For a test build
 * and a throwaway branch only, never merged.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { cpus } from 'node:os';
import { dirname, join } from 'node:path';
import { app } from 'electron';
import { relayUserData, userCache } from '../agents/relay-folder';
import { Proxies } from '../proxy';
import { registerSchemes } from '../schemes';
import { startEnginePage } from './page';

const scratch = relayUserData(join(userCache(process.platform, process.env, app.getPath('home')), 'Chord Dictation Measure'));
app.setPath('userData', scratch.path);
app.enableSandbox();
registerSchemes();
const beside = dirname(app.getPath('exe'));
const model = app.commandLine.getSwitchValue('speech-model') || join(beside, 'speech-model');
const out = app.commandLine.getSwitchValue('out') || join(beside, 'measured.json');
const RATE = 16_000;
const middle = (v: number[]) => v.sort((a, b) => a - b)[Math.floor(v.length / 2)]!;

/** One engine, with so many threads: how long it takes to load, then each length, a few times over. */
function run(threads: number, sound: Int16Array): Promise<object> {
  return new Promise((done) => {
    const started = performance.now();
    const result: Record<string, unknown> = { threads };
    const times: Record<string, { ms: number; worst: number; cpuMs: number }> = {};
    const jobs = [10, 8, 6, 5, 4, 3, 2, 1, 0.5].flatMap((seconds) => Array.from({ length: 5 }, (_, i) => ({ seconds, i })));
    const got = new Map<number, { ms: number[]; cpu: number[] }>();
    let at = -1;
    let from = 0;
    let cpuFrom = 0;
    // Everything but main: the engine's process is the only one that works.
    const cpu = () => app.getAppMetrics().filter(({ type }) => type === 'Tab').reduce((sum, { cpu: c }) => sum + (c.cumulativeCPUUsage ?? 0) * 1000, 0);
    const next = () => {
      at++;
      const job = jobs[at];
      if (!job) {
        for (const [seconds, { ms, cpu: c }] of got) times[seconds] = { ms: Math.round(middle(ms)), worst: Math.round(Math.max(...ms)), cpuMs: Math.round(middle(c)) };
        result['pieces'] = times;
        return engine.end();
      }
      const begin = Math.min(Math.floor(job.i * RATE * 0.7), sound.length - job.seconds * RATE);
      from = performance.now();
      cpuFrom = cpu();
      engine.send({ session: 1, piece: at, samples: sound.slice(begin, begin + job.seconds * RATE), anyway: false });
    };
    const engine = startEnginePage(
      { app: join(app.getAppPath(), 'out/main/dictation-engine'), model, threads, proxies: new Proxies() },
      (message) => {
        const { says } = message as { says: string };
        if (says === 'ready') result['loadMs'] = Math.round(performance.now() - started);
        else if (says === 'tokens') {
          const { seconds } = jobs[at]!;
          const held = got.get(seconds) ?? { ms: [], cpu: [] };
          held.ms.push(performance.now() - from);
          held.cpu.push(cpu() - cpuFrom);
          got.set(seconds, held);
        } else {
          result['problem'] = says;
          return engine.end();
        }
        next();
      },
      () => done(result),
    );
  });
}

void app.whenReady().then(async () => {
  const file = readFileSync(app.commandLine.getSwitchValue('sound') || join(beside, 'speech.wav'));
  const data = file.subarray(file.indexOf('data') + 8);
  const sound = new Int16Array(data.buffer.slice(data.byteOffset, data.byteOffset + (data.length & ~1)));
  const cores = cpus();
  const all: object[] = [];
  for (const threads of [3, 4, 2, 1]) if (threads <= cores.length) all.push(await run(threads, sound));
  const said = JSON.stringify({ cpu: cores[0]?.model, cores: cores.length, platform: process.platform, arch: process.arch, measured: all }, null, 1);
  writeFileSync(out, said);
  process.stdout.write(`${said}\n`, () => {
    scratch.dispose();
    app.exit(0);
  });
});
