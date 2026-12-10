/**
 * #923: DevTools load in Chord's DevTools session, never a profile's: an extension's `devtools_page` loads in the session
 * its DevTools are in. A tab's do (devtools.ts DevTools.show); so do any other page's (toggleDevtoolsWindow): Peek's, a
 * mini window's, a popup's, an extension's window's, and Inspect there. No other page's DevTools open Electron's own.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { DEFAULT_PROFILE, profilePartition } from '@chord/core';
import { describe, expect, it, vi } from 'vitest';

const made = vi.hoisted(() => ({ views: [] as { webPreferences: { session: unknown } }[], contents: [] as unknown[], calls: [] as string[], later: [] as (() => void)[] }));
vi.mock('electron', () => {
  class WebContentsView {
    webContents: EventEmitter;
    constructor(options: { webPreferences: { session: unknown } }) {
      made.views.push(options);
      let gone = false;
      this.webContents = Object.assign(new EventEmitter(), {
        // As Electron's: destroyed later, when it says so.
        isDestroyed: () => gone,
        setWindowOpenHandler: () => undefined,
        focus: () => undefined,
        close: () => undefined,
      });
      this.webContents.once('destroyed', () => (gone = true));
      made.contents.push(this.webContents);
    }
    setBackgroundColor() {}
    setBounds() {}
    setBorderRadius() {}
  }
  return { WebContentsView, nativeTheme: { on: () => undefined, off: () => undefined }, screen: {} };
});
vi.mock('../../src/main/own-window', () => ({
  ownWindow: () => {
    let closed = false;
    const window: EventEmitter = Object.assign(new EventEmitter(), {
      isDestroyed: () => closed,
      // As Electron's: closed later, not before close() returns.
      close: () => {
        if (closed) return;
        closed = true;
        made.later.push(() => window.emit('closed'));
      },
      setTitle: () => undefined,
      getContentBounds: () => ({ width: 960, height: 640 }),
      contentView: { children: [] as unknown[], addChildView: () => undefined, removeChildView: () => undefined },
      setWindowButtonPosition: () => undefined,
      show: () => undefined,
      focus: () => undefined,
    });
    return window;
  },
}));
vi.mock('../../src/main/platform', () => ({
  backgroundHex: () => '#000',
  platform: 'darwin',
  miniWindowChromeOptions: () => ({}),
  onUiScale: () => () => undefined,
  systemInfo: () => ({}),
  titleBarOverlay: () => ({}),
  trafficLightPosition: () => ({ x: 0, y: 0 }),
  uiScale: () => 1,
}));
vi.mock('../../src/main/window', () => ({
  // A DevTools window's bar.
  createUiView: () => ({ webContents: Object.assign(new EventEmitter(), { isDestroyed: () => false, close: () => undefined }), setBounds: () => undefined }),
}));
vi.mock('../../src/main/ipc', () => ({ send: () => undefined }));
vi.mock('../../src/main/control/input', () => ({ isAgentInput: () => false }));
const { closeDevtoolsWindow, DevTools, devtoolsOpen, devtoolsPartition, toggleDevtoolsWindow } = await import('../../src/main/devtools');

describe('DevTools’ partitions are never a profile’s', () => {
  const profiles = [DEFAULT_PROFILE, 'work', 'devtools', 'chord-devtools', 'private-1', 'private-devtools'];
  it.each(profiles)('profile %s', (profileId) => {
    const theirs = profilePartition(profileId);
    expect([devtoolsPartition(null), ...profiles.map(devtoolsPartition)]).not.toContain(theirs);
  });
});

function page() {
  const page = Object.assign(new EventEmitter(), {
    session: { name: 'the profile’s' },
    isDestroyed: () => false,
    // As Electron answers for DevTools in a view of Chord's.
    isDevToolsOpened: () => false,
    setDevToolsWebContents: () => void made.calls.push('set'),
    openDevTools: () => void made.calls.push('open'),
    closeDevTools: () => void made.calls.push('close'),
    inspectElement: (x: number, y: number) => void made.calls.push(`inspect ${x},${y}`),
    devToolsWebContents: { focus: () => undefined },
    getURL: () => 'https://example.com/',
    getTitle: () => 'Example',
  });
  return page;
}

/** The `i`th DevTools page made, gone at last; and what waited for it, run. */
async function destroyed(i: number) {
  (made.contents[i] as EventEmitter).emit('destroyed');
  await new Promise((done) => setImmediate(done));
}

