# Acting inside same-site frames of another origin (#275): design and threat checklist

Part of #209. Follows #210 (`frames.md`), which opened **same-origin** frames as an ordering call (the owner, via the planner, 2026-11-26). **Status: design revised after Fable's review (*Fable's review: what changed*, below), for an inline check. No code before it's cleared (AGENTS.md).**

## Outcome (#275)

An agent can read and act inside a frame of the **same registrable site but another origin** (`pay.example.com`, or `www.example.com:8443`, inside `www.example.com`). The site card, the risky-step cards and the Never sites decide **per frame**.

Not in scope: frames of another site, `embed` and `object`, and your own tabs (frames.md's Decision 2: no preload guard in your tabs' frames).

## Where things are today

- **The snapshot** runs in Chord's world (4400) in the **top frame only**, through `contents.executeJavaScriptInIsolatedWorld` (`snapshot.ts`). It enters a frame only when the frame's window origin equals the top's (`frameDoc`, `snapshot.ts:270-276`: `contentWindow.origin === window.origin`, never only a readable document, so a `document.domain` relaxation doesn't open one; `/frame-dd` pins that). Anything else reads `[contents not accessible: another site]`.
- **Electron's `WebFrameMain` has no isolated-world call:** its `executeJavaScript` runs in the page's own world. So a per-frame Chord world needs the debugger, as the typing guard already does (`guard-world.ts`: `Page.createIsolatedWorld` with `frameId`, per session, and `inFrame`).
- **The site card and the risky cards** key on the top's registrable domain. A same-site frame's is the same.
- **Never sites match by host** (`isNeverReadable`: a listed host and its subdomains, with its port when listed with one). `mail.example.com` can be Never while `www.example.com` isn't. **It also returns true for any URL that isn't http, https or file** (`control-tools.ts:300`), so it can't be asked of an `about:blank`, `srcdoc` or `blob:` frame's URL.

## Decision 1: which frames open

A frame opens only when **all** of these hold:
- it's in the **main session's frame tree** (not inside a frame of another process: same-site frames share the top's process under site isolation, and one that doesn't is under another site's frame);
- **every ancestor frame is opened too** (a same-site frame under another site's frame, or under a Never frame, stays closed);
- its **origin**, read as `self.origin` in its own Chord world (below), is **not `'null'`**, is http or https, is the top's registrable site, and isn't the top's origin (those are #210's);
- its origin isn't Never (Decision 2);
- it passes #210's read rules (*#210's rules, kept*, below).

**The origin comes from the frame's document, never from the frame tree or the URL** (Fable's B1). `Page.getFrameTree`'s `securityOrigin` is the URL's origin: Fable's probe on Electron 45.5 read `http://pay.example.test` for a `sandbox="allow-scripts"` frame and for a CSP-`sandbox` response at a same-site URL, both really `null`. It read `://` for `about:blank` and `srcdoc`. So:
- **`self.origin`, in the frame's Chord world,** is read in the **same script** that reads the frame or acts in it, and that script refuses if it isn't the origin the decision was made for. There's no window between the check and the use.
- **`'null'` stays closed:** sandboxed frames without `allow-same-origin`, CSP `sandbox` responses, opaque data frames. S18 treats opaque origins as never the same site as each other (:831), there's no host to name on a card, and none to check against Never.
- **`about:blank` and `srcdoc` inside an opened frame** take that frame's origin (`self.origin` says so), and are read with it.
- **The frame tree is used for shape only:** frame ids, `loaderId`s, parents.

**The cap:** at most **8 frames of another origin** are opened in a snapshot, counting only frames that would open. The rest read `[contents not read: too many frames]`.

## Decision 2: per-frame site decisions

- **Never, by origin:** checked against the frame's origin (`self.origin`), never its URL (`isNeverReadable` closes every non-http(s) URL, which would wrongly close blank, srcdoc and blob frames: Fable's SF3).
  - It's checked **before** the frame is read and **again after**. If the frame's `loaderId` or origin changed between them, the read is discarded and the frame reads `[contents not accessible]`.
  - A Never **top** reads nothing, frames included, as today.
  - A step that would reach a Never frame is refused, as `blockedNow` refuses the top.
