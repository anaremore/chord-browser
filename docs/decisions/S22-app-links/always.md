# S22 slice 6: *Always* (#712)

The plan's slice 6, as it will be built, for a design review before any code. The look is the one the owner approved on
2026-12-03 (`planner/mocks/page-dialogs-and-apps.html`): a box on the card, *Always open Zoom from zoom.us*, off at first. The
rules come from [plan.md](plan.md) (*When Always may be used or offered*) and [threat-checklist.md](threat-checklist.md)
(A5, A7, A8, B1, B2b, B8, B9, E6, F1, F2, G2, G3, G4). What's new here is how it's kept, and where.

## What the person sees

- **On the card,** under its text: the box *Always open Zoom from zoom.us*, off. It shows only when *Always* may be offered (below). Until
  the app's path is known it isn't there, and the card is the same as now.
- **With *Always*:** there's no card. The link opens, and an ordinary toast says *Opened Zoom* with the button *Stop always*. The toast
  waits for the tab to be on screen, as the card does.
- **Settings → Site permissions:** a site with *Always* shows a row for each, *Opens Zoom links* (the kind's name, as on the card), with
  *Remove*. Removing has Undo, as the toast's *Stop always* does. A site with nothing else shows up there for it.
- **Nothing else changes:** the card, *Not now* and the limits are as today.

## When the box is offered

All of these, or the card has no box:

1. **The site is on `https:`, or is this computer** (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`). Never plain `http:` (G4, B8).
2. **One site all the way:** whoever started it, the page it's in, and every address on the way are that same origin. That's stricter than
   `askerOf`, which lets the main frame be redirected through other sites and names the last. Such a link gets its card, without the box (B1, B2b).
3. **A page asked, not the person:** an address typed in the command bar has no box (B9).
4. **The app's path is known**, as the system names it. On Linux that's the desktop file's path, on Windows and macOS
   `app.getApplicationInfoForProtocol`'s `path`. It comes with the icon, up to 1.1 s later on macOS, and the box shows then.
5. **On macOS, the app is in `/Applications`, `/System/Applications` or `~/Applications`**, its path resolved first (A7). On Windows and
   Linux there's no such rule: the plan has none, and their apps aren't unpacked where a link can name them.
6. **Not in a private window,** where it's offered but kept only in memory (below).

## How it's kept

- **Its own table** (a migration, number 29 or the next free one: #804 has one in flight). One row for each site, kind and app:
  `app_link_always (origin TEXT, kind TEXT, program TEXT, path TEXT, at INTEGER, PRIMARY KEY (origin, kind))`.
  Kept for **one** app for each site and kind: choosing it for another app replaces the row.
- **In the state** as `appLinksAlways: Record<origin, Record<kind, { program, path, at }>>`. It's read at launch as site permissions are,
  changed by two commands (`appLink.always` and `appLink.forget`), with Undo for the second.
- **Not synced, not exported, not imported** (G3): the apps are this computer's. A row in the file format's tests says so, as for the
  things already left out.
- **A private window** keeps its own in memory, by its profile, as `permissions.ts` does its answers. It never reads the saved ones, and
  forgets its own when the window closes (G2).

## When it's used

At a page's request, after everything that's checked today and in the same order, so nothing is skipped:

1. **An agent's tab:** refused first, as now (F1).
2. **The assistant acting in the tab, or 6 s after:** refused before Chord's own handling, as now (F2, `permissions.ts`). That's checked
   for links that want a new tab too, and a row says so.
3. **The ask:** a page still needs one (one per click or key, one to start with). *Always* skips the card, not the limits (E6). A page
   that opens the app without end gets one opening for each click.
4. **The rules for offering hold now too.** A redirect through another site, or plain `http:` on the way, gets the card.
5. **It's the same app:** the name **and** path the system gives now are the row's. Another app took the kind of link: the card, with
   its name, and the box (A5).
6. **The tab is on screen:** otherwise it waits, as a card does, up to 5 minutes, and goes with the document. The toast is for someone to
   see (A8).

Then it opens as a yes to the card does (`AppLinks.open`, by the app it was looked up for), and the toast comes.

## Code

- `app-links/always.ts` (new): when it may be offered, and whether a row is for this link now. Pure, table-driven units.
- `asking.ts`: a request that a row allows takes the ask and waits for the tab to be on screen, as a card does, but asks nothing.
  `answer` gets whether the box was ticked.
- `broker.ts`: the path with the icon, the box in the prompt, the opening without a card, the toast.
- `core`: the state, the two commands, Undo; `data`: the table, the migration, load and save; `ipc`: `AppLinkPrompt.always`
  (the box's words, or null), and the answer's flag.
- Settings' Site permissions: the rows. Popover: the box.

About 400 lines and their tests, as the plan said.

## Tests

- **Units:** when it's offered (each rule, as a table: secure or not, redirects, typed, path known or not, macOS folders); when a row
  is used (same app, another app, another path, a private window's own, an agent's tab, the assistant acting); the ask taken; the
  background tab waiting; the reducer's commands and Undo; the table's load and save; left out of sync, export and import.
- **E2E**, with a kind of link of the test's own, as 2a's are, on the three systems: the box ticked, then a later click opens it with
  the toast and no card; *Stop always* brings the card back; Settings lists and removes it; a private window's is gone when it closes.

## Not in this

- Peek, mini windows and another site's frame (slice 5), where links stay refused.
- *Always* for a whole app, or for every site.
