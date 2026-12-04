/**
 * The message box while you dictate (S21, #724; Dictate.tsx, live-words.ts), in Chord's own shell with its real Composer and frames. What main would say is
 * sent by the test, so each order can be had: words in a burst, another chat in the frame before the end, a failure while you're elsewhere.
 * dictation.spec.ts has the real microphone, presses and session.
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { fakeClaude, isShell, launch, pageWhere, runAction } from './a11y-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

let root: string;
let app: ElectronApplication;
let shell: Page;
let panel: Locator;
let box: Locator;
let live: Locator;

test.beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'chord-box-'));
  mkdirSync(join(root, 'config'));
  app = await launch({ CHORD_HOME_URL: 'data:text/html,<title>Home</title>', CHORD_ASSISTANT_CLAUDE: fakeClaude, CHORD_ASSISTANT_CODEX: join(root, 'no-codex'), CLAUDE_CONFIG_DIR: join(root, 'config') }, { profile: join(root, 'profile') });
  shell = await pageWhere(app, isShell);
  await runAction(shell, 'assistant.toggle');
  panel = shell.getByRole('complementary', { name: 'Assistant' });
  await panel.getByRole('button', { name: 'Use this' }).first().click();
  await panel.getByRole('button', { name: 'Got it' }).click();
  box = panel.getByRole('textbox', { name: 'Message' });
  live = panel.locator('[data-live-words]');
  // What the box asks main for.
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, payload: unknown) => unknown> })._invokeHandlers;
    const own = handlers.get('dictation:do')!;
    (globalThis as { asked?: unknown[] }).asked = [];
    handlers.set('dictation:do', (event, payload) => {
      (globalThis as { asked?: unknown[] }).asked!.push(payload);
      return own(event, payload);
    });
  });
});
test.afterAll(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});
test.beforeEach(async () => {
  await send(['sign', { is: 'off' }]);
  await box.fill('');
  await box.focus();
});

type Say = ['sign', object] | ['words', { text: string; how: 'all' | 'more' | 'whole' | 'back'; period?: boolean }] | ['state', object];
/** What main says, each a message of its own, in order. */
const send = (...all: Say[]) =>
  app.evaluate(({ webContents }, list) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL().includes('shell'))!;
    // Not as main's own send is while it's kept from saying which chat is shown (below).
    const say = Object.getPrototypeOf(contents).send as typeof contents.send;
    for (const [kind, value] of list) say.call(contents, kind === 'state' ? 'assistant:state' : `dictation:${kind}`, value);
  }, all);
/** Main itself says which chat is shown, or only the test does. */
const mainSays = (says: boolean) =>
  app.evaluate(({ webContents }, own) => {
    const contents = webContents.getAllWebContents().find((c) => c.getURL().includes('shell'))!;
    if (own) return void Reflect.deleteProperty(contents, 'send');
    const say = Object.getPrototypeOf(contents).send as typeof contents.send;
    contents.send = (channel, ...args: unknown[]) => void (channel === 'assistant:state' || say.call(contents, channel, ...args));
  }, says);
const more = (text: string): Say => ['words', { text, how: 'more' }];
const back: Say = ['words', { text: '', how: 'back' }];
const sign = (is: string, rest: object = {}): Say => ['sign', { is, ...rest }];
const begin = () => send(sign('asking'), sign('listening', { level: 0, seconds: 1 }));
const undo = () => shell.evaluate(() => void document.execCommand('undo'));
const view = () => shell.evaluate(() => (window as unknown as { chord: { assistant: { view(): Promise<{ chat: string; draft: string }> } } }).chord.assistant.view());
const draft = async () => (await view()).draft;
/** What the box has asked main for since the last time. */
const asked = () => app.evaluate(() => (globalThis as { asked?: unknown[] }).asked!.splice(0));
const said = () => shell.getByTestId('announcer');
const slow = { level: 0, seconds: 1, slow: true };
/**
 * True where the cursor can be seen in the box, or where it is instead: by a copy of the text up to it. Not the 6 px under it, which are the rest of its
 * line and the box's own edge: Chromium, which shows the cursor too, may leave those out.
 */
