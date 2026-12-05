/**
 * The speech model's card and its rows in Settings, pressed the wrong way (S21 slice 4, the reviews of #822): the real components and frames, with main's
 * answers about the models the test's own. Whatever is pressed twice, held down or double-clicked, one thing happens, and it's the first (still.ts).
 */
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { DictationSign, SpeechModelState, SpeechModelsView } from '@chord/core';
import { expect, test, type ElectronApplication, type Locator, type Page } from '@playwright/test';
import { fakeClaude, isSettings, isShell, launch, pageWhere, runAction, windowsHaveKeys } from './a11y-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

let root: string;
let app: ElectronApplication;
let shell: Page;
let settings: Page;
let panel: Locator;
let box: Locator;

const NONE: SpeechModelState = { is: 'none' };
const LIVE = { none: NONE, fetching: { is: 'fetching', have: 240e6, total: 660e6 }, stopped: { is: 'stopped', why: 'you', have: 240e6, total: 660e6 }, broke: { is: 'stopped', why: 'broke', have: 240e6, total: 660e6 }, room: { is: 'room', needs: 1.5e9, have: 0 }, full: { is: 'room', needs: 1.5e9, have: 240e6 }, damaged: { is: 'damaged' }, ready: { is: 'ready' } } as const satisfies Record<string, SpeechModelState>;
const view = (live: SpeechModelState, more: Partial<SpeechModelsView> = {}): SpeechModelsView => ({ states: { live, after: NONE }, wants: 'live', used: live.is === 'ready' ? 'live' : null, unwritten: null, writing: null, short: null, ...more });

test.beforeAll(async () => {
  root = mkdtempSync(join(tmpdir(), 'chord-presses-'));
  mkdirSync(join(root, 'config'));
  app = await launch({ CHORD_HOME_URL: 'data:text/html,<title>Home</title>', CHORD_ASSISTANT_CLAUDE: fakeClaude, CHORD_ASSISTANT_CODEX: join(root, 'no-codex'), CLAUDE_CONFIG_DIR: join(root, 'config'), CHORD_SPEECH_MODELS: join(root, 'models') }, { profile: join(root, 'profile') });
  shell = await pageWhere(app, isShell);
  await windowsHaveKeys(app);
  await runAction(shell, 'app.settings');
  settings = await pageWhere(app, isSettings);
  await settings.getByRole('navigation').getByText('Assistant', { exact: true }).click();
  await runAction(shell, 'assistant.toggle');
  panel = shell.getByRole('complementary', { name: 'Assistant' });
  await panel.getByRole('button', { name: 'Use this' }).first().click();
  await panel.getByRole('button', { name: 'Got it' }).click();
  box = panel.getByRole('textbox', { name: 'Message' });
  // Main's part, as it answers: a change at once, or a moment later, as a removal has it.
  await app.evaluate(({ ipcMain, webContents }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (event: unknown, payload: unknown) => unknown> })._invokeHandlers;
    const own = globalThis as unknown as { did: string[]; models: unknown; silent: boolean; refuses: boolean; late: number; tell(next: unknown): void };
    own.did = [];
    own.refuses = false;
    own.late = 0;
    own.tell = (next) => {
      own.models = next;
      for (const contents of webContents.getAllWebContents()) if (/shell|settings/.test(contents.getURL())) contents.send('dictation:changed', next);
    };
    handlers.set('dictation:models', () => (own.silent ? new Promise(() => undefined) : own.models));
    handlers.set('dictation:do', (_event, action) => {
      own.did.push(String(action));
      return action === 'start' ? 'model' : null;
    });
    handlers.set('dictation:model', (_event, payload) => {
      const { kind, action } = payload as { kind: string; action: string };
      own.did.push(`${action} ${kind}`);
      if (own.refuses) return false;
      const now = own.models as { states: Record<string, object> };
      const next = { ...now, used: null, states: { ...now.states, [kind]: action === 'download' ? { is: 'fetching', have: 240e6, total: 660e6 } : { is: 'none' } } };
      if (own.late) setTimeout(() => own.tell(next), own.late);
      else own.tell(next);
      return true;
    });
    const send = handlers.get('assistant:do')!;
    handlers.set('assistant:do', (event, payload) => {
      if ((payload as { do: string }).do === 'send') own.did.push('sent');
      return send(event, payload);
    });
  });
});
test.afterAll(async () => {
  await app.close();
  rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
});