describe('a page that isn’t a tab’s (toggleDevtoolsWindow)', () => {
  it('opens them in the session it’s given, into Chord’s view, never the page’s own; again, closes them', () => {
    made.views = [];
    made.calls = [];
    const tools = { name: 'Chord’s DevTools session' };
    const p = page();
    toggleDevtoolsWindow(p as never, tools as never);
    expect(made.views.map((v) => v.webPreferences.session)).toEqual([tools]);
    expect(made.calls).toEqual(['set', 'open']);
    toggleDevtoolsWindow(p as never, tools as never);
    expect(made.calls).toEqual(['set', 'open', 'close']);
  });

  it('closed at once (closeDevtoolsWindow): its DevTools closed now, and its window’s closing later closes nothing else (r3, S1)', async () => {
    made.views = [];
    made.contents = [];
    made.calls = [];
    const p = page();
    toggleDevtoolsWindow(p as never, {} as never);
    expect(devtoolsOpen(p as never)).toBe(true);
    // The window's own close, which Electron does later, is held back here: as a slow one would be.
    expect(closeDevtoolsWindow(p as never)).toBe(made.contents[0]);
    expect(made.calls).toEqual(['set', 'open', 'close']);
    expect(devtoolsOpen(p as never)).toBe(false);
    // DevTools opened next on the page, once the old ones are gone; then the old window's \`closed\` comes: nothing of theirs is closed.
    made.calls = [];
    toggleDevtoolsWindow(p as never, {} as never);
    await destroyed(0);
    for (const late of made.later.splice(0)) late();
    expect(made.calls).toEqual(['set', 'open']);
    expect(devtoolsOpen(p as never)).toBe(true);
  });

  it('F12 to close, then F12 at once (r4, N2): opened once the old ones are gone; Inspect meanwhile, the latest element shown then', async () => {
    made.views = [];
    made.contents = [];
    made.calls = [];
    const p = page();
    toggleDevtoolsWindow(p as never, {} as never);
    toggleDevtoolsWindow(p as never, {} as never);
    made.calls = [];
    toggleDevtoolsWindow(p as never, {} as never);
    toggleDevtoolsWindow(p as never, {} as never, { x: 1, y: 2 });
    // Inspect keeps them on their way.
    expect(devtoolsOpen(p as never, true)).toBe(true);
    toggleDevtoolsWindow(p as never, {} as never, { x: 5, y: 6 });
    // On their way: counted so by a popup as you look away, not by what holds its loads (r5, N2).
    expect([made.views.length, made.calls, devtoolsOpen(p as never, true), devtoolsOpen(p as never)]).toEqual([1, [], true, false]);
    await destroyed(0);
    expect([made.views.length, made.calls]).toEqual([2, ['set', 'open', 'inspect 5,6']]);
    // F12 once more: closed, and nothing left on its way (r5 Fable, S2).
    toggleDevtoolsWindow(p as never, {} as never);
    expect([devtoolsOpen(p as never), devtoolsOpen(p as never, true)]).toEqual([false, false]);
  });

  it('F12 again while they’re on their way: closed before they open, Inspect asked before it or not (r5, N1)', async () => {
    for (const inspect of [undefined, { x: 3, y: 4 }]) {
      made.views = [];
      made.contents = [];
      made.calls = [];
      const p = page();
      toggleDevtoolsWindow(p as never, {} as never);
      toggleDevtoolsWindow(p as never, {} as never);
      made.calls = [];
      toggleDevtoolsWindow(p as never, {} as never, inspect);
      toggleDevtoolsWindow(p as never, {} as never);
      expect(devtoolsOpen(p as never, true)).toBe(false);
      await destroyed(0);
      expect([made.views.length, made.calls]).toEqual([1, []]);
    }
  });

  it('on their way, then closed (closeDevtoolsWindow): never opened', async () => {
    made.views = [];
    made.contents = [];
    made.calls = [];
    const p = page();
    toggleDevtoolsWindow(p as never, {} as never);
    toggleDevtoolsWindow(p as never, {} as never);
    toggleDevtoolsWindow(p as never, {} as never);
    made.calls = [];
    closeDevtoolsWindow(p as never);
    expect(devtoolsOpen(p as never)).toBe(false);
    await destroyed(0);
    expect([made.views.length, made.calls]).toEqual([1, []]);
  });

  it('Inspect: opened there, and the element shown; open already, only shown', () => {
    made.views = [];
    made.calls = [];
    const p = page();
    toggleDevtoolsWindow(p as never, {} as never, { x: 3, y: 4 });
    toggleDevtoolsWindow(p as never, {} as never, { x: 5, y: 6 });
    expect([made.views.length, made.calls]).toEqual([1, ['set', 'open', 'inspect 3,4', 'inspect 5,6']]);
  });
});

