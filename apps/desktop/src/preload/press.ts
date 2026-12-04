/**
 * One press of yours, for one thing asked of main (S21 slice 4; threat-checklist.md, D1). Kept in the preload's own world, from events Chromium marks as
 * the person's, so no script in the page can make one or use it twice. Main has heard most of them itself (main/dictation/press.ts), but not a button that
 * was held for longer than its second, nor a screen reader's press, which makes no input.
 *
 * A press is its way down, up and the click that comes of it, and counts for a second from the last of those. A key held down is the first press.
 * A click with none of that before it is a press of its own: a screen reader's. If such a click isn't marked as the person's (not tried with a
 * real one), Chromium's own word is taken, that someone was active here within its five seconds when no press we saw was: once in as long.
 */
/** How long a press counts. */
export const PRESS_MS = 1000;
/** Chromium's own, for `navigator.userActivation`, and a little. */
export const ACTIVE_MS = 5200;

export interface PressEvent {
  type: string;
  isTrusted: boolean;
  repeat?: boolean;
  detail?: number;
}
export const PRESS_EVENTS = ['pointerdown', 'pointerup', 'keydown', 'keyup', 'click'] as const;

export class OnePress {
  private press: { at: number; used: boolean } | null = null;
  /** The last of any of them, and the last time Chromium's word was taken. */
  private seen = -Infinity;
  private taken = -Infinity;
  /** The last key event, whose click comes with it. */
  private key = { at: -Infinity, repeat: false };

  constructor(
    private readonly now: () => number,
    private readonly active: () => boolean,
  ) {}

  hear({ type, isTrusted, repeat = false, detail = 0 }: PressEvent): void {
    if (!isTrusted) return;
    const at = this.now();
    this.seen = at;
    if (type === 'keydown' || type === 'keyup') this.key = { at, repeat };
    if (type === 'pointerdown' || (type === 'keydown' && !repeat)) this.press = { at, used: false };
    else if (type === 'click' && detail === 0 && at - this.key.at > 100) this.press = { at, used: false };
    else if (this.press && !this.press.used && !(type === 'click' && this.key.repeat) && !repeat) this.press.at = at;
  }

  /** Whether you've just pressed something. Used up by asking. */
  take(): boolean {
    const now = this.now();
    if (this.press && !this.press.used && now - this.press.at <= PRESS_MS) {
      this.press.used = true;
      return true;
    }
    if (!this.active() || now - this.seen < ACTIVE_MS || now - this.taken < ACTIVE_MS) return false;
    this.taken = now;
    return true;
  }
}