const tell = (next: SpeechModelsView, { late = 0, refuses = false } = {}) =>
  app.evaluate(
    (_electron, [models, ms, no]) => {
      const own = globalThis as unknown as { late: number; refuses: boolean; tell(next: unknown): void };
      own.late = ms;
      own.refuses = no;
      own.tell(models);
    },
    [next, late, refuses] as const,
  );
const did = () => app.evaluate(() => (globalThis as unknown as { did: string[] }).did.splice(0));
const card = () => panel.getByRole('group').filter({ has: shell.getByText(/speech model|The download stopped|Talk instead of typing/) });
const said = () => shell.getByTestId('announcer');
const microphone = () => panel.getByRole('button', { name: 'Dictate' });

/** The card with this in it, its first moment over, and a message you've half written. */
async function open(next: SpeechModelsView): Promise<void> {
  if (await card().count()) {
    await box.focus();
    await shell.keyboard.press('Escape');
    await expect(card()).toHaveCount(0);
  }
  await tell(next);
  await box.fill('half a message');
  await shell.waitForTimeout(550);
  await microphone().click();
  await expect(card()).toBeVisible();
  await shell.waitForTimeout(600);
  await did();
}

const WAYS: Record<string, (page: Page, button: Locator) => Promise<void>> = {
  ...Object.fromEntries(
    [70, 150, 250].map((ms) => [
      `Enter twice, ${ms} ms apart`,
      async (page: Page) => {
        await page.keyboard.press('Enter');
        await page.waitForTimeout(ms);
        await page.keyboard.press('Enter');
      },
    ]),
  ),
  'Enter held down': async (page) => {
    for (let i = 0; i < 20; i++) {
      await page.keyboard.down('Enter');
      await page.waitForTimeout(35);
    }
    await page.keyboard.up('Enter');
  },
  'a double click': async (page, button) => {
    const { x, y, width, height } = (await button.boundingBox())!;
    await page.mouse.move(x + width / 2, y + height / 2);
    for (const clickCount of [1, 2]) {
      await page.mouse.down({ clickCount });
      await page.mouse.up({ clickCount });
      await page.waitForTimeout(90);
    }
  },
};

test.describe('one thing happens, and it’s the first', () => {
  test.describe.configure({ timeout: 90_000 });
  for (const [label, live, first] of [
    ['Not now', LIVE.none, []],
    ['Download', LIVE.none, ['download live']],
    ['Close', LIVE.fetching, []],
    ['Cancel', LIVE.fetching, ['cancel live']],
    ['Remove it', LIVE.stopped, ['cancel live']],
    ['Continue', LIVE.stopped, ['download live']],
    ['Try again', LIVE.room, ['download live']],
    ['Remove it', LIVE.full, ['cancel live']],
    ['Download again', LIVE.damaged, ['download live']],
  ] as const)
    test(`the card’s ${label}${live === LIVE.full ? ', on a full disk' : ''}`, async () => {
      for (const [how, press] of Object.entries(WAYS)) {
        await open(view(live));
        const button = card().getByRole('button', { name: label, exact: true });
        await button.focus();
        await press(shell, button);
        await shell.waitForTimeout(250);
        expect([how, await did(), await box.inputValue()]).toEqual([how, first, 'half a message']);
      }
    });

  test('the microphone', async () => {
    for (const [how, press] of Object.entries(WAYS)) {
      await open(view(LIVE.none));
      await box.focus();
      await shell.keyboard.press('Escape');
      await shell.waitForTimeout(550);
      await microphone().focus();
      await press(shell, microphone());
      await expect(card()).toBeVisible();
      expect([how, await did(), await box.inputValue()]).toEqual([how, ['start'], 'half a message']);
    }
  });

  for (const [label, live, first] of [
    ['Download', LIVE.none, 'download live'],
    ['Cancel', LIVE.fetching, 'cancel live'],
    ['Remove it', LIVE.stopped, 'cancel live'],
    ['Continue', LIVE.stopped, 'download live'],
    ['Remove it', LIVE.full, 'cancel live'],
    // It asks first.
    ['Remove', LIVE.ready, null],
  ] as const)
    test(`Settings’ ${label}${live === LIVE.full ? ', on a full disk' : ''}`, async () => {
      // A removal takes a moment: what comes then is no one's press either.
      for (const late of [0, 200])
        for (const [how, press] of Object.entries(WAYS)) {
          await tell(view(live), { late });
          const button = settings.getByRole('button', { name: `${label}: Shows words as you talk`, exact: true });
          await button.scrollIntoViewIfNeeded();
          await settings.waitForTimeout(600);
          await did();
          await button.focus();
          await press(settings, button);
          await settings.waitForTimeout(late + 250);
          expect([how, late, await did()]).toEqual([how, late, first === null ? [] : [first]]);
          if (first !== null) continue;
          await settings.waitForTimeout(600);
          await settings.getByRole('button', { name: 'Keep it: Shows words as you talk' }).click();
        }
    });
});