const cursorInSight = () =>
  box.evaluate((el: HTMLTextAreaElement) => {
    const copy = el.cloneNode() as HTMLTextAreaElement;
    copy.value = el.value.slice(0, el.selectionEnd);
    Object.assign(copy.style, { position: 'absolute', visibility: 'hidden', fieldSizing: 'fixed', inlineSize: `${el.offsetWidth}px`, blockSize: '0', minBlockSize: '0' });
    el.parentElement!.append(copy);
    const bottom = copy.scrollHeight;
    copy.remove();
    const sees = el.scrollHeight > el.clientHeight && bottom - 6 <= el.scrollTop + el.clientHeight + 1 && bottom > el.scrollTop;
    // (The numbers, should it be seen again.)
    return sees || JSON.stringify({ bottom, top: el.scrollTop, shows: el.clientHeight, all: el.scrollHeight, at: el.selectionEnd, of: el.value.length, width: el.offsetWidth, focus: document.hasFocus(), readOnly: el.readOnly, scale: devicePixelRatio });
  });

test('the words are over the box, and go in it once: one Undo takes them out, and what you’d typed before is still there for the next', async () => {
  await box.pressSequentially('typed first');
  await begin();
  await send(more('one'), more(' two'), more(' thr'), more('ee'));
  await expect(live).toHaveText('typed first one two three');
  expect(await box.inputValue()).toBe('typed first');
  await expect.poll(draft).toBe('typed first one two three');
  await send(sign('working'), sign('off'));
  await expect(box).toHaveValue('typed first one two three');
  await expect(live).toHaveCount(0);
  await expect(box).toBeFocused();
  await expect.poll(draft).toBe('typed first one two three');
  await undo();
  await expect(box).toHaveValue('typed first');
  await undo();
  expect((await box.inputValue()).length).toBeLessThan('typed first'.length);
});

test('tidied as it ends: the box gets only that, with a period where nothing comes after, and it’s the same one Undo', async () => {
  const period = true;
  for (const [typed, writes] of [['Note: ', 'Note: It costs $5.'], ['Note: | and so on', 'Note: It costs $5 and so on']] as const) {
    const at = typed.indexOf('|');
    const was = typed.replace('|', '');
    await box.fill(was);
    if (at >= 0) await box.evaluate((el: HTMLTextAreaElement, i) => el.setSelectionRange(i, i), at);
    await begin();
    await send(more('It costs um'), more(' five dollars'));
    await expect(live).toContainText('It costs um five dollars');
    await send(sign('working'), ['words', { text: 'It costs $5', how: 'whole', period }], sign('off'));
    await expect(box).toHaveValue(writes);
    await expect.poll(draft).toBe(writes);
    await undo();
    await expect(box).toHaveValue(was);
  }
  // From a model that writes when you stop.
  await box.fill('Note:');
  await begin();
  await send(sign('working'), ['words', { text: 'It costs $5', how: 'all', period }], sign('off'));
  await expect(box).toHaveValue('Note: It costs $5.');
});

test('in place of what’s selected, and ✕ leaves the box as it was, with its selection', async () => {
  await box.fill('a\nb c\nd');
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 4));
  await begin();
  await send(more('one'), more(' two'));
  await expect(live).toHaveText('one two c\nd');
  await send(back, sign('off'));
  await expect(live).toHaveCount(0);
  await expect(box).toHaveValue('a\nb c\nd');
  expect(await box.evaluate((el: HTMLTextAreaElement) => [el.selectionStart, el.selectionEnd])).toEqual([0, 4]);
  await expect.poll(draft).toBe('a\nb c\nd');
});

test('another chat is shown as it ends: its box and draft are its own, in every order of the two', async () => {
  const { chat } = await view();
  await mainSays(false);
  for (let i = 0; i < 12; i++) {
    await box.fill('of A');
    await begin();
    await send(more('one'), more(' two'));
    await expect(live).toHaveText('of A one two');
    const state = await shell.evaluate(() => (window as unknown as { chord: { assistant: { view(): Promise<object> } } }).chord.assistant.view());
    const other: Say = ['state', { ...state, chat: 'another', was: null, draft: 'of B' }];
    if (i % 3 === 0) await send(other, sign('off'));
    else {
      await send(other);
      // A frame or two between them, where the other chat may be painted and the box's own text not yet.
      await shell.evaluate((n) => new Promise((done) => (n === 1 ? requestAnimationFrame(done) : requestAnimationFrame(() => requestAnimationFrame(done)))), i % 3);
      await send(sign('off'));
    }
    await expect(box).toHaveValue('of B');
    await expect(live).toHaveCount(0);
    await shell.waitForTimeout(450);
    expect(await box.inputValue()).toBe('of B');
    // What was said is the first chat's.
    await expect.poll(draft).toBe('of A one two');
    await send(['state', { ...state, was: null, draft: await draft() }]);
    expect((await view()).chat).toBe(chat);
    await expect(box).toHaveValue('of A one two');
  }
  await mainSays(true);
});

