/**
 * Dictation in the message box (S21 slice 3), in the whole of Chord: the button and the held shortcut, real presses main hears, Chromium's
 * own fake microphone, the real pages and walls. The engine's worker is a script of ours that says which words it "heard": CI has no
 * model (dictation-engine.spec.ts has the real one).
 */
import { createHash } from 'node:crypto';
import { cpSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DICTATION_MODEL_IDS } from '@chord/core';
import { speechModelFor } from '@chord/core/speech-models';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { appDir, capturesDir, closeSettings, fakeClaude, isSettings, isShell, launch, listenedFor, pageWhere, runAction, windowsHaveKeys } from './a11y-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

/** The model's list of words, and a worker that writes them down for any sound. */
const TOKENS = ['▁with', '▁the', '▁other', '▁one', '.', '▁I', '▁think', '▁um', '▁it', '▁costs', '▁five', '▁dollars', '<blk>'].map((token, i) => `${token} ${i}`).join('\n');
const WORKER = `postMessage('up'); addEventListener('message', (e) => { const port = e.ports[0]; port.onmessage = ({ data }) => {
  if (data.forget) return;
  if (!data.samples) return port.postMessage({ says: 'ready' });
  port.postMessage({ says: 'tokens', session: data.session, piece: data.piece, tokens: Uint16Array.from(data.piece === 0 ? [0, 1, 2, 3, 4] : []), speech: true });
}; }, { once: true });`;

/** Its entry in Chord's list: only its words are looked at here. */
const PINNED = (kind: 'live' | 'after') => ({ ...speechModelFor(kind), files: [{ name: 'tokens.txt', size: Buffer.byteLength(TOKENS), sha256: createHash('sha256').update(TOKENS).digest('hex'), parts: [] }] });

let root: string;
let app: ElectronApplication;
let shell: Page;
let panel: Locator;
let box: Locator;

/** A worker that finds no speech in any sound, and writes words for it all the same. */
const HEARS_NONE = WORKER.replace('speech: true', 'speech: false');

/** One that takes its time. */
const SLOW_WORKER = WORKER.replace(/port\.postMessage\((\{ says: 'tokens'.*?\})\);/, 'setTimeout(() => port.postMessage($1), 4000);');

/** One that writes as you talk: a word for each step of the sound, as that model does (the last is the rest of the word before it). */
const LIVE_WORKER = WORKER.replace('data.piece === 0 ? [0, 1, 2, 3, 4] : []', '[[0], [1], [2], [3], [4]][data.piece] ?? []');

/**
 * `live`: the model that writes as you talk is the one that's here. `real`: the real engine and model, and this recording as the microphone. `system`: what Windows or macOS says of Chord's using the
 * microphone. It's the test's, as the microphone is: GitHub's Windows runners are set to let no program use one (`denied`, read there).
 */
