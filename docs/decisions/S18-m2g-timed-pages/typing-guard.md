# The typing guard, per document (#354): design

Part of #209; it comes before #352 (#210 PR 3: text, keys and choices inside frames). **Status: design, with Argon's pass folded in (2026-11-28); code follows in one tier-A PR.**

## The bug

The guard keeps an agent's text and keys on the element Chord checked (S18 M2c, `preload/agent-guard.ts`). It's installed by the page preload, once per document. Spike D (frames.md, *PR 3*) and Argon's probes showed it doesn't hold in four cases:

1. **A frame's first document after its initial `about:blank`:** any static `<iframe src>`, and often a script-set `src`. The frame guard installs there but stops nothing. The likely cause is Chromium reusing the initial Window, which clears its listeners or races the install.
2. **Script-made blank frames** (no `src`, `about:blank`, `document.write`): the frame guard never installs.
3. **`document.open()`** on any document, the top included, erases every window listener in every world. The guard's API stays, and `arm` still answers true.
4. **A focus moved inside the target's own `beforeinput` handler** (Argon's B3, confirmed on main):
   - The guard's window capture listener runs first, sees the focus still on the target, and lets the event pass.
   - The target's handler then moves the focus.
   - Blink inserts the text into the newly focused field of the same document, even a password field. No second `beforeinput` fires.
   - Probe on main: armed and marked on `#a`, `Secret` landed in `<input type=password id=b>`, and the guard said `moved: false, passed: 1`.

## Spike E (frames.md): what the fix stands on

- The agent's tab keeps its debugger attached for its life (`agents/pickers.ts`).
- Through that debugger, `Page.addScriptToEvaluateOnNewDocument` with `runImmediately: true` and a world name of Chord's runs before the page's first script. It runs in every frame's every document:
  - the top, static frames, script-set `src` frames, `srcdoc` and `blob:`;
  - `about:blank` frames filled by their parent.
- `document.open()` erases it too (directly, or through a `document.write` into a blank frame). A live check catches that.

Argon's probes (confirmed again here, against main 5e4325b7):
- **`Page.createIsolatedWorld({ frameId, worldName })` answers the existing world's context**, the one the install script ran in, with no `Runtime.enable` (which replays the console).
- **`DOMDebugger.getEventListeners` lists only the listeners of the world its object was resolved in.**
  - On the guard world's `window` it shows the guard's own listeners, never the page's.
  - The page's window must be resolved in its main world: `DOM.getDocument` (or the frame owner's `contentDocument`), then `DOM.resolveNode` with no context, then the document's own global by an unbound `this` (never `defaultView`, which a page can spoof: #368, Neon's B3).

## The design

### 1. One guard script, in a world of Chord's, in every document of an agent's tab

- `AGENT_GUARD_SCRIPT` lives in `control/guard-world.ts` (installed beside PAGE_LACKS). It runs in world `chord-agent-guard`, distinct from `chord-print-hold`.
- It's installed where PAGE_LACKS is:
  - `pickers.ts`' `hold(sessionId)`, for the page and every frame in another process (auto-attached, held at its start);
  - `tabs.ts`' `bypassServiceWorkers`, for a new page.
- So another site's frames and sandboxed frames get it through their own sessions, with no IPC wait (Argon's B5). A hold that couldn't install it isn't on (the existing *couldn't check* path).

**Its state is keyed by a Symbol** (`Symbol.for('chord.agentGuard')`), never a string property, which a `<div id=…>` shadows (confirmed: from an isolated world, `self.__chordAgentGuard` is the div). It captures what it calls at install:
- `EventTarget.prototype.addEventListener`, `removeEventListener`, `dispatchEvent`;
- `Event.prototype.preventDefault`, `stopImmediatePropagation`;
- `setTimeout`, `clearTimeout`;
- the `parent` getter.

Install is idempotent: present and live means nothing is done (Argon's SF2).

**The live check** runs in the guard's own world, by object identity (Argon's SF2). The guard dispatches its own `keydown` event at its document, as the document's own events go through its window (and it's live only for the document it was installed for: a reused Window's new document is another, #368). Its `stop` listener knows that object and marks it heard. A page listener that ran first and stopped it leaves it unheard; erased listeners never hear it. No page script can see or fake the object: event wrappers are per world.

### 2. The page's own listeners, when the guard is put back

- A frame whose guard fails the live check gets the script again through the session (`Page.createIsolatedWorld`, then `Runtime.evaluate`). Its listeners then come after any the page added meanwhile.
- So the page's window is resolved in its main world (above), and `DOMDebugger.getEventListeners` lists its capture listeners.
- If any is for a guarded type, the action fails closed before any input: *Chord can't guard typing on this page…* (a new refusal, `ACT_REFUSALS.cantGuard`). Guarded types are `keydown`, `keypress`, `keyup`, `beforeinput`, the composition events, `blur` and `focusout` (Argon's B1, B3).
- Otherwise the guard put back is as good as first.