test('the microphone counts at once where it was before the change: you may have waited for it', async () => {
  const at = async () => (await microphone().boundingBox())!;
  const press = async (where: { x: number; y: number; width: number; height: number }, times = 1) => {
    await shell.mouse.move(where.x + where.width / 2, where.y + where.height / 2);
    for (let clickCount = 1; clickCount <= times; clickCount++) {
      await shell.mouse.down({ clickCount });
      await shell.mouse.up({ clickCount });
    }
  };
  const here = panel.getByText('You can talk now:');
  for (const how of ['a click', 'a double click', 'a click, with the card in another state just before', 'Enter', 'Enter, held down', 'a suggestion in the card’s place'] as const) {
    await open(view(LIVE.fetching));
    const before = await at();
    if (how.startsWith('Enter')) await microphone().focus();
    if (how === 'Enter, held down') await shell.keyboard.down('Enter');
    if (how === 'a click, with the card in another state just before') await tell(view({ is: 'making', done: 0.9 }));
    await did();
    const cardAt = (await card().boundingBox())!;
    await tell(view(LIVE.ready));
    await expect(here).toBeVisible();
    // The line is in the card's place: what you're about to click hasn't moved.
    expect([how, await at()]).toEqual([how, before]);
    if (how === 'a suggestion in the card’s place') await press(cardAt);
    else if (how === 'Enter') await shell.keyboard.press('Enter');
    else if (how === 'Enter, held down') for (let i = 0; i < 5; i++) await shell.keyboard.down('Enter');
    else await press(before, how === 'a double click' ? 2 : 1);
    await shell.waitForTimeout(150);
    expect([how, await did(), await box.inputValue()]).toEqual([how, how === 'Enter, held down' || how === 'a suggestion in the card’s place' ? [] : ['start'], 'half a message']);
    await shell.keyboard.up('Enter');
  }
  // What was pressed is the card's: its second click is nobody's, and the microphone's own is.
  await open(view(LIVE.none));
  const last = (await card().getByRole('button', { name: 'Not now' }).boundingBox())!;
  await press(last, 2);
  await expect(card()).toHaveCount(0);
  expect(await did()).toEqual([]);
  await press(await at());
  await expect.poll(did).toEqual(['start']);
  await expect(card()).toBeVisible();
  // The window has just got another height: it's where it is now that counts. Moved since the change, it doesn't.
  const taller = async (by: number) => {
    const was = await at();
    await app.evaluate(({ BaseWindow, webContents }, px) => {
      const contents = webContents.getAllWebContents().find((c) => c.getURL().includes('shell'))!;
      const window = BaseWindow.getAllWindows().find((one) => one.contentView.children.some((child) => (child as { webContents?: unknown }).webContents === contents))!;
      const [width, height] = window.getContentSize() as [number, number];
      window.setContentSize(width, height + px);
    }, by);
    await expect.poll(async () => Math.round((await at()).y - was.y)).toBe(by);
  };
  for (const when of ['before', 'since'] as const) {
    await open(view(LIVE.fetching));
    if (when === 'before') await taller(-60);
    await tell(view(LIVE.ready));
    await expect(here).toBeVisible();
    if (when === 'since') await taller(-60);
    await press(await at());
    await shell.waitForTimeout(100);
    expect([when, await did()]).toEqual([when, when === 'before' ? ['start'] : []]);
    await taller(60);
  }
});

