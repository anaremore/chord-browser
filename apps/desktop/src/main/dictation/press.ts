/**
 * Whether a window may start dictation now (S21; plan.md: *The microphone*). A start counts only within a second of a press of yours in
 * that window's shell, which main hears itself: a page, an agent, the assistant or a script in the shell can't make one. One press starts
 * one dictation at most.
 *
 * Stated limit: main knows that you pressed something in the shell, not that it was the microphone.
 */
import type { WebContents } from 'electron';
import { isAgentInput } from '../control/input';

/** How long after a press a start counts. */
export const PRESS_MS = 1000;

export class Presses {
  private readonly last = new WeakMap<WebContents, number>();
  private readonly watched = new WeakSet<WebContents>();

  /** A shell's keys and clicks, from now on; Settings' too, where a speech model is fetched. */
  watch(shell: WebContents): void {
    if (this.watched.has(shell)) return;
    this.watched.add(shell);
    shell.on('before-input-event', (_event, input) => {
      // Held down, it repeats: that's still the first press.
      if (input.type === 'keyDown' && !input.isAutoRepeat && !isAgentInput(shell)) this.last.set(shell, Date.now());
    });
    // A finger's tap has no mouse event before it.
    shell.on('input-event', (_event, input) => {
      if (input.type === 'touchStart' && !isAgentInput(shell)) this.last.set(shell, Date.now());
    });
    shell.on('before-mouse-event', (_event, mouse) => {
      if (mouse.type === 'mouseDown' && !isAgentInput(shell)) this.last.set(shell, Date.now());
    });
  }

  /** Whether you've just pressed something there. It's used up by asking. */
  take(shell: WebContents): boolean {
    const at = this.last.get(shell);
    this.last.delete(shell);
    return at !== undefined && Date.now() - at <= PRESS_MS && Date.now() >= at;
  }
}

/** What has to hold for a start, each by itself enough for a no. */
export interface StartConditions {
  /** Settings: the assistant and dictation are on. */
  on: boolean;
  /** A private window keeps nothing and asks for nothing. */
  private: boolean;
  /** The window is in front, with the keyboard in its shell. */
  focused: boolean;
  pressed: boolean;
}

export const mayStart = (is: StartConditions): boolean => is.on && !is.private && is.focused && is.pressed;
