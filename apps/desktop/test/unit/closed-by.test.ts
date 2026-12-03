/**
 * Which of your pages a command would close (main/closed-by.ts), held against the store's own reducer: done for real, the
 * pages it takes are those the answer named, no more and no fewer (#144). And every place in main that closes a page
 * without asking, with why it needn't.
 */
import { readdirSync, readFileSync, type Dirent } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { apply, DEFAULT_PROFILE, emptyState, proxyFor, sameProxy, type Command, type ProxySettings, type State } from '@chord/core';
import { describe, expect, it } from 'vitest';
import { closedBy, CLOSES, type UsedPage } from '../../src/main/closed-by';
import { code } from './source-code';

const theme = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
const proxy: ProxySettings = { mode: 'none', server: null, pac: null };

/**
 * Three chords: home (a pinned tab, a folder with a tab, two Today tabs, two in a split, one asleep), work (its own sign-ins)
 * and errands. Two windows, on home and on work; a Peek over the first. Every tab but the one asleep has a page you've used.
 */
function setup() {
  let state: State = emptyState();
  let n = 0;
  const newId = () => `id${++n}`;
  const run = (command: Command) => {
    const result = apply(state, command, { now: ++n, newId });
    state = result.state;
    return result.effects;
  };
  for (const [id, profileId] of [['home', DEFAULT_PROFILE], ['work', 'p-work'], ['errands', DEFAULT_PROFILE]] as const) {
    state = { ...state, chords: { ...state.chords, [id]: { id, profileId, name: id, icon: '✦', theme, rank: id, createdAt: 0 } } };
  }
  const window = (id: string, chordId: string) => ({ id, activeChordId: chordId, activeTab: { [chordId]: null }, sidebar: 'docked' as const, sidebarWidth: 248, bounds: null });
  state = { ...state, windows: { w1: window('w1', 'home'), w2: window('w2', 'work') } };
  const open = (id: string, windowId: string) => run({ t: 'tab.open', windowId, url: `https://${id}.example/`, id } as Command);
  for (const id of ['pinned', 'inside', 'today', 'left', 'right', 'asleep', 'shown']) open(id, 'w1');
  for (const id of ['job', 'task']) open(id, 'w2');
  run({ t: 'tab.pin', nodeId: 'pinned' });
  run({ t: 'folder.create', folderId: 'folder', chordId: 'home', title: 'Folder', tabId: 'inside' });
  run({ t: 'split.add', windowId: 'w1', withId: 'left', nodeId: 'right' });
  run({ t: 'tab.activate', windowId: 'w1', nodeId: 'shown' });
  run({ t: 'tab.sleep', nodeId: 'asleep' });
  const tabs = ['pinned', 'inside', 'today', 'left', 'right', 'shown', 'job', 'task'];
  const used: UsedPage<string>[] = [
    ...tabs.map((id) => ({ page: id, nodeId: id, profileId: ['job', 'task'].includes(id) ? 'p-work' : DEFAULT_PROFILE })),
    { page: 'peek', peekOf: 'w1', profileId: DEFAULT_PROFILE },
    // A mini window's and a popup's: no command names them; only their sign-ins' proxy does.
    { page: 'mini', profileId: 'p-work' },
  ];
  return { state: () => state, run, used, newId };
}
const all = ['pinned', 'inside', 'today', 'left', 'right', 'shown', 'peek'];