- **What else reads these frames:**
  - **`wait_for`:** watches an opened frame of another origin only through its own Chord world, under the same rules and the same Never check between chunks. Slice 1 adds it, or says *not in frames of another origin* until it does.
  - **Find by name** (M2g-1's `within`): the same set of frames as the snapshot.
  - **The look after an action** (the compact outline): the snapshot's rules, as it is today.
- **The site card:** keyed as today by the registrable domain, so a same-site frame needs no second card. It **names the frame's host when it differs from the top's**: *It wants to click “Pay” in a frame from pay.example.com.*
- **Risky-step cards** name it the same way: *Place the order on example.com?* · *In a frame from pay.example.com.*
- **Where no card asks** (Fable's SF9), the frame's host is named too:
  - on the outline's frame line (`- iframe "Payment" [from pay.example.com]`);
  - in the bar's words (*Codex is clicking “Pay” in a frame from pay.example.com*).
- **What leaves the frame:** sends are held by destination (`sends.ts`), named by exact origin, whatever frame they come from. Unchanged.
- **The copy is the owner's** (invariant 10): the card line, the outline's frame line and the bar's words go in a small mock before slice 2.

## Decision 3: how a frame of another origin is read and acted on

Each opened frame gets **its own Chord world**, made through the debugger in that frame (`Page.createIsolatedWorld`, its `frameId`, the main session), as `inFrame` makes the guard's.

**#210's rules, kept** (frames.md, restated so none is lost; Fable's SF2):
- **B4, not shown, not entered:** the `<iframe>` itself must be shown (a few pixels at least, not put off the page) and visible, and so must every frame on its chain. A 0×0 frame or one at `left:-9999px` is listed without contents. The owner element is measured **in its parent's world** (the top's, or the parent frame's); the frame's own root, **in the frame's world**.
- **NSF3:** a frame document hidden at its root (`hidden`, `aria-hidden="true"`, `inert`, or CSS) is never read: `[contents not read: not shown]`.
- **B2, an editor frame is one field:** `designMode` on, or an editable body or root, is shown as one textbox, its text never in the outline.
- **Depth:** at most `FRAME_DEPTH` (3) frames deep, counting every frame on the chain, of either origin.
- **`frameRefs`:** refs inside any frame only in an outside agent's own tab (no lease, `mayAct` clear). Elsewhere, no ref inside a frame, and here frames of another origin aren't read at all (your tabs).

**The snapshot:**
- It runs at the top as today, then in each opened frame's world, its outline stitched under the frame's `- iframe` node.
- **How a frame is paired with its line** (slice 1, as #451's rounds 1 and 2 left it):
  - The top's walk marks each `<iframe>` it would open (shown, in its own document, within depth) with its place: its index among its parent's child nodes at each step up, a shadow root's crossing marked. That's unique in the document. Past 256 steps there's no mark, and past FRAME_DEPTH the line says *too deep*. The walk keeps each element it marked, by its place, under the snapshot's token, in its own world.
  - **The pairing is by identity, in the walk's own world** (round 2, NS1). The owner `DOM.getFrameOwner` names is resolved into the world the walk ran in: Chord's 4400 for the top, found through the debugger as `deep.ts` finds it and kept for each document; a frame's own world for frames inside it. There it's looked up among the walk's marked elements, so a page that moves things in between can't make one frame another's: places are only the names. None is given when the owner wasn't marked, isn't shown, or a root on its way up is a closed shadow root, both at the pairing and again after the read.
  - A frame pairs only when exactly one marked line and exactly one of the tree's child frames have that place. Frames of another site aren't in the main session's tree, so their lines pair with nothing.
  - Child frames at the document's own origin are #210's and are never looked at. A document with no child frames gets no world.
  - In slice 1, frames of another origin inside a same-origin (#210) frame aren't marked: their owner is in that frame's document.
- **One deadline for the whole stitched read** (Fable's SF7): `SNAPSHOT_MS` covers the top and every frame. A frame not done by then reads `[contents not read: out of time]`, never a 3 s wait per frame.
- **No debugger command at all** when the top's walk found no candidate frame (an `<iframe>` of another origin that's shown). Slice 1 measures the read with no frames, and with 1 and 8 frames.

**Refs inside a frame** (Fable's SF4):
- Each records its **session, frame id and `loaderId`**. The frame id survives a swap of documents, so `loaderId` is part of the key.
- Every ref op runs **in the recorded execution context and is never retried there**. After a navigation the old context fails, and that failure is the stale signal.
- The same evaluate checks the document's identity (the recorded document, connected, at the recorded origin) before it does anything.
- **The owner chain** comes from `DOM.getFrameOwner` for each frame, checked in its parent's world, never from `src`.

**`deep.ts`** (Fable's SF5):
- **`hit`:** the debugger's hit test (`DOM.getNodeForLocation`) must land in the ref's own frame (its `frameId`). The node is resolved in **that frame's Chord world**, and each owner on the chain is checked with `DOM.getFrameOwner`.
- **`open()` and the closed-root check** run in the frame's world too.
- **Every frame-world call during an action goes through the DeepSession's `send`**, as `guardOps` does (Fable's SF7). One debugger queue per tab, never a second client.

**Text, keys and choices** (Fable's SF6: not "nothing new"):
- `keySeen`, `pressSeen` and `disarmAll` find the marked document with `reach()` from the top's world (`guard-world.ts:189`), which can't reach a document of another origin. Slice 3 finds the marked document **by its frame id**, through that frame's world, and the others likewise.
- The focus check, the `values` check and the insertion's target run in the frame's world.
- The preload's frame block (`installFrameGuard`) stops every trusted key and insertion in every frame while the guard is up. For a target frame of another origin, slice 3 lifts that frame's block alone, as the marked document's is lifted today.
- **A frame of another origin made during an action isn't armed in its Chord world from birth** (same-origin ones are). That's filed as **#444**. The preload's frame block covers it (it asks `page:agentGuardState` as the frame's page starts), so it still fails closed. Slice 3 depends on #444.

**The debugger is required.** An agent's tab always has it. If it isn't there (your DevTools open on it), frames of another origin read as today: `[contents not accessible]`.

## Threat checklist

- **A subdomain that's another party** (a user-content host, a third party's CNAME):
  - The site card answers for the registrable domain, as it already does when the top itself is on that subdomain.
  - The frame's host is named on the card, on the risky cards, on the outline and in the bar.
  - Never can exclude a host.
  - A card per host was considered and not chosen (Fable's call): it would ask again on every multi-subdomain site.
- **The origin lied about:** a sandbox attribute or a CSP `sandbox` response at a same-site URL. The origin is the document's own (`self.origin` in Chord's world), so they read `'null'` and stay closed. `document.domain` relaxation never opens a frame: origins, not readable documents, decide.
- **A frame that navigates between the snapshot and the step** (to another site, a Never host, or the same URL reloaded): the recorded context fails, `loaderId` and origin no longer match, and the ref is stale. Nothing is pressed.
- **A frame swapped under the same `<iframe>`, or its `src` changed after load:** the key includes `loaderId`, and owner chains come from `DOM.getFrameOwner`, never attributes. Either way the ref is stale.
- **A frame that goes to a Never host mid-task:** the check before and after the read discards that read. A step's own Never check refuses it.
- **A same-site frame under another site's frame, or under a Never frame:** never opened (every ancestor must be).
- **The frame's page tampering with Chord's world:** a debugger-made isolated world is as closed to it as 4400 is to the top page. It's made once for each frame document and goes with it.
- **Cost and stalls:**
  - One deadline for the stitched read; no command when no frame is a candidate.
  - The cap of 8, counting only frames that would open.
- **Sensitive fields in an opened frame:** a password field and a card field there get no ref, as at the top. A risky *Pay* there asks, and its sends are named by exact origin.
- **Your tabs, and a lease:** frames of another origin stay closed (Decision 2 of frames.md). Any frame ref under a lease is refused, as #210 refuses one.
- **A hold lost mid-read or mid-step:** read as `lostWhy`, as at the top. A frame's world is never trusted after the hold went.

## Tests (each failing first, per slice)

- **Fixtures:**
  - a frame from another subdomain;
  - one on another port;
  - a Never-host frame, and Never listed with a port;
  - a `sandbox="allow-scripts"` frame, and a CSP-`sandbox` response, at same-site URLs (both closed);
  - `about:blank` and `srcdoc` frames inside an opened frame (read, with its origin);
  - a same-site frame under another site's frame, and one under a Never frame (both closed);
  - a 0×0 and an off-screen frame of another origin;
  - a frame that goes to a Never host mid-task;
  - a frame swapped under the same `<iframe>`, and one whose `src` changed after load;
  - nine frames of another origin (the cap);
  - a password field and a card field in a `pay.` frame, with a risky *Pay*, its sends named by exact origin;
  - a tab of yours, and a lease (closed, refused);
  - a hold lost mid-read.
- **Measured:** the snapshot with no frames (no debugger command), and with 1 and with 8, against main.

## Slices (as #210's)

1. **Read only, with no refs** (the planner, 2026-11-29: as #210 reads frames under a lease). It covers:
   - per-frame worlds;
   - the origin and Never rules, before and after each read;
   - owners paired by their place in their parent's world;
   - #210's read rules;
   - the cap of 8, and one deadline, with no command without a candidate;
   - the outline's frame line (`[from host]`, the mock's recommended form for now).

   `wait_for` says it doesn't look inside these frames yet. A snapshot or find whose frames the cap or the deadline left out says so too. No acting.
2. **Refs, click and hover:**
   - refs inside these frames, with their (session, frame, `loaderId`) keying and ops pinned to the recorded context (SF4);
   - pointing, and `deep.ts`'s hit and open checks in the frame's world (SF5);
   - the card and bar lines, after the owner's mock.
3. **Text, keys and choices:** the guard by frame id, the frame's own block lifted, focus, `values` and insertion in the frame's world. After #444.

## Limits

- **A navigation between the last hit test and the press** lands the press on the new document, as at the top. The press is one input; nothing typed follows it, since text waits for `pressSeen` in the recorded document.
- **A `javascript:` URL that replaces a frame's document can keep its `loaderId`.** The in-world identity check (the recorded document, connected) catches it.
- **8 decoy frames placed first** use up the cap, and the frame the user cares about reads `[contents not read: too many frames]`. That fails closed: it isn't read.
- **A page that moves its frames between the top’s walk and the pairing** can no longer put one frame’s contents under another’s line (#451 round 2): pairing is by identity in the walk’s own world. Such a frame is read under its own line, or, if its owner changed after the read, says it couldn’t be matched.
- **The top, pinned:** the tree's top must be the read's address, and its document unchanged after each frame's read (#451, S3). A tree that can't be had, or the deadline lost waiting for it, makes every marked frame say *out of time* (S2).
- **The diff after an action** reads these frames as the snapshot does. A frame left out by the cap or the deadline makes the read count as cut, so the diff bails rather than call the frame's contents gone (#451, B2). Slice 2's refs inside frames have no page ids yet, so they'll show as new in each diff until frame ids get their own span.
- **`wait_for` with `gone`** (round 2, NB1):
  - In the page, it's met as on main: by what it can look at.
  - Where a snapshot reads these frames (an agent's own tab), a page that passed a frame it can't enter is settled by one stitched read. It's met unless a frame read from the site holds what's waited for, or one was left out. Otherwise it waits on, with the note.
  - Elsewhere, or past another site's frame alone, it's met as on main, with no note: "call snapshot" is never said about a frame no snapshot reads.
- **Carried to slice 2:** once frames inside same-origin frames are read, a place must carry its document. A reload to the same address between the walk and the tree isn't caught by the top pin (the read's address and the tree's agree).
- **Frames of another origin inside a same-origin frame** stay `[contents not accessible]` in slice 1 (above).

## Fable's review (2026-11-29): what changed

- **B1:** the origin comes from `self.origin` in the frame's world, in the same script that uses it. `securityOrigin` is used for shape only, and `'null'` stays closed.
- **SF1:** only frames in the main session's tree, with every ancestor opened.
- **SF2:** #210's read rules restated (B4, NSF3, B2, depth, `frameRefs`); the owner is measured in its parent's world, the root in the frame's.
- **SF3:** Never is checked by origin, before and after the read; the readers of these frames are named.
- **SF4:** refs are keyed by session, frame and `loaderId`, with ops pinned to the recorded context and never retried.
- **SF5:** `deep.ts`'s hit, open and closed-root checks in the frame's world.
- **SF6:** the guard by frame id in slice 3; the late-frame gap is filed as #444.
- **SF7:** calls go through DeepSession's `send`; one deadline; no command without a candidate.
- **SF8:** the `document.domain` paragraph is dropped. #210 already compares origins.
- **SF9:** the frame's host is named where no card asks (outline, bar).
- **SF10:** the fixtures above.
- **The three questions, decided by Fable:** one card per registrable domain with the host named; a cap of 8, counting only frames that would open; opaque frames stay closed.
