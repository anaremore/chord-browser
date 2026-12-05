/** A downloaded update's toast (#893; main/update-prompt.ts): in one window at a time, until it's answered or closed (Neon's review of #907). */
import type { WindowId } from '@chord/core';
import type { Toast } from '@chord/ipc';
import { beforeEach, describe, expect, it } from 'vitest';
import { UpdatePrompt, type PromptWindow } from '../../src/main/update-prompt';

const A = 'a' as WindowId;
const B = 'b' as WindowId;

let windows: Map<WindowId, { shown: Toast[] }>;
let last: WindowId | null;
let presenting: boolean;
let quitting: boolean;
let prompt: UpdatePrompt;

const open = (id: WindowId) => {
  windows.set(id, { shown: [] });
  last = id;
  prompt.windowOpened();
};
const close = (id: WindowId) => {
  windows.delete(id);
  if (last === id) last = windows.keys().next().value ?? null;
  prompt.windowClosed(id);
};
const shownIn = (id: WindowId) => windows.get(id)?.shown.length ?? 0;

beforeEach(() => {
  windows = new Map();
  last = null;
  presenting = false;
  quitting = false;
  prompt = new UpdatePrompt({
    target: (): PromptWindow | undefined => {
      if (!last) return undefined;
      const id = last;
      return {
        id,
        toast: (toast) => {
          if (presenting) return false;
          windows.get(id)!.shown.push(toast);
          return true;
        },
      };
    },
    quitting: () => quitting,
  });
});

describe('where it is', () => {
  it('in the window used last, once, as one that stays with Restart to update', () => {
    open(A);
    open(B);
    prompt.announce('update:1', 'Chord 1 is ready', 'Chord 1');
    expect(shownIn(A)).toBe(0);
    expect(windows.get(B)!.shown).toEqual([{ id: 'update:1', message: 'Chord 1 is ready', action: { label: 'Restart to update', update: 'restart' }, stays: true }]);
    open(A);
    expect(shownIn(A)).toBe(0);
    expect(prompt.window).toBe(B);
    expect(prompt.name).toBe('Chord 1');
  });

  it('its window closes: it moves to the next one', () => {
    open(A);
    open(B);
    prompt.announce('update:1', 'Chord 1 is ready', 'Chord 1');
    close(B);
    expect(shownIn(A)).toBe(1);
    expect(prompt.window).toBe(A);
  });

  it('no normal window (a private or mini one keeps Chord running): it waits, and comes in the next one that opens (B2)', () => {
    prompt.announce('update:1', 'Chord 1 is ready', 'Chord 1');
    expect(prompt.window).toBeNull();
    open(A);
    expect(shownIn(A)).toBe(1);
    close(A);
    expect(prompt.window).toBeNull();
    open(B);
    expect(shownIn(B)).toBe(1);
  });

  it('its shell loaded again: sent there again (N2)', () => {
    open(A);
    prompt.announce('update:1', 'Chord 1 is ready', 'Chord 1');
    prompt.shellLoaded(B);
    expect(shownIn(A)).toBe(1);
    prompt.shellLoaded(A);
    expect(shownIn(A)).toBe(2);
  });

  it('presenting mode hides it, and it’s back as that ends (S2)', () => {
    open(A);
    presenting = true;
    prompt.announce('update:1', 'Chord 1 is ready', 'Chord 1');
    expect(prompt.window).toBeNull();
    presenting = false;
    prompt.presenting(false);
    expect(shownIn(A)).toBe(1);
    presenting = true;
    prompt.presenting(true);
    expect(prompt.window).toBeNull();
    presenting = false;
    prompt.presenting(false);
    expect(shownIn(A)).toBe(2);
  });

  it('never while Chord quits: closing windows don’t each get it (S3)', () => {
    open(A);
    open(B);
    prompt.announce('update:1', 'Chord 1 is ready', 'Chord 1');
    quitting = true;
    close(B);
    expect(shownIn(A)).toBe(0);
  });

  it('Restart to update, then a page keeps Chord open (Stay): it shows again, in the window used last', () => {
    open(A);
    prompt.announce('update:1', 'Chord 1 is ready', 'Chord 1');
    // Its button took it down in A (the renderer's own), and Chord didn't quit.
    prompt.restartStayed();
    expect(shownIn(A)).toBe(2);
    expect(prompt.window).toBe(A);
    // Closed with its ✕ before: a restart kept open doesn't bring it back.
    prompt.dismiss();
    prompt.restartStayed();
    expect(shownIn(A)).toBe(2);
  });

  it('closed with its ✕: never brought back; a newer update’s is a new toast', () => {
    open(A);
    prompt.announce('update:1', 'Chord 1 is ready', 'Chord 1');
    prompt.dismiss();
    open(B);
    close(A);
    prompt.presenting(false);
    expect(shownIn(B)).toBe(0);
    prompt.announce('update:1', 'Chord 1 is ready', 'Chord 1');
    expect(shownIn(B)).toBe(0);
    prompt.announce('update:2', 'Chord 2 is ready', 'Chord 2');
    expect(windows.get(B)!.shown.map((t) => t.id)).toEqual(['update:2']);
  });
});
