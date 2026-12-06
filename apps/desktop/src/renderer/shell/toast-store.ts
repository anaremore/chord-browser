/**
 * The toasts on screen in this window (DESIGN.md §7.5). The store listens
 * from the moment the shell starts, so a toast main sends while React is
 * still mounting isn't lost. The docked sidebar and the minimal bar show the
 * same toasts, so collapsing the sidebar doesn't drop one mid-read.
 */
import type { Toast } from '@chord/ipc';
import { useSyncExternalStore } from 'react';

/** At most this many at once; older ones give way. */
const MAX_TOASTS = 3;

export interface ToastStore {
  get(): Toast[];
  subscribe(listener: () => void): () => void;
  dismiss(id: string): void;
  /** Take away every toast but those `keep` says stay (presenting mode starting, say). */
  dismissAll(keep: (toast: Toast) => boolean): void;
}

/** The newest first, at most MAX_TOASTS of those that don't stay, and every one that does. */
export function trim(toasts: readonly Toast[]): Toast[] {
  let room = MAX_TOASTS - toasts.filter((t) => t.stays).length;
  return toasts.filter((t) => t.stays || room-- > 0);
}

export function createToastStore(onShow: (listener: (toast: Toast) => void) => () => void): ToastStore {
  const listeners = new Set<() => void>();
  let toasts: Toast[] = [];
  const set = (next: Toast[]) => {
    toasts = next;
    for (const listener of listeners) listener();
  };
  // The same toast again (deleting twice) replaces the old one rather than stacking. One that stays (#893) is never what gives way:
  // it goes only when it's answered or closed, and main still counts it as shown (#907, Neon's B1).
  onShow((toast) => set(trim([toast, ...toasts.filter((t) => t.id !== toast.id)])));
  return {
    get: () => toasts,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    dismiss: (id) => set(toasts.filter((t) => t.id !== id)),
    dismissAll: (keep) => {
      if (toasts.some((t) => !keep(t))) set(toasts.filter(keep));
    },
  };
}

export function useToasts(store: ToastStore): Toast[] {
  return useSyncExternalStore(store.subscribe, store.get);
}
