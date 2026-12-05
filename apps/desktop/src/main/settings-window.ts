/**
 * The Settings window (⌘, / Ctrl+,): one at a time, Chord's own UI in a
 * single view. A window rather than a tab keeps this privileged page out of
 * browsing sessions entirely, and matches each OS's preferences convention.
 */
import type { SettingsSnapshot } from '@chord/ipc';
import { size } from '@chord/tokens';
import { type BaseWindow, nativeTheme, screen, type Session, type WebContentsView } from 'electron';
import { send } from './ipc';
import { ownWindow } from './own-window';
import { applyMaterial, onUiScale, platform, systemInfo, titleBarOverlay, trafficLightPosition, uiScale, windowChromeOptions } from './platform';
import { centeredOn, rescale, SETTINGS_SIZE, settingsSize, type SettingsSizing } from './settings-size';
import { pageOf } from './view-page';
import { createUiView } from './window';

export class SettingsWindow {
  readonly window: BaseWindow;
  readonly view: WebContentsView;

  constructor(uiSession: Session, parentBounds: Electron.Rectangle | undefined, section: string | undefined, onClosed: () => void) {
    // Sized for the interface size, up to the screen, and centered over the browser window it was opened from.
    const area = (parentBounds ? screen.getDisplayMatching(parentBounds) : screen.getPrimaryDisplay()).workArea;
    const { size: opening, min } = settingsSize(SETTINGS_SIZE, uiScale(), area);
    this.window = ownWindow({
      ...(parentBounds ? centeredOn(parentBounds, opening, area) : opening),
      minWidth: min.width,
      minHeight: min.height,
      title: 'Chord Settings',
      show: false,
      ...windowChromeOptions(),
    });
    this.view = createUiView(uiSession, 'settings', section);
    this.window.contentView.addChildView(this.view);
    const layout = () => {
      const { width, height } = this.window.getContentBounds();
      this.view.setBounds({ x: 0, y: 0, width, height });
    };
    layout();
    this.window.on('resize', layout);

    const onTheme = () => {
      if (platform !== 'darwin') this.window.setTitleBarOverlay?.(titleBarOverlay());
      applyMaterial(this.window);
      send(this.view.webContents, 'system:changed', systemInfo());
    };
    nativeTheme.on('updated', onTheme);
    let sizing: SettingsSizing = { scale: uiScale(), wanted: SETTINGS_SIZE, given: opening };
    const resize = () => {
      const now = this.window.getBounds();
      const next = rescale(sizing, now, uiScale(), screen.getDisplayMatching(now).workArea);
      this.window.setMinimumSize(next.min.width, next.min.height);
      // Filling the screen already: it keeps doing that.
      if (this.window.isMaximized() || this.window.isFullScreen()) sizing = { ...sizing, scale: uiScale() };
      else {
        sizing = next.sizing;
        this.window.setBounds(next.bounds);
      }
    };
    const stopScale = onUiScale(() => {
      if (this.window.isDestroyed()) return;
      resize();
      if (platform === 'darwin') this.window.setWindowButtonPosition(trafficLightPosition(size.header, 16));
      onTheme();
    });
    this.window.on('closed', () => {
      stopScale();
      nativeTheme.off('updated', onTheme);
      pageOf(this.view)?.close();
      onClosed();
    });
    this.view.webContents.once('did-finish-load', () => {
      // It may have been closed before it finished loading.
      if (this.window.isDestroyed()) return;
      this.window.show();
      pageOf(this.view)?.focus();
    });
  }

  /** Bring it forward, optionally at a section (`shortcuts`, `motion`…). */
  show(section?: string): void {
    if (this.window.isMinimized()) this.window.restore();
    this.window.focus();
    pageOf(this.view)?.focus();
    if (section) send(this.view.webContents, 'settings:section', section);
  }

  update(snapshot: SettingsSnapshot): void {
    send(this.view.webContents, 'settings:changed', snapshot);
  }
}