const rows: [string, (t: ReturnType<typeof setup>) => Command[], string[]][] = [
  ['close a tab', () => [{ t: 'tab.close', windowId: 'w1', nodeId: 'today' }], ['today']],
  ['close the one on screen: another shows, and its Peek goes', () => [{ t: 'tab.close', windowId: 'w1', nodeId: 'shown' }], ['shown', 'peek']],
  ['close a pinned tab: it sleeps', () => [{ t: 'tab.close', windowId: 'w1', nodeId: 'pinned' }], ['pinned']],
  ['close a tab that’s asleep', () => [{ t: 'tab.close', windowId: 'w1', nodeId: 'asleep' }], []],
  ['close a split, pane by pane', () => ['left', 'right'].map((nodeId) => ({ t: 'tab.close', windowId: 'w1', nodeId })), ['left', 'right']],
  ['clear Today', () => [{ t: 'tab.archive', nodeIds: ['today', 'asleep'], reason: 'cleared' }], ['today']],
  ['put one to sleep', () => [{ t: 'tab.sleep', nodeId: 'today' }], ['today']],
  ['delete a folder', () => [{ t: 'folder.delete', nodeId: 'folder' }], ['inside']],
  ['delete a chord', () => [{ t: 'chord.delete', chordId: 'work' }], ['job', 'task']],
  ['move a tab to the same sign-ins: its page goes with it', () => [{ t: 'node.moveToChord', nodeId: 'today', chordId: 'errands' }], []],
  ['move a tab to other sign-ins', () => [{ t: 'node.moveToChord', nodeId: 'today', chordId: 'work' }], ['today']],
  ['sign-ins of its own', () => [{ t: 'chord.profile', chordId: 'home', profileId: 'p-new' }], all],
  ['sign-ins shared again', () => [{ t: 'chord.profile', chordId: 'work', profileId: DEFAULT_PROFILE }], ['job', 'task']],
  ['a proxy for the chord with its own sign-ins: every page on them, mini windows too', () => [{ t: 'chord.proxy', chordId: 'work', proxy }], ['job', 'task', 'mini']],
  ['the proxy for every chord', () => [{ t: 'settings.set', settings: { proxy } }], [...all, 'job', 'task', 'mini']],
  ['delete a chord with a proxy of its own: a mini window on its sign-ins goes too', (t) => (t.run({ t: 'chord.proxy', chordId: 'work', proxy }), [{ t: 'chord.delete', chordId: 'work' }]), ['job', 'task', 'mini']],
  ['the same proxy again', () => [{ t: 'settings.set', settings: { proxy: emptyState().settings.proxy } }], []],
  ['any other setting', () => [{ t: 'settings.set', settings: { sleepTabs: false } }], []],
  ['Chord’s own page in a tab’s place', () => [{ t: 'tab.navigate', nodeId: 'today', url: 'chord://archive' }], ['today']],
  ['an address typed: the page is asked as it loads', () => [{ t: 'tab.navigate', nodeId: 'today', url: 'https://else.example/' }], []],
  ['another tab, over a Peek', () => [{ t: 'tab.activate', windowId: 'w1', nodeId: 'today' }], ['peek']],
  ['another tab, in the other window', () => [{ t: 'tab.activate', windowId: 'w2', nodeId: 'job' }], []],
  ['another chord, over a Peek', () => [{ t: 'chord.activate', windowId: 'w1', chordId: 'errands' }], ['peek']],
  ['mute one', () => [{ t: 'tab.mute', nodeId: 'today', muted: true }], []],
];