test('words that come while the keyboard is elsewhere: all of them, and it stays there', async () => {
  await box.pressSequentially('Dear');
  await begin();
  await send(more('one'));
  const cancel = panel.getByRole('button', { name: 'Cancel dictation' });
  await cancel.focus();
  await send(more(' two'));
  await expect(live).toHaveText('Dear one two');
  await expect(cancel).toBeFocused();
  const elsewhere = panel.getByRole('button', { name: 'Close assistant' });
  await elsewhere.focus();
  await send(more(' three'), more(' four'), more(' five'));
  await send(sign('working'), sign('off'));
  await expect(box).toHaveValue('Dear one two three four five');
  await expect(elsewhere).toBeFocused();
});

test('after a failure what you type lands where you type it, and Try again goes on after the words', async () => {
  await box.pressSequentially('Dear');
  await begin();
  await send(more('one'), more(' two'));
  await panel.getByRole('button', { name: 'Close assistant' }).focus();
  await send(sign('working'), sign('failed', { why: 'part', kept: false, left: 'Mm.' }));
  await expect(box).toHaveValue('Dear one two');
  await box.focus();
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 5));
  await box.pressSequentially('my ');
  await send(sign('off'));
  await expect(box).toHaveValue('Dear my one two');

  await box.fill('Dear');
  await begin();
  await send(more('one'), sign('working'), sign('failed', { why: 'engine', kept: true, left: '' }));
  await expect(box).toHaveValue('Dear one');
  await send(sign('working'), more(' two'), more('s'));
  await expect(live).toHaveText('Dear one twos');
  await send(sign('off'));
  await expect(box).toHaveValue('Dear one twos');
});

test('*Edit and send again* while it listens: the message to edit is in the box, and nothing of what you said', async () => {
  await box.fill('hello');
  await box.press('Enter');
  await expect(panel.getByText('Hello from the fake.')).toBeVisible();
  for (const failed of [false, true]) {
    await box.fill('also');
    await begin();
    await send(more('one'), more(' two'));
    if (failed) await send(sign('working'), sign('failed', { why: 'part', kept: false, left: 'Mm.' }));
    await asked();
    await panel.getByRole('button', { name: 'Edit and send again' }).click();
    await expect(box).toHaveValue('hello');
    // Before main has said a word.
    await expect(live).toHaveCount(0);
    expect(await asked()).toEqual(['cancel']);
    // What you had typed is the chat's, and nothing of what you said (but what's in the box already, as it failed).
    await expect.poll(draft).toBe(failed ? 'also one two' : 'also');
    // Words on their way then go on from nothing that was there.
    if (failed) {
      await send(more(' three'));
      await expect(live).toHaveText('hello three');
    }
    // What main answers to the cancel.
    await send(back, sign('off'));
    await expect(live).toHaveCount(0);
    expect(await box.inputValue()).toBe('hello');
  }
});

test('a long text: what’s just been said can be seen, at its end and in the middle', async () => {
  for (const after of ['', ' and all the rest of it'.repeat(60)]) {
    await box.fill(`start${after}`);
    await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 5));
    await begin();
    await send(...Array.from({ length: 100 }, (_, i) => more(` some words ${i}`)));
    await expect(live).toContainText('some words 99');
    const seen = await live.evaluate((el) => {
      const end = el.querySelector('span')!.getBoundingClientRect();
      const all = el.getBoundingClientRect();
      return [el.scrollHeight > el.clientHeight, end.top >= all.top - 1 && end.bottom <= all.bottom + 1];
    });
    expect(seen).toEqual([true, true]);
    await send(back, sign('off'));
  }
});

test('a new chat gets its id while you talk: the words are its own, and go on', async () => {
  await mainSays(false);
  const state = await shell.evaluate(() => (window as unknown as { chord: { assistant: { view(): Promise<object> } } }).chord.assistant.view());
  await send(['state', { ...state, chat: 'fresh:1', was: null, thread: null, draft: 'new' }]);
  await expect(box).toHaveValue('new');
  await begin();
  await send(more('one'));
  await expect(live).toHaveText('new one');
  await send(['state', { ...state, chat: 'itsid', was: 'fresh:1', draft: '' }]);
  // Shown, and not only said.
  await shell.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await send(more(' two'));
  await expect(live).toHaveText('new one two');
  // As it fails, and Try again, over the same change.
  await send(sign('working'), sign('failed', { why: 'engine', kept: true, left: '' }));
  await expect(box).toHaveValue('new one two');
  // What goes on after a failure is that chat’s too.
  await send(['state', { ...state, chat: 'another', was: null, draft: 'other words' }]);
  await expect(box).toHaveValue('other words');
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(11, 11));
  await send(more(' Mm.'));
  await expect(live).toHaveText('other words Mm.');
  await send(back, sign('off'), ['state', { ...state, was: null }]);
  // Its own draft again, before the next one begins.
  await expect(box).not.toHaveValue(/other words/);
  await mainSays(true);
});

