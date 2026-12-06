# Acting inside same-site frames (#210): design and threat checklist

Part of #209. **Status:** PR 1 (read only) shipped in #320; PR 2 (click and hover) in #351; PR 3 (text, keys and choices, on the guard in `docs/decisions/S18-m2g-timed-pages/typing-guard.md`) is #352.

## Outcome

An agent can read and act inside a same-origin frame (an embedded form). Other-origin frames read `[contents not accessible: another site]`. Acting there passes the same checks as the page: the site card, risky steps, the Fetch hold and `isAgentInput`. Out of scope: other-origin frames (#275), `embed` and `object`.

## Decisions

**Decision 1: "same site" is same origin, for this slice.** A frame is read only when its window origin equals the top's (`contentWindow.origin === window.origin`), never on a readable document alone. Covered: same-origin, `srcdoc` and `about:blank` frames, nested up to 3 deep. Still closed: subdomains, sandboxed frames without `allow-same-origin`, and other sites. Why it's safe: a same-origin frame shares the top's scheme, host and port, and could sit in the top document with the same powers, so the top's card covers it. Sends are held by destination. Other origins on the same site need per-frame cards (#275). An ordering call, not a scope cut (the owner, 2026-11-26).

**Decision 2: agent tabs only.** Your tabs have no preload in their frames. There, a same-origin frame's contents are read-only, with no refs, and acting inside one is refused.

## Design

- **Snapshot.** The walk enters a same-origin frame's body as the frame node's children, within the same depth, scan, time and ref budgets. Each ref inside records its **frame chain**: each `<iframe>` on the way down and the document it held, as WeakRefs. `wait_for` and the refind walk frames too.
- **Staleness (B5).** One check (`SNAPSHOT_LIB`), used by `act.ts` and by `deep.ts`'s `openDeep`, `CHECK_FN` and `open()`. For each link *i*: `frame_i.isConnected`; `frame_i.ownerDocument === doc_(i−1)`; `frame_i.contentDocument === doc_i`. Then `el.isConnected && el.ownerDocument === lastDoc`. `press_key` never calls `deep.hit()`, so `open()` checks it too.
- **Pointing (B7).** The rect is translated out frame by frame (each `<iframe>`'s border and padding) and clipped to each frame's viewport. A transform, scale, rotate, perspective or zoom other than 1, on the element, any `<iframe>` in the chain, or any ancestor (through shadow hosts), is refused: *Chord can't place the pointer there*. The move is awaited on the element's own window.
- **Hit tests (SF2).** The top `elementFromPoint` must land on the chain's first `<iframe>`; the frame's must land on the next, down to the element. A frame over the point that isn't on the chain is *covered*. `deep.ts`'s `DOM.getNodeForLocation` is checked against the chain, and the node is resolved in the main frame's Chord world (Spike A). An unresolvable hit is named by its frame element, never *couldn't check*.
- **Focus (SF2, SF3).** Focus is the element's only if, top-down through open shadow roots, each document's `activeElement` is the next `<iframe>`, and the last is the element. `hasFocus()` isn't used: it's false in a parked tab.
- **Realms (N1).** `setValue`, `choose`, `riskOf` and `shapeOf` use the element's own window's prototypes; checks use `nodeType` and `localName`, never `instanceof` (Spike C).
- **Risk (B4).** `riskOf` resolves addresses against the element's own document's base, and reads forms through its own window's prototypes.
- **Shown (B4).** The `<iframe>` and every frame on its chain must be shown (a few pixels, not put off the page) and visible. `shown()` measures against the element's own window.
- **Identity (B6, SF3).** The walk starts a new ancestor chain at each frame's document, so places and items stop at the frame. Each frame on a chain records its name, items, unnamed row, place (`refPath`) and index among siblings; any change is *changed*, never *not yet*. Frames are part of identity and twin signatures. The refind looks only in the ref's own document.
- **Editor frames (B2).** A frame whose document is an editor (`designMode`, or an editable body or root) is one textbox, named by the frame's title and its own label. Never walked, so its text never reaches the outline.
- **Frame tag (N1, NSF2).** A frame is a frame by its tag (`iframe` or `frame`), whatever role the page gives it. A `role=button` iframe is never a button with a ref. A frame's own fallback is never walked or read, and `words()` skips frames in any name (S2).
- **Hidden at the root (NSF3, S3).** A document hidden at its root (`hidden`, `aria-hidden="true"`, `inert`, or CSS) is never read: `[contents not read: not shown]`. At the top, `aria-hidden` alone doesn't count.
- **Not read, said why (N5).** `[contents not read: not shown]` or `[contents not read: too deep]`.
- **Watching (SF1).** `wait_for` observes each entered frame's document. An action on a frame ref settles on that frame's document too, and waits for a frame's load only for that frame's own same-origin navigation (`did-frame-finish-load`). An aborted load ends the wait.
- **Budgets.** A frame's nodes count toward the same scan, time and ref budgets. A cut is reported (`cut.refs` or the node cut), never silent.
- **`frameRefs` (B1, B3, F8).** The snapshot takes `frameRefs`, true only for an outside agent's own tab (no lease, `mayAct` clear). Elsewhere, frame contents are read with no ref. `tools-act.ts` refuses a frame ref under any lease.
- **Finds (NN2).** A find stops at a frame: a control there is `in iframe "Payment"`.
- **Editor labels (SF2, PR 1).** An editor frame is labelled by its frame's name and its own label, so a "Card number" or "Password" editor frame is that sensitive field (no ref).

## Review rules, by label

- **B1:** origin check, as above. **NN1:** an editor frame's field is cut (`cut.refs`) when the budget is full, never silently given no ref. **NN3:** the chain helper and frame-realm prototypes are first used in PR 2. **NSF1:** `wait_for` treats an editor frame as one textbox. **NSF4:** `shown()` is the frame's own. **N2:** a CSP-sandboxed top's frames stay unread. **S1, S2 (#351):** an action waits only for that frame's own load; identity transforms and plain 2D translations on an ancestor aren't bent; `hit` checks the chain again after its wait, and a removed frame is *stale*. **N3 (PR 3):** a titled editor frame answers *changed* on any action.

## PR 3: text, keys and choices

Text, keys and choices on a frame ref. The guard is per document (`docs/decisions/S18-m2g-timed-pages/typing-guard.md`).
- **Spike D (before #354):** a static `<iframe src>`'s first document had no live guard (3 of 3 runs); script-made blank frames never got the frame guard; `document.open()` erased every listener. Fixed first in #354.
- **B8:** every document of an agent's tab carries the guard, installed through the tab's debugger before the page's scripts (Spike E). The **target frame** (the one holding the element, found by `DOM.describeNode` on the chain's last frame element, never by URL or title) takes input only for its marked element. Every other frame and the top block every trusted key and insertion, counted as *moved*. Other-process frames get the IPC block, acknowledged with a nonce, and input waits at most 250 ms for every answer.
- **`unguard`** waits for the target's last event (250 ms at most), then disarms every frame. *Moved* comes from any frame; *lost*, *passed* and *keydownPassed* from the target alone.
- **Realms and values:** `select`'s range and selection, `choose`'s and `setValue`'s setters and `Event`, all from the element's own window. `values` walks every same-origin frame; an editor document counts as one field.
- **Sensitive fields:** `focusOk` refuses a sensitive field with `said.field`. A "Notes" frame whose body is a "Password" field is refused, nothing typed (SF2, S1).
- **`isAgentInput`:** unchanged. Every frame's input arrives through the tab's one `webContents`, so your key in a frame pauses the agent.

## Threat checklist

| # | Threat | Answer |
|---|---|---|
| F1 | A control the snapshot wouldn't show, reached through a frame | The same rules inside frames (hidden, inert, `aria-hidden`, closed roots, budgets); a frame not shown is never entered (B4); an editor frame is one field (B2) |
| F2 | A frame navigates, or a node moves document, between snapshot and act | The chain check (B5): stale, nothing done |
| F3 | A frame over the point | Only the chain's own frames count at each level; anything else is *covered* |
| F4 | The pointer lands elsewhere | Both hit tests must agree; the move is compared frame-locally; a transform or zoom anywhere on the chain is refused (B7) |
| F5 | Typed text or a key lands in another frame or the top | One guard per document (B8): only the armed target accepts; the rest stop and say *moved* |
| F6 | What a frame sends | Unchanged: the Fetch hold covers every frame; the card names the destination |
| F7 | Risk judged from the wrong document | `riskOf` resolves against the element's own document |
| F8 | The assistant, in your tab (or a shared tab), acts in a frame | `frameRefs` false there; a frame ref under a lease is refused (B3) |
| F9 | A sandboxed, other-origin or opaque top's frame is read | Entered only when origin equals the top's and isn't `'null'` (B1) |
| F10 | Passwords and card fields in a frame | `sensitiveField` unchanged; described as the top's are |
| F11 | A huge frame, or many | Same budgets; at most 3 nested |
| F12 | A refind into another frame, or twins across frames | The refind looks only in the ref's own document; frames are part of identity (B6) |

## Limits

- **Frame-first starvation:** many frames before the page's own content can spend the budgets. Reported as a cut.
- **An ancestor hidden by CSS** (`display: none` above the iframe) is entered: `shown()` checks the iframe only.
- **`-webkit-user-modify` text** is read, as at the top. `allow-same-origin` sandboxed frames are entered; their text is untrusted page text.
- **`read_tab`** never reads frames' contents.
- **`wait_for` across a frame's navigation** isn't woken by the new document until the next 1 s poll.
- **A frame moved within the same item** answers *not yet* until PR 2 records its position (SF3).
- **A frame hidden at its root when `wait_for` first looks** isn't watched: un-hidden, it's met at the next poll.
- **`content-visibility: hidden` on a frame's body:** its direct text is read; its elements are skipped.
- **A top hidden at its root** reads empty, with a note that it may still be loading.
- **A body hidden by `visibility: hidden`** with a child set back to visible stays unread: the safe side.
- **PR 2:** a right-to-left frame with a classic scrollbar on its left, or a vertical writing mode, can make both hit tests fail closed. SVG filter displacement moves pixels, not boxes; both tests agree on the layout box.
- **PR 2:** a control in a named item inside a frame is said to be in that item, not the frame. Frames inside open shadow roots aren't watched by settling.
- **PR 2:** a `sandbox="allow-same-origin"` frame without `allow-scripts` may never show its move, so a click answers *no move* (fails closed). Untested.
- **PR 3:** an agent's keys never reach another process's frame (`sendInputEvent` delivers to the page's widget); the guard there is a second layer. `insertText` fails there, so a stolen insertion fails closed.
- **PR 3:** a blank frame the page writes into and listens on first makes typing fail closed for the tab while it's there.
