/**
 * Browser's own part of leaving a page with unsaved changes (#144), on its real methods with a store of its own: what's done
 * once you've answered, whatever changed while the card was up. The asking itself is leave-guard.test.ts'; what a command
 * closes, closed-by.test.ts'. And each way out that must ask is held to it, in its source.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { apply, DEFAULT_PROFILE, emptyState, type Command, type State } from '@chord/core';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { code } from './source-code';

const quit = vi.hoisted(() => vi.fn());
vi.mock('electron', () => {
  const any: object = new Proxy(function () {}, { get: (_t, k) => (k === 'then' ? undefined : any), apply: () => any, construct: () => any });
  const app = new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'quit' ? quit : any) });
  return new Proxy({} as Record<string | symbol, unknown>, { get: (_t, k) => (k === 'then' ? undefined : k === 'app' ? app : any), has: () => true });
});
const { Browser } = await import('../../src/main/browser');

const theme = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
/** A page as Browser knows it. */
const pageOf = (id: string) => {
  const page = { id, gone: false, isDestroyed: () => page.gone, focus: vi.fn(), mainFrame: { origin: `https://${id}.example` }, session: { extensions: { getExtension: () => null } } };
  return page;
};
type Page = ReturnType<typeof pageOf>;
interface Ask {
  pages: Page[];
  leave(): void;
  stay(): void;
}

/** Two chords, home and work; a window on home, with three Today tabs and a pinned one. `minds`: the pages that would be lost. */
function setup() {
  let state: State = emptyState();
  let n = 0;
  const dispatch = vi.fn((command: Command) => {
    state = apply(state, command, { now: ++n, newId: () => `n${++n}` }).state;
  });
  for (const id of ['home', 'work']) state = { ...state, chords: { ...state.chords, [id]: { id, profileId: DEFAULT_PROFILE, name: id, icon: '✦', theme, rank: id, createdAt: 0 } } };
  state = { ...state, windows: { w1: { id: 'w1', activeChordId: 'home', activeTab: { home: null }, sidebar: 'docked', sidebarWidth: 248, bounds: null } } };
  const open = (id: string) => dispatch({ t: 'tab.open', windowId: 'w1', url: `https://${id}.example/`, id } as Command);
  for (const id of ['a', 'b', 'c', 'pin']) open(id);
  dispatch({ t: 'tab.pin', nodeId: 'pin' });
  dispatch.mockClear();
  const pages = new Map(['a', 'b', 'c', 'pin', 'peek'].map((id) => [id, pageOf(id)]));
  const minds = new Set<Page>();
  const asks: Ask[] = [];
  let cleared: Page[] = [];
  const leaveGuard = {
    used: () => [...pages.values()].filter((p) => !p.gone),
    free: (which: Iterable<Page>, again: () => void, _from?: unknown, stayed?: () => void) => {
      const lost = [...which].filter((p) => minds.has(p) && !cleared.includes(p));
      if (lost.length === 0) return true;
      const leave = () => {
        cleared = lost;
        again();
        cleared = [];
      };
      asks.push({ pages: lost, leave, stay: () => stayed?.() });
      return false;
    },
  };
  const window = { isDestroyed: () => false, isMinimized: () => false, isFocused: () => true, close: vi.fn(), focus: vi.fn() };
  const w = { id: 'w1', window, isPrivate: false, toast: vi.fn(), peekContents: null as Page | null, paneContents: [pages.get('a')!], closeOverlay: vi.fn(), focusSource: () => 'page', activeTabContents: pages.get('a')! };
  const self = Object.assign(Object.create(Browser.prototype) as object, {
    store: {
      get state() {
        return state;
      },
      dispatch,
    },
    leaveGuard,
    windows: new Map([['w1', w]]),
    lastWindowId: 'w1',
    minis: { count: 0, windowFor: () => undefined },
    popupOpener: new WeakMap(),
    ownWindows: new WeakMap(),
    quitting: false,
    mayGoUntil: 0,
    controlUps: 0,
    recent: null,
    peeks: { contents: () => w.peekContents, close: vi.fn(() => void (w.peekContents = null)) },
    tabs: { nodeFor: (p: Page) => (p.id === 'peek' ? undefined : p.id) },
    readers: { pageOf: () => undefined, leave: vi.fn() },
    options: { adBlocking: { profileOf: () => DEFAULT_PROFILE } },
    pageDialogs: { askToLeave: vi.fn() },
    pageIn: () => pages.get('a'),
  });
  return { self, w, pages, minds, asks, dispatch, state: () => state, page: (id: string) => pages.get(id)! };
}
let t: ReturnType<typeof setup>;
const call = <T>(method: string, ...args: unknown[]): T => (Browser.prototype as unknown as Record<string, (...a: unknown[]) => T>)[method]!.call(t.self, ...args);
beforeEach(() => {
  quit.mockClear();
  t = setup();
});