async function open(microphone: boolean, { real, live = false, worker = live ? LIVE_WORKER : WORKER, system = 'granted' }: { real?: { model: string; sound: string }; live?: boolean; worker?: string; system?: 'granted' | 'denied' } = {}): Promise<void> {
  root = mkdtempSync(join(tmpdir(), 'chord-dictation-'));
  const engine = join(root, 'main/dictation-engine');
  cpSync(join(appDir, 'out/main/dictation-engine'), engine, { recursive: true });
  mkdirSync(join(root, 'preload'));
  cpSync(join(appDir, 'out/preload/dictation-port.cjs'), join(root, 'preload/dictation-port.cjs'));
  if (!real) writeFileSync(join(engine, 'engine.js'), worker);
  const model = join(root, 'models', DICTATION_MODEL_IDS[live ? 'live' : 'after']);
  mkdirSync(join(root, 'models'));
  if (real) symlinkSync(real.model, model, 'junction');
  else {
    mkdirSync(model);
    for (const { name } of speechModelFor('live').files) writeFileSync(join(model, name), name === 'tokens.txt' ? TOKENS : '');
  }
  mkdirSync(join(root, 'config'));
  app = await launch(
    {
      CHORD_HOME_URL: 'data:text/html,<title>Home</title>',
      CHORD_ASSISTANT_CLAUDE: fakeClaude,
      CHORD_ASSISTANT_CODEX: join(root, 'no-codex'),
      CLAUDE_CONFIG_DIR: join(root, 'config'),
      CHORD_SPEECH_MODELS: join(root, 'models'),
      ...(!real && { CHORD_SPEECH_TEST: JSON.stringify({ origin: 'http://127.0.0.1:9', models: { live: PINNED('live'), after: PINNED('after') } }) }),
      CHORD_DICTATION_ENGINE: engine,
    },
    { profile: join(root, 'profile'), args: [...(microphone ? ['--use-fake-device-for-media-stream'] : []), ...(real ? [`--use-file-for-fake-audio-capture=${real.sound}%noloop`] : [])] },
  );
  if (process.platform !== 'linux') await app.evaluate(({ systemPreferences }, says) => void (systemPreferences.getMediaAccessStatus = () => says), system);
  shell = await pageWhere(app, isShell);
  await windowsHaveKeys(app);
  await runAction(shell, 'assistant.toggle');
  panel = shell.getByRole('complementary', { name: 'Assistant' });
  await expect(panel).toBeVisible();
  await panel.getByRole('button', { name: 'Use this' }).first().click();
  await panel.getByRole('button', { name: 'Got it' }).click();
  box = panel.getByRole('textbox', { name: 'Message' });
}
test.afterEach(async () => {
  // (A worker whose first test is skipped has none.)
  await app?.close();
  if (root) rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

/** A real key or click in the shell, the way main hears yours: Playwright's own never reach main. */
const key = (type: 'keyDown' | 'keyUp', keyCode: string, modifiers: string[] = []) =>
  app.evaluate(({ webContents }, [t, k, m]) => webContents.getAllWebContents().find((c) => c.getURL().includes('shell'))!.sendInputEvent({ type: t, keyCode: k, modifiers: m as never }), [type, keyCode, modifiers] as const);
const press = async (keyCode: string, modifiers: string[] = []) => {
  await key('keyDown', keyCode, modifiers);
  await key('keyUp', keyCode, modifiers);
};
const click = async (button: Locator) => {
  const at = (await button.boundingBox())!;
  await app.evaluate(
    ({ webContents }, p) => {
      const shell = webContents.getAllWebContents().find((c) => c.getURL().includes('shell'))!;
      shell.focus();
      for (const type of ['mouseDown', 'mouseUp'] as const) shell.sendInputEvent({ type, ...p, button: 'left', clickCount: 1 });
    },
    { x: Math.round(at.x + at.width / 2), y: Math.round(at.y + at.height / 2) },
  );
};
/** Views that have the microphone: there's one for each dictation, closed at its end. */
const microphones = () => app.evaluate(({ webContents }) => webContents.getAllWebContents().filter((c) => c.getURL() === 'chord://dictation/').length);
const HOLD = ['control', 'shift'];
const act = (action: string) => shell.evaluate((a) => (window as unknown as { chord: { dictation: { act(a: string): Promise<string | null> } } }).chord.dictation.act(a), action);

test('the button, Enter, and the words in the box: yours to check, and to undo', async () => {
  await open(true);
  // A script in the shell, with no press of yours in the last second: nothing.
  await shell.waitForTimeout(1100);
  expect(await act('start')).toBe('no');
  await box.fill('Compare this');
  await click(panel.getByRole('button', { name: 'Dictate' }));
  await expect(panel.getByText('Listening')).toBeVisible();
  expect(await microphones()).toBe(1);
  await expect(box).not.toBeEditable();
  await expect(panel.getByRole('button', { name: 'Send' })).toHaveCount(0);
  // Some of it heard.
  await listenedFor(app, panel, 1);
  await panel.screenshot({ path: join(capturesDir, 'dictation-listening.png') });
  // Kept in the moment they're put, not a while after: the panel may close right then.
  await shell.evaluate(() => {
    const { chord } = window as unknown as { chord: { dictation: { onWords(f: () => void): void }; assistant: { view(): Promise<{ draft: string }> } } };
    chord.dictation.onWords(() => setTimeout(() => void chord.assistant.view().then(({ draft }) => Object.assign(window, { kept: draft })), 50));
  });
  await press('Enter');
  await expect(box).toHaveValue('Compare this with the other one.');
  await expect.poll(() => shell.evaluate(() => (window as unknown as { kept: unknown }).kept)).toBe('Compare this with the other one.');
  await expect(box).toBeEditable();
  await expect(box).toBeFocused();
  expect(await microphones()).toBe(0);
  // Never sent by itself.
  await expect(panel.getByText('Ask about this page, your tabs')).toBeVisible();
  await shell.evaluate(() => document.execCommand('undo'));
  await expect(box).toHaveValue('Compare this');
});

test('the shortcut: held it ends as you let go, tapped it stays; Esc keeps nothing, and closing the panel keeps all of it', async () => {
  await open(true);
  await box.focus();
  await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().includes('shell'))!.focus());
  await key('keyDown', 'D', HOLD);
  await expect(panel.getByText('Listening')).toBeVisible();
  await shell.waitForTimeout(600);
  await key('keyUp', 'D', HOLD);
  await expect(box).toHaveValue('with the other one.');

  await press('D', HOLD);
  await listenedFor(app, panel, 1);
  await press('Escape');
  await expect(box).toBeEditable();
  expect(await microphones()).toBe(0);
  // Tapped, and tapped again.
  await press('D', HOLD);
  await listenedFor(app, panel, 1);
  await press('D', HOLD);
  await expect(box).toHaveValue('with the other one. with the other one.');

  // The panel closes while it listens.
  await press('D', HOLD);
  await listenedFor(app, panel, 1);
  await runAction(shell, 'assistant.toggle');
  await expect.poll(microphones).toBe(0);
  await runAction(shell, 'assistant.toggle');
  await expect(box).toHaveValue('with the other one. with the other one. with the other one.');
  await expect(panel.getByRole('button', { name: 'Dictate' })).toBeVisible();
});