test('something changes before the card knows anything: its buttons have their half second all the same', async () => {
  await open(view(LIVE.none));
  const { x, y, width, height } = (await card().getByRole('button', { name: 'Download' }).boundingBox())!;
  await box.press('Escape');
  await expect(card()).toHaveCount(0);
  const silent = (is: boolean) => app.evaluate((_electron, now) => void ((globalThis as unknown as { silent: boolean }).silent = now), is);
  await silent(true);
  await shell.waitForTimeout(550);
  await microphone().click();
  await shell.waitForTimeout(600);
  await expect(card()).toHaveCount(0);
  await did();
  await tell(view(LIVE.none));
  await expect(card()).toBeVisible();
  await shell.mouse.click(x + width / 2, y + height / 2);
  await shell.waitForTimeout(600);
  expect(await did()).toEqual([]);
  await shell.mouse.click(x + width / 2, y + height / 2);
  await expect.poll(did).toEqual(['download live']);
  await silent(false);
});

test('after that half second the next press counts, with the keyboard where it was left', async () => {
  await tell(view(LIVE.ready));
  const button = (label: string) => settings.getByRole('button', { name: `${label}: Shows words as you talk`, exact: true });
  await settings.waitForTimeout(600);
  await did();
  await button('Remove').focus();
  await settings.keyboard.press('Enter');
  await expect(button('Keep it')).toBeFocused();
  await settings.waitForTimeout(600);
  await settings.keyboard.press('Shift+Tab');
  await expect(button('Remove it')).toBeFocused();
  await settings.keyboard.press('Enter');
  await expect(button('Download')).toBeFocused();
  await settings.waitForTimeout(600);
  await settings.keyboard.press('Enter');
  await expect(button('Cancel')).toBeFocused();
  expect(await did()).toEqual(['remove live', 'download live']);
  // Where the button that's pressed goes away, too.
  await tell(view(LIVE.stopped));
  await settings.waitForTimeout(600);
  await button('Continue').focus();
  await settings.keyboard.press('Enter');
  await expect(button('Cancel')).toBeFocused();
});

test('the model is here: that’s said in the card’s place and to a screen reader, also with the card closed, and goes as you type or with Esc', async () => {
  const first = panel.getByText(/^You can talk now: click the microphone, or hold .+\.$/);
  const second = panel.getByText('Chord uses the model you downloaded now.', { exact: true });
  await open(view(LIVE.fetching));
  await tell(view(LIVE.ready));
  await expect(first).toBeVisible();
  await expect(card()).toHaveCount(0);
  await expect(said()).toHaveText('You can talk now.');
  await expect(box).toBeFocused();
  await box.pressSequentially('!');
  await expect(first).toHaveCount(0);
  // Closed meanwhile; and the other one, with one here already.
  for (const [line, before, after] of [
    [first, view(LIVE.fetching), view(LIVE.ready)],
    [second, { ...view(LIVE.ready), states: { live: LIVE.ready, after: LIVE.fetching }, wants: 'after' }, { ...view(LIVE.ready), states: { live: LIVE.ready, after: LIVE.ready }, wants: 'after', used: 'after' }],
  ] as const) {
    await open(before);
    await shell.keyboard.press('Escape');
    await expect(card()).toHaveCount(0);
    await tell(after);
    await expect(line).toBeVisible();
    await shell.waitForTimeout(600);
    await box.press('Escape');
    await expect(line).toHaveCount(0);
    // Removed while it's said; and the card is in its place, not beside it.
    if (line === first) {
      for (const gone of ['removed', 'the card'] as const) {
        await tell(before);
        await tell(after);
        await expect(line).toBeVisible();
        if (gone === 'removed') await tell(view(LIVE.none));
        else await microphone().click();
        await expect(line).toHaveCount(0);
      }
      await expect(card()).toHaveCount(0);
      await tell(after);
    }
    // Not again at the next change.
    await tell({ ...after, wants: 'live' });
    await shell.waitForTimeout(200);
    await expect(line).toHaveCount(0);
  }
});

test('Settings has its shortcut in the list, which the search finds, and the models’ licenses in About', async () => {
  const go = (name: string) => settings.getByRole('navigation').getByText(name, { exact: true }).click();
  await go('Keyboard shortcuts');
  const row = settings.getByText('Dictate: hold it to talk, or tap it to start and stop', { exact: true });
  await expect(row).toBeVisible();
  const search = settings.getByRole('searchbox').or(settings.getByPlaceholder(/search|filter/i)).first();
  await search.fill('tap it');
  await expect(row).toBeVisible();
  await expect(settings.getByText(/^No shortcut matches/)).toHaveCount(0);
  await search.fill('no such thing');
  await expect(row).toHaveCount(0);
  await expect(settings.getByText(/^No shortcut matches/)).toBeVisible();
  await search.fill('');
  await go('About');
  await expect(settings.getByText(/Licensed by NVIDIA Corporation under the NVIDIA Open Model License\. Parakeet TDT 0\.6b v3 by NVIDIA, CC BY 4\.0\./)).toBeVisible();
  await go('Assistant');
});

