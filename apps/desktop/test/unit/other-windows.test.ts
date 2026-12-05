/**
 * What each shortcut does in a window of Chord's that isn't a browser window (other-windows.ts, #840). The E2E
 * (other-windows.spec.ts) presses them there.
 */
import { SHORTCUTS, type ActionId } from '@chord/core';
import { describe, expect, it } from 'vitest';
import { elsewhere, type Elsewhere, type OtherKind } from '../../src/main/other-windows';

const KINDS: OtherKind[] = ['settings', 'mini', 'devtools', 'page'];

describe('a shortcut away from the browser window', () => {
  it.each<[ActionId, Elsewhere, Elsewhere, Elsewhere, Elsewhere]>([
    // action, in Settings, in a mini window, in developer tools' window, in a page's or an extension's window
    ['tab.close', 'close', 'close', 'close', 'close'],
    ['window.close', 'close', 'close', 'close', 'close'],
    ['tab.new', 'app', 'app', 'app', 'app'],
    ['window.new', 'app', 'app', 'app', 'app'],
    ['app.settings', 'app', 'app', 'app', 'app'],
    ['app.quit', 'app', 'app', 'app', 'app'],
    ['agents.stopAll', 'app', 'app', 'app', 'app'],
    ['view.zoomIn', 'zoom', 'zoom', 'nothing', 'zoom'],
    ['view.fullscreen', 'fullscreen', 'fullscreen', 'fullscreen', 'fullscreen'],
    ['nav.reload', 'nothing', 'page', 'nothing', 'page'],
    ['nav.back', 'nothing', 'page', 'nothing', 'page'],
    ['page.print', 'nothing', 'page', 'nothing', 'page'],
    ['app.devtools', 'nothing', 'page', 'nothing', 'page'],
    ['tab.pin', 'nothing', 'nothing', 'nothing', 'nothing'],
    ['tab.mute', 'nothing', 'nothing', 'nothing', 'nothing'],
    ['view.find', 'nothing', 'nothing', 'nothing', 'nothing'],
    ['address.edit', 'nothing', 'nothing', 'nothing', 'nothing'],
    ['app.devtoolsWindow', 'nothing', 'nothing', 'nothing', 'nothing'],
  ])('%s', (action, settings, mini, devtools, page) => {
    expect(KINDS.map((kind) => elsewhere(action, kind))).toEqual([settings, mini, devtools, page]);
  });

  it('nothing that changes tabs, splits, folders or chords does anything there', () => {
    const theirs = SHORTCUTS.map((s) => s.id).filter((id) => /^(tab|split|chord|folder|today)\./.test(id) && id !== 'tab.new' && id !== 'tab.close');
    expect(theirs.length).toBeGreaterThan(20);
    for (const id of theirs) for (const kind of KINDS) expect(elsewhere(id, kind), `${id} in ${kind}`).toBe('nothing');
  });

  it('every shortcut says what it does in each', () => {
    for (const { id } of SHORTCUTS) for (const kind of KINDS) expect(['close', 'app', 'zoom', 'fullscreen', 'page', 'nothing'], id).toContain(elsewhere(id, kind));
  });
});
