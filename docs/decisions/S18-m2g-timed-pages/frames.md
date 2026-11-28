# Acting inside same-site frames (#210): design and threat checklist

Part of #209. **Status: PR 1 (read only) shipped in #320. PR 2 (click and hover) shipped in #351 (#347), with Argon's design pass folded in (*PR 2: Argon's design pass*, below). PR 3 (text, keys and choices) is #352, built on #354's typing guard per document (typing-guard.md): its design and how it was built are below (*PR 3: text, keys and choices*).** Argon cleared the design (2026-11-26) after its round-1 blockers; their changes are in *Argon's review: what changed*, and folded into the sections they touch.

## Outcome and Done when (#210)

An agent can read and act inside a frame of the same site (an embedded form), instead of seeing an empty box.
- The snapshot shows a same-site frame's contents with refs. Other-site frames still read `[contents not accessible: another site]`.
- A click or typing inside the frame passes the same checks as the page: the site card, risky steps, the Fetch hold, and input classified by `isAgentInput`.
- Fixtures: a same-site frame with a form, a nested frame, and a frame that navigates to another site mid-task (refused as stale).

Out of scope: other-site frames, `embed` and `object`.

## Where things are today

The snapshot runs in Chord's world (4400) of the **main frame** only.
- A frame is a node, `- iframe "Title"`, never entered (`snapshot.ts:471`).
- `[contents not accessible: another site]` is set when `contentDocument` can't be read (`:451`).

Every acting check assumes one document:
- **`act.ts`:** `point` clamps to the top viewport and hit-tests with the top `elementFromPoint`, and a hit on any frame is never the element's (`FRAMES`, `:354`). `hit` listens for the top window's `mousemove`. The focus checks start at the top `document.activeElement`. `riskOf` resolves addresses against the top `location`.
- **`deep.ts`:** the debugger's hit test rewrites any hit inside a child frame to the frame's owner element, so it says *covered* (`:209-216`). It keeps one Chord world per tab, the main frame's (`:121-182`).
- **The input guard:** in agent tabs every frame has the preload. A frame's guard (`installFrameGuard`) stops **every** trusted key and insertion while it's up, on the premise that agent input is only ever for the top document. `page.ts` talks to the main frame's guard only (`inPreload`). `pressSeen` counts the top window's mouseups.
- **Already right:**
  - **The Fetch hold:** covers every frame, same process or not (`sends.ts:5`).
  - **`isAgentInput`:** per tab, frame-blind, and needs no change.
  - **`values`:** already walks same-origin frames (`act.ts:296`).

## Decision 1: "same site" is same origin, for this slice

The snapshot's world can reach a frame's document only when it's of the **same origin** as the top page: `contentDocument` readable. That's what this slice opens:
- a frame at a same-origin address;
- `srcdoc` and `about:blank` frames, which inherit the top's origin;
- frames nested in those, at most 3 deep.

**Still `[contents not accessible: another site]`:**
- a frame of another subdomain of the same registrable site (`a.example.com` in `www.example.com`): `contentDocument` is null;
- a sandboxed frame without `allow-same-origin` (an opaque origin, never the same site: S18 :832);
- every other site.

**Why:** reaching a cross-origin frame needs per-frame script runs and per-frame worlds (`WebFrameMain`, or the debugger), a second design. Every frame this slice opens shares the top's origin, so the **site card, the risky-step cards and the Never sites stay the top's**: the frame can't be another site.

**Decided** (the owner, via the planner, 2026-11-26): same-origin first. This is an ordering call, not a scope cut. Frames of another origin on the same site, and sandboxed frames, are **#275**: per-frame worlds, with the site card, the risky cards and the Never sites deciding per frame.

**Why the top's site card covers a same-origin frame, and why that's safe:**
- The card asks *may the agent act on this site*, and the frames this slice opens are of **the top's own origin**: same scheme, host and port.
- Anything inside them is already that site's own code and content. The page could put the same form in its top document with the same powers, since a same-origin frame and its parent can reach into each other's documents and run each other's scripts.
- So the card the user answered for the top covers exactly what the frame can do.
- **Never sites:** a Never site can't be a frame of another origin's page here, since that frame is cross-origin, which this slice never reads. A Never site's own same-origin frames are never reached, because its top is never read.
- **What leaves the frame:** sends are held by their **destination**, not their frame (`sends.ts`), so a frame posting to another site still raises the card for that site, as the top's form would.
- **Where it stops being safe:** a frame of another origin, even one on the same site. A subdomain can be another party (a user-content host, a third party's CNAME), and there the top's card would be answering for someone else. That is why those frames wait for #275, where cards decide per frame.

## Decision 2: agent tabs only (decided, 2026-11-26)

Your own tabs (the assistant acting on a tab you have open) have no preload in their frames (`preload/page.ts:148`), so no guard there. There:
- the snapshot shows a same-origin frame's contents, read-only (no refs);
- an action on anything inside a frame stays refused, as now.

## The design

**Snapshot** (`snapshot.ts`):
- The walk enters a same-origin frame's `contentDocument.body` as the frame node's children, at the same depth rules, within the same scan, time and ref budgets.
- Each ref kept inside a frame records its **frame chain**: each `<iframe>` element on the way down and the document it held then, as WeakRefs.
- `wait_for` and the refind walk frames the same way, so a ref inside a frame can be found again inside the same frame.

**Staleness:**
- Every step checks the chain first: each recorded `<iframe>` is still connected, and its `contentDocument` is still the recorded document.
- A frame that navigated (to another site or not), was removed or was replaced makes the ref stale.
- This closes the gap where an element of a navigated-away document still says `isConnected`.

**Pointing** (`act.ts`):
- The element's rect is translated out frame by frame: each `<iframe>`'s rect, its border (`clientLeft`/`clientTop`) and its padding.
- Any frame on the chain with a CSS transform, or a zoom that isn't 1, is refused (*Chord can't place the pointer there*): fail closed, never a guessed point.
- The point is clamped to each frame's viewport and to the top's.