test('the words, tidied as it ends: all of them anew, in one Undo', async () => {
  await box.pressSequentially('It');
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0));
  await begin();
  await send(more('um costs'), more(' than$'), more('6'), ['words', { text: 'Costs than $6.', how: 'whole' }]);
  await expect(live).toHaveText('Costs than $6. It');
  await send(sign('off'));
  await expect(box).toHaveValue('Costs than $6. It');
  // After the words, and before the space that came with them.
  expect(await box.evaluate((el: HTMLTextAreaElement) => el.selectionStart)).toBe('Costs than $6.'.length);
  await expect(said()).toContainText('Done');
  await undo();
  await expect(box).toHaveValue('It');
});

test('stopped, and not done: what came goes in the box, and it isn’t said that it’s done', async () => {
  await box.fill('');
  await begin();
  await send(more('so far'));
  await expect(live).toHaveText('so far');
  await expect(said()).toHaveText('Listening');
  await send(sign('off', { stopped: true }));
  await expect(box).toHaveValue('so far');
  await shell.waitForTimeout(100);
  await expect(said()).toHaveText('Listening');
});

test('another dictation after one that failed, or after you typed, begins where the cursor is', async () => {
  await box.fill('a');
  await begin();
  await send(more('one'), sign('failed', { why: 'engine', kept: true, left: '' }));
  await expect(box).toHaveValue('a one');
  // Another, with no word of the last one's end.
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0));
  await begin();
  await send(more('two'));
  await expect(live).toHaveText('two a one');
  await send(sign('failed', { why: 'engine', kept: true, left: '' }));
  await expect(box).toHaveValue('two a one');
  await box.press('End');
  await box.pressSequentially('!');
  await send(more(' three'));
  await expect(live).toHaveText('two a one! three');
  await send(back, sign('off'));
});

test('too slow for it: the line has its button, goes as it’s pressed, with Esc and as you type, and not by itself', async () => {
  const line = panel.getByRole('alert').filter({ hasText: 'This computer is too slow to show words as you talk.' });
  const instead = line.getByRole('button', { name: 'Write when I stop instead' });
  await begin();
  await send(sign('listening', slow), more('one'));
  await expect(line).toBeVisible();
  await send(sign('working', { slow: true }), sign('off', { slow: true }));
  await expect(box).toHaveValue('one');
  await expect(line).toBeVisible();
  await box.press('Escape');
  await expect(line).toHaveCount(0);
  await send(sign('asking'), sign('off', { slow: true }));
  await expect(line).toBeVisible();
  await box.pressSequentially('x');
  await expect(line).toHaveCount(0);
  await send(sign('asking'), sign('off', { slow: true }));
  await asked();
  await instead.click();
  await expect(line).toHaveCount(0);
  expect(await asked()).toEqual(['after']);
});

test('what it says while you wait: that words come in a moment, how long there is, that it takes long, and that it stopped as you left', async () => {
  const line = (text: string) => panel.getByText(text, { exact: true });
  // The card that the last test's *Write when I stop instead* opened.
  await box.press('Escape');
  await send(sign('asking'), sign('listening', { level: 0, seconds: 1, waits: true }));
  await expect(line('Words come in a moment.')).toBeVisible();
  await expect(said()).toHaveText('Listening. Words come in a moment.');
  await send(sign('listening', { level: 0, seconds: 89 }));
  await expect(line('Words come in a moment.')).toHaveCount(0);
  await expect(line('1:29')).toBeVisible();
  // The last half minute.
  await send(sign('listening', { level: 0, seconds: 96 }));
  await expect(line('1:36 of 2:00')).toBeVisible();
  await send(sign('working'));
  const long = line('This takes longer than usual. What you said is still here.');
  await shell.waitForTimeout(6000);
  await expect(long).toHaveCount(0);
  await expect(long).toBeVisible();
  await expect(said()).toHaveText('This takes longer than usual. What you said is still here.');
  const left = line('Stopped when you left this window.');
  await send(['words', { text: 'one', how: 'all' }], sign('off', { left: true }));
  await expect(long).toHaveCount(0);
  await expect(left).toBeVisible();
  await expect(box).toHaveValue('one');
  await box.press('Escape');
  await expect(left).toHaveCount(0);
  await send(sign('asking'), sign('off', { left: true }));
  await expect(left).toBeVisible();
  await box.pressSequentially('x');
  await expect(left).toHaveCount(0);
});