test('what you type goes on all the while, also right after the microphone by mouse; Enter sends once that half second is over', async () => {
  await open(view(LIVE.none));
  await box.focus();
  await shell.keyboard.press('Escape');
  await shell.waitForTimeout(550);
  await panel.getByRole('button', { name: 'Close assistant' }).focus();
  await microphone().click();
  await shell.keyboard.type(' and more');
  await expect(box).toHaveValue('half a message and more');
  await shell.keyboard.press('Enter');
  expect(await did()).toEqual(['start']);
  await expect(card()).toBeVisible();
  await shell.waitForTimeout(600);
  await shell.keyboard.press('Enter');
  await expect.poll(did).toEqual(['sent']);
});

test('it’s said that the card is there, and Tab goes to it from the box and from the microphone; Esc puts it away from either', async () => {
  await open(view(LIVE.none));
  await expect(said()).toHaveText('Dictation needs a speech model first. Press Tab to go to it.');
  await expect(box).toBeFocused();
  await shell.keyboard.press('Tab');
  await expect(card()).toBeFocused();
  await shell.keyboard.press('Escape');
  await expect(card()).toHaveCount(0);
  await expect(box).toBeFocused();
  await shell.waitForTimeout(550);
  await microphone().focus();
  await shell.keyboard.press('Enter');
  await expect(card()).toBeVisible();
  await expect(microphone()).toBeFocused();
  await shell.keyboard.press('Tab');
  await expect(card()).toBeFocused();
  await microphone().focus();
  await shell.keyboard.press('Escape');
  await expect(card()).toHaveCount(0);
});

test('it stops by itself: said, and why; a press that didn’t count is said, and not any more once the card is opened again', async () => {
  await open(view(LIVE.fetching));
  await expect(said()).toHaveText('Getting the speech model. Press Tab to go to it.');
  await tell(view(LIVE.broke));
  await expect(said()).toHaveText('The download stopped. Check your internet connection. Chord has 240 of 660 MB and picks up from there.');
  await tell(view(LIVE.broke), { refuses: true });
  await shell.waitForTimeout(600);
  await card().getByRole('button', { name: 'Continue' }).click();
  await expect(card().getByRole('alert')).toHaveText('Press it once more.');
  await open(view(LIVE.broke));
  await expect(card().getByRole('alert')).toHaveCount(0);
  // The same in Settings.
  await tell(view(LIVE.none), { refuses: true });
  const way = settings.locator('[data-still]').filter({ has: settings.getByRole('radio', { name: 'Shows words as you talk' }) });
  await settings.waitForTimeout(600);
  await way.getByRole('button', { name: /^Download/ }).click();
  await expect(way.getByRole('status')).toHaveText('Press it once more.');
});

test('how far it is, with its card closed: a ring round the microphone, which stays where it is', async () => {
  const ring = microphone().locator('circle');
  await open(view(LIVE.fetching));
  await expect(ring).toHaveCount(0);
  const at = await microphone().boundingBox();
  await shell.keyboard.press('Escape');
  await expect(card()).toHaveCount(0);
  await expect(ring).toHaveCount(2);
  await expect(microphone()).toHaveAttribute('title', /^Dictate\. .+\nGetting the speech model: 36%\.$/);
  // A screen reader has it too, with the name as it was.
  await expect(microphone()).toHaveAttribute('aria-description', /^.+ Getting the speech model: 36%\.$/);
  await expect(microphone()).toHaveAccessibleName('Dictate');
  const left = () => ring.last().evaluate((c) => Math.round((100 * parseFloat(c.getAttribute('stroke-dashoffset')!)) / parseFloat(c.getAttribute('stroke-dasharray')!)));
  expect(await left()).toBe(64);
  await tell(view({ ...LIVE.fetching, have: 330e6 }));
  await expect.poll(left).toBe(50);
  expect(await microphone().boundingBox()).toEqual(at);
  // It's the ring of the one that's there too, and all of it while the model is being got ready.
  await tell(view({ is: 'making', done: 0.1 }));
  await expect.poll(left).toBe(0);
  await expect(microphone()).toHaveAttribute('title', /Getting the speech model ready\.$/);
  await tell(view(LIVE.ready));
  await expect(ring).toHaveCount(0);
  await expect(microphone()).toHaveAttribute('title', /^Dictate\. [^\n]+$/);
  await expect(microphone()).not.toHaveAttribute('aria-description');
  // The panel is opened while one comes: it has it at once.
  await tell(view(LIVE.fetching));
  for (const open of [false, true]) {
    await runAction(shell, 'assistant.toggle');
    await expect(panel).toHaveCount(open ? 1 : 0);
  }
  await expect(ring).toHaveCount(2);
  await tell(view(LIVE.none));
});