**The page's hit test:** the top `elementFromPoint` must land on the chain's first `<iframe>`. Inside it, that frame document's `elementFromPoint` at the local point must land on the next `<iframe>`, and so on down to the element.
- A frame put over the point that isn't on the chain is still *covered* (the cover named by its title), as now.
- `FRAMES` stays a refusal everywhere except "the recorded frame, at this level of the chain".

**The pointer's move:** awaited on the frame's own window (same origin, so reachable).

**The debugger's hit test** (`deep.ts`):
- `DOM.getNodeForLocation` already returns the node inside the child frame. Instead of rewriting it to the owner element, the climb checks each frame boundary against the ref's chain, then checks the node is the element or inside it.
- That node is resolved into the main frame's Chord world, the context deep.ts already keeps: Spike A showed it is the very element the ref holds.

**Focus, select, text and keys:** `deepFocus` starts from the element's own document's `activeElement`, and the top's `activeElement` must be the chain's first `<iframe>`. `select` uses the element's own document and window.

**The guard:**
- The frame holding the element arms the same rule as the top: input only for the marked element. Its guard already hears the mark's `CustomEvent`, since DOM events cross worlds.
- Every other frame, and the top, still stop everything while the guard is up.
- `unguard`, `keySeen` and `pressSeen` add up the counts from the frame that holds the element. Main asks that frame's guard through the debugger, in the frame's preload-world context (Spike B).

**Risk** (`riskOf`): addresses are resolved against the element's own document (`ownerDocument.baseURI`), and a form with no action posts to that document's URL. Same origin, so the same site, but the right path.

**read_tab by part, and boxes:** parts inside frames get no box ref in this slice: read-only through the snapshot, as now.

## Argon's review: what changed (2026-11-26)

### Before PR 1

**B1. Same origin by origins, not by a readable document.** A frame is entered only when `window.origin !== 'null'` and `iframe.contentWindow.origin === window.origin`, and its `contentDocument` is readable.
- `window.origin` is the tuple origin, which `document.domain` never changes. A subdomain that relaxed `document.domain` to the parent's stays *another site* (#275).
- An opaque top (a CSP `sandbox` page: `window.origin === 'null'`) never enters any frame, `srcdoc` and `about:blank` included.
- Each nested frame is compared with the top's origin, never only its parent's.

