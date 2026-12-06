# The typing guard, per document (#354): design

Part of #209; it comes before #352 (`frames.md`, PR 3). **Status:** built in one tier-A PR, with Argon's pass (2026-11-28).

## The bug

The guard keeps an agent's text and keys on the element Chord checked (`apps/desktop/src/preload/agent-guard.ts`). Installed once per document by the page preload, it didn't hold in four cases:

1. **A frame's first document after its initial `about:blank`** (static `<iframe src>`, often script-set `src`): installed, but it stopped nothing.
2. **Script-made blank frames** (no `src`, `about:blank`, `document.write`): never installed.
3. **`document.open()`** erases every window listener in every world; `arm` still answers true.
4. **A focus moved inside the target's own `beforeinput` handler** (Argon's B3): the guard passes the event, the handler moves focus, and Blink inserts into the new field, even a password field.

## What the fix stands on (Spike E)

- The agent's tab keeps its debugger attached for its life (`apps/desktop/src/main/agents/pickers.ts`).
- `Page.addScriptToEvaluateOnNewDocument` (`runImmediately`) with a world name of Chord's runs before the page's first script, in every frame's every document, including `about:blank` frames filled by their parent.
- `Page.createIsolatedWorld({ frameId, worldName })` returns the existing world. `DOMDebugger.getEventListeners` lists only the listeners of the world an object was resolved in, so the page's window is resolved in its main world, never through `defaultView` (which a page can spoof: #368).

## The design

**1. One guard script, in Chord's world, in every document of an agent's tab.**
- `AGENT_GUARD_SCRIPT` lives in `apps/desktop/src/main/control/guard-world.ts`, in world `chord-agent-guard`. `pickers.ts`'s `hold(sessionId)` installs it for the page and every other-process frame; `tabs.ts`'s `bypassServiceWorkers` for a new page.
- **State is keyed by a Symbol** (`Symbol.for('chord.agentGuard')`), never a string property a `<div id>` could shadow. At install it captures `addEventListener`, `removeEventListener`, `dispatchEvent`, `preventDefault`, `stopImmediatePropagation`, the timers and the `parent` getter. Install is idempotent (SF2).
- **Live check:** the guard dispatches its own untrusted `keydown` and marks it heard in its `stop` listener. A page listener that stopped it first leaves it unheard; erased listeners never hear it. Event wrappers are per world, so a page can't fake it.

**2. When the guard is put back, the page's listeners come first.** A frame that fails the live check gets the script again through the session, so its listeners come after any the page added. `DOMDebugger.getEventListeners` shows the page's capture listeners. If any is for a guarded type (`keydown`, `keypress`, `keyup`, `beforeinput`, the composition events, `blur`, `focusout`), the action fails closed before any input: *Chord can't guard typing on this page…* (`ACT_REFUSALS.cantGuard`).

**3. Ready before any input.** `deep.guardReady()` runs right after `openDeep`, before the press, for `type` and `press_key`. Before, a page with no live guard let the click through.

**4. Which frames.** One `Runtime.evaluate` in the top's guard world walks every same-origin frame in process, checking, arming, reading or disarming each guard by its Symbol. Other frames are reached through the session, by frame id (`Page.getFrameTree`, `Page.createIsolatedWorld`), and other-process frames through their pickers session. Never `Runtime.enable` per action.

