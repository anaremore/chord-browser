# Acting inside same-site frames of another origin (#275): design and threat checklist

Part of #209. Follows #210 (`frames.md`), which opened **same-origin** frames as an ordering call (the owner, via the planner, 2026-11-26). **Status: design and threat checklist, for the design review. No code before it's cleared (AGENTS.md).**

## Outcome (#275)

An agent can read and act inside a frame of the **same registrable site but another origin** (`pay.example.com`, or `www.example.com:8443`, inside `www.example.com`). The site card, the risky-step cards and the Never sites decide **per frame**.

Not in scope: frames of another site, `embed` and `object`, and your own tabs (frames.md's Decision 2: no preload, no guard in your tabs' frames).

## Where things are today

- **The snapshot** runs in Chord's world (4400) in the **top frame only**, through `contents.executeJavaScriptInIsolatedWorld` (`snapshot.ts`). It enters a frame only when its `contentDocument` can be read (same origin). Anything else reads `[contents not accessible: another site]`.
- **Electron's `WebFrameMain` has no isolated-world call:** its `executeJavaScript` runs in the page's own world, which the page can see and tamper with. So a per-frame Chord world needs the debugger, as the typing guard already does. `guard-world.ts` creates a world in each frame (`Page.createIsolatedWorld` with `frameId`), per session, and runs code there (`inFrame`).
- **The site card and the risky cards** key on the top's registrable domain. A same-site frame's registrable domain is the same, so its card would be the top's.
- **Never sites match by host** (`isNeverReadable`: a listed host and its subdomains). So `mail.example.com` can be Never while `www.example.com` isn't, and a frame from it inside a readable top page is a real case.

## Decision 1: which frames open

| Frame | Opens? | Why |
| --- | --- | --- |
| Same registrable site, another origin (another subdomain, scheme or port), http or https | **yes, in agent tabs** | the outcome |
| Sandboxed, **with** `allow-same-origin`, of the top's origin | already open (#210: same origin) | — |
| Sandboxed **without** `allow-same-origin` (an opaque origin) | **no** | it has no site to name on a card, nor a host to check against Never; S18 treats opaque origins as never the same site as each other (:831). Kept `[contents not accessible]`. |
| `about:blank` or `srcdoc` inside an opened frame | yes, as that frame's origin | they inherit their parent's origin |
| Any frame whose origin is Never, or whose site differs from the top's | no | per-frame Never; other sites are out of scope |

**What "the frame's origin" is:** the origin Chromium gives the frame's document (`Page.getFrameTree`'s `securityOrigin` for that frame), never the `<iframe>`'s `src` attribute, which the page can change after the load.

## Decision 2: per-frame site decisions

- **Never sites:** checked per frame, against the frame's origin, at every read and before every step, as `blockedNow` checks the top. A Never frame stays `[contents not accessible]`, and a step that would reach one is refused. A Never **top** reads nothing, frames included, as today.
- **The site card:** keyed as today by the registrable domain, so a same-site frame needs no second card (it's the same site, by definition). **The card names the frame's host when it differs from the top's:** *It wants to click “Pay” in a frame from pay.example.com.* The user's answer covers the site; the line tells them which part of it.
- **Risky-step cards** name the frame's host the same way: *Place the order on example.com?* · *In a frame from pay.example.com.*
- **What leaves the frame:** sends are held by destination (`sends.ts`), whatever frame they come from. Unchanged.
- **Copy needs the owner's mock** (invariant 10): the frame line on the site card and the step card. A small mock goes with the review, not ahead of it.

## Decision 3: how a frame of another origin is read and acted on

Each such frame gets **its own Chord world**, created through the debugger in that frame (`Page.createIsolatedWorld`, `frameId`, its session). The snapshot script and every act op run there, as `inFrame` runs the guard.

- **The snapshot** runs once at the top (as today), and once in each opened frame's world, each within the same budgets (the top's scan, time and ref caps are shared, never multiplied). The frame's outline is stitched under its `- iframe` node.
- **Its refs** record the frame's id and its document (the frame's `loaderId`, from `Page.getFrameTree`), plus the chain of `<iframe>` owners from the top. A step first checks that the frame still holds that document, at the same origin, and that its owner chain is unchanged. Otherwise the ref is stale, as in frames.md.
- **The owner element** is found from the frame (`DOM.getFrameOwner`), never by matching `src`, so a page can't point the chain at a lookalike `<iframe>`.
- **Pointing and hit tests** reuse #210's frame-by-frame translation, with one change: the frame's own geometry (its `elementFromPoint`, its rect) is read in the frame's world. The top's part is read in the top's.
- **Text, keys and choices** use #354's guard per document. It's already armed in every frame, of any origin (guard-world), so nothing new there. Only the focus check, the `values` check and the insertion's target move into the frame's world.
- **The debugger is required.** An agent tab always has it; if it isn't there (DevTools open), frames of another origin read as today, `[contents not accessible]`.