### 3. Ready before any input: right after the debugger session opens (Argon's B2)

- `type` used to press first (`watchPress`, the click, `pressSeen`) and arm the guard only after.
- On a page with no live guard, that let the click through, and then answered *changed* after 500 ms.
- Now `deep.guardReady()` runs right after `openDeep`, before `watchPress`, the pointer and the press, for `type` and `press_key`, and arming checks again.
- Putting a guard back restores its `mouseup` count too, so a benign `document.write` frame types as usual.

### 4. Which frames, and how they're reached (Argon's B4, SF4)

- **One `Runtime.evaluate` in the top's guard world** walks every same-origin frame reachable in process (by the window's own length and index; same origin, so the same world). It checks, arms, reads or disarms each one's guard by its Symbol: one call for any number of frames.
- **Through the session, by frame id:**
  - a frame it can't reach, or whose guard failed (`Page.getFrameTree`, then `Page.createIsolatedWorld` per frame id, cached by frame id and loader id within the session);
  - each frame of another process, through its pickers session, which `pickers.ts` exposes (`frameSessions(contents)`).
- Never `Runtime.enable` per action.

### 5. Armed, read and disarmed

- **The target document** (the top, in #354) takes input only for its marked element, as today. **Every other document blocks:** every trusted key and insertion is stopped and counted as moved.
- **The focus taken inside an event the guard let pass (B3):** the guard keeps the event being dispatched that it let through (`beforeinput`, `keypress`). A window capture `blur` and `focusout` listener asks, while that event is still being dispatched (`eventPhase !== 0`), whether the focus left the marked element. If it did, the event is cancelled and counted as moved. It stays counted as passed: it was dispatched, so the input is never tried again (#368, Neon).
  - Same document: nothing is typed anywhere (Argon's probe).
  - Into another frame: the top's window loses the focus inside the insertion, so it's cancelled too. Nothing is typed in either field (the test), and the move is said.
- **A document made while the guard is up** (SF1) climbs `parent` in the guard world as it installs. An armed ancestor makes it start blocking at once, before any of its scripts.
  - **One of another origin** can't climb to it. Since #444, `guard` first adds a script for new documents in the guard's world, in the page's session and each frame session's, before the frames are read (#524 round 1, B1): every document made from then on, whatever its origin, starts blocking right after the guard installs. It ends itself at the guard's own limit, 30 s stamped as it's made, just before the frames are read (read in the guard's world), so one left behind does nothing. The page's own session must take it, or nothing is armed (fail closed).
  - **The walk's count** says every document of a root was armed only when every frame of it is of the top's origin, an origin not given counting as another (#524 rounds 1 and 2): otherwise each document is armed on its own.
  - **A frame of another process attached while it's up** gets the same script through `pickers.ts`' hold, before it runs (`armedBorn`, by tab); one added after the guard came down is taken off at once.
  - **It's taken off** once `unguard`'s wait is over, before the frames are read again, and by `drop` and a failed `guard`. A document born blocking comes down with the rest. If the top's loader changed since arming (a submit's Enter navigated, and the next page, born blocking, would answer for it with `{ moved: false }`), `unguard` says *gone*, as before #444: done if the page committed another document (`tools-act.ts`).
- **What a block stops** is also counted on the outermost same-origin ancestor's guard, so a frame removed before `unguard` can't take its *moved* with it (SF1).
- **`unguard`:**
  - It waits for the target's last event only (at most 250 ms), then disarms the blocks with no wait (SF4).
  - *moved* comes from any document; *lost*, *passed* and *keydownPassed* come from the target alone.
  - A document armed at `guard` time that now fails its live check (a `document.open()` mid-action) counts as moved, while the main frame didn't navigate (SF1).
- **`watchPress`, `pressSeen` and `keySeen`** ask the target's guard through the same session.
- **`dropAgentGuard`** (your key or click took the tab): `openDeep` registers a drop for its tab that goes through the open session's `sendCommand` directly, never `withDebugger`, which would wait behind that very session (SF4). The preload's IPC drop stays as well.

### 6. The values check counts fields made meanwhile (Argon's B3)

- `values`' compare also counts a field made after `remember` (not in the remembered map), only if the text is in it (#368, Opus's B1: a form that grows as you type is no text elsewhere); never for a value set (setValue).
- So text that went into a field the page made during the input says *typed elsewhere*. That was false for typing from #368 until #417: `type` passed `newFields: false` too (the test was `value !== undefined`, and `value` is `null` for typing), so a field made meanwhile went unchecked (Neon's B2).
- **Only a field text insertion (`insertText`) can land in counts** (#416): one that matches `:read-write`, the browser's own test. That's a writable text-like input (`text`, `search`, `email`, `url`, `tel`, `password`, `number`, and since #417 the date-like ones: `date`, `month`, `week`, `time`, `datetime-local`), a writable textarea, or an editable element, whatever its tag says (an editable `<fieldset disabled>` or `<button>` takes text; a field inside a disabled fieldset doesn't: #417, Opus's B1 and Neon's SF2). A checkbox, a radio, a select, another kind of input, or a read-only or disabled field never takes inserted text, so text in one was set by the page (a checkbox's `on`, a live preview, a copy). It's never said to be elsewhere.
- **What could take text at `remember` counts too** (#417, S1): a field writable then, that the page turns read-only, disabled or a checkbox after the text went in, still counts if its value changed.
- **And one gone from the walk since** (#420, Opus's SF1 on #417): a field that could take text at `remember` and isn't walked now (removed; switched to `hidden` or a button type; its `contenteditable` or its frame's `designMode` off) counts if its value changed. It still reads one, detached or not; one that can't be read counts (fail closed).
- The filter holds because `values` runs only for `type` and a value set (setValue). `press_key` does change date fields, checkboxes and selects, but it has no values check (its blocks decide, §5).

### 7. A tab of yours (the assistant's lease)

- There's no per-document install there (no debugger attached for the tab's life).
- The preload's top guard gains the same live check in `arm`, so `document.open()` at the top fails closed there too (Argon's N1).
- Your tabs' frames get no preload, as now: focus that ends in one is refused.

### 8. The preload's frame blocks stay, as a second layer

- In an agent's tab the debugger-installed guard is the one relied on.
- **The preload's frame blocks** (the IPC block) stay as a second layer: put up with each arming, and any stop they report counts as moved. They're never waited for.
- **The preload's top guard isn't armed in an agent's tab** (found while building). Both guards listen for the same mark, and the first to hear it stops it there. Armed together, one of them would never be marked and would stop every input. In a tab of yours, it's still the only guard.

## For #352 (PR 3), recorded here

- **B6:** an editor frame's ref answers *changed* on every action. Its name is its frame's, and the act compares the body's own. In `designMode` or with `<html contenteditable>`, `values` also counts `<html>` as another field (*typed elsewhere*). PR 3 names an editor frame by its frame, as the snapshot does, and counts one field per editor document.
- **SF3:** focus inside a frame is checked by the `activeElement` chain alone, never `hasFocus()`, which is false in a parked tab. (Not reproduced in the probe, whose tab had the OS focus; adopted anyway, since the chain already proves it.)
- **N2:** the mark's `CustomEvent` from the element's own window.
- **Tests (Argon):**
  - the focus stolen before the input arrives (a timer after the check) into each kind of frame, and to the top or a sibling frame;
  - a same-document and a cross-frame `beforeinput` theft;
  - `Space`, and `Enter` in a textarea, on `keydown`.

## Tests for #354 (each failing first)

- **Focus moved into a frame's field** while the guard is up for a top field (through the test hook, by text and by key):
  - a static `<iframe src>`, a script-set `src` frame, a script-made blank frame, a `srcdoc` frame and a `blob:` frame (#368);
  - each: stopped, *moved*, nothing typed in the frame.
- **`document.open()` at the top**, then `type` or `press_key`: refused before any input, the click included (nothing pressed), with *Chord can't guard typing on this page*.
- **A benign `document.write` blank frame** (no listener of its own): typing at the top works, and the focus stolen into it is stopped. A hostile one (its own window capture `keydown`) fails closed before any input.
- **B3:** the target's `beforeinput` moves the focus to a password field in the same document, or to a frame's field: nothing typed anywhere, *the focus moved*.
- **#368:**
  - a page that spoofs its `defaultView` after `document.open()`, at the top and in a blank frame: refused before anything is pressed;
  - a form that grows as you type (a checked box, a select): typed, nothing said to be elsewhere;
  - a blank frame written as the field is pressed: put back as the guard arms, typed.
- **Another site's frame, `sandbox=""`, and `sandbox="allow-scripts"`** on the page: typing at the top works, and the focus stolen into each is stopped.
- **A clobbering page** (`<div id="__chordAgentGuard">`, `<form name="addEventListener">`): the guard installs, arms and stops.
- **Unit:**
  - the guard script's state machine in a stand-in window: live check, block, birth-armed, moved kept after removal, the `blur` rule;
  - guardOps: one call when all live, put back, *cant* when the page listens, put back as it arms, a frame of another process that can't be armed, a frame one walk doesn't reach, drop;
  - pickers: the frames' sessions, gone with a detach.
  - Not unit-pinned: `values` (the growing-form E2E row pins it), and the drop registry's wiring in deep.ts.
  - Not pinned at all: `values`' unreadable field (`readValue` null, counted as changed). It's defensive, unreachable from a page (#423).
- **Perf:** the snapshot and act budgets (agents-snapshot) ×3 against main. The guard's ready check adds two session calls per text or key action (measured, in the PR).

## Limits

- **A blank frame that the page writes into and listens on first:** the page writes into a blank frame (`document.open()`, `document.write`) and adds a window capture listener for a guarded type there first (ad and tracker frames do). Typing then fails closed for the whole tab while that frame is there.
- **In a tab of yours:** typing stays top-frame only. A page there that already ran `document.open()` is refused before the field's click, nothing pressed (#403: the preload guard's `live()`, asked before any pointer or press).
- **Enter in a one-line field whose `keydown` moves the focus** (a game's bet) stays done, with the note, as at the top.
- **An agent's keys never reach a frame of another process at all** (found while testing). Electron's `sendInputEvent` delivers to the page's own widget, so a key with the focus moved into another site's frame lands nowhere, guard or not. The guard armed there, through that frame's session, is a second layer, unpinned by any test.
- **Text into another site's frame:** Electron's `insertText` fails outright when the focus is in a frame of another process ("Render frame was disposed"). An insertion stolen there fails closed before the guard is needed, so that row is tested with a key.
- **The live check's event** is an untrusted `keydown` with no key, dispatched at the document. The page's own listeners for that type on the document and its window see one at each check. A page that acts on any keydown, whatever its key, would see one.
- **A `document.open()` on a timer between the last check and the insertion** erases the guard with the text on its way. The disarm's live check then says *moved*, but the text may have gone where the focus was.
- **A tab of yours after `document.open()`:** the preload's guard fails closed there (§7), before anything's pressed (#403). The page's own listeners aren't checked; there's no debugger session to put the guard back with. A rewrite between that check and the press is still refused by `arm`, after the click.
- **`outermost()` climbs at most 16 same-origin levels;** a document deeper than that counts its stops in its own guard alone.
- **A frame of another process whose guard can't be armed** (its session gone, or it never answers): the action goes on, and the page's own documents' blocks still hold (#368, Opus). An agent's key never reaches such a frame anyway (above).
- **A field that can take inserted text and mirrors the text** (an editable mirror, made meanwhile or already there): typing is refused, *typed elsewhere* (fail closed, as #112 does). A read-only or disabled mirror, or a checkbox's or select's `on`, doesn't count since #416.
- **`values` matches a writable field by substring:** a new text field holding text that contains the typed text counts.
- **A field the page makes meanwhile, takes the text in, then turns read-only, disabled or another type, or is removed,** before the check: not counted. Only fields there at `remember` are kept as writable (#417, S1).
- **A field read-only or disabled at `remember` that the page makes writable, lets the text into, then makes read-only or disabled again** before the check: not counted. It could take text at neither end (#417, Opus's SF2).
- **A remembered field empty at `remember` and switched to `file`** before the check: the switch clears its value, so the text is gone and nothing changed to see. Like the script-copy case below, it's the event guard's. One that had a value still counts: it changed to `''`.
- **A framework re-render or block editor that replaces the focused field:** the target itself gone is refused as *changed* (`why: 'replaced'`) before `values` runs. *Typed elsewhere* is only for another new writable element holding the text while the target stays connected (fail closed, #354's intent; the other side of #417's B2).
- **A throw or early refusal between `remember` and compare** leaves the remembered fields' references in the page's globals until the next `remember`. They never leave the page.
- **A page that copies the text out by script and then clears the field** before the check: the values check sees no change. The event guard (§5) is what catches the focus moving.
- **An existing checkbox switched to a text field whose value stays the literal `on`** isn't counted: its value didn't change.
- **Disarm's live check** runs when the guard comes down, not as each event lands: a document erased between its last event and the disarm says erased.
- **Enter 10–20 ms into its window** after a page moved the focus is reported done, with the moved note, as at the top.
- **A block only erased meanwhile** (an ad's blank frame written as the text goes in) is said apart from one that stopped something: for text, the values check decides; for a key, it counts as moved (#368 round 2, Opus's S3).
- **A key with a block only erased meanwhile** (no values check for a key): said *lost* ("some of it may not have reached the field"), never *nothing was typed* (#368 round 3).
- **A hostile frame of another process that stalls its live check** past the session's command limit (DEEP_COMMAND_MS) twice answers nothing, so it's skipped like a session gone. The top's own *lost* and *moved* stay honest.
- **No E2E for the user typing into another site's frame after the guard comes down;** the unit covers its top unblocked (S1).
- **The assistant's lease in a tab of yours:** frames there have no guard (no preload in your tabs' frames). Focus that ends in one is refused, as before.
- **Born blocking (#444), what it doesn't cover:**
  - a frame of another process attached outside the window (before `guard` adds the script, or after `unguard` takes it off);
  - a born frame's own `document.open()`, or a `javascript:` URL it's sent to: either rewrite erases its guard like any other, and only the disarm's live check sees it;
  - a frame removed while `unguard` counts: its stops counted on its outermost same-origin ancestor stay, the rest go with it;
  - prerendered pages, pages restored from the back-forward cache, and popups: none is a new document of this tab's sessions;
  - an identifier gone stale after a session re-attaches: its removal fails, and the script's own end time stops it.
- **Its cost:** one `Page.addScriptToEvaluateOnNewDocument` per session at `guard`, and one removal per session at `unguard`, through the debugger.
- **Its end comes after the guards':** it's stamped `GUARD_SETUP_MS` (10 s) past the setup's start, plus 30 s, so it outlasts every guard the setup arms. A setup the page stretches past 10 s arms nothing: `guard` drops what it armed and refuses (#524 round 3, Fable's S, measured at 44 s).
- **A script added after an answer that timed out** can still arm a document up to its end, and that document's guard then lasts its own 30 s: blocking up to 60 s from `guard`.
- **`unguard`'s count for the page's own frames** (`reached` against the frames read) isn't gated by origin, as `armRoot`'s now is (from before #444).
- **The one-call path** is taken only when a walk from the top reached every document, the windows it couldn't enter were only other sessions' frames right under its own, every document is of the top's one origin (none given, `"null"` and `""` never count as one), and every root read again after the walk is the same: the same other sessions' roots, and this root's frames cut by that fresh read (#524 rounds 3 and 4: a frame of another session that moves into the page's process keeps its id). `drop` and `unguard` check the same before they trust one call. A frame nested deeper than 8, one `document.domain` keeps out, or a frame added while it walks sends it down the per-document path.
- **about:blank and srcdoc frames** take the per-document path (the tree gives them no origin, or not the top's): two calls per frame at `guard`.

## #391's items

#391 listed the limits #354's and #368's reviews accepted. Each is fixed with a test, or kept here with its reason:

| #391's item | Now |
| --- | --- |
| A `document.open()` on a timer between the guard's check and the insertion | Kept: *A `document.open()` on a timer…* (the disarm's live check says *moved*) |
| Your tabs after `document.open()`: `type` still sent the click before failing | Fixed in #403 (#430): the preload guard's `live()` is asked before any pointer or press (*In a tab of yours*, *A tab of yours after `document.open()`*). A rewrite between that check and the press is still refused by `arm`, after the click |
| The assistant's lease: same-origin frames in your own tabs | Kept: *The assistant's lease in a tab of yours* and *In a tab of yours* (top frame only; focus that ends in a frame is refused) |
| `outermost()` stops at 16 levels | Kept: *`outermost()` climbs at most 16…* |
| A frame of another process that can't be armed is skipped | Kept: *A frame of another process whose guard can't be armed* (the page's own documents' blocks still hold) |
| A hostile frame of another process that stalls its live check | Kept: *A hostile frame of another process that stalls…* (skipped like a session gone; the top's *lost* and *moved* stay honest) |
| `values` matches substrings: typing "on" matched a new checkbox | Fixed in #416: only a field text can be inserted into counts (§6). The substring match on a new writable field is kept (fail closed) |
| A mirror or live preview made during typing is refused as *typed elsewhere* | Fixed in #416 for a read-only or disabled mirror, a checkbox and a select. A writable mirror is kept (fail closed, as #112) |
| The live check runs on entry to `disarm()`, not in `finish()` | Kept: *Disarm's live check* |
| Erased-only blocks: the values check decides for `type`, `lost` for keys | Kept: *A block only erased meanwhile* and *A key with a block only erased meanwhile* |
| No E2E for the user typing into another site's frame after the guard comes down | Kept: *No E2E for the user typing into another site's frame…* (`sendInputEvent` can't reach it; the unit covers its top unblocked) |

The values check's own gaps found since (#417, #420) are in the limits above.