it('no page’s DevTools open anywhere but a view Chord made, but Chord’s UI’s (context-menu.ts, never a web page’s)', () => {
  const main = join(__dirname, '../../src/main');
  const opens = (file: string) => readFileSync(join(main, file), 'utf8').split('\n').filter((line) => /\.openDevTools\(|\.inspectElement\(/.test(line));
  // Every file of main's, but these two (r3, N3).
  const files = (readdirSync(main, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts') && !['devtools.ts', 'context-menu.ts'].includes(f));
  expect(files.length).toBeGreaterThan(100);
  for (const file of files) expect(opens(file), file).toEqual([]);
  const devtools = readFileSync(join(main, 'devtools.ts'), 'utf8');
  // Each openDevTools there comes after the page is pointed at Chord's view.
  const at = [...devtools.matchAll(/\.openDevTools\(/g)].map((m) => m.index!);
  expect(at).toHaveLength(2);
  for (const i of at) expect(i - devtools.lastIndexOf('.setDevToolsWebContents(', i), 'right after setDevToolsWebContents').toBeLessThan(80);
  const menu = readFileSync(join(main, 'context-menu.ts'), 'utf8');
  expect(menu.indexOf('if (web) return;')).toBeGreaterThan(-1);
  expect(menu.indexOf('if (web) return;')).toBeLessThan(menu.indexOf('contents.openDevTools('));
});

it('what asks whether a page’s DevTools are open counts those in a window of Chord’s; a popup closing closes its DevTools window (r4, S3)', () => {
  const read = (file: string) => readFileSync(join(__dirname, '../../src/main', file), 'utf8');
  const popup = read('extensions/popup.ts');
  const index = read('extensions/index.ts');
  // A popup's and an extension's window's loads, and a popup's closing as you look away.
  expect(popup).toContain('onlyOwnLoads(contents, { on: () => !devtoolsOpen(contents) });');
  // Kept open for DevTools on their way too; loads only for those open (r5, N2).
  expect(popup).toContain("if ((this.host.window.isFocused() || BaseWindow.getFocusedWindow() !== null) && !devtoolsOpen(contents, true)) this.close('blur');");
  expect(index).toContain('onlyOwnLoads(win.webContents, { on: () => !devtoolsOpen(win.webContents) });');
  expect(popup).toMatch(/if \(contents\) \{\n\s+closeDevtoolsWindow\(contents\);/);
  for (const file of ['extensions/popup.ts', 'extensions/index.ts']) expect(read(file).match(/devtoolsOpen\(/g)?.length, file).toBe(file.endsWith('popup.ts') ? 2 : 1);
});

describe('a tab’s DevTools while its DevTools window’s are going (DevTools.show, #923 r4)', () => {
  const tabsDevtools = (p: ReturnType<typeof page>) =>
    new DevTools({
      page: () => p as never,
      sessionFor: () => ({}) as never,
      uiSession: {} as never,
      settings: () => ({ window: false, side: 'right' }) as never,
      remember: () => undefined,
      changed: () => undefined,
      nearBounds: () => undefined,
      wire: () => undefined,
      openUrl: () => undefined,
      reveal: () => undefined,
    });
  /** The page's DevTools window's view, gone at last. */
  const gone = async () => {
    for (const late of made.later.splice(0)) late();
    await destroyed(0);
  };

  it('they open once those are gone; F12 again meanwhile opens nothing more', async () => {
    made.contents = [];
    made.views = [];
    made.calls = [];
    const p = page();
    toggleDevtoolsWindow(p as never, {} as never);
    const tools = tabsDevtools(p);
    made.calls = [];
    expect(tools.show('n1')).toBe(true);
    expect(tools.show('n1')).toBe(true);
    tools.toggle('n1');
    expect(made.calls).toEqual(['close']);
    await gone();
    expect(made.calls).toEqual(['close', 'set', 'open']);
    expect(tools.placeOf('n1')).toBe('docked');
  });

  it('Inspect meanwhile: nothing thrown, and the element shown once they’re open', async () => {
    made.contents = [];
    made.views = [];
    made.calls = [];
    const p = page();
    toggleDevtoolsWindow(p as never, {} as never);
    const tools = tabsDevtools(p);
    made.calls = [];
    expect(() => tools.inspect('n1', 7, 8)).not.toThrow();
    expect(made.calls).toEqual(['close']);
    await gone();
    expect(made.calls).toEqual(['close', 'set', 'open', 'inspect 7,8']);
  });

  it('Inspect meanwhile, then F12: the element still shown, and opened once', async () => {
    made.contents = [];
    made.views = [];
    made.calls = [];
    const p = page();
    toggleDevtoolsWindow(p as never, {} as never);
    const tools = tabsDevtools(p);
    made.calls = [];
    tools.inspect('n1', 7, 8);
    tools.toggle('n1');
    await gone();
    expect([made.views.length, made.calls]).toEqual([2, ['close', 'set', 'open', 'inspect 7,8']]);
  });

  it('a tab’s own, closed and opened again at once (F12 twice): opened once the old ones are gone (r5 Fable, S1)', async () => {
    made.contents = [];
    made.views = [];
    made.calls = [];
    const p = page();
    const tools = tabsDevtools(p);
    tools.show('n1');
    made.calls = [];
    tools.toggle('n1');
    tools.toggle('n1');
    tools.toggle('n1');
    expect([made.views.length, made.calls, tools.placeOf('n1')]).toEqual([1, ['close'], null]);
    await destroyed(0);
    expect([made.views.length, made.calls, tools.placeOf('n1')]).toEqual([2, ['close', 'set', 'open'], 'docked']);
  });

  it('asked for in a window of their own meanwhile: opened there (r5 Fable, N3)', async () => {
    made.contents = [];
    made.views = [];
    made.calls = [];
    const p = page();
    toggleDevtoolsWindow(p as never, {} as never);
    const tools = tabsDevtools(p);
    expect(tools.show('n1', 'window')).toBe(true);
    await gone();
    expect(tools.placeOf('n1')).toBe('window');
  });

  it('its DevTools window closed already (F12 there), its DevTools not yet gone: they open once those are', async () => {
    made.contents = [];
    made.views = [];
    made.calls = [];
    const p = page();
    toggleDevtoolsWindow(p as never, {} as never);
    toggleDevtoolsWindow(p as never, {} as never);
    const tools = tabsDevtools(p);
    made.calls = [];
    expect(tools.show('n1')).toBe(true);
    expect([made.calls, tools.placeOf('n1')]).toEqual([[], null]);
    await gone();
    expect([made.calls, tools.placeOf('n1')]).toEqual([['set', 'open'], 'docked']);
  });
});