test('you’re back before it’s written down: the words come in the box, after what you’ve typed since', async () => {
  await open(true, { worker: SLOW_WORKER });
  const draft = () => shell.evaluate(() => (window as unknown as { chord: { assistant: { view(): Promise<{ draft: string }> } } }).chord.assistant.view().then((view) => view.draft));
  await box.fill('First,');
  await click(panel.getByRole('button', { name: 'Dictate' }));
  await listenedFor(app, panel, 1);
  await runAction(shell, 'assistant.toggle');
  await expect.poll(microphones).toBe(0);
  await expect(panel).toBeHidden();
  await runAction(shell, 'assistant.toggle');
  await expect(box).toHaveValue('First,');
  await expect(box).toBeFocused();
  await box.pressSequentially(' and more');
  await expect(box).toHaveValue('First, and more with the other one.', { timeout: 15_000 });
  await expect.poll(draft).toBe('First, and more with the other one.');
  // At its end, whatever it was by then, and the cursor is where you left it.
  await box.pressSequentially(' then');
  await expect(box).toHaveValue('First, and more then with the other one.');
  await expect.poll(draft).toBe('First, and more then with the other one.');
  // What you typed after they came can be undone, then they can, at once, and then what you'd typed before. (Typing is undone in a few steps, and where the first one is differs.)
  const undo = async () => {
    await shell.evaluate(() => void document.execCommand('undo'));
    return box.inputValue();
  };
  await expect.poll(undo).toBe('First, and more with the other one.');
  expect(await undo()).toBe('First, and more');
  await expect.poll(undo).toMatch(/^First, ?a?$/);
  await expect.poll(draft).toBe(await box.inputValue());
  // Into an empty box, and deleted there at once: they're gone, and Enter sends nothing.
  await box.fill('');
  await click(panel.getByRole('button', { name: 'Dictate' }));
  await listenedFor(app, panel, 1);
  await runAction(shell, 'assistant.toggle');
  await expect(panel).toBeHidden();
  await runAction(shell, 'assistant.toggle');
  await expect(box).toBeFocused();
  await expect(box).toHaveValue('with the other one.', { timeout: 15_000 });
  await box.press('ControlOrMeta+a');
  await box.press('Delete');
  await expect(box).toHaveValue('');
  await expect(panel.getByRole('button', { name: 'Send' })).toBeDisabled();
  await box.press('Enter');
  await expect.poll(draft).toBe('');
  await expect(box).toHaveValue('');
  await expect(panel.getByRole('log')).toHaveCount(0);
});