describe('what a command would close (closedBy)', () => {
  it.each(rows)('%s', (_what, commandsOf, gone) => {
    const t = setup();
    const commands = commandsOf(t);
    const before = t.state();
    const answer = closedBy(t.state(), commands, t.used, t.newId);
    expect([...answer].sort()).toEqual([...gone].sort());
    expect(t.state(), 'nothing is done yet').toBe(before);
    // And done for real: the same, as Browser acts on what the store says (runEffects, reroutePages).
    const went = new Set<string>();
    for (const command of commands) {
      const was = t.state();
      for (const effect of t.run(command)) {
        for (const u of t.used) {
          if ((effect.e === 'view.destroy' || effect.e === 'view.sleep') && u.nodeId === effect.nodeId) went.add(u.page);
          if (effect.e === 'view.show' && u.peekOf === effect.windowId) went.add(u.page);
          if (effect.e === 'view.navigate' && effect.url.startsWith('chord:') && u.nodeId === effect.nodeId) went.add(u.page);
        }
      }
      for (const u of t.used) if (!sameProxy(proxyFor(was, u.profileId ?? null), proxyFor(t.state(), u.profileId ?? null))) went.add(u.page);
    }
    expect([...went].sort()).toEqual([...gone].sort());
  });

  it('a deleted chord’s Undo brings its proxy back: a mini window opened on its sign-ins meanwhile goes', () => {
    const t = setup();
    t.run({ t: 'chord.proxy', chordId: 'work', proxy });
    t.run({ t: 'chord.delete', chordId: 'work' });
    const mini = t.used.filter((u) => u.page === 'mini');
    expect(closedBy(t.state(), [{ t: 'chord.restore', windowId: 'w1', chordId: 'work' }], mini, t.newId)).toEqual(['mini']);
  });

  it('an import taken back: the tabs it brought, with what you’ve changed in them', () => {
    const t = setup();
    const node = { ...Object.values(t.state().nodes).flatMap((b) => Object.values(b)).find((x) => x.id === 'today')!, id: 'brought', rank: 'zz' };
    t.run({ t: 'import.add', importId: 'i1', nodes: [node] } as Command);
    t.run({ t: 'tab.activate', windowId: 'w1', nodeId: 'brought' });
    t.run({ t: 'tab.live', nodeId: 'brought', live: { loading: false } });
    const used = [...t.used, { page: 'brought', nodeId: 'brought', profileId: DEFAULT_PROFILE }];
    expect(closedBy(t.state(), [{ t: 'import.undo', importId: 'i1' }], used, t.newId)).toContain('brought');
  });

  it('each command that can close a tab’s page is one it tries, whatever Peeks there are', () => {
    const tried = new Set<string>();
    for (const [, commandsOf, gone] of rows) {
      const t = setup();
      const commands = commandsOf(t);
      // With no Peek, only the commands it knows are tried: so a row that closes a tab must be one of those.
      const used = t.used.filter((u) => !u.peekOf);
      expect(closedBy(t.state(), commands, used, t.newId).sort()).toEqual(gone.filter((id) => id !== 'peek').sort());
      for (const { t: name } of commands) if (gone.some((id) => id !== 'peek')) tried.add(name);
    }
    // Every one of them has a row (window.close: a private window's, asked as it closes; import.undo above).
    expect([...CLOSES].filter((name) => !tried.has(name)).sort()).toEqual(['import.undo', 'window.close']);
  });
});

/* ---------- Every place that closes a page by itself ---------- */

const MAIN = resolve(import.meta.dirname, '../../src/main');
const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e: Dirent) => (e.isDirectory() ? files(join(dir, e.name)) : e.name.endsWith('.ts') ? [join(dir, e.name)] : []));
const found = (what: RegExp) => {
  const out: Record<string, string[]> = {};
  for (const file of files(MAIN)) {
    const seen = [...code(readFileSync(file, 'utf8')).matchAll(what)].map((m) => m[1]!);
    if (seen.length > 0) out[relative(MAIN, file).replaceAll('\\', '/')] = seen;
  }
  return out;
};
const listed = (rowsOf: Record<string, [string, string][]>) => {
  for (const list of Object.values(rowsOf)) for (const [, why] of list) expect(why.length).toBeGreaterThan(15);
  return Object.fromEntries(Object.entries(rowsOf).map(([file, list]) => [file, list.map(([what]) => what)]));
};

