// Throwaway (#724): what Chord's real engine page writes for every clip, with the model that writes as you talk: each step's words, and whether the detector heard speech in it.
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { NEMOTRON } from '@chord/core/speech-models';
import { app } from 'electron';
import { DictationEngine } from '../apps/desktop/src/main/dictation/engine';
import { startEnginePage } from '../apps/desktop/src/main/dictation/page';
import { stepCame, stepSound } from '../apps/desktop/src/main/dictation/steps';
import { readTokens, toWords } from '../apps/desktop/src/main/dictation/words';
import { registerSchemes } from '../apps/desktop/src/main/schemes';
import { Proxies } from '../apps/desktop/src/main/proxy';

const here = process.env['MEASURE']!;
const clips = process.env['CLIPS']!;
app.enableSandbox();
registerSchemes();
app.setPath('userData', join(here, 'profile'));
void app.whenReady().then(async () => {
  const model = join(here, 'model');
  const tokens = readTokens(readFileSync(join(model, 'tokens.txt'), 'utf8'));
  const engine = new DictationEngine(
    { start: (said, ended) => startEnginePage({ app: join(here, 'out/main/dictation-engine'), model: { pinned: NEMOTRON, folder: model }, threads: 3, proxies: new Proxies() }, said, ended), lowMemory: () => false, words: (said) => toWords(said, tokens) },
    'steps',
  );
  const list = JSON.parse(readFileSync(join(clips, 'noise/list.json'), 'utf8')) as { file: string; set: string; ref: string }[];
  const [part, parts] = process.env['PART']!.split('/').map(Number) as [number, number];
  const out: object[] = [];
  for (const [i, m] of list.entries()) {
    if (i % parts !== part) continue;
    const wav = readFileSync(join(clips, m.file));
    const sound = wav.subarray(wav.indexOf('data') + 8);
    const samples = new Int16Array(sound.buffer.slice(sound.byteOffset, sound.byteOffset + (sound.length & ~1)));
    const steps: { text: string; speech: boolean }[] = [];
    for (let n = 0; stepCame(n, samples.length, true); n++) steps.push(await engine.write({ session: i, piece: n, ...stepSound(n, samples.length, (from, to) => samples.slice(from, to)) }));
    out.push({ ...m, steps });
    if (out.length % 50 === 0) {
      console.log(`RESULT ${out.length}`);
      writeFileSync(join(here, 'clips.json'), JSON.stringify(out));
    }
  }
  writeFileSync(join(here, 'clips.json'), JSON.stringify(out));
  console.log(`RESULT done ${out.length}`);
  app.exit(0);
}).catch((error) => (console.log('RESULT threw', error), app.exit(1)));
