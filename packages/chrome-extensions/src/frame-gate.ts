// Chord: new file, not from upstream. See CHORD-CHANGES.md in this package.
/**
 * Chord's tabs load the session's frame preloads in every frame (#922). A content script's world gets the extension APIs
 * where it did before that: in a tab's top frame, and in every frame of an agent's tab (Chord's `--chord-agent-tab`, whose
 * tabs always had them). An extension's own frames get them wherever they are, which this doesn't decide.
 */
const AGENT_TAB_ARG = '--chord-agent-tab'

/** Whether content scripts' worlds in this frame get the APIs: `win` is the frame's window, `argv` the preload's `process.argv`. */
export function contentScriptsHere(win: { top: unknown }, argv: unknown): boolean {
  if (Array.isArray(argv) && argv.includes(AGENT_TAB_ARG)) return true
  try {
    return win.top === win
  } catch {
    return false
  }
}