test('it stops with the card closed: a line in the card’s place says so, stays as you type, and Continue goes on', async () => {
  const line = panel.getByText('The speech model’s download stopped. Check your internet connection.', { exact: true });
  const stops = async () => {
    await open(view(LIVE.fetching));
    await shell.keyboard.press('Escape');
    await expect(card()).toHaveCount(0);
    await tell(view(LIVE.broke));
    await expect(line).toBeVisible();
  };
  await stops();
  await expect(panel.getByRole('alert')).toContainText('The speech model’s download stopped.');
  await box.pressSequentially('!');
  await expect(line).toBeVisible();
  const go = panel.getByRole('button', { name: 'Continue' });
  await shell.waitForTimeout(600);
  await go.focus();
  await shell.keyboard.press('Enter');
  await expect(line).toHaveCount(0);
  await expect(box).toBeFocused();
  // The second one of a double press sends nothing.
  await shell.keyboard.press('Enter');
  expect(await did()).toEqual(['download live']);
  // Not heard; Esc; the card in its place; taken away in Settings.
  await stops();
  await tell(view(LIVE.broke), { refuses: true });
  await shell.waitForTimeout(600);
  await go.click();
  await expect(panel.getByRole('alert')).toContainText('Press it once more.');
  await box.press('Escape');
  await expect(panel.getByRole('alert')).toHaveCount(0);
  await stops();
  await shell.waitForTimeout(600);
  await microphone().click();
  await expect(card()).toBeVisible();
  await expect(line).toHaveCount(0);
  await stops();
  await tell(view(LIVE.none));
  await expect(line).toHaveCount(0);
  // The other one is got while it's up: it goes, as its Continue would do nothing now, and isn't back once that one has come and you type.
  await stops();
  await tell(view(LIVE.broke, { states: { live: LIVE.broke, after: LIVE.fetching }, wants: 'after' }));
  await expect(line).toHaveCount(0);
  await tell(view(LIVE.broke, { states: { live: LIVE.broke, after: LIVE.ready }, wants: 'after', used: 'after' }));
  await box.pressSequentially('!');
  await shell.waitForTimeout(200);
  await expect(line).toHaveCount(0);
  await tell(view(LIVE.none));
  // You dictate with the other one as it stops: once you're done.
  const sign = (next: DictationSign) => app.evaluate(({ webContents }, what) => webContents.getAllWebContents().find((c) => c.getURL().includes('shell'))!.send('dictation:sign', what), next);
  const other = (after: SpeechModelState) => tell(view(LIVE.ready, { states: { live: LIVE.ready, after } }));
  await other(LIVE.fetching);
  await sign({ is: 'working' });
  await expect(panel.getByText('Writing it down…')).toBeVisible();
  await other(LIVE.broke);
  await shell.waitForTimeout(200);
  await expect(line).toHaveCount(0);
  await sign({ is: 'off' });
  await expect(line).toBeVisible();
  // With the card open it's the card's to say, and it isn't said again as you close it.
  await open(view(LIVE.fetching));
  await tell(view(LIVE.broke));
  await expect(card()).toContainText('The download stopped');
  await box.focus();
  await shell.keyboard.press('Escape');
  await expect(card()).toHaveCount(0);
  await expect(line).toHaveCount(0);
});

test('another model is chosen while the card is open: it’s that one’s card, and its first half second again', async () => {
  await open(view(LIVE.none));
  await tell(view(LIVE.none, { wants: 'after' }));
  await expect(card()).toContainText('when you stop talking');
  const download = card().getByRole('button', { name: 'Download' });
  await expect(download).toHaveAttribute('aria-disabled', 'true', { timeout: 400 });
  await shell.waitForTimeout(600);
  await download.click();
  expect(await did()).toEqual(['download after']);
  await tell(view(LIVE.none));
});