describe('what’s done once you leave', () => {
  it('the last window’s close is Chord’s quit, though a window has opened for the card meanwhile', () => {
    t.minds.add(t.page('b'));
    expect(call('mayCloseWindow', t.w)).toBe(process.platform === 'darwin');
    if (process.platform === 'darwin') return;
    (t.self as { windows: Map<string, unknown> }).windows.set('w2', {});
    t.asks[0]!.leave();
    expect(quit).toHaveBeenCalledTimes(1);
    expect(t.w.window.close).not.toHaveBeenCalled();
  });

  it('Clear clears what it was asked to: not a tab you’ve opened since, pinned since, or another chord’s', () => {
    t.minds.add(t.page('b'));
    call('clearToday', t.w);
    expect(t.dispatch).not.toHaveBeenCalled();
    t.dispatch({ t: 'tab.open', windowId: 'w1', url: 'https://later.example/', id: 'later' } as Command);
    t.dispatch({ t: 'tab.pin', nodeId: 'c' });
    t.dispatch({ t: 'chord.activate', windowId: 'w1', chordId: 'work' });
    t.dispatch({ t: 'tab.open', windowId: 'w1', url: 'https://elsewhere.example/', id: 'elsewhere' } as Command);
    t.dispatch.mockClear();
    t.asks[0]!.leave();
    expect(t.dispatch.mock.calls.map(([c]) => c)).toEqual([{ t: 'tab.archive', nodeIds: ['b', 'a'], reason: 'cleared' }]);
  });

  it('what waits for an answer hears it: done with what it made, or that you stayed; or what went wrong', async () => {
    const closes: Command[] = [{ t: 'tab.close', windowId: 'w1', nodeId: 'b' }];
    const work = vi.fn(() => 'made');
    await expect(call<Promise<string>>('onceMayDo', closes, work)).resolves.toBe('made');
    t.minds.add(t.page('b'));
    const left = call<Promise<string>>('onceMayDo', closes, work);
    expect(work).toHaveBeenCalledTimes(1);
    t.asks[0]!.leave();
    await expect(left).resolves.toBe('made');
    const stayed = call<Promise<string>>('onceMayDo', closes, work);
    t.asks[1]!.stay();
    await expect(stayed).rejects.toThrow('stays');
    expect(work).toHaveBeenCalledTimes(2);
    t.minds.clear();
    await expect(
      call<Promise<string>>('onceMayDo', closes, () => {
        throw new Error('no tab');
      }),
    ).rejects.toThrow('no tab');
  });

  it.each([
    ['let go while it was asked: it ends on that tab', 1, true],
    ['still held: the next Tab goes on from there', 0, false],
  ])('Ctrl+Tab over a Peek, with Ctrl %s', (_what, ups, ended) => {
    t.w.peekContents = t.page('peek');
    t.minds.add(t.page('peek'));
    // The order it goes round in: the one you're on, then the last you were on.
    t.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: 'a' });
    t.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: 'b' });
    t.dispatch({ t: 'tab.activate', windowId: 'w1', nodeId: 'c' });
    call('runAction', 'tab.recentNext', t.w);
    expect(t.state().windows['w1']!.activeTab['home']).toBe('c');
    (t.self as { controlUps: number }).controlUps += ups;
    t.asks[0]!.leave();
    expect(t.state().windows['w1']!.activeTab['home']).toBe('b');
    expect((t.self as { recent: unknown }).recent === null).toBe(ended);
    // As it goes once its window's Peek is gone.
    t.w.peekContents = null;
    call('runAction', 'tab.recentNext', t.w);
    expect(t.state().windows['w1']!.activeTab['home'], ended ? 'back to the one before' : 'one further').toBe(ended ? 'c' : 'a');
  });
});