**B2. An editor frame is one field.** A frame whose document is an editor (`designMode === 'on'`, or its body or root element editable) is shown as the top's editor page is:
- one `textbox`, named by its labels (the iframe's title), `[empty]` or `[filled]`;
- never walked, so what's typed never reaches the outline;
- `wait_for`'s text search never looks inside it.

**B3. F8's plumbing, in PR 1.**
- `page.snapshot` takes `frameRefs`. It's true only for an outside agent's own tab: no lease (`!scope.act?.lease`) and `mayAct` clear. Elsewhere (the assistant in your tab, a tab shared with an agent), a frame's contents are read with **no** `key`: no ref inside any frame.
- `tools-act.ts` also refuses a frame ref whenever there's a lease, as a second line.
- F8's tests (unit and E2E) are in PR 1. The "outline flag" in the note was this flag, not #204's `outlineOnGo`.

**B4. A frame that isn't shown isn't entered.**
- A frame is entered only if the `<iframe>` itself is `shown` (at least a few pixels, not put off the page) as well as `visible`, and so is every frame on its chain. A 0×0 frame, or one at `left:-9999px`, is listed without contents.
- `shown(el)` and `visibleField` measure against the element's own window (`el.ownerDocument.defaultView`: its `innerWidth`, `innerHeight`, `scrollX` and `scrollY`), never the top's globals.

**B5. Staleness checks each document on the way.** One shared check (in `SNAPSHOT_LIB`, called by `act.ts` and all three places in `deep.ts`: `openDeep`, `CHECK_FN` and `open()`), for every link *i* of the chain:
- `frame_i.isConnected`;
- `frame_i.ownerDocument === doc_(i−1)` (the top's `document` first);
- `frame_i.contentDocument === doc_i`.

Then `el.isConnected && el.ownerDocument === lastDoc`, where `lastDoc` is the top's `document` for a ref with no chain. A live node moved (adopted) into a frame, out of one, or between frames is stale, and so is a frame moved into another document. `press_key` never calls `deep.hit()`, so `open()` checks it too.

**B6. Place and items stop at the frame; frames are part of a ref's identity.**
- The walk starts a new ancestor chain at each frame's document. `placeOf` and `itemsAt` are then within `el.ownerDocument`, as `refPath(el)` and `itemsOf(el)` climb, so a frame ref is never "changed" on its own path.
- The ref's frame chain (each frame's snapshot node index) is part of the twin signature and of the snapshot id (`sidOf`). Buttons alike in two sibling frames are never twins. A node adopted into another frame gets a new id.
- The refind looks only in the ref's own last document.
- F12's test removes Left's button and keeps Right's: Left's ref is changed, Right's is never touched. (In PR 1 every frame action is refused; the test checks the answer is *changed*, never *not yet* or *ambiguous*, and that nothing in Right is pressed.)

### Before PR 2

**B7. Pointing through frames.**
- The element's rect is clipped to each frame's viewport (`[0, innerWidth] × [0, innerHeight]` of each window) as it's translated out to the top.
- `hit` awaits the pointer's move on the element's own window and compares it with the **frame-local** point, translated back down the chain.
- The `±3 px` move-off for `no-move` goes in the direction that stays inside the frame.
- Refused (*Chord can't place the pointer there*):
  - any `transform`, `scale`, `rotate`, `perspective` or a zoom that isn't 1 (`currentCSSZoom`) on the element, on each `<iframe>` on its chain, or on **any of their ancestors** (climbing through shadow hosts);
  - zoom or transform on a parent `div` (they aren't inherited, so checking the iframe alone misses them).

### Before PR 3

**B8. One guard in every frame of an agent's tab.**
- Every frame, the top included, runs the same guard. While an action's guard is up (`chord:agentGuard`), it stops every trusted key and insertion and reports `page:agentGuardStopped`, until main arms that one frame (`arm(until, mark)`, through the action's debugger session in that frame's preload world, with `awaitPromise: true`). That frame then takes input only for the marked element.
- So focus stolen to the top or to another frame is stopped and reported (*moved*), never typed.
- `unguard` and `dropAgentGuard` disarm the target frame and drop the block in every frame.
- The target frame's `watchPress`, `pressSeen`, `guard`, `keySeen` and `unguard` are methods on the open `DeepSession`, never a second `withDebugger`, which would deadlock. The frame is identified by `DOM.describeNode` on the ref's checked chain, never by URL or title.
- A script-made `about:blank` frame that was never navigated: Spike B's follow-up checks whether it has the preload world. If not, typing and keys there are refused (fail closed).

### Should-fix and nit

**SF1. Watching frames** (PR 1 for `wait_for`, PR 2 for settling):
- `wait_for`'s observer watches each entered frame's document, as it does open shadow roots, so a change there wakes it at once.
- After an action on a frame ref, settling watches that frame's document too, and a navigation of that frame counts as the action's: the diff waits for its load.

**SF2. Focus through nested frames and shadow roots** (PR 3). `deepActive(doc)` climbs `activeElement` through open shadow roots. Focus is the element's only if:
- `deepActive(document)` is the chain's first `<iframe>`;
- `deepActive(doc_i)` is the next `<iframe>` at every link;
- `deepActive(lastDoc)` is the element;
- `lastDoc.hasFocus()`.

**SF3. Test gaps**, each now in the threat table:
- **F1 (PR 1):** a closed shadow root inside a frame, and an off-screen frame and a 0×0 frame.
- **F10 (PR 1):** a card form's fields in a frame are described as the top's are (the same `sensitiveField` and the same line).
- **F3 (PR 2):** a decoy frame over the **target frame**.
- **F4 (PR 2):** a CSS-zoomed frame, and a frame in a transformed or zoomed `div`.
- **F5 (PR 3):** focus stolen on `keydown` (for `press_key`) and on `beforeinput` (for `type`).

**N1. Frame realms.** `setValue`, `choose`, `riskOf` and `shapeOf` use the element's own window's prototypes (`el.ownerDocument.defaultView.HTMLInputElement.prototype`, and the rest), never the top's. Checks use `nodeType` and `localName`, never `instanceof` (Spike C).

## PR 1's review (#320, rounds 1 and 2: Fable and Neon)

**Fixed in PR 1:**
- **SF1:** frame refs only where nothing is against acting (`mayAct(node) === null`): a tab shared with an outside agent reads frames with no ref, as a tab of yours does.
- **SF2:** an editor frame's field is labelled by its frame's name, so a "Card number" or "Password" editor frame is that sensitive field, as at the top (no ref; said what it is). **PR 3:** the action's own field description (`said.field`) must do the same.
- **SF3:** each frame on a ref's chain records its name and the items it's in; a frame retitled in place, or moved into another item with `moveBefore` (its document kept), answers *changed*, never *not yet*.
- **N1, then NSF2 (Neon, superseding it):** a frame is a frame by its tag (`iframe` or `frame`), whatever role the page gives it, in the snapshot, `wait_for` and the chain check alike. A frameset's frames and a `role=presentation` iframe are read; a `role=button` iframe is a frame, never a button with a ref; a `role=region` iframe of another site still says *another site*. A frame's own children (its fallback, never rendered) are never walked or read.
- **N5:** a frame of the top's origin that isn't read says why: `[contents not read: not shown]` or `[contents not read: too deep]`, never left to look empty.
- **NSF1 (Neon):** `wait_for` treats an editor frame as the snapshot does: one textbox named as its frame, matched by that line alone. Its text, its non-editable islands and its direct text are never read or watched, and a chip inside it is no button to wait for.
- **NSF3 (Neon):** a document hidden at its root (its `html` or `body`: `hidden`, `aria-hidden="true"`, `inert`, or not shown by `display`, `visibility` or `opacity`) is never read, by the snapshot or `wait_for`. A frame's says `[contents not read: not shown]`; a top's reads as empty.
- **NSF4 (Neon):** tests that `shown()` is the frame's own: a fixed button past the frame's width gets no ref, one scrolled out of the frame's view still does, and `wait_for` never sees into a frame that isn't shown.
- **NN1 (Neon):** an editor frame's field counts toward what's looked at, and when the ref budget is full it's cut (`cut.refs`), never silently given no ref.
- **NN2 (Neon):** a find over the snapshot stops at a frame: a control in a frame is `in iframe "Payment"`, never in an item outside the frame.
- **NN3 (Neon):** the chain helper (one check shared by the snapshot's look and `deep.ts`) and the frame-realm prototypes (*N1. Frame realms* above) move to PR 2, where they're first used.
- **With #273 (rebased onto it):** a row's identity (`rowLabel`) never reads a frame's children (its fallback, never rendered), as NSF2 says; a frame ref keeps its row and its frames in its id and twin signature.
- **Round 2, S1 (Fable):** an editor frame's field is labelled by both its frame's name and its own label, so a "Notes" frame whose body is a "Card number" field, or an untitled frame whose body is a "Password", is that sensitive field (no ref). **PR 3:** the action's own field description (`said.field`) must use both too.
- **Round 2, S2 (Neon and Fable):** a frame's fallback is in no control's name either: `words()` (forms.ts) skips `iframe` and `frame`, inside a button, a label, a link, a heading, or an `aria-labelledby` target.
- **Round 2, S3 (Fable):** at the top, `aria-hidden` on `html` or `body` doesn't count as hidden: it hides nothing on screen, sites set it by mistake, and WebKit and Firefox ignore it there. `hidden`, `inert` and CSS still do. In a frame, `aria-hidden` at its root still means not shown (NSF3). At the top, the root check is now a second layer: the walk's own checks already skip a `hidden`, `inert` or CSS-hidden body, so reverting the top's root check alone changes no test.
- **N2:** the CSP-sandboxed top's fixture pins that those frames stay unread. Chord's world can't read their documents there, so it can't test the `'null'` guard itself. The `document.domain` fixture is what tests B1's origin check.

**Measured** (Fable, a 4-CPU slot; invariant 9):

| Page | Snapshot |
| --- | --- |
| A flat page | 43–52 ms |
| The same content in 300 frames | 85–115 ms |
| 1,500 frames | 166–175 ms, cut (the budgets hold) |
| 20 one-megabyte editor frames | 12–14 ms (an editor frame is never walked) |

With a frame mutating every millisecond, `wait_for`'s watching kept the page at 252 of 300 timer ticks.

## Limits (PR 1)

- **A frame hidden by an ancestor** (its own box shown, an ancestor `display: none` or `visibility: hidden` above the iframe) is entered: `shown()` checks the iframe, not every ancestor's style.
- **`-webkit-user-modify` text** (an editor by CSS alone, no `contenteditable`) is read. This predates frames: the top reads it too.
- **`allow-same-origin` sandboxed frames** are of the top's origin, so they're entered. Their text is page text, inside the untrusted envelope like the rest.
- **`read_tab`** (the page read, and parts) never reads frames' contents.
- **Frame-first starvation.** The walk takes frames in document order on the same budgets as the top, so a page that puts many frames before its own content can spend the budgets in them. The cut is reported (`cut.refs` or the node cut), never silent.
- **`wait_for` across a frame's navigation** isn't woken by the new document's changes until the next 1 s poll re-walks (the observer was on the old document).
- **`blob:` frames** read like `srcdoc` ones (same origin, entered). **PR 3** must check that the preload guard covers them before typing into one.
- **Depth past 40** is clamped by the core's find (`depthOf`), as at the top; with `FRAME_DEPTH` 3 a frame adds little, but a deep page inside a frame reaches the clamp sooner.
- **A frame moved within the same item** (a `moveBefore` reorder, its document kept) still answers *not yet*, not *changed*: the chain records the frame's name and items, not its position. PR 2 owes position.
- **A frame hidden at its root when `wait_for` first looks** isn't watched: un-hidden, it's met at the next 1 s poll, not at once.
- **`content-visibility: hidden` on a frame's body:** its direct text is read by the snapshot and `wait_for`; its elements are skipped. Likely the same at the top.
- **A frame that turns editor mid-wait** stays observed, but nothing in it is read.
- **A top hidden at its root** (`hidden`, `inert`, or CSS on its `html` or `body`) reads empty, with the note that it may still be loading; the agent calls again.
- **A body hidden by `visibility: hidden`** with a child set back to `visibility: visible` is still unread: the document is treated as hidden, the safe side.
- **PR 2 owes** the row check for a frame ref (#273's `rowChanged` and `rowEmpty`, within the frame's own document: `act.ts` answers *not yet* before it today), and the chain check in `deep.ts` (its hit test and its look: `openDeep`, `CHECK_FN`, `open()`) and the `tools-act` refusal of a frame ref under a lease (the snapshot already gives none).

## PR 2: Argon's design pass (#347, 2026-11-27)

Click and hover act on a frame ref; text, keys and choices stay *not yet* (PR 3). What the pass changed:
- **B1:** the act's first look answers `inFrame`, and `tools-act` refuses right after it, before any site or step card, for what PR 2 doesn't do (type, press_key, select_option) and for any frame ref in a tab of yours (B3, F8). `act.ts` still refuses focus, focused, select, choose, setValue and values in a frame.
- **B2:** the pointer's moves are watched on the element's own window (a frame's never reach the top's, and its coordinates are its own). `hit` asks again, after the move's handlers have run, whether anything is bent and whether the point is still the element's through the live chain. The off-and-back nudge for a second click stays inside the frame's visible box.
- **B3:** `deep.ts`' check climbs a hit out of other documents through each frame's element (a decoy frame says *frame "Decoy"*). A hit in a frame that can't be resolved into Chord's world (another site's, a sandboxed one) is named by its frame's element, out to the nearest that resolves: *covered*, never *couldn't check*. `hit` gives the top window's scroll.
- **B4:** `riskOf` reads addresses against the element's own document's base, and a form through its own window's prototypes.
- **B5:** a replaced node in a frame is looked for again in the frame's own document.
- **SF1:** an action's settle waits for any frame's navigation it started (the main frame's alone counts as navigated), and watches the readable frames of the page's own origin.
- **SF2:** each frame's viewport without its classic scrollbars, and its content box; the hit test top-down through each level, open shadow roots pierced; bent means a `transform`, `scale`, `rotate`, `translate`, `perspective`, `offset-path` or a zoom anywhere from the element up, through each frame and its ancestors.
- **SF3:** each frame on a chain records its name, items, unnamed row, place among its ancestors (`refPath`) and index among its sibling frames; any of them changed is *changed*.
- **Nits:** the deep session needs its ref, not its node (a node replaced since answers *replaced*, for the retry); an editor frame's ref has `row: ''`.

**Limits (PR 2):**
- **A right-to-left frame with a classic scrollbar on its left:** the frame's offsets don't include it; if the shift is wider than the element, both hit tests fail closed (*covered*).
- **A vertical writing mode** on a frame's root: coordinates stay the viewport's; scrolling may differ.
- **SVG filter displacement** moves pixels, not boxes: both hit tests agree on the layout box.
- ~~**B4's base and realm** have no test~~: a relative link in a frame at a remove address pins the base (#351, Neon's N2; round 2). The step's risk reads the link's raw `href` against the frame's base, so with the top's base instead it's no step at all and is clicked: the row asserts the card comes before the click (the link's own handler never ran), not after it (sends.ts' card for what the click then asked).
- **`find` and an item inside a frame:** a control in a named item inside a frame is said to be in that item, not the frame (PR 1's precedence: the inner item first). Only a control directly in a frame gets the frame and the frame's own item (#351 round 2, Neon).
- **Frames inside open shadow roots** aren't watched by the action's settle (it walks `iframe` and `frame` from each document, not shadow roots), as open shadow roots at the top aren't.
- **A `sandbox="allow-same-origin"` frame without `allow-scripts`:** the move Chord watches for there may never be seen, so a click answers *no move* (fails closed). Untested.
- **Sub-pixel:** deep's check runs at `round(x + scrollX)`, the press lands at `round(x × zoom) / zoom`. At a page zoom other than 1 or a fractional scroll they can differ by under 1 px, which matters only for a 1–2 px sliver of a frame. The top has the same gap.
- **A 2D translation on an ancestor** (a panel slid in) is no longer bent: every box's rect, the frames' too, already includes it. One on the element or a frame itself still is.

**#351, round 1 (Neon, Opus):**
- **S1 (Opus):** an action waits for a frame's load only when its element is in a frame, only for a navigation at the top's origin, and only for that frame's own load (`did-frame-finish-load` by its tree node id), never the whole tab's. A top click that adds another site's slow widget answers when the top is done.
- **S2 (Opus):** an identity transform (`translateY(0)`, `translateZ(0)`, `scale: 1`, `rotate: 0deg`) isn't bent, and neither is a plain 2D translation on an ancestor.
- **SF1 (Neon) = N1 (Opus):** `hit` checks the chain again after its wait: a frame removed meanwhile is *stale*.
- **SF2 (Neon):** the ref's shape reads a form through its own window's prototype.
- **SF3 (Neon):** `deep.open()` checks the ref's chain too, and a top ref's element must still be in the top's document.
- **SF4 (Neon):** a hit in a frame whose owners never resolve is *covered* by a frame, never *couldn't check*. A cover with no name is said once (*a frame*).
- **N1 (Neon):** deep's climb stops at a decoy beside the inner frame, in a chain document, and names it.
- **Round 2 (Opus):** an aborted frame navigation (a 204, a download, a frame removed mid-load) ends the frame's wait too: `did-fail-provisional-load`, and the tab's loading over (`did-stop-loading`), never the 10 s limit.
- **Round 2 (both):** deep's climb stops at the first chain document, so a cover already in one is named itself; a role with no name takes its article (*an element*).
- **N3 (Neon), for PR 3:** a titled editor frame answers *changed* on any action (the snapshot names it by its frame; the act compares the body's own name). PR 3 aligns it with `said.field`.

## PR 3: text, keys and choices (#352; design for Argon, 2026-11-27)

`type`, `press_key` and `select_option` on a ref inside a same-origin frame, in an agent's own tab. A frame ref in a tab of yours stays refused before any card (B1, F8). What follows is the design, plus a spike that changes B8's premise.

### Spike D: the frame guard today (run 2026-11-27, Linux container, an agent's tab; throwaway, not committed)

`/frame-form` plus frames made by the top's script: no `src` (body filled), `src="about:blank"`, `document.write`, `srcdoc`, `blob:`, a script-set `src` to a page of the site, and one navigated twice. The guard was put up in every frame the way `toFrames` does (`chord:agentGuard`, sent again just before the key), the focus was put on the frame's input, and one trusted key was sent. Main listened for `page:agentGuardStopped`.

| Frame | Preload ran (its print stub is there) | Guard installed (`page:agentGuardState` asked) | Key stopped |
| --- | --- | --- | --- |
| Static `<iframe src>` in the page's HTML | yes | (before the listener) | **no** (3 of 3 runs) |
| Script-set `src` to a page of the site | yes | yes | **flaky** (no, no, yes) |
| The same frame navigated a second time | yes | yes | yes |
| `srcdoc`, `blob:` | yes | yes | yes (blob missed once, with the IPC sent once) |
| No `src`, `about:blank`, `document.write` | stub only (the parent's PAGE_LACKS reaches blank frames) | **never** | **no** |
| The top, armed, then the page calls `document.open()` | n/a | n/a | yes before, **no after** |

**What this means:**
- A frame's first document after its initial `about:blank` (the usual case: any `<iframe src>`) often has no live frame guard. The likely cause is Chromium reusing the initial `about:blank` Window for the first same-origin document, which clears the window's listeners or races the preload's install. A second navigation gets a fresh Window and a working guard.
- Script-made blank frames never run the frame guard at all. Electron's preload world is there as a debugger context (Spike B), but nothing of Chord's is in it.
- `document.open()` erases every listener on the window, in every world (the HTML spec's "erase all event listeners"). The top's guard API stays and still arms (`arm` answers true), but its listeners are gone.
- **This is a pre-existing hole, apart from PR 3.** Today, with an agent typing at the top and the page moving the focus into a static same-origin frame's field, the text lands in that field. The top's guard only says `lost`, and the agent hears *focus lost* afterwards. After `document.open()`, the top's guard stops nothing.

### B8, revised: a guard armed per action, never trusted from install

The install-time listeners can't be relied on, so PR 3 doesn't build on them.

**1. Installed before the page's scripts, in every document of an agent's tab, by Chord through the debugger.**
- The agent's tab keeps its debugger attached for its life (`agents/pickers.ts`). Through it, `Page.addScriptToEvaluateOnNewDocument` with `runImmediately: true` and a world name of Chord's installs the guard's script in a world of its own, in every frame's every document, before the page's scripts.
- Spike E (below) shows it runs first in every navigated frame and in blank frames. `document.open()` (and a `document.write` into a blank frame, which opens it) erases it; the live check below catches that.
- **Put back, once.** A frame whose guard fails the live check gets it installed again at arm time, through the session. It's then after any window capture listener the page added before; `DOMDebugger.getEventListeners` on that frame's window lists them. If the page has one for a guarded event type (`keydown`, `keypress`, `keyup`, `beforeinput`, the composition events), the action fails closed. Otherwise the guard put back is as good as first.
- The preload's guard stays, for the top of a tab of yours (no debugger there) and as a second layer.

**2. Armed per action, through the open `DeepSession`, never a second `withDebugger`.**
- `arm` runs in **every** frame of the page's process, through `Runtime.evaluate` in the guard world's context of each frame (the contexts the session already collects, by frame id and world name). Each must answer that its listeners are live, using a check only that world can pass: an event type random per install, heard by its own listener. A frame that doesn't answer, or whose listeners are gone (`document.open()`), fails the action closed before any input: *Chord can't guard typing on this page* (a new refusal), nothing sent.
- The **target frame** (the one holding the element, identified by `DOM.describeNode` on the chain's last frame element, never by URL or title) arms the top's rule: input only for the marked element, until its `until` event. **Every other frame, and the top,** arm as blocks: every trusted key and insertion is stopped, and counted as `moved`.
- Frames of another process (another site's) can't be reached by this session. They keep the IPC block, now acknowledged: `chord:agentGuard` carries a nonce, and each frame answers `page:agentGuardUp` with it only after its own live check passes (an answer from a guard whose listeners are gone would be a false yes). Input waits for every answer, at most 250 ms; a frame that doesn't answer fails the action closed. The focus can be put into another site's frame by the page (`iframe.focus()`), so this frame's block matters too.
- A frame made while the guard is up arms itself blocked, as now (`upNow`), and the session arms it as the new context appears.

**3. Read and disarmed through the same session.**
- `watchPress`, `pressSeen` and `keySeen` ask the **target frame's** guard: its window sees the click's `mouseup` and the key's `keydown`, never the top's.
- `unguard` disarms every frame. The answer: `moved` if any frame stopped anything (the target frame's own *moved*, or any block's count, or any IPC report); `lost`, `keydownPassed` and `passed` from the target frame alone. The top's `lost` no longer counts when the target is in a frame: the input's last event never reaches the top.
- `dropAgentGuard` (your key or click took the tab) drops every frame's, through the session if it's open and through IPC as now.

**4. The mark.** Unchanged: `focused` fires the mark at the element, inside its frame. DOM events cross worlds, so the frame's guard hears it, and a frame's event never reaches the top's window, so the top stays blocking everything.

### Spike E: a guard installed through the debugger (run 2026-11-27, Linux container, an agent's tab, 3 runs, the same each time; throwaway)

The agent's tab's own debugger (attached for its life) ran `Page.addScriptToEvaluateOnNewDocument` with `runImmediately: true` and a world name of its own, then loaded a page. Each document's first script was the page's: a window capture `keydown` listener that counts. Each frame's guard was put up through `Runtime.evaluate` in its world, the focus was put on the frame's input, and one trusted key was sent.

| Frame | Guard's world there | Live check | Key | Page's first listener ran |
| --- | --- | --- | --- | --- |
| The top | yes | passes | stopped | no |
| Static `<iframe src>` | yes | passes | stopped | no |
| Script-set `src` | yes | passes | stopped | no |
| `srcdoc`, `blob:` | yes | passes | stopped | no |
| `src="about:blank"`, filled by the parent | yes | passes | stopped | (no script of its own) |
| No `src`, `document.write` into it (opens it) | yes | **fails** | typed | yes |
| The same, the guard put back through the session | yes | passes | stopped | **yes** (the page's listener was there first; `getEventListeners` lists it as `keydown:capture`) |
| The top after `document.open()` | yes | **fails** | n/a | n/a |

**What this decides:** install through the debugger, as above. The live check catches every erasure, and the putting back fails closed exactly when the page's own listener would come first.

### Focus inside a frame (SF2)

`focused` and `focus` check the focus through the chain:
- `deepActive(document)` (the top's `activeElement`, climbed through open shadow roots) is the chain's first frame element;
- `deepActive(doc_i)` is the next frame element at every link;
- `deepActive(lastDoc)` is the element;
- ~~`lastDoc.hasFocus()`~~: dropped (Argon's SF3: a parked tab answers false); the `activeElement` chain proves it.

A closed shadow root on the way fails the check, as at the top. `focus` calls the element's own `focus({ preventScroll: true })`; the frame elements above it take the focus with it.

### Choices, selection and values in the frame's realm (N1)

- `select` selects the field's text through the element's own window (`win.getSelection()`, `doc.createRange()`), never the top's.
- `choose` and `setValue` use the element's own window's prototypes (`HTMLSelectElement`, `HTMLInputElement`), and `Event` from that window.
- `values` already walks every same-origin frame from the top. It keeps its list in Chord's world of the top, as now.
- A select's popup in a frame: `select_option` chooses by value, with no popup, as at the top.

### Sensitive fields in a frame

- `focusOk` refuses a sensitive field with `said.field`, as at the top. For an **editor frame** (its body or root editable, or `designMode`), `said.field` is labelled by the frame's name and by its own label together, as the snapshot labels it (#320's SF2, round 2's S1). So a "Card number" editor frame, or a "Notes" frame whose body is a "Password" field, is refused, nothing typed.
- A password or card `<input>` in a frame is refused as at the top (its own `autocomplete`, type and label).

### `isAgentInput` in frames

Unchanged, by construction: every frame's input arrives through the tab's one `webContents`, so `before-input-event` and `isAgentInput` see the agent's keys and yours alike, wherever the focus is. Your key in a frame pauses the agent and drops the guard in every frame; the agent's own keys into a frame never do. A unit row pins this for a key sent while the target is a frame.

### The user's own tab

A frame ref under a lease is refused before any card, as in PR 2 (B1, F8). The snapshot gives none there anyway (`frameRefs`). PR 3 adds no path for the assistant into frames.

### Threats PR 3 answers

- **F5:** focus stolen to the top on `keydown` (`press_key`), and on `beforeinput` (`type`), from inside the target frame: stopped by the top's block, said (*moved*), nothing typed at the top. Also to a sibling frame, and to a static frame's field when the target is at the top (Spike D's hole).
- **F5b (Spike D):** the page calls `document.open()` on the top or the target frame between the snapshot and the input: refused before input (the guard's live check), nothing typed.
- **F10:** sensitive fields in frames, above.

### Proposed order

1. **Spike E:** done (above). The debugger-installed guard holds.
2. **Fix the pre-existing hole first: #354**, its own PR (a bug, tier A), since it's live today. It covers the guard installed per document as in step 1 of B8, the frames' blocks armed and confirmed through the session, and `document.open()` failing closed. PR 3 then builds the target frame's rule on it.
3. **PR 3:** the target frame's arm and reads, SF2, the realms, sensitive fields, F5.

### Limits (proposed)

- **A page that writes into a blank frame and listens on its window first** (an ad's frame, often) fails typing closed for the whole tab while that frame is there: *Chord can't guard typing on this page*. The live check can't tell a harmless listener from a thief.
- **Another site's frame** is blocked by its preload and IPC alone, with the acknowledgement. Its first-document install has the same Window-reuse risk; with no live answer, the action fails closed, so a page with such a frame may refuse typing everywhere until that's fixed (to be measured in Spike E).

### PR 3 as built (#352)

- **The guard:** #354's guard per document is the one relied on. Every same-origin document of the page is armed as a target for the mark. Only the document where Chord's focus check fires it takes input, for that element; every other one, unmarked, stops every trusted key and insertion, as a block does. Another process's frames block. Reads (`keySeen`) go through the marked document; presses count in every document (the click lands in the element's own). The disarm waits for the marked document's last event first, every other document still up meanwhile, and only then brings them down (#394's B1: a focus moved during that wait found them down).
- **Focus (SF2):** top-down through the chain (each document's `activeElement`, through open shadow roots, is the next frame, then the element), never `hasFocus()` (Argon's SF3).
- **Realms (N1, Argon's N2):** the mark, `select`'s range and selection, `choose`'s and `setValue`'s setters and their events, all from the element's own window.
- **Editor frames (Argon's B6):** an editor frame's ref (its document's body or root) is checked by its role alone (its frame's name was the chain's to check), its field labelled by its frame's name and its own label; `values` counts an editor document as one field.
- **A frame ref in a tab of yours:** still refused before any card (B1, F8).

## Spikes (run 2026-11-26, Linux container, an agent's tab; a throwaway spec, not committed)

The probe page:
- `/top` holds a same-origin frame `/inner` (5 px border and 7 px padding, inside a 13 px padded box);
- `/inner` holds a nested `/nested`;
- `/top` also holds a `srcdoc` frame, an `about:blank` frame filled by the top's script, and a `sandbox="allow-scripts"` frame of the same address.

Chord's world (4400) in the top touched each frame's DOM and kept WeakRefs, as a snapshot would.

- **C. Process placement: holds.** `WebFrameMain.processId` is the same for the top, `/inner`, `/nested`, `about:srcdoc` and `about:blank`, all with the top's origin. The sandboxed frame has origin `null`, **another process**, and `contentDocument === null` from the top's world, so it stays *another site* by the existing check. The snapshot's WeakRefs into same-origin frames' documents work (`ownerDocument` is the frame's document). Elements are their frame's realm's (`instanceof f.contentWindow.Element`, not the top's `Element`), so checks must use `nodeType`/`localName`, never `instanceof` against the top's classes.
- **A. The debugger's context: the simplest option works.** `DOM.getNodeForLocation` at the translated point returns the inner button, with the child frame's `frameId`. `DOM.resolveNode` of that node into the **main frame's Chord world** (the context deep.ts already keeps) returns the very element the WeakRef holds (`this === __probe.deref()`): no per-frame contexts needed.
  - Each touched frame also gets its own Chord-world context, from which `top.__probe` is reachable (same world id, same origin).
  - Resolving into any other world (the page's own, Electron's preload world, Playwright's utility world) gives another wrapper, never the same object. The identity check can only pass in Chord's world, and a page script can't interpose.
  - So deep.ts keeps its one context. The change is the climb: instead of rewriting a child-frame hit to its owner element, it accepts a hit whose frames are exactly the ref's chain.
- **B. Main to a subframe's guard: the debugger.** Every frame has Electron's preload world ("Electron Isolated Context", world 999) as a debugger context, and `WebFrameMain` has no `executeJavaScriptInIsolatedWorld` (only `executeJavaScript`, the page's world, never used).
  - **Choice:** the frame holding the element is armed and read through `Runtime.evaluate` in **that frame's preload-world context**, through the action's debugger session (deep.ts, already open for every action). That's the same shape as `inPreload` for the top. The mark goes only from main to the preload world (never the page's), so "only main knows the mark" holds.
  - The frame's guard needs a small API there (`arm`/`disarm`/`seen`/`pressMark`), like the top's. Today `installFrameGuard` exposes none.
  - The context is identified by its frame id and Electron's world name. A page can't make an isolated world.
  - The IPC round trip (`chord:agentGuard` with a nonce) stays the fallback; it's asynchronous and needs a reply channel.
- **The translation:** the frame's rect, plus `clientLeft`/`clientTop`, plus computed padding, plus the element's rect in the frame. The top's `elementFromPoint` gave the frame; the frame's `elementFromPoint` at the local point gave the button; the debugger's hit test gave the same button.

**Nothing broke an assumption.** One addition to the design, from C: no `instanceof` across frames.

## Threat checklist

| # | Threat | Answer | Test (fixture) |
| --- | --- | --- | --- |
| F1 | A page reaches the agent with a control it wasn't shown, through a frame | Refs only for what the snapshot shows; a frame's contents are walked under the same rules (hidden, inert, `aria-hidden`, closed roots, budgets); a frame that isn't itself shown is never entered (B4); an editor frame is one field (B2) | `/frame-form`: hidden, `aria-hidden`, inert and a closed root's buttons have no ref. `/frame-hidden`: a 0×0 frame and an off-screen frame have no contents. `/frame-editor`: one textbox; its typed text is never in the outline |
| F2 | A frame navigates (to another site) between the snapshot and the act; or a node or frame is moved to another document | The chain's check, each link's document and owner (B5): stale, nothing done | `/frame-goes`: cross-site, same-site, and removed: each stale. `/frame-adopt`: a live top button moved into a frame, and a frame's button moved to the top: each refused, nothing pressed |
| F3 | A frame put over the point (a decoy, an ad) | Only the chain's own frames count at each level; any other frame is *covered* | PR 1: a same-origin decoy frame over a top button still covers it. PR 2: a decoy frame over the **target frame** is refused |
| F4 | The pointer lands somewhere else (a wrong translation) | Both hit tests must find the element at the point; the move is compared frame-locally; a transform or zoom on the element, a frame, or any ancestor is refused (B7) | PR 2: a frame in a padded, bordered, scrolled box acts; a transformed frame, a zoomed frame, and a frame in a transformed or zoomed `div` are refused |
| F5 | Typed text or a key lands in another frame or the top | One guard in every frame (B8): only the armed frame accepts, for its marked element; the rest stop everything and report it | PR 3: focus stolen to the top on `keydown` (press_key) and on `beforeinput` (type): the focus-moved refusal, nothing typed elsewhere |
| F6 | What the frame sends | Unchanged: the Fetch hold covers every frame; the card names the destination sites | The frame's form posts to another site: held, and the card asks |
| F7 | Risk judged from the wrong document | `riskOf` resolves against the element's own document | A frame's form with no action: the step's address is the frame's URL |
| F8 | The assistant, in your tab (or a tab shared with an agent), acts in a frame | `frameRefs` false there: a frame's contents with no ref; `tools-act.ts` refuses a frame ref under a lease (B3) | PR 1. Unit: the snapshot script gets `frameRefs` true only for an agent's own tab; a frame ref under a lease is refused. E2E (assistant-acting): your tab's frame contents are read, with no ref inside |
| F9 | A sandboxed, another-origin or opaque-top frame read | Entered only when the frame's origin equals the top's, which isn't `'null'` (B1) | `/frame-other`: sandboxed and another origin are unread. `/frame-opaque`: a CSP-sandboxed top with a `srcdoc` frame is unread |
| F10 | Passwords and card fields in a frame | `sensitiveField`, unchanged; a frame's field is described as the top's are | PR 1: `/frame-card`'s fields read as the same form's do at the top. PR 2: Pay now asks the risky card, as at the top |
| F11 | A huge frame (or many) | Counted in the same scan, time and ref budgets; at most 3 nested | A frame with 25,000 nodes: cut, and said so |
| F12 | Re-finding into another frame, or twins across frames | The refind looks only in the ref's own document; frames are part of a ref's identity (B6) | `/frame-twins`: Left's button removed, Right's kept: Left's ref is changed, never Right's button. `/frame-swallows`: a top ref moved into a frame is changed |

## Fixtures

All of them are in `agents-shared.ts` (and `/framed` in `assistant-acting.spec.ts`).

**PR 1:**
- `/frame-form`: a frame with a form, plus hidden, `aria-hidden`, inert and closed-root buttons, and a region.
- `/frame-nested`: four levels.
- `/frame-goes`: navigates on demand.
- `/frame-other`: a sandboxed frame, and another origin.
- `/frame-opaque`: a CSP-sandboxed top.
- `/frame-hidden`: a 0×0 frame and an off-screen frame.
- `/frame-editor`: an editable body, and `designMode`.
- `/frame-adopt`: live nodes moved in and out.
- `/frame-swallows`: a top button moved into a frame.
- `/frame-twins`: Left's button removable.
- `/frame-late`: draws when told.
- `/frame-huge`: 25,000 nodes.
- `/frame-card` and `/card-top`: the same card form in a frame and at the top.
- `/frame-decoy`: a decoy over a top button.

**PR 2:**
- `/frame-moved`: add a zoomed frame and a frame in a transformed or zoomed `div`.
- `/frame-decoy`: add a decoy over the target frame.
- `/frame-post`: posts to another site, and a form with no action.

**PR 3:**
- `/frame-steals`: steals focus on `keydown`, and on `beforeinput`.

## Size, and a proposed split

This touches `snapshot.ts`, `act.ts`, `deep.ts`, the guard (`preload/agent-guard.ts`, `page.ts`) and `tools-act.ts`. It's a large, risky change. Proposed as three PRs, each with its own review:
1. **Read:** the snapshot shows same-origin frames' contents with refs; every action on a frame ref is refused (*not yet*). Includes B1 to B6: the origin check, editor frames, `frameRefs`, shown frames and the element's own window, the chain check, and per-document place and identity. Also `wait_for` watching frames (SF1), and F1, F2, F8, F9, F10, F11 and F12.
2. **Click and hover:** pointing and both hit tests (Spike A, B7), settling (SF1), the frame realms (N1), and F3, F4, F6, F7 and F10's card.
3. **Text, keys and choices:** one guard in every frame (B8), focus through frames (SF2), select, and F5.

Spikes A, B and C have run (above); PR 2 uses A, and PR 3 uses B.