test('held down, Enter is Done and Esc is Cancel, and no more than that; so with a card waiting', async () => {
  await open(true);
  // Held: the first press, then the system's repeats of it.
  const hold = async (keyCode: string, then: () => Promise<void>, modifiers: string[] = []) => {
    await key('keyDown', keyCode, modifiers);
    for (let i = 0; i < 5; i++) await key('keyDown', keyCode, [...modifiers, 'isautorepeat']);
    await then();
    for (let i = 0; i < 5; i++) await key('keyDown', keyCode, [...modifiers, 'isautorepeat']);
    await key('keyUp', keyCode, modifiers);
  };
  const empty = panel.getByText('Ask about this page, your tabs');
  await click(panel.getByRole('button', { name: 'Dictate' }));
  await listenedFor(app, panel, 1);
  await hold('Enter', () => expect(box).toHaveValue('with the other one.'));
  await expect(empty).toBeVisible();
  await expect(box).toHaveValue('with the other one.');
  await box.fill('');

  await box.fill('list my tabs');
  await press('Enter');
  const card = panel.getByRole('group', { name: 'Asking permission' });
  await expect(card).toBeVisible();
  const dictate = async () => {
    await click(panel.getByRole('button', { name: 'Dictate' }));
    await expect(panel.getByText('Listening')).toBeVisible();
  };
  await dictate();
  await hold('Escape', () => expect(box).toBeEditable());
  await expect(card).toBeVisible();
  // The card's own answer, Ctrl+Enter or ⌘↵, is Done now.
  await dictate();
  await listenedFor(app, panel, 1);
  await hold('Enter', () => expect(box).toHaveValue('with the other one.'), [process.platform === 'darwin' ? 'meta' : 'control']);
  await expect(card).toBeVisible();
  // Nothing of it goes on: the card's keys work from the box again.
  await press('Escape');
  await expect(card).toHaveCount(0);
});

test('another chat and Ctrl+. are Done: what you said is in the box you said it in; ✕ and ✓ leave the keyboard there', async () => {
  await open(true);
  const listen = async () => {
    await click(panel.getByRole('button', { name: 'Dictate' }));
    await listenedFor(app, panel, 1);
  };
  const over = async () => {
    await expect.poll(microphones).toBe(0);
    await expect(panel.getByRole('button', { name: 'Dictate' })).toBeVisible();
    await expect(box).toHaveValue('');
  };
  await listen();
  await runAction(shell, 'agents.stopAll');
  await expect(box).toHaveValue('with the other one.');
  await expect.poll(microphones).toBe(0);
  // A chat with a message in it, and then a new one from its menu.
  await box.fill('hello');
  await press('Enter');
  await expect(panel.getByRole('button', { name: 'Send' })).toBeVisible();
  await expect(panel.getByText('Hello from the fake.')).toBeVisible();
  await listen();
  await panel.getByRole('button', { name: 'Chats' }).click();
  await panel.getByRole('menuitem', { name: 'New chat' }).click();
  await over();
  // The other chat's, and you can talk in this one at once.
  await listen();
  await click(panel.getByRole('button', { name: 'Done dictating' }));
  await expect(box).toHaveValue('with the other one.');
  await panel.getByRole('button', { name: 'Chats' }).click();
  await panel.getByRole('menuitem', { name: /hello/ }).click();
  await expect(panel.getByText('Hello from the fake.')).toBeVisible();
  await expect(box).toHaveValue('with the other one.');
  await box.fill('');

  await listen();
  await click(panel.getByRole('button', { name: 'Cancel dictation' }));
  await over();
  await expect(box).toBeFocused();
  await listen();
  await click(panel.getByRole('button', { name: 'Done dictating' }));
  await expect(box).toHaveValue('with the other one.');
  await expect(box).toBeFocused();
});

test('words with no speech behind them aren’t put in the box, and are if you say so', async () => {
  await open(true, { worker: HEARS_NONE });
  await box.fill('Compare this');
  await click(panel.getByRole('button', { name: 'Dictate' }));
  await listenedFor(app, panel, 1);
  await press('Enter');
  // Nothing went wrong: no alert, and said when it's quiet.
  const line = panel.getByRole('paragraph').filter({ hasText: 'Maybe heard' });
  await expect(shell.getByTestId('announcer')).toContainText('Maybe heard: “with the other one.” Put it in?');
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await expect(line).toContainText('Maybe heard: “with the other one.”');
  await panel.screenshot({ path: join(capturesDir, 'dictation-left-out.png') });
  await expect(box).toHaveValue('Compare this');
  await click(line.getByRole('button', { name: 'Put it in' }));
  await expect(box).toHaveValue('Compare this with the other one.');
  await expect(line).toHaveCount(0);
  await expect(box).toBeFocused();
});