describe('where the card comes (askToLeave)', () => {
  const ask = (pages: Page[], answered = vi.fn()) => ({ seen: call<boolean>('askToLeave', () => pages.filter((p) => !p.gone), false, answered, t.w), answered });
  const shownOver = () => (t.self as unknown as { pageDialogs: { askToLeave: ReturnType<typeof vi.fn> } }).pageDialogs.askToLeave.mock.calls.map(([p]) => (p as Page).id);

  it('a page that went, or has another page in its place, while a Peek in the way was asked about is no reason to go on without asking', () => {
    t.w.peekContents = t.page('peek');
    t.minds.add(t.page('peek'));
    const pages = [t.page('b'), t.page('a')];
    const { seen, answered } = ask(pages);
    expect([seen, shownOver()]).toEqual([true, []]);
    t.page('b').gone = true;
    t.asks[0]!.leave();
    expect(answered).not.toHaveBeenCalled();
    expect(shownOver()).toEqual(['a']);
  });

  it('you stay for the Peek: that’s Stay for what it was in the way of', () => {
    t.w.peekContents = t.page('peek');
    t.minds.add(t.page('peek'));
    const { answered } = ask([t.page('a')]);
    t.asks[0]!.stay();
    expect(answered).toHaveBeenCalledExactlyOnceWith(false);
  });

  it('all gone: there’s nothing to ask about', () => {
    t.page('a').gone = true;
    const { seen, answered } = ask([t.page('a')]);
    expect(seen).toBe(true);
    expect(answered).toHaveBeenCalledExactlyOnceWith(true);
    expect(shownOver()).toEqual([]);
  });
});

/* ---------- Each way out asks, in its source ---------- */

const read = (file: string) => code(readFileSync(resolve(import.meta.dirname, '../../src/main', file), 'utf8'));
/** From the first place \`start\` is in the text to the first line that's only \`end\`. */
function part(text: string, start: string, end: string): string {
  const from = text.indexOf(start);
  expect(from, `${start} is there`).toBeGreaterThan(-1);
  return text.slice(from, text.indexOf(`\n${end}`, from));
}

describe('each way out asks before it does anything', () => {
  const browser = read('browser.ts');
  const index = read('index.ts');
  it.each([
    // [what, its source, the question, what comes after it]
    ['a command of yours', part(browser, '  yours(command', '  }'), 'this.mayDo(', 'this.store.dispatch('],
    ['Clear', part(browser, '  private clear(w', '  }'), 'this.mayDo(', 'this.store.dispatch('],
    ['a split’s Close', part(browser, '  private closeTabs(', '  }'), 'this.mayDo(', 'this.store.dispatch('],
    ['Delete folder', part(browser, '  deleteFolder(', '  }'), 'this.mayDo(', 'this.store.dispatch('],
    ['a move to another chord', part(browser, '  moveToChord(', '  }'), 'this.mayDo(', 'this.store.dispatch('],
    ['Delete chord', part(browser, '  private deleteChord(', '  }'), 'this.mayDo(', 'this.store.dispatch('],
    ['Keep sign-ins separate', part(browser, '  setSeparateSignIns(', '  }'), 'this.mayDo(', 'this.store.dispatch('],
    ['a chord’s own proxy', part(browser, '  setChordProxy(', '  }'), 'this.mayDo(', 'this.store.dispatch('],
    ['Esc in a Peek, and a click outside', part(browser, '  closePeek(', '  }'), 'this.leaveGuard.free(', 'this.peeks.close('],
    ['a window’s close', part(browser, "w.window.on('close'", '    });'), 'this.mayCloseWindow(', 'this.player'],
    ['the renderer’s commands', part(index, "handle('cmd:dispatch'", '  });'), 'browser!.yours(', ''],
    ['Settings', part(index, "handle('settings:set'", '  handle('), 'browser!.yours(', ''],
    ['an import’s Undo', part(index, "command.t === 'import.undo'", '    }'), 'browser!.mayDo(', ''],
    ['Restart to update', part(index, "handle('update:restart'", '  });'), 'browser!.mayQuit(', 'updates.restart('],
    ['quitting', part(index, 'const quitting: Quitting = new Quitting({', '  });'), 'browser.mayQuit(', 'browser?.prepareToQuit('],
    ['a mini window’s close', part(read('mini-window.ts'), "this.window.on('close'", '    });'), 'deps.mayClose(', ''],
    ['a mini window’s Open in', part(read('mini-window.ts'), '  promote(contents', '  }'), 'this.deps.mayClose(', 'mini.promoted = true'],
  ])('%s', (_what, source, asks, does) => {
    const at = source.indexOf(asks);
    expect(at, `${asks} is there`).toBeGreaterThan(-1);
    if (does) expect(source.indexOf(does), `${does} comes after it`).toBeGreaterThan(at);
    // Nothing is given to the store behind its back.
    if (asks === 'browser!.yours(') expect(source).not.toContain('store.dispatch(');
  });
});