test('the other way is chosen, and its model isn’t here: its own card says what it needs, and goes once it’s here', async () => {
  const [ready, after] = [LIVE.ready, (state: SpeechModelState) => ({ states: { live: LIVE.ready, after: state }, wants: 'after' }) as const];
  await open(view(ready, after(NONE)));
  const own = panel.getByRole('group', { name: 'Writes when you stop' });
  await expect(said()).toHaveText('Writes when you stop needs its own speech model. Press Tab to go to it.');
  await expect(own).toContainText('It needs its own speech model: a 670 MB download');
  await expect(own).toContainText('Until it’s here, dictation goes on as it is.');
  await shell.waitForTimeout(600);
  await own.getByRole('button', { name: 'Download' }).click();
  expect(await did()).toEqual(['download after']);
  await tell(view(ready, after({ is: 'fetching', have: 240e6, total: 670e6 })));
  await expect(panel.getByRole('group', { name: 'Getting the speech model' })).toContainText('240 of 670 MB');
  await tell(view(ready, { ...after(LIVE.ready), used: 'after' }));
  await expect(panel.locator('[role="group"][aria-label*="speech model"]')).toHaveCount(0);
  await expect(said()).toHaveText('Chord uses the model you downloaded now.');
});

test('a language neither model writes: the card says so', async () => {
  await open(view(LIVE.none, { unwritten: 'ja' }));
  await expect(card()).toContainText('Neither of Chord’s speech models writes Japanese.');
});

test('Settings: all the languages of the one that has many, by its own button', async () => {
  const all = settings.getByRole('button', { name: 'All 25 languages' });
  await expect(all).toHaveCount(1);
  const list = settings.getByText(/^Bulgarian, Croatian, .+, and Ukrainian\.$/);
  await expect(list).toBeHidden();
  await all.press('Enter');
  await expect(list).toBeVisible();
  await expect(all).toHaveAttribute('aria-expanded', 'true');
  await expect(all).toBeFocused();
  await settings.waitForTimeout(50);
  await all.click();
  await expect(list).toBeHidden();
});

test('Settings: *Remove* asks in its row, with the keyboard on the way back; a double click takes nothing away', async () => {
  await tell(view(LIVE.ready, { states: { live: LIVE.ready, after: LIVE.ready } }));
  const way = settings.locator('[data-still]').filter({ has: settings.getByRole('radio', { name: 'Shows words as you talk' }) });
  await did();
  await settings.waitForTimeout(600);
  await way.getByRole('button', { name: /^Remove/ }).dblclick();
  await expect(way.getByRole('status')).toHaveText('Remove it? Getting it back is a 660 MB download.');
  await expect(way.getByRole('button', { name: /^Keep it/ })).toBeFocused();
  expect(await did()).toEqual([]);
  await settings.waitForTimeout(600);
  await way.getByRole('button', { name: /^Keep it/ }).click();
  await expect(way.getByRole('button', { name: /^Remove:/ })).toBeFocused();
  await expect(way.getByRole('status')).toHaveText('');
  await settings.waitForTimeout(600);
  await way.getByRole('button', { name: /^Remove:/ }).click();
  await settings.waitForTimeout(600);
  await way.getByRole('button', { name: /^Remove it/ }).click();
  expect(await did()).toEqual(['remove live']);
  await expect(way.getByRole('button', { name: /^Download/ })).toBeFocused();
});