## Threat checklist

- **A subdomain that's another party** (a user-content host, a third party's CNAME, `user123.example.com`):
  - The site card answers for the registrable domain, as it already does when the top page itself is on that subdomain.
  - The frame line names the host, so the user sees which part.
  - The risky cards name it too.
  - Per-frame Never lets the user exclude a host.
  - Fail-closed alternatives (a card per host) are possible, but they'd ask again on every multi-subdomain site. That's a question for the review.
- **A frame that navigates between the snapshot and the step** (to another site, to a Never host, or to the same URL reloaded): the frame's document check (`loaderId`) and origin check make the ref stale. Nothing is pressed.
- **A frame swapped under the same `<iframe>`, or a new `<iframe>` with the same `src`:** owner chains come from the frame (`DOM.getFrameOwner`) and the recorded documents, never from attributes, so either one is stale.
- **A page that spoofs its frame's origin to the top's world** (`document.domain`, a `src` attribute changed after the load): the origin comes from Chromium's frame tree (`securityOrigin`), and the design never reads `document.domain` or `src`. A page that relaxes `document.domain` (Chromium only allows it with `Origin-Agent-Cluster: ?0`) makes its frames same-origin to script, but their `securityOrigin` stays their own, so they're still judged as frames of another origin.
- **A possible gap in #210, to check in slice 1:** #210 enters a frame whenever the top's world can read its `contentDocument`. A frame of another origin that relaxed `document.domain` together with its parent would be readable, and so would be read as same-origin under the top's card. Slice 1 checks the frame's own origin there too (the frame's `location.origin` against the top's, in the top's world), and adds a fixture. If #210's code already rules it out, the fixture pins that.
- **The frame's page tampering with Chord's world:** a debugger-made isolated world is as closed to it as the top's 4400 is to the top page. The frame's world is made once per frame document and discarded with it.
- **Cost and stalls:**
  - Each frame's read costs a debugger round trip.
  - Budgets are shared with the top's, and at most 8 frames of another origin are opened in a snapshot, the rest reading `[contents not accessible: too many frames]`.
  - A frame that doesn't answer in DEEP_COMMAND_MS reads as not accessible, never stalling the snapshot.
- **A Never host's frame as the focus target:** the focus check runs in the frame's world only if that frame is opened (never for a Never frame). A focus that lands in an unopened frame is refused, as #210 does for frames it doesn't read.
- **Sends from the frame:** unchanged (by destination).
- **Your tabs:** unchanged: frames of another origin stay closed there (frames.md, Decision 2).

## Slices (as #210's)

1. **Read only:** a per-frame world, the snapshot stitched with refs, per-frame Never and staleness. No acting.
2. **Click and hover:** pointing, hit tests, and the site card's and risky cards' frame line, after the owner's mock.
3. **Text, keys and choices:** the focus, values and insertion checks in the frame's world.

Each slice gets its own threat rows tested before code, and its fixtures:
- a frame from another subdomain;
- one on another port;
- a Never-host frame;
- a frame that navigates to another site mid-task;
- a sandboxed frame without `allow-same-origin`;
- nine frames (the cap).

## Questions for the review

1. **One card per registrable domain** with the frame's host named on it, or a card per host when the frame's host differs from the top's?
2. **The cap:** 8 frames of another origin a snapshot, or fewer?
3. **Sandboxed frames without `allow-same-origin`:** kept closed (proposed), or opened read-only?
