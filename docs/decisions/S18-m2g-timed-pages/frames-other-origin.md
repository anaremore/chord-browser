# Acting inside same-site frames of another origin (#275): design and threat checklist

Part of #209. Follows `frames.md` (#210, same-origin frames). **Status:** design, revised after Fable's review (2026-11-29). No code before it's cleared (AGENTS.md).

## Outcome

An agent can read and act inside a frame of the **same registrable site but another origin** (`pay.example.com` inside `www.example.com`). The site card, the risky-step cards and the Never sites decide **per frame**. Out of scope: other sites, `embed`, `object`, and your own tabs.

## Decision 1: which frames open

A frame opens only when all hold:
- it's in the **main session's frame tree**, not inside another process's frame;
- **every ancestor opens too**, so one under another site's or a Never frame stays closed;
- its origin, read as `self.origin` in its own Chord world, isn't `'null'`, is http or https, is on the top's registrable site, and isn't the top's origin (#210's);
- its origin isn't Never (Decision 2);
- it passes #210's read rules (Decision 3).

**B1: the origin comes from the document, never the tree or URL.** `securityOrigin` in `Page.getFrameTree` is the URL's origin. Electron 45.5 reported `http://pay.example.test` for a sandboxed frame and a CSP-`sandbox` response, both really `null`. So `self.origin` is read in the **same script** that reads or acts in the frame, which refuses if it's not the origin decided on.- `'null'` stays closed: sandboxed frames without `allow-same-origin`, CSP `sandbox` responses, opaque data frames.
- `about:blank` and `srcdoc` inside an opened frame take that frame's origin.

**The cap:** at most **8 frames of another origin**, counting only frames that would open. The rest read `[contents not read: too many frames]`.

## Decision 2: per-frame site decisions

- **Never, by origin,** from `self.origin`, checked before the read and after. A changed `loaderId` or origin discards the read. A Never top reads nothing, frames included. A step that would reach a Never frame is refused.
- **The site card** stays keyed by the registrable domain, so a same-site frame needs no second card. It names the frame's host when it differs: *It wants to click “Pay” in a frame from pay.example.com.* Risky cards say *In a frame from pay.example.com.* The host also shows on the outline's frame line and in the bar, wherever no card asks.
- **Sends** are held by destination and named by exact origin (`sends.ts`).

## Decision 3: reading and acting

Each opened frame gets **its own Chord world**, made through the debugger (`Page.createIsolatedWorld`, `frameId`).

**#210's rules, kept:** the `<iframe>` and every frame on its chain must be shown and visible (B4). A frame hidden at its root is never read (NSF3). An editor frame is one textbox (B2). Depth at most 3. Refs inside any frame only in an outside agent's own tab.

**Snapshot.** The top's walk marks each `<iframe>` it would open with its place among its parent's children. The owner `DOM.getFrameOwner` names is matched against the marks in the walk's own world, so places are only names (NS1). A frame pairs only when exactly one line and one child frame share the place. One `SNAPSHOT_MS` deadline covers the whole stitched read; a frame not done reads `[contents not read: out of time]`. No debugger command runs when there's no candidate. The tree's top must match the read's address and stay unchanged after each frame's read.

**Refs (SF4).** Each records its **session, frame id and `loaderId`**. Every ref op runs in the recorded context and is **never retried** there: a navigation makes the old context fail, and that failure is the stale signal. The same evaluate checks the recorded document is connected and at its origin.

**`deep.ts` (SF5, SF7).** `hit` must land in the ref's own frame, resolved in that frame's world, with owners checked by `DOM.getFrameOwner`. `open()` and the closed-root check run there too. Every frame-world call goes through the DeepSession's `send`: one debugger queue per tab.

**Text and keys (SF6).** `keySeen`, `pressSeen` and `disarmAll` reach the marked document by its frame id through that frame's world. The focus, `values` and insertion checks run in the frame's world. The frame's preload block is lifted for the target frame alone.

**#444:** a frame of another origin made during an action isn't armed in its world from birth. The preload's frame block covers it, so it fails closed. Slice 3 depends on #444.

**The debugger is required.** Without it (your DevTools open on the tab), these frames read as `[contents not accessible]`.

## Threat checklist

- **A subdomain that's another party** (user content, a third party's CNAME): the card answers for the registrable domain, and names the host wherever it's shown. Never can exclude a host. A card per host was rejected: it would ask again on every multi-subdomain site.
- **The origin lied about** (a sandbox, or a CSP `sandbox` response at a same-site URL): `self.origin` reads `'null'`, so it stays closed. `document.domain` never opens a frame.
- **A frame navigates between snapshot and step:** the recorded context fails and `loaderId` no longer matches. Stale; nothing pressed.
- **A frame swapped under the same `<iframe>`, or its `src` changed:** caught by the `loaderId` key and `DOM.getFrameOwner`.
- **A frame's page tampering with Chord's world:** a debugger-made isolated world is closed to it, as 4400 is to the top page.
- **Sensitive fields:** a password or card field gets no ref. A risky *Pay* there asks, with sends named by exact origin.
- **A hold lost mid-read or mid-step:** read as `lostWhy`. A frame's world is never trusted after the hold went.

## Slices

1. **Read only, no refs:** per-frame worlds, the origin and Never rules around each read, owners paired by place, #210's rules, the cap and one deadline. `wait_for` says it doesn't look inside these frames yet.
2. **Refs, click and hover:** refs keyed by (session, frame, `loaderId`); pointing and `deep.ts`'s checks in the frame's world; the card and bar lines after the owner's mock.
3. **Text, keys and choices:** the guard by frame id; the frame's block lifted. After #444.

## Limits

- **A navigation between the last hit test and the press** lands the press on the new document. Text waits for `pressSeen` in the recorded document.
- **A `javascript:` URL replacing a frame's document** can keep its `loaderId`; the in-world identity check catches it.
- **Eight decoy frames placed first** use up the cap; the frame that matters reads `[contents not read: too many frames]`. Fails closed.
- **The diff after an action** bails when a frame was cut by the cap or deadline, rather than call its contents gone. Slice 2's refs have no page ids yet, so they show as new in each diff.
- **A reload to the same address between walk and tree** isn't caught by the top pin (carried to slice 2).

## Fable's review (2026-11-29)

B1 (origin from `self.origin`), SF1–SF10 (the tree, #210's rules, Never by origin, refs keyed by `loaderId`, the frame-world checks, #444, one deadline, the host named where no card asks, fixtures for each rule). **Decided:** one card per registrable domain with the host named; the cap of 8; opaque frames stay closed.