test('words that are offered go with Esc, and a waiting card and the reply stay for the next one', async () => {
  await open(true, { worker: HEARS_NONE });
  await box.fill('list my tabs');
  await press('Enter');
  const card = panel.getByRole('group', { name: 'Asking permission' });
  await expect(card).toBeVisible();
  await click(panel.getByRole('button', { name: 'Dictate' }));
  await listenedFor(app, panel, 1);
  await press('Enter');
  const line = panel.getByRole('paragraph').filter({ hasText: 'Maybe heard' });
  await expect(line).toBeVisible();
  await press('Escape');
  await expect(line).toHaveCount(0);
  await expect(card).toBeVisible();
  await expect(box).toHaveValue('');
  await press('Escape');
  await expect(card).toHaveCount(0);
});

test('the system’s no: it says so, and where to change it', async () => {
  test.skip(process.platform === 'linux', 'Linux has no such setting.');
  await open(true, { system: 'denied' });
  await click(panel.getByRole('button', { name: 'Dictate' }));
  await expect(panel.getByRole('alert')).toContainText('Chord can’t use your microphone.');
  await expect(panel.getByRole('button', { name: 'Open Settings' })).toBeVisible();
  expect(await microphones()).toBe(0);
});

test('in a box you made taller: it stays as tall while it listens, its buttons are whole where there’s little room, and it’s yours again after', async () => {
  await open(true);
  const edge = panel.getByRole('separator', { name: 'Message box height' });
  const row = () => box.evaluate((el) => el.parentElement!.offsetHeight);
  const resize = (height: number) => app.evaluate(({ BaseWindow }, h) => { const [w] = BaseWindow.getAllWindows(); w!.setSize(w!.getSize()[0]!, h); }, height);
  /** Nothing of it is cut off by the panel, or by what's around it. */
  const whole = (name: string) =>
    expect.poll(() => panel.getByRole('button', { name, exact: true }).evaluate((el) => {
      const r = el.getBoundingClientRect();
      return [r.top + 2, r.bottom - 2].every((y) => el.contains(document.elementFromPoint(r.left + r.width / 2, y)));
    }), { message: name }).toBe(true);
  for (let i = 0; i < 3; i++) await edge.press('Shift+ArrowUp');
  const tall = await row();
  for (const [text, words] of [['', 'with the other one.'], ['Compare this', 'Compare this with the other one.']] as const) {
    await box.fill(text);
    await click(panel.getByRole('button', { name: 'Dictate' }));
    await listenedFor(app, panel, 1);
    expect(Math.abs((await row()) - tall)).toBeLessThanOrEqual(1);
    await expect(edge).toHaveCount(0);
    if (!text) await panel.screenshot({ path: join(capturesDir, 'dictation-tall.png') });
    await press('Enter');
    await expect(box).toHaveValue(words);
    await expect(edge).toBeVisible();
    expect(Math.abs((await row()) - tall)).toBeLessThanOrEqual(1);
  }
  // As tall as it goes, in the shortest window.
  for (let i = 0; i < 10; i++) await edge.press('Shift+ArrowUp');
  await resize(480);
  await click(panel.getByRole('button', { name: 'Dictate' }));
  await expect(panel.getByText('Listening')).toBeVisible();
  for (const name of ['Cancel dictation', 'Done dictating']) await whole(name);
  await panel.screenshot({ path: join(capturesDir, 'dictation-tall-short.png') });
  await press('Escape');
  await expect(box).toBeEditable();
});

test('Enter in a new chat, and you talk on at once: it’s the same chat as it gets its id, and the words are in its box', async () => {
  await open(true);
  await box.fill('hello');
  await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().includes('shell'))!.focus());
  await press('Enter');
  await press('D', HOLD);
  await expect(panel.getByText('Hello from the fake.')).toBeVisible();
  await listenedFor(app, panel, 1);
  await press('D', HOLD);
  await expect(box).toHaveValue('with the other one.');
});

