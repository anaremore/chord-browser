/**
 * A downloaded update's toast (#893): *Chord 0.19.1 is ready*, with *Restart to update*. It stays until it's answered or closed with
 * its ✕, in one window at a time: the normal window used last. Every window's sidebar has its button meanwhile (Browser sends that).
 *
 * Where it is, kept here so it's never lost or shown twice (Neon's review of #907):
 * - its window closes, or its shell loads again: it's shown again, there or in the next normal window (B2, N2);
 * - there's no normal window (a private or mini window keeps Chord running): it waits, and comes in the next one that opens (B2);
 * - presenting mode hides Chord's toasts: it's hidden with them, and back when that ends (S2);
 * - never while Chord quits, so a restart with several windows doesn't flash it into each as they close (S3);
 * - closed with its ✕: never brought back. A newer update's is a new toast.
 */
import type { WindowId } from '@chord/core';
import type { Toast } from '@chord/ipc';

/** A normal window that may show the toast: false if it can't now (presenting mode). */
export interface PromptWindow {
  id: WindowId;
  toast(toast: Toast): boolean;
}

export interface UpdatePromptDeps {
  /** The normal window used last, if any is open. Never a private window. */
  target(): PromptWindow | undefined;
  /** Chord is quitting. */
  quitting(): boolean;
}

export class UpdatePrompt {
  private ready: { id: string; message: string; name: string } | null = null;
  /** The window showing it now; null while it's shown nowhere. */
  private shownIn: WindowId | null = null;
  private dismissed = false;

  constructor(private readonly deps: UpdatePromptDeps) {}

  /** What the sidebar's button says, while there's one. */
  get name(): string | null {
    return this.ready?.name ?? null;
  }

  /** The window it's in now, for tests and for the window's own checks. */
  get window(): WindowId | null {
    return this.shownIn;
  }

  /** An update was downloaded: its toast, now if a window can show it. */
  announce(id: string, message: string, name: string): void {
    if (this.ready?.id === id) return;
    this.ready = { id, message, name };
    this.dismissed = false;
    this.shownIn = null;
    this.place();
  }

  /** Its ✕: not brought back. */
  dismiss(): void {
    this.dismissed = true;
    this.shownIn = null;
  }

  /**
   * *Restart to update* was pressed, and a page's question kept Chord open (*Stay*). Its button took the toast down where it was
   * pressed, so it's shown again, as if it had never been answered. (Pressed in the sidebar or Settings, the toast that's still up is
   * replaced by the same one.)
   */
  restartStayed(): void {
    if (this.dismissed) return;
    this.shownIn = null;
    this.place();
  }

  /** A normal window opened: it comes there if it's shown nowhere. */
  windowOpened(): void {
    this.place();
  }

  /** A window closed (after it's out of Browser's list): if it was there, it moves. */
  windowClosed(windowId: WindowId): void {
    if (this.shownIn === windowId) this.shownIn = null;
    this.place();
  }

  /** A window's shell loaded again: its toasts are gone, so it's sent there again. */
  shellLoaded(windowId: WindowId): void {
    if (this.shownIn !== windowId) return;
    this.shownIn = null;
    this.place();
  }

  /** Presenting mode began (its toasts were taken down, this one too) or ended (it comes back). */
  presenting(on: boolean): void {
    if (on) this.shownIn = null;
    else this.place();
  }

  private place(): void {
    const ready = this.ready;
    if (!ready || this.dismissed || this.shownIn !== null || this.deps.quitting()) return;
    const w = this.deps.target();
    if (!w) return;
    if (w.toast({ id: ready.id, message: ready.message, action: { label: 'Restart to update', update: 'restart' }, stays: true })) this.shownIn = w.id;
  }
}
