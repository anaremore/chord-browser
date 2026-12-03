# S22: links that open an app

*2026-12-03 · [#712](https://github.com/anaremore/chord-browser/issues/712), 0.18.0 · reviewed twice before any code. Slices 0 to 2a
are built; what their own reviews changed is in here.*

**The question.** A link to another program (`zoommtg:`, `mailto:`, `slack:`) does nothing in Chord. How does Chord open it,
and never let a page open something the person didn't choose?

**In short.** Chord says no to Electron's request at once, always, and keeps its own record of what was asked. Its card asks
the person. If they choose *Open Zoom*, Chord opens the address itself. The look is the owner's, approved 2026-12-03.

**The first release is for meetings, mail and ordinary apps,** from a page's own link or script. What can't be named or judged
well is refused, as everything is today, and comes later if it's missed.

What Electron gives is in [evidence.md](evidence.md). What could go wrong is in [threat-checklist.md](threat-checklist.md).

## The decision

- **Refused first, opened by Chord.** An answer kept for later still opens the link after its page has gone (measured). So
  the request is refused as it comes, and Chord opens the link after the click, only if the page that asked is still there.
  The page sees the same thing whatever happens.
- **Who asked is Chord's own finding,** from the navigation event right before the request. **It's the event's initiator, never the
  frame that goes:** another site's frame can send the whole page, and so can another tab. No initiator, no ask. Every redirect
  on the way counts too. Electron's request names the wrong site after a redirect, and an address for an opaque frame.
- **A gesture is the document's it was in.** Chord hears clicks and keys itself (the listener `popup-cap.ts` has, plus keys;
  never the assistant's). What's kept is the app links' own, not popups' counters: 5 s (Chromium's measure), gone when the main
  frame commits another document. A press down of the mouse, or a key going down that the page gets: not a lone modifier,
  Escape or one of Chord's shortcuts.
- **Another site's frame is refused.** Chord can't know that a click was in it (measured), and no page's click may count for
  another site's frame.
- **What's refused is Chord's own list,** in one file, with a reason for each.

## What the person sees

| | The card |
| --- | --- |
| An app has it | *Open Zoom?* with its icon, *zoom.us wants to open this app.*, the *Always* box (off), *Not now*, *Open Zoom* |
| No app has it | *No app opens this link*, with the site and the kind of link, and *OK* |
| On *Always* | none: it opens, and an ordinary toast says *Opened Zoom · Stop always* |
| The person typed it in the command bar | the same card, with *You entered this address.* in place of the site, and no *Always*. It takes the place of a page's waiting card. What's refused is refused here too |
| Refused, or too long | none: nothing happens, as today |

- The name shows at once. The icon comes when the system has it, and until then it's the app's first letter, as in the mock.
- A site on plain `http:` is shown with `http://`.
- *Always* is kept for one site (its origin), one kind of link and one app. Settings lists it with that site's permissions,
  and takes it back, with Undo.

## When it may ask

- **The page itself, or a frame of the same origin as the page.**
- **One ask in all for each click or key** in the tab, whether it comes with the click or later. A new tab has one to start with.
  A reload, a redirect or another page gives none: only the person does. So a join page works, and a page that reloads itself
  gets one card.
- **One click, one ask, whoever uses it.** A tab a page opened, with a click or not, shares its opener's one ask: the first of
  them to ask has it. From the person's first click or key in a tab, that tab has its own, and its opener gets nothing by it. A
  tab whose opener isn't known any more has none until then, so a chain of popups has none.
- **On plain `http:`, only with a click or key in that document** in the last 5 s. The same if any address on the way was.
- **After *Not now*,** that app stays quiet for the document, whatever the kind of link, whatever is clicked and whichever site
  the link is sent through. A mail link still works after *Not now* to Zoom. *No app opens this link* comes once in a document.
- **One card for a tab.** A request that comes while one is up is dropped.
- **Only the tab on screen** shows it. In the background it waits up to 5 minutes, and goes if the page does.

## When *Always* may be used or offered

- **All of these:** the site is on `https:` (or this computer's `localhost`); who started it, the page it's in and every address on
  the way are that same origin; the app is the one it was given for; and on macOS the app is in an Applications folder.
  Otherwise the card comes, without the box.
- **The app's path is checked first.** It comes with the icon, up to 1.1 s later on macOS: the box shows then, and *Always* opens
  nothing before it.
- **In a background tab it waits,** as the card does: the toast is for someone to see.

## What's refused in the first release

- `window.open` and `target="_blank"` with an app link. Chord's handler isn't told which frame asked, so another site's
  frame would get the page's name. **`mailto:` links often have `target="_blank"`,** so some mail links stay
  silent at first. The route that names the frame is measured right after slice 2a.
- Frames of another origin, and a page sent off by one or by another tab.
- A redirect that began with Chord's own load: a bookmark, a typed `https:` address, a restored tab.
- Kinds of link that need more than an app's name to judge: remote desktop, `ssh`, Office's own, phone, and any other
  `ms-…` but `ms-teams`, `x-apple…` or `x-help…` (the list is in the checklist's section C).
- Pages that aren't on the web (`file:`, `data:`, an extension's own, a PDF's links), and popup windows (Electron's own, for
  sign-ins), which have no place for a card.

## Slices

0. **The gate in every loader:** nothing but the web's addresses and Chord's own is ever loaded. First, and on its own.
   About 150 lines.
1. **The rules,** no effects: which links, the address made safe, who asked (from the events), when *Always* may be used.
   Table-driven units, with the evidence's tables as rows. About 400 lines.
2. **The asking,** no effects either: the ask, the gesture, *Not now*, the waiting card, the document gone, the 500 ms. A
   module of its own, with a seeded simulation (`sim-kit.ts`) that checks after every step that nothing is opened without the
   person's yes for that address, and that no page gets more asks than they gave. About 300 lines.
3. **2a, the card and the opening,** for tabs and split panes: the request, the card (no *Always* box yet), the typed address.
   Requests from Peek and mini windows stay refused. E2E with a kind of link of the test's own, on the three systems. About
   500 lines.
4. **`target="_blank"` and `window.open`:** the route that names the frame is measured right after 2a, then built if it does.
5. **2b, Peek and mini windows.** The card follows what's in front, as sign-in boxes do (permissions follow the tab today).
   About 200 lines.
6. **Always:** the box, the record (a table of its own, a migration), the toast, Settings, private windows. About 400 lines.

Each is tier B. 2a needs both reviewers, as it's what a page can reach. 0, 1 and 2 don't depend on each other.

## Not in this

- Chord as the app for `mailto:` or other kinds, and sites registering themselves (the issue says so).