test('quitting while it listens: Chord quits, and nothing holds it up', async () => {
  await open(true);
  await click(panel.getByRole('button', { name: 'Dictate' }));
  await listenedFor(app, panel, 1);
  const process = app.process();
  let said = '';
  process.stderr!.on('data', (chunk: Buffer) => (said += chunk.toString()));
  const exited = new Promise<number | null>((done) => process.once('exit', done));
  await app.evaluate(({ app: chord }) => void setImmediate(() => chord.quit()));
  expect(await exited).toBe(0);
  expect(said).not.toContain('quitting without waiting longer');
});

test('no microphone: it says so, and typing puts that away', async () => {
  test.skip(process.platform !== 'linux', 'The other runners may have a microphone.');
  await open(false);
  await click(panel.getByRole('button', { name: 'Dictate' }));
  await expect(panel.getByRole('alert')).toContainText('No microphone found.');
  expect(await microphones()).toBe(0);
  await panel.screenshot({ path: join(capturesDir, 'dictation-problem.png') });
  await box.pressSequentially('a');
  await expect(panel.getByRole('alert')).toHaveCount(0);
});

const share = process.env['CHORD_E2E_SHARE'] ?? '';
/** What came as you talk, over the box. */
const live = () => panel.locator('[data-live-words]');
/**
 * How long words as you talk may take to come: each step is 1.12 s of sound, and a word shows once its step's sound is all there (steps.ts). A
 * busy Mac's fake microphone gives less than a third of a second of sound in a second, so five steps' 5.2 s of it can take over 15 s.
 */
const WORDS_MS = 30_000;

test.describe('words as you talk', () => {
  const start = async () => {
    await click(panel.getByRole('button', { name: 'Dictate' }));
    await expect(panel.getByText('Listening')).toBeVisible();
  };

  test('they show while it listens, and go in the box as it ends: one Undo takes all of them out', async () => {
    await open(true, { live: true });
    await box.fill('Compare this one, please.');
    await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(8, 16));
    await start();
    // In place of what was selected, with what's after it left as it is.
    // (Each word comes on top of the last, and a busy computer may be some on before it's looked at.)
    await expect(live()).toHaveText(/^Compare with( the( other( one\.?)?)?)?, please\.$/, { timeout: WORDS_MS });
    await expect(panel.getByText('Listening')).toBeVisible();
    await expect(box).not.toBeEditable();
    await panel.screenshot({ path: join(capturesDir, 'dictation-live.png') });
    await expect(live()).toHaveText(/^Compare with the other( one\.?)?, please\.$/, { timeout: WORDS_MS });
    // Kept as they come: a panel that closes loses none.
    await expect.poll(() => shell.evaluate(() => (window as unknown as { chord: { assistant: { view(): Promise<{ draft: string }> } } }).chord.assistant.view().then(({ draft }) => draft))).toContain('with the other');
    await expect(live()).toHaveText('Compare with the other one., please.', { timeout: WORDS_MS });
    await press('Enter');
    await expect(box).toBeEditable();
    await expect(box).toBeFocused();
    await expect(box).toHaveValue('Compare with the other one., please.');
    expect(await microphones()).toBe(0);
    await shell.evaluate(() => document.execCommand('undo'));
    await expect(box).toHaveValue('Compare this one, please.');
  });

  test('✕ and Esc leave the box as it was; the key that stops everything, and a panel that closes, leave what you said', async () => {
    await open(true, { live: true });
    await box.fill('Keep this');
    for (const cancel of [() => click(panel.getByRole('button', { name: 'Cancel dictation' })), () => press('Escape')]) {
      await start();
      await expect(live()).toHaveText(/^Keep this with/, { timeout: WORDS_MS });
      await cancel();
      await expect(box).toBeEditable();
      await expect(box).toHaveValue('Keep this');
    }
    await start();
    await expect(live()).toHaveText(/^Keep this with the/, { timeout: WORDS_MS });
    await runAction(shell, 'agents.stopAll');
    await expect(box).toBeEditable();
    expect(await box.inputValue()).toMatch(/^Keep this with the/);
    await box.fill('Closed');
    await start();
    await expect(live()).toHaveText(/^Closed with the/, { timeout: WORDS_MS });
    await runAction(shell, 'assistant.toggle');
    await expect(panel).toBeHidden();
    await expect.poll(microphones).toBe(0);
    await runAction(shell, 'assistant.toggle');
    await expect(box).toHaveValue(/^Closed with the/);
  });

  test('its window’s shell loads again while you talk: what the box had saved and the rest are there, once', async () => {
    await open(true, { live: true });
    await box.fill('Before');
    await start();
    await expect(live()).toHaveText(/^Before with the other/, { timeout: WORDS_MS });
    await shell.reload();
    await expect.poll(microphones).toBe(0);
    await expect(box).toBeVisible();
    await expect(box).toHaveValue(/^Before with the other( one)?\.?$/);
    await expect.poll(() => shell.evaluate(() => (window as unknown as { chord: { assistant: { view(): Promise<{ draft: string }> } } }).chord.assistant.view().then((view) => view.draft))).toMatch(/^Before with the other( one)?\.?$/);
  });

  test('done at once, the last words come after it; then typing goes on after them', async () => {
    await open(true, { live: true });
    await box.focus();
    await app.evaluate(({ webContents }) => webContents.getAllWebContents().find((c) => c.getURL().includes('shell'))!.focus());
    await key('keyDown', 'D', HOLD);
    await expect(panel.getByText('Listening')).toBeVisible();
    await shell.waitForTimeout(600);
    await key('keyUp', 'D', HOLD);
    await expect(box).toBeEditable();
    const said = await box.inputValue();
    expect(said).toMatch(/^with the/);
    await shell.keyboard.type(' and this');
    await expect(box).toHaveValue(`${said} and this`);
  });

  test('a computer that’s too slow for it: it says so and goes on, and writes when you stop from then on, if you say so', async () => {
    // Each step takes a little longer than it lasts.
    await open(true, { live: true, worker: LIVE_WORKER.replace("return port.postMessage({ says: 'ready' });\n  port.postMessage(", "return port.postMessage({ says: 'ready' });\n  const answer = (said) => setTimeout(() => port.postMessage(said), 1300);\n  answer(") });
    await start();
    const line = panel.getByRole('alert');
    await expect(line).toContainText('This computer is too slow to show words as you talk.', { timeout: 15_000 });
    await expect(panel.getByText('Listening')).toBeVisible();
    await panel.screenshot({ path: join(capturesDir, 'dictation-slow.png') });
    // The other model comes now: on a small computer it would have been the one that’s used.
    cpSync(join(root, 'models', DICTATION_MODEL_IDS.live), join(root, 'models', DICTATION_MODEL_IDS.after), { recursive: true });
    await click(line.getByRole('button', { name: 'Write when I stop instead' }));
    await expect(box).toBeEditable({ timeout: 20_000 });
    await expect(box).toHaveValue('with the other one.');
    // The next one is written when you stop.
    await box.fill('');
    await start();
    await listenedFor(app, panel, 2);
    await expect(live()).toHaveCount(0);
    await press('Enter');
    await expect(box).toHaveValue('with');
  });
});