test('the keyboard stays the box’s after a click on the words; with some of them selected Esc, Enter and the shortcut still work', async () => {
  for (const [key, action] of [['Escape', 'cancel'], ['Enter', 'done'], ['Control+Shift+KeyD', 'done']] as const) {
    await box.fill('Dear you');
    await begin();
    await send(more('one two three'));
    await live.click();
    await expect(box).toBeFocused();
    const at = (await live.boundingBox())!;
    await shell.mouse.move(at.x + 8, at.y + 12);
    await shell.mouse.down();
    await shell.mouse.move(at.x + 60, at.y + 12, { steps: 3 });
    await shell.mouse.up();
    expect((await shell.evaluate(() => String(document.getSelection()))).length).toBeGreaterThan(2);
    await asked();
    await shell.keyboard.press(key);
    // (Main hears it a moment after the key.)
    await expect.poll(asked).toEqual([action]);
    await send(back, sign('off'));
    await shell.evaluate(() => document.getSelection()!.empty());
  }
});

test('a long one as it ends: the cursor is in sight, at the end and in the middle; also with words that come all at once', async () => {
  const words = Array.from({ length: 300 }, (_, i) => `word${i}`).join(' ');
  for (const after of ['', ` ${words}`]) {
    for (const atOnce of [false, true, 'and a moment later it’s over'] as const) {
      await box.fill(`start${after}`);
      await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(5, 5));
      await begin();
      if (atOnce) await send(sign('working'), ['words', { text: words, how: 'all' }], ...(atOnce === true ? [sign('off')] : []));
      else await send(more(words), sign('working'), sign('off'));
      // The box is drawn once in between.
      if (atOnce && atOnce !== true) {
        await shell.waitForTimeout(100);
        await send(sign('off'));
      }
      await expect(panel.locator('[data-dictating]')).toHaveCount(0);
      await expect(box).toBeEditable();
      await expect.poll(cursorInSight, `${after ? 'in the middle' : 'at the end'}${atOnce ? `, at once${atOnce === true ? '' : ` ${atOnce}`}` : ''}`).toBe(true);
    }
  }
});

test('you scroll up to read while it goes on: it stays there, and follows again once you’re back', async () => {
  await begin();
  await send(more(Array.from({ length: 300 }, (_, i) => `word${i}`).join(' ')));
  const top = () => live.evaluate((el) => el.scrollTop);
  await expect.poll(top).toBeGreaterThan(50);
  await live.evaluate((el) => void (el.scrollTop = 0));
  await shell.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  await send(more(' and more of it'));
  await expect(live).toContainText('and more of it');
  expect(await top()).toBe(0);
  await live.evaluate((el) => void (el.scrollTop = el.scrollHeight));
  await shell.evaluate(() => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(done))));
  const was = await top();
  await send(more(' on and on and on and on and on and on and on and on and on and on and on'));
  await expect.poll(top).toBeGreaterThan(was);
});

test('offered words go in after a failure: the text is there once at every moment, and an empty last line is a line', async () => {
  await box.fill('Dear');
  await begin();
  await send(more('one'), sign('working'), sign('failed', { why: 'part', kept: false, left: 'Mm.' }));
  await expect(box).toHaveValue('Dear one');
  await send(more(' Mm.'));
  await expect(live).toHaveText('Dear one Mm.');
  expect((await box.boundingBox())!.height).toBeLessThan(4);
  await send(sign('off'));
  await expect(box).toHaveValue('Dear one Mm.');

  await box.fill('a\n');
  const tall = (await box.boundingBox())!.height;
  await box.evaluate((el: HTMLTextAreaElement) => el.setSelectionRange(0, 0));
  await begin();
  await send(more('b'));
  await expect(live).toBeVisible();
  expect(Math.abs((await live.boundingBox())!.height - tall)).toBeLessThanOrEqual(1);
  await send(back, sign('off'));
});
