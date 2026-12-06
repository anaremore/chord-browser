/**
 * Chord's frame preloads load in every frame of a tab (#922), so an extension's own frames get its APIs and their checks.
 * A preload for web pages acts only where it did before that: in a tab's top frame, and in every frame of an agent's tab
 * (its holds and typing guard are in its frames too). Anywhere else, it does nothing at all.
 */
export const AGENT_TAB_ARG = '--chord-agent-tab';

/** Whether a page's preload acts in this frame: `win` is the frame's window, `argv` the preload's `process.argv`. */
export function pageFrame(win: { top: unknown }, argv: unknown): boolean {
  if (Array.isArray(argv) && argv.includes(AGENT_TAB_ARG)) return true;
  try {
    return win.top === win;
  } catch {
    return false;
  }
}