test('too slow, and the other model isn’t here: its card is in the box, and till it’s here words show as you talk, with no word of being slow', async () => {
  test.setTimeout(120_000);
  await open(true, { live: true, worker: LIVE_WORKER.replace("return port.postMessage({ says: 'ready' });\n  port.postMessage(", "return port.postMessage({ says: 'ready' });\n  const answer = (said) => setTimeout(() => port.postMessage(said), 1300);\n  answer(") });
  await click(panel.getByRole('button', { name: 'Dictate' }));
  const slow = panel.getByText('This computer is too slow to show words as you talk.');
  // It's judged by four steps of sound (4.5 s), and a busy Mac's fake microphone gives less than half of it in time.
  await expect(slow).toBeVisible({ timeout: 30_000 });
  await click(panel.getByRole('button', { name: 'Write when I stop instead' }));
  await expect(box).toBeEditable({ timeout: 20_000 });
  const said = await box.inputValue();
  expect(said).not.toBe('');
  const card = panel.getByRole('group', { name: 'Writes when you stop' });
  await expect(card).toContainText('It needs its own speech model: a 670 MB download');
  await panel.screenshot({ path: join(capturesDir, 'dictation-slow-card.png') });
  expect((await app.windows()).some((page) => page.url().includes('settings'))).toBe(false);
  // Not in its first half second (still.ts).
  await shell.waitForTimeout(600);
  await click(card.getByRole('button', { name: 'Not now' }));
  await expect(card).toHaveCount(0);
  await box.fill('');
  await shell.waitForTimeout(600);
  await click(panel.getByRole('button', { name: 'Dictate' }));
  await expect(panel.locator('[data-live-words]')).toContainText('with', { timeout: 15_000 });
  await listenedFor(app, panel, 8, 15_000);
  await expect(slow).toHaveCount(0);
  await press('Enter');
  await expect(box).toBeEditable({ timeout: 20_000 });
  await expect(card).toHaveCount(0);
});