**5. Armed, read and disarmed.**
- The target document takes input only for its marked element. Every other document blocks: every trusted key and insertion is stopped and counted as *moved*.
- **B3, a focus moved inside an event the guard let pass:** a window capture `blur` and `focusout` listener, live while that event dispatches, asks whether focus left the marked element. If so the event is cancelled and counted as *moved*, and stays counted as passed, so the input isn't retried (#368).
- **Documents made while armed (SF1)** climb `parent` as they install, and block at once if an ancestor is armed. Another origin can't climb, so since #444 `guard` adds a script for new documents in the guard's world before the frames are read; it ends at the guard's own 30 s limit. Without that script armed in the page's session, nothing is armed (fail closed).
- **The one-call path** is taken only when one walk reaches every document, all of one origin (`"null"` and `""` never count), with the roots unchanged since (#524). Otherwise each document is armed alone.
- A block's count also lands on the outermost same-origin ancestor, so a frame removed before `unguard` can't take its *moved* with it (SF1).
- **`unguard`** waits for the target's last event (250 ms at most), then disarms with no wait (SF4). *Moved* comes from any document; *lost*, *passed* and *keydownPassed* come from the target alone. A document that fails its live check at disarm counts as moved. If the top's loader changed (a submit navigated), it says *gone*.
- **`dropAgentGuard`** (your key or click took the tab) goes through the open session's `sendCommand`, never `withDebugger`, which would wait behind it (SF4).

**6. The values check (Argon's B3).**
- Counts a field made after `remember` only if the typed text is in it (#368). Never for a value set.
- Only a field that can take inserted text counts (#416, #417): a writable text-like input, a writable textarea, or an editable element, not inside a disabled fieldset. Checkboxes, selects, and read-only or disabled fields never take inserted text.
- A field that could take text at `remember` still counts if its value changed after the page locked it or the walk stopped reaching it (#417, #420). Unreadable counts (fail closed).
- `press_key` has no values check; its blocks decide.

**7. A tab of yours.** No per-document install there. The preload's top guard gains the live check in `arm` (N1). Your tabs' frames have no guard (the page preload acts in the top frame only): focus that ends in one is refused.

**8. The preload's frame blocks stay as a second layer.** They're put up on each arming, count as *moved*, and are never waited for. **The preload's top guard isn't armed in an agent's tab:** both guards listen for the same mark, and the first to hear it stops it. Armed together, one would never be marked and would stop every input.

## For `frames.md` (PR 3)

B6: an editor frame's ref answers *changed* on every action. SF3: focus is checked by the `activeElement` chain, never `hasFocus()`.

## Limits

- **A blank frame the page writes into and listens on first** (ad and tracker frames often do) makes typing fail closed for the tab while it's there. The live check can't tell a harmless listener from a thief.
- **In a tab of yours,** typing is top-frame only. A page there that already ran `document.open()` is refused before the click (#403).
- **Enter in a one-line field whose `keydown` moves focus** (a game's bet) stays done, with the note.
- **Another process's frames:** an agent's keys never reach them (`sendInputEvent` delivers to the page's widget). The guard there is a second layer. `insertText` fails there, so a stolen insertion fails closed.
- **A `document.open()` on a timer** between the last check and the insertion erases the guard with text on its way. The disarm says *moved*; the text may have gone where focus was.
- **A tab of yours after `document.open()`:** the preload guard fails closed before the press. A rewrite between that check and the press is refused by `arm`, after the click.
- **`outermost()` climbs at most 16 same-origin levels.**
- **An other-process frame whose guard can't be armed:** the action goes on; the page's own documents' blocks still hold.
- **A writable mirror of the text** (an editable mirror, made meanwhile or already there) refuses typing, *typed elsewhere* (fail closed, as #112). A read-only or disabled mirror doesn't count (#416).
- **`values` matches a writable field by substring.** A field the page makes, fills, then locks or removes before the check isn't counted. A remembered empty field switched to `file` is the event guard's job.
- **A framework re-render that replaces the focused field:** the target gone is refused as *changed* (`why: 'replaced'`). A page that copies text out by script and clears the field: `values` sees no change; the event guard catches a focus move.
- **Disarm's live check** runs at disarm, not per event: a document erased between its last event and the disarm says *erased*.
- **A block erased meanwhile** (an ad's blank frame written as text goes in): for text, `values` decides; for a key it counts as *moved*, and a key whose blocks were only erased is *lost* ("some of it may not have reached the field"), never *nothing was typed*.
- **A hostile other-process frame that stalls its live check** past `DEEP_COMMAND_MS` twice is skipped like a session gone.
- **Born blocking (#444), not covered:** a frame attached outside the window; a born frame's own `document.open()` (only the disarm's live check sees it); prerendered, back-forward-cache and popup documents.
- **A script added after a timed-out answer** can arm a document up to its end: blocking can run to 60 s from `guard`. A setup stretched past `GUARD_SETUP_MS` (10 s) arms nothing (#524).

## #391's items

Fixed: your tabs after `document.open()` (#403); `values` on checkboxes and selects, and read-only or disabled mirrors (#416). Kept with reasons: the timer-erasure case, the assistant's lease, the 16-level climb, unarmable and stalled frames, writable substring matches, erased-only blocks, and the missing E2E for another site's frame.
