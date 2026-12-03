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
    await panel.getByRole('button', { name: 'Edit and send again' }).click();
    await expect(box).toHaveValue('hello');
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
