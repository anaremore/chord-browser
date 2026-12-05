/**
 * Keyboard routing (DESIGN.md §14). Reserved shortcuts are caught in
 * `before-input-event` on every WebContents, web pages and Chord's own UI
 * alike, before the page sees them. Page-first keys go to the page: in web
 * pages they reach Chord through the app menu (spike S8); in Chord's UI the
 * renderers handle them, since only they know whether a text field has focus
 * (⌘← must move the caret in the command bar, not go back).
 */
import { agentKeyAllowed, findShortcut, type ActionId, type Shortcut } from '@chord/core';
import type { WebContents } from 'electron';
import { clicksTheTab, inputWhy, isAgentInput, usesTheTab, yourKey } from './control/input';
import { platform } from './platform';
import { shortcutOverrides } from './shortcut-overrides';

export interface KeyboardHandlers {
  /** Run an action for this contents; return true if it was handled. */
  run(action: ActionId, contents: WebContents): boolean;
  /** Called when the Control key is released (ends the recent-tabs cycle). */
  onControlUp(contents: WebContents): void;
  /** True while this contents records a shortcut (Settings): every key goes to it, none to Chord. */
  paused?(contents: WebContents): boolean;
}

/** The reserved shortcut this key is, with your changes from Settings → Keyboard shortcuts. */
export function reservedShortcut(input: Parameters<typeof findShortcut>[0] & { _modifiers?: number }): Shortcut | undefined {
  // With AltGr's state (#563): Ctrl+Alt with AltGr that types a character is typing, never a Ctrl+Alt shortcut.
  return findShortcut(keyInputOf(input), platform, 'reserved', shortcutOverrides());
}

/**
 * The key events Chord took for itself: a reserved shortcut whose action ran, so the page never saw its keydown (#549,
 * round 1 of #557; its keyup still reaches the page, which is never your input there: `usesTheTab` counts key downs).
 * Recorded by attachShortcuts, read by watchYourHands on the same event, which comes after it: a contents' router is
 * attached before its hands (invariants.test.ts pins the order; watchYourHands checks it: #643). A reserved key whose
 * action doesn't run (its handler declines it) isn't taken: the page gets it, and it's your input there.
 */
const taken = new WeakSet<object>();
/** Whether Chord took this key for itself: the page never sees it. Asked on the same event, after the router (below). */
export const takenByChord = (event: object): boolean => taken.has(event);
/** #643: the contents with Chord's shortcut router on: watchYourHands must come after it, on the same events. */
const routed = new WeakSet<object>();

/**
 * Your hands in a page, as it sees them (before it): a key you press there or a button pressed, never input Chord sends
 * for an agent (control/input.ts). Not a modifier alone (Alt+Tab's Alt: the owner's test of the 0.15 preview), not the
 * pointer moving (the owner's test of 9d1ad40), and **not a key Chord takes for itself** (#549): one whose action ran,
 * so the page never sees its keydown (`taken`; its keyup isn't counted as yours anyway). Stop's Ctrl+. / ⌘. above all, which must stop the assistant as Stop does, never end
 * its lease as your own input would (that left the clipboard it changed unrestored, and said you used the tab).
 */
export function watchYourHands(contents: WebContents, yours: (why: string, asks: boolean) => void): void {
  // #643: the router first, or a key Chord takes would read as yours (it's recorded on the same event, before this).
  if (!routed.has(contents)) console.error('watchYourHands before attachShortcuts: a key Chord takes would read as your input');
  contents.on('before-input-event', (event, input) => {
    if (usesTheTab(input) && !isAgentInput(contents) && !taken.has(event)) yours(inputWhy(input), input.key !== 'Escape' && !input.isAutoRepeat);
  });
  contents.on('before-mouse-event', (_event, mouse) => {
    if (clicksTheTab(mouse) && !isAgentInput(contents)) yours(inputWhy(mouse), true);
  });
}

/** blink's kAltGrKey (third_party/blink/public/common/input/web_input_event.h: `1 << 15`), in Electron's `_modifiers`. */
const ALT_GRAPH = 1 << 15;

/**
 * A key as core's shortcuts read it, with AltGr's state (#563; core's `matches` guards an input that has it with
 * Ctrl+Alt too): Electron gives it only in the raw `_modifiers`, not
 * in `modifiers` (shell/common/gin_converters/blink_converter.cc has no entry for it).
 */
export function keyInputOf<T extends { _modifiers?: number }>(input: T): T & { altGraph: boolean } {
  return { ...input, altGraph: ((input._modifiers ?? 0) & ALT_GRAPH) !== 0 };
}

export function attachShortcuts(contents: WebContents, handlers: KeyboardHandlers): void {
  routed.add(contents);
  contents.on('before-input-event', (event, input) => {
    // Keys Chord sends a page for an agent (control/input.ts) are never Chord's shortcuts. One of press_key's goes to the
    // page as it is (an agent's Escape closes the page's dialog, though plain Escape is *Stop loading* too), and the
    // menu's accelerators are off while it's on its way (control/input.ts). Any other key (control/input.ts never sends
    // one: this is the second lock) is stopped here, so neither the page nor, unhandled, the ⋯ menu sees it.
    if (isAgentInput(contents)) {
      if (!agentKeyAllowed(input)) event.preventDefault();
      return;
    }
    // Your key: the menu's accelerators are yours again, before the page or the menu sees it.
    if (input.type === 'keyDown') yourKey(contents);
    if (handlers.paused?.(contents)) return;
    if (input.type === 'keyUp' && input.key === 'Control') {
      handlers.onControlUp(contents);
      return;
    }
    // Your changes from Settings → Keyboard shortcuts apply here, live.
    const shortcut = reservedShortcut(input as typeof input & { _modifiers?: number });
    if (shortcut && handlers.run(shortcut.id, contents)) {
      event.preventDefault();
      // Chord's, not the page's: never your input there (watchYourHands, on this same event).
      taken.add(event);
    }
  });
}
