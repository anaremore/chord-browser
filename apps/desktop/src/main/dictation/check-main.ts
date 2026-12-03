/**
 * `Chord --check-dictation-engine` (S21; plan.md: *Packaging*): whether this build can start the speech engine. It opens the
 * engine's page with all its walls, starts ONNX Runtime with two threads, has it compute something with a model of a few hundred
 * bytes, says so, and quits: 0 when it can. Nothing is downloaded, no window opens, no profile is touched, and it works with
 * dictation off. The packaged tests run it on every build, so one with a file left out, or an Electron that stops threads,
 * is found before it ships.
 */
import { join } from 'node:path';
import { app } from 'electron';
import { relayUserData, userCache } from '../agents/relay-folder';
import { Proxies } from '../proxy';
import { registerSchemes } from '../schemes';
import { startEnginePage } from './page';

const CHECK_MS = 60_000;

// A private folder of its own, as the relay's (agents/relay-folder.ts): never a profile, not even one it's given.
const scratch = relayUserData(join(userCache(process.platform, process.env, app.getPath('home')), app.isPackaged ? 'Chord Dictation Check' : 'Chord Dev Dictation Check'));
app.setPath('userData', scratch.path);
app.enableSandbox();
registerSchemes();

const finish = (problem: string | null) =>
  void process.stdout.write(`Dictation engine: ${problem ?? 'ok'}\n`, () => {
    scratch.dispose();
    app.exit(problem === null ? 0 : 1);
  });

void app.whenReady().then(() => {
  let answer = 'it ended before it was ready';
  const late = setTimeout(() => finish('it never answered'), CHECK_MS);
  const engine = startEnginePage(
    { app: join(app.getAppPath(), 'out/main/dictation-engine'), model: null, threads: 2, check: true, proxies: new Proxies() },
    (message) => {
      answer = JSON.stringify(message);
      engine.end();
    },
    () => {
      clearTimeout(late);
      finish(answer === '{"says":"ready"}' ? null : answer);
    },
  );
});