test('Settings: one is removed while the other is fetched: *Download* is off, and the keyboard is on that way’s own choice', async () => {
  const way = settings.locator('[data-still]').filter({ has: settings.getByRole('radio', { name: 'Shows words as you talk' }) });
  for (const [from, first] of [[LIVE.ready, /^Remove:/], [LIVE.stopped, null]] as const) {
    await tell(view(from, { states: { live: from, after: LIVE.fetching } }));
    await settings.waitForTimeout(600);
    await did();
    if (first) {
      await way.getByRole('button', { name: first }).press('Enter');
      await settings.waitForTimeout(600);
    }
    await way.getByRole('button', { name: /^Remove it/ }).press('Enter');
    await expect(way.getByRole('button', { name: /^Download/ })).toBeDisabled();
    await expect(way.getByRole('radio')).toBeFocused();
    expect(await did()).toEqual([first ? 'remove live' : 'cancel live']);
  }
  // It goes off under the keyboard, with no press here: the other one was asked for in a window, or you dictate there.
  for (const [from, label, next] of [
    [view(LIVE.none), /^Download/, view(LIVE.none, { states: { live: LIVE.none, after: LIVE.fetching } })],
    [view(LIVE.ready), /^Remove:/, view(LIVE.ready, { writing: 'live' })],
  ] as const) {
    await tell(from);
    await way.getByRole('button', { name: label }).focus();
    await tell(next);
    await expect(way.getByRole('button', { name: label })).toBeDisabled();
    await expect(way.getByRole('radio')).toBeFocused();
  }
  // Somewhere else, it stays there.
  await tell(view(LIVE.none));
  await way.getByRole('button', { name: 'NVIDIA’s license' }).focus();
  await tell(view(LIVE.none, { states: { live: LIVE.none, after: LIVE.fetching } }));
  await expect(way.getByRole('button', { name: /^Download/ })).toBeDisabled();
  await expect(way.getByRole('button', { name: 'NVIDIA’s license' })).toBeFocused();
  // You pressed something in a row, and then clicked where there's nothing: what comes there brings the keyboard nowhere. With it there, it does.
  for (const clicked of [true, false]) {
    await tell(view(LIVE.ready));
    await settings.waitForTimeout(600);
    await way.getByRole('button', { name: /^Remove:/ }).click();
    await expect(way.getByRole('button', { name: /^Keep it/ })).toBeFocused();
    await settings.waitForTimeout(600);
    await way.getByRole('button', { name: /^Keep it/ }).click();
    await expect(way.getByRole('button', { name: /^Remove:/ })).toBeFocused();
    if (clicked) await settings.getByRole('heading', { name: 'Dictation' }).click();
    if (clicked) await settings.evaluate(() => (document.activeElement as HTMLElement).blur());
    await tell(view(LIVE.damaged));
    await expect(way.getByRole('button', { name: /^Download again/ })).toBeVisible();
    await settings.waitForTimeout(100);
    expect([clicked, await settings.evaluate(() => document.activeElement === document.body)]).toEqual([clicked, clicked]);
  }
});

test('little memory is said before the download, with what it needs; *Download* says how much it is and what it accepts', async () => {
  await open(view(LIVE.none, { short: 1.6e9 }));
  await expect(card()).toContainText('This computer doesn’t have enough free memory to dictate right now. It needs 1.6 GB.');
  const download = card().getByRole('button', { name: 'Download' });
  await expect(download).toHaveAccessibleDescription(/660 MB download from Hugging Face.*By downloading it you accept NVIDIA’s license/);
  await open(view(LIVE.none));
  await expect(card()).not.toContainText('free memory');
});

test('in its first half second *Download* looks it', async () => {
  await open(view(LIVE.none));
  await box.focus();
  await shell.keyboard.press('Escape');
  await shell.waitForTimeout(550);
  await microphone().click();
  const download = card().getByRole('button', { name: 'Download' });
  await expect(download).toHaveAttribute('aria-disabled', 'true', { timeout: 400 });
  await expect(download).not.toHaveAttribute('aria-disabled');
});

test('a long message gives way to the card, and the card to one line of it', async () => {
  await app.evaluate(({ BaseWindow }) => BaseWindow.getAllWindows()[0]!.setContentSize(1000, 480));
  await open(view(LIVE.none));
  await box.fill(Array.from({ length: 120 }, (_, i) => `word${i}`).join(' '));
  const at = async (what: Locator) => (await what.boundingBox())!;
  const [whole, own, line] = [await at(panel), await at(card()), await at(box)];
  expect(line.y + line.height).toBeLessThanOrEqual(whole.y + whole.height);
  expect(line.height).toBeGreaterThan(20);
  // All of the card, while there's more than a line of the message.
  expect(await card().evaluate((el) => [...el.children].every((part) => part.scrollHeight <= part.clientHeight + 1))).toBe(true);
  for (const name of ['Download', 'Not now', 'NVIDIA’s license']) {
    const part = await at(card().getByRole('button', { name }));
    expect([name, part.y >= own.y, part.y + part.height <= own.y + own.height]).toEqual([name, true, true]);
  }
});