describe('every place in main that closes a page is listed, with why it needn’t ask (Browser.yours and mayDo do)', () => {
  it('commands given to the store with no question', () => {
    const names = [...CLOSES].filter((name) => name !== 'tab.navigate').map((name) => name.replace('.', '\\.'));
    expect(found(new RegExp(`dispatch\\(\\s*\\{\\s*t: '(${names.join('|')})'`, 'g'))).toEqual(
      listed({
        'browser.ts': [
          ['tab.close', 'Safe Browsing’s Back to safety, with nothing to go back to: a flagged page is never kept'],
          ['window.close', 'a window that was remembered but isn’t open: it has no page'],
          ['window.close', 'a private window that closed: asked as it closed (mayCloseWindow)'],
          ['window.close', 'a window that closed: its tabs stay'],
          ['tab.sleep', 'a page Chord can’t let go on (remakeStuck): it answers nothing any more'],
          ['tab.close', 'an agent’s tab, from its menu: it always leaves without asking (S18)'],
          ['folder.delete', 'asked just before (mayDo)'],
          ['node.moveToChord', 'asked just before (mayDo)'],
          ['chord.delete', 'asked just before (mayDo)'],
          ['tab.sleep', 'holdTabs: a session whose route changed or failed (below)'],
        ],
        'extensions/index.ts': [['tab.close', 'its dispatch is Browser.yours: asked there, as chrome.tabs.remove is in Chrome']],
        'idle.ts': [
          ['tab.archive', 'a tab nobody used for hours: never asked, which would give its page a click; one you stayed in is kept'],
          ['tab.sleep', 'a tab nobody used for a while: the same'],
        ],
        'import-file.ts': [['import.undo', 'in parts, once its Undo was let by (index.ts)']],
        'import.ts': [['import.undo', 'in parts, once its Undo was let by (index.ts)']],
        'index.ts': [
          ['chord.delete', 'a test hook (CHORD_E2E)'],
          ['chord.delete', 'the perf run’s own (CHORD_PERF)'],
        ],
        'tabs.ts': [['tab.close', 'a page that closed itself: it’s gone already']],
      }),
    );
  });

  it('pages closed straight away', () => {
    expect(found(/\b((?:tabs|peeks|minis)\.(?:sleep|destroy|destroyAll|closeFloating|closeFloatingIn|close|forget|closeIn|closeAll)|this\.(?:closePagesIn|holdTabs))\(/g)).toEqual(
      listed({
        'browser.ts': [
          ['peeks.forget', 'its window closed: asked as it closed (mayCloseWindow)'],
          ['tabs.destroyAll', 'the last window closed: asked as it closed (mayQuit)'],
          ['peeks.close', 'another tab shows there: the command that did it was asked about, or wasn’t yours (a stated limit)'],
          ['tabs.destroy', 'what the store says: the command was asked about'],
          ['tabs.sleep', 'what the store says: the command was asked about'],
          ['peeks.close', 'closePeek: asked just before'],
          ['peeks.close', 'a card for another page needs its place: asked just before if it’s used (askToLeave)'],
          ['tabs.sleep', 'a page Chord can’t let go on (remakeStuck): it answers nothing any more'],
          ['peeks.close', 'a link of that Peek’s own, in front of it: a stated limit'],
          ['tabs.closeFloating', 'promoteMini with other sign-ins: asked before (mini-window.ts’ promote)'],
          ['peeks.close', 'Safe Browsing’s: a flagged page is never kept'],
          ['peeks.close', 'a held download’s list, from Chord’s own card: a stated limit'],
          ['this.closePagesIn', 'a proxy that failed: no page may go on past it'],
          ['this.closePagesIn', 'a proxy that changed: yours was asked about (closedBy)'],
          ['peeks.close', 'closePagesIn: a proxy that failed or changed'],
          ['minis.closeIn', 'closePagesIn: a proxy that failed or changed'],
          ['tabs.closeFloatingIn', 'closePagesIn: a proxy that failed or changed'],
          ['this.holdTabs', 'closePagesIn: a proxy that failed or changed'],
          ['tabs.sleep', 'holdTabs: a proxy that failed or changed'],
          ['tabs.sleep', 'holdTabs: a proxy that failed or changed'],
          ['peeks.close', 'runAction: asked first (ENDS_PEEK)'],
          ['peeks.close', 'runAction: asked first (ENDS_PEEK)'],
          ['peeks.close', 'runAction: asked first (ENDS_PEEK)'],
          ['peeks.close', 'runAction: asked first (ENDS_PEEK)'],
          ['peeks.close', 'runAction: asked first (ENDS_PEEK)'],
          ['peeks.close', 'runAction: asked first (ENDS_PEEK)'],
          ['peeks.close', 'runAction: asked first (ENDS_PEEK)'],
        ],
        'mini-window.ts': [['tabs.closeFloating', 'its window closed: asked as it closed (mayClose)']],
        'peek.ts': [
          ['tabs.closeFloating', 'Peek closed: whoever closed it asked (above)'],
          ['tabs.closeFloating', 'its window closed: asked as it closed (mayCloseWindow)'],
          ['tabs.closeFloating', 'its window closed as it grew into a tab: the same'],
          ['tabs.closeFloating', 'its page was gone already as it grew into a tab'],
        ],
      }),
    );
  });
});
