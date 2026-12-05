/**
 * What a shortcut does in a window of Chord's that isn't a browser window (#840): Settings, a mini window, developer tools
 * in a window of their own, and a window with a page of its own (an extension's, or one a page opened). Nothing pressed
 * there acts on a page that isn't in front.
 */
import type { ActionId } from '@chord/core';
import type { BaseWindow, WebContents } from 'electron';

export type OtherKind = 'settings' | 'mini' | 'devtools' | 'page';

/** One of those windows, as a shortcut finds it. */
export interface OtherWindow {
  kind: OtherKind;
  /** Null for developer tools Electron made a window for, where it isn't known. */
  window: BaseWindow | null;
  /** The page in it that's its own: what zooms, or goes back. */
  page: WebContents | null;
  /** How it closes, where it isn't by closing the window. */
  close?: () => void;
}

export type Elsewhere =
  /** That window closes. */
  | 'close'
  /** The app's own: done as from a browser window (with one brought forward where something opens in it). */
  | 'app'
  /** That window's page is zoomed; Settings is. */
  | 'zoom'
  /** That window fills the screen, or stops. */
  | 'fullscreen'
  /** Done to that window's own page. */
  | 'page'
  /** Nothing: the key is that window's. */
  | 'nothing';

/** In a window with a page of its own. Every action says, so a new one can't act somewhere by default. */
const WITH_A_PAGE: Record<ActionId, Elsewhere> = {
  'tab.close': 'close',
  'window.close': 'close',

  'app.settings': 'app',
  'app.shortcuts': 'app',
  'app.history': 'app',
  'app.quit': 'app',
  'tab.new': 'app',
  'window.new': 'app',
  'window.newPrivate': 'app',
  // What goes for the whole app, wherever you are.
  'agents.stopAll': 'app',
  'view.presenting': 'app',
  'effects.everywhere': 'app',

  'view.zoomIn': 'zoom',
  'view.zoomOut': 'zoom',
  'view.zoomReset': 'zoom',
  'view.fullscreen': 'fullscreen',

  'nav.back': 'page',
  'nav.forward': 'page',
  'nav.reload': 'page',
  'nav.hardReload': 'page',
  'address.copy': 'page',
  'page.print': 'page',
  'app.devtools': 'page',

  // The browser window's: its address, tabs, splits, chords, sidebar, panel and the page in front of it.
  'address.edit': 'nothing',
  'address.copyMarkdown': 'nothing',
  'tab.reopen': 'nothing',
  'tab.recentNext': 'nothing',
  'tab.recentPrevious': 'nothing',
  'tab.next': 'nothing',
  'tab.previous': 'nothing',
  'tab.moveDown': 'nothing',
  'tab.moveUp': 'nothing',
  'tab.pin': 'nothing',
  'tab.mute': 'nothing',
  'tab.favorite': 'nothing',
  'folder.new': 'nothing',
  'today.clear': 'nothing',
  'split.with': 'nothing',
  'split.focusNext': 'nothing',
  'split.focusPrevious': 'nothing',
  'split.separate': 'nothing',
  'nav.stop': 'nothing',
  'chord.goto1': 'nothing',
  'chord.goto2': 'nothing',
  'chord.goto3': 'nothing',
  'chord.goto4': 'nothing',
  'chord.goto5': 'nothing',
  'chord.goto6': 'nothing',
  'chord.goto7': 'nothing',
  'chord.goto8': 'nothing',
  'chord.goto9': 'nothing',
  'chord.next': 'nothing',
  'chord.previous': 'nothing',
  'chord.delete': 'nothing',
  'chord.separateSignIns': 'nothing',
  'chord.proxy': 'nothing',
  'assistant.toggle': 'nothing',
  'agents.share': 'nothing',
  'view.toggleSidebar': 'nothing',
  'view.find': 'nothing',
  'view.findNext': 'nothing',
  'view.findPrevious': 'nothing',
  'view.focusNextRegion': 'nothing',
  'view.focusPreviousRegion': 'nothing',
  'view.reader': 'nothing',
  'effects.open': 'nothing',
  'effects.site': 'nothing',
  'effects.hide': 'nothing',
  'page.screenshot': 'nothing',
  'page.save': 'nothing',
  'page.viewSource': 'nothing',
  'app.downloads': 'nothing',
  'app.devtoolsSide': 'nothing',
  'app.devtoolsWindow': 'nothing',
};

/**
 * Settings has no page to go back in or print, only itself to close and zoom. Developer tools zoom themselves, and their
 * own keys are `runInDevtools`'s (browser.ts): what's left of them here is the app's.
 */
export function elsewhere(action: ActionId, kind: OtherKind): Elsewhere {
  const does = WITH_A_PAGE[action];
  if (kind === 'settings') return does === 'page' ? 'nothing' : does;
  if (kind === 'devtools') return does === 'page' || does === 'zoom' ? 'nothing' : does;
  return does;
}
