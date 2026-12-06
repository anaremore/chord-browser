# S22: links that open an app

*2026-12-03 · [#712](https://github.com/anaremore/chord-browser/issues/712), 0.18.0 · reviewed twice before code. Slices 0 to 2a and links that want a new tab (4) are built.*

**The question:** a link to another program (`zoommtg:`, `mailto:`, `slack:`) does nothing in Chord. How does Chord open it without letting a page open something the person didn't choose?

**In short:** Chord says no to Electron's request at once and keeps its own record of the ask. Its card asks the person; on *Open Zoom*, Chord opens the address itself. The look is the owner's, approved 2026-12-03. First release: meetings, mail and ordinary apps, from a page's own link or script. What can't be named or judged well is refused, as today.

Electron's behaviour: [evidence.md](evidence.md). Risks: [threat-checklist.md](threat-checklist.md).

## The decision

- **Refused first, opened by Chord.** A kept answer still opens a link after its page has gone (measured), so Chord opens the link after the click, only if the page that asked is still there.
- **Who asked is Chord's own finding,** from the navigation event right before the request: **the event's initiator, never the frame that goes.** Every redirect on the way counts too.
- **A gesture is the document's it was in:** a press down, or a key the page gets (not a lone modifier, Escape or a Chord shortcut), kept 5 s.
- **Another site's frame is refused:** Chord can't know a click was in it.
- **Refused kinds are Chord's own list,** in one file, with a reason for each.

## What the person sees

- **An app has it:** *Open Zoom?*, its icon, *meetings.example wants to open this app.*, an *Always* box (off), *Not now*, *Open Zoom*.
- **No app has it:** *No app opens this link*, with the site, the kind and *OK*.
- **On *Always*:** no card; it opens, and a toast says *Opened Zoom · Stop always*.
- **Typed in the command bar:** the same card, with *You entered this address.* in place of the site, and no *Always*.
- **Refused or too long:** nothing happens, as today.

The name shows at once; the icon when the system has it. A plain `http:` site is shown as `http://`. *Always* is kept for one site (its origin), one kind and one app; Settings lists it with that site's permissions, with Undo.

## When it may ask

- **The page, or a frame of its origin.** Only with a click or key, one ask per click or key in the tab; a new tab has one; a reload, redirect or other page gives none.
- **A tab a page opened** shares its opener's ask; one with no known opener has none until the person's first click or key.
- **On plain `http:`,** only with a click or key in that document in the last 5 s, and not if any address on the way was `http:`.
- **After *Not now*,** that app stays quiet for the document, whatever the kind or site; *No app opens this link* comes once per document.
- **One card per tab,** only for the tab on screen; in the background it waits up to 5 minutes, and goes if the page does.

## When *Always* may be used or offered

All of: `https:` (or this computer's `localhost`); the page and every address on the way one origin; the app the one it was given for; on macOS, in an Applications folder. Otherwise the card comes without the box. The app's path is checked first (up to 1.1 s on macOS), and *Always* opens nothing before then. In a background tab it waits.

## Refused in the first release

- Frames of another origin, and pages sent off by one or by another tab.
- A redirect that began with Chord's own load (a bookmark, a typed `https:`, a restored tab).
- Kinds that need more than an app's name to judge (remote desktop, `ssh`, Office, phone, any other `ms-…` but `ms-teams`, `x-apple…`, `x-help…`; the checklist's section C).
- Pages not on the web (`file:`, `data:`, an extension's own, a PDF's links) and popup windows, which have no place for a card.

## Slices

0. **The gate in every loader:** only web addresses and Chord's own load. First, alone. About 150 lines.
1. **The rules,** no effects: kinds, the address, who asked, when *Always* applies. Table-driven units. About 400 lines.
2. **The asking,** no effects: the ask, the gesture, *Not now*, the waiting card, the 500 ms. Seeded simulation: nothing opens without the person's yes for that address. About 300 lines.
3. **2a, the card and the opening,** for tabs and split panes; Peek and mini windows stay refused. E2E on three systems. About 500 lines.
4. **`target="_blank"` and `window.open`:** the page Chromium makes is let be made, never shown; its first navigation names its starter, and it's closed ([evidence](evidence.md#a-link-that-wants-a-new-tab)). Built.
5. **2b, Peek and mini windows:** the card follows what's in front. About 200 lines.
6. **Always:** the box, its record (a table and migration), the toast, Settings, private windows. About 400 lines.

Each is tier B; 2a needs both reviewers, as it's what a page can reach. Slices 0, 1 and 2 don't depend on each other.

## Not in this

Chord as the app for `mailto:` or other kinds, and sites registering themselves.