test('both models are here: Settings says which is used, and another is used from the next dictation on', async () => {
  await open(true, { live: true });
  const other = join(root, 'models', DICTATION_MODEL_IDS.after);
  cpSync(join(root, 'models', DICTATION_MODEL_IDS.live), other, { recursive: true });
  await runAction(shell, 'app.settings');
  const settings = await pageWhere(app, isSettings);
  await settings.getByRole('navigation').getByText('Assistant', { exact: true }).click();
  const ways = settings.getByRole('radiogroup', { name: 'How it writes' });
  await ways.getByRole('radio', { name: 'Writes when you stop' }).click();
  await expect(ways.getByRole('radio', { name: 'Writes when you stop' })).toBeChecked();
  await ways.screenshot({ path: join(capturesDir, 'dictation-settings.png') });
  await closeSettings(app);
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]!.focus());
  await click(panel.getByRole('button', { name: 'Dictate' }));
  await listenedFor(app, panel, 2);
  await expect(box).toHaveValue('');
  await press('Enter');
  await expect(box).toHaveValue('with');
});

for (const live of [true, false]) test(`a price and an um${live ? ', which show as you talk,' : ''} are tidied once it ends, in the same Undo, until it’s off in Settings`, async () => {
  const worker = live ? LIVE_WORKER.replace('[[0], [1], [2], [3], [4]]', '[[5, 6], [7, 8, 9], [10, 11]]') : WORKER.replace('[0, 1, 2, 3, 4]', '[5, 6, 7, 8, 9, 10, 11]');
  await open(true, { live, worker });
  const say = async () => {
    await box.fill('Note:');
    await click(panel.getByRole('button', { name: 'Dictate' }));
    if (live) await expect(panel.locator('[data-live-words]')).toHaveText('Note: I think um it costs five dollars', { timeout: WORDS_MS });
    else await listenedFor(app, panel, 1);
    await press('Enter');
    await expect(box).toBeEditable();
  };
  await say();
  await expect(box).toHaveValue('Note: I think it costs $5.');
  await shell.evaluate(() => document.execCommand('undo'));
  await expect(box).toHaveValue('Note:');

  await runAction(shell, 'app.settings');
  const settings = await pageWhere(app, isSettings);
  await settings.getByRole('navigation').getByText('Assistant', { exact: true }).click();
  const tidy = settings.getByRole('switch', { name: 'Tidy up what I say' });
  await expect(tidy).toBeChecked();
  await tidy.scrollIntoViewIfNeeded();
  await settings.screenshot({ path: join(capturesDir, 'dictation-tidy.png') });
  await tidy.click();
  await expect(tidy).not.toBeChecked();
  await closeSettings(app);
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]!.focus());
  await say();
  await expect(box).toHaveValue('Note: I think um it costs five dollars');
});

for (const live of [false, true]) test(`with the real model, when it’s here: what a recording says is in the box${live ? ', as it’s said' : ''}`, async () => {
  const real = { model: join(share, live ? 'speech-model-live' : 'speech-model'), sound: join(share, 'speech.wav') };
  test.skip(process.platform === 'darwin', 'On GitHub’s Macs a sound file is a silent microphone (dictation-engine.spec.ts).');
  test.skip(!share || !existsSync(real.model) || !existsSync(real.sound), 'Needs the speech model and a recording (CHORD_E2E_SHARE).');
  test.setTimeout(120_000);
  await open(true, { real, live });
  await click(panel.getByRole('button', { name: 'Dictate' }));
  await listenedFor(app, panel, 8, 20_000);
  await press('Enter');
  const done = Date.now();
  await expect(box).toBeEditable({ timeout: 60_000 });
  console.log(`[S21] ${live ? 'live: ' : ''}${Date.now() - done} ms after Done, the box says: ${await box.inputValue()}`);
  expect((await box.inputValue()).split(' ').length).toBeGreaterThan(5);
});
