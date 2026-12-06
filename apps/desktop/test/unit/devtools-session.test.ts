/**
 * #923: DevTools load in Chord's DevTools session, never a profile's: an extension's `devtools_page` loads in the session
 * its DevTools are in. A tab's do (devtools.ts DevTools.show); so do any other page's (toggleDevtoolsWindow): Peek's, a
 * mini window's, a popup's, an extension's window's, and Inspect there. No other page's DevTools open Electron's own.
 */
import { readFileSync } from 'node:fs';
import { EventEmitter } from 'node:events';
import { join } from 'node:path';
import { DEFAULT_PROFILE, profilePartition } from '@chord/core';
import { describe, expect, it, vi } from 'vitest';

const made = vi.hoisted(() => ({ views: [] as { webPreferences: { session: unknown } }[], calls: [] as string[] }));
vi.mock('electron', () => {
  class WebContentsView {
    webContents: EventEmitter;
    constructor(options: { webPreferences: { session: unknown } }) {
      made.views.push(options);
      this.webContents = Object.assign(new EventEmitter(), {
        isDestroyed: () => false,
        setWindowOpenHandler: () => undefined,
        focus: () => undefined,
        close: () => undefined,
      });
    }
    setBackgroundColor() {}
    setBounds() {}
  }
  return { WebContentsView, nativeTheme: {}, screen: {} };
});
vi.mock('../../src/main/own-window', () => ({
  ownWindow: () => {
    let closed = false;
    const window: EventEmitter = Object.assign(new EventEmitter(), {
      isDestroyed: () => closed,
      close: () => {
        closed = true;
        window.emit('closed');
      },
      setTitle: () => undefined,
      getContentBounds: () => ({ width: 960, height: 640 }),
      contentView: { addChildView: () => undefined },
    });
    return window;
  },
}));
vi.mock('../../src/main/platform', () => ({ backgroundHex: () => '#000', platform: 'darwin' }));
vi.mock('../../src/main/window', () => ({ createUiView: () => undefined }));
vi.mock('../../src/main/ipc', () => ({ send: () => undefined }));
vi.mock('../../src/main/control/input', () => ({ isAgentInput: () => false }));
const { devtoolsPartition, toggleDevtoolsWindow } = await import('../../src/main/devtools');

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
  });
  return page;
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
  for (const file of ['browser.ts', 'mini-window.ts', 'peek.ts', 'tabs.ts', 'extension-page.ts']) expect(opens(file), file).toEqual([]);
  const devtools = readFileSync(join(main, 'devtools.ts'), 'utf8');
  // Each openDevTools there comes after the page is pointed at Chord's view.
  const at = [...devtools.matchAll(/\.openDevTools\(/g)].map((m) => m.index!);
  expect(at).toHaveLength(2);
  for (const i of at) expect(i - devtools.lastIndexOf('.setDevToolsWebContents(', i), 'right after setDevToolsWebContents').toBeLessThan(80);
  const menu = readFileSync(join(main, 'context-menu.ts'), 'utf8');
  expect(menu.indexOf('if (web) return;')).toBeGreaterThan(-1);
  expect(menu.indexOf('if (web) return;')).toBeLessThan(menu.indexOf('contents.openDevTools('));
});
