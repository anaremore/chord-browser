# S22 slice 6: *Always* (#899, part of #712)

The plan's slice 6, as it will be built. The look is the one the owner approved on 2026-12-03 (`planner/mocks/page-dialogs-and-apps.html`):
a box on the card, *Always open Zoom from zoom.us*, off at first. The rules come from [plan.md](plan.md) (*When Always may be used or
offered*) and [threat-checklist.md](threat-checklist.md) (A5, A7, A8, B1, B2b, B8, B9, E6, F1, F2, G2, G3, G4). What's new here is how
it's kept, and where, and when it's checked.

*Round 2, after Neon's design review of bc286f74 (3 B, 4 S, 2 N): each is marked where it changed this.*

## What the person sees

- **On the card,** under its text: the box *Always open Zoom from zoom.us*, off. It shows only when *Always* may be offered (below).
  Until the app's path is known it isn't there. **Its height is kept from the start** while it may still come, so the buttons never
  move under a click, and the card's 500 ms of dead buttons starts again when it shows (S3).
- **With *Always*:** there's no card. The link opens, and an ordinary toast says *Opened Zoom* with the button *Stop always*. The
  toast waits for the tab to be on screen, as the card does.
- **Settings → Site permissions:** a site with *Always* shows a row for each, *Always opens Zoom* (the app's name, as on the card; the owner's words, 2026-12-05),
  with *Remove*. Removing has Undo, as the toast's *Stop always* does. A site with nothing else shows up there for it. Private
  windows' never show there.
- **Nothing else changes:** the card, *Not now* and the limits are as today.

## When the box is offered

All of these, or the card has no box:

1. **The site is on `https:`, or is this computer** (`localhost`, `*.localhost`, `127.0.0.1`, `[::1]`). Never plain `http:` (G4, B8).
2. **One site all the way:** whoever started it, the page it's in, and every address on the way are that same origin. `Asker` gets a
   `oneSite` flag (`all.every((o) => o === origin)`), and offering and using both ask it (S1). `askerOf` still lets the main frame be
   redirected through other sites and names the last: such a link gets its card, without the box (B1, B2b).
3. **A page asked, not the person:** an address typed in the command bar has no box (B9).
4. **The app's path is known,** as the system names it, **resolved** (`realpath`), and that's what's kept and compared (S2):
   - **macOS and Windows:** `app.getApplicationInfoForProtocol`'s `path`. It comes with the icon, up to 1.1 s later on macOS.
   - **Linux:** the desktop file's own path, which `linuxProgram` now returns. The program a desktop file starts can be shared by
     several (the checklist's A5): its file can't.
5. **On macOS, the app is in `/Applications`, `/System/Applications` or `~/Applications`** (A7). That's compared by the resolved
   path's own parts, so `/ApplicationsEvil/…` isn't in it (S2). On Windows and Linux there's no such rule: their apps aren't
   unpacked where a link could name them, and Neon found no gap there.

## How it's kept

- **Its own table** (migration 29, or the next free one: #804 has one in flight). One row for each site and kind:
  `app_link_always (profile_id, origin, kind, program, path, updated_at)`, `PRIMARY KEY (profile_id, origin, kind)`. Kept for **one**
  app: choosing it for another replaces the row.
- **In the state** as `appLinksAlways: Record<origin, Record<kind, { program, path, at }>>`, read at launch as site permissions are.
  Changed by one command, `appLink.always`, which sets a row or (with null) takes it back. Undo is the same command, with what was there.
- **What's whole is all that's kept** (B3). The reducer's command, restoring, and the database's load all take only:
  - an origin that's `https:`, or this computer's on `http:`, with nothing but the origin;
  - a kind that `mayAsk` lets through (kinds.ts), so never a refused one;
  - a program and a path that aren't empty;
  - a finite time.
  
  Restoring does it in both of `restoreState`'s branches, and the load counts these rows when it decides there's anything saved.
- **Not synced, not exported, not imported** (G3): the apps are this computer's. The file format's tests say so.
- **A private window's are never in the state** (B2). They're kept in `AppLinks`, in memory, by its profile, as `permissions.ts`
  keeps its answers. It never reads the saved ones. Its *Stop always* and that toast's Undo change only that map, and never dispatch
  anything or go near `State`'s Undo. `appLinks.forgetScope(profileId)` is called from `releaseProfile` (index.ts), beside
  `permissions.forgetScope`, as the window closes (G2).
- **Settings follows:** `appLinksAlways` joins the patches that send an open Settings window its new snapshot (browser.ts, N2).

## When it's used

At a page's request, after everything that's checked today and in the same order, so nothing is skipped:

1. **An agent's tab:** refused first, as now (F1).
2. **The assistant acting in the tab, or 6 s after:** refused before Chord's own handling, as now (F2, `permissions.ts`).
3. **The ask:** a page still needs one (one per click or key, one to start with). *Always* skips the card, not the limits (E6). A page
   that opens the app without end gets one opening for each click.
4. **The rules for offering hold now too:** `oneSite`, secure, and a page's request.
5. **The row is there, for this app:** the name and the resolved path the system gives now are the row's. Another app took the kind
   of link: the card, with its name, and the box (A5).
6. **The tab is on screen:** otherwise it waits, as a card does, up to 5 minutes, and goes with the document. The toast is for
   someone to see (A8).

**Checked again right before it opens** (B1). Between the request and the opening there are waits: a link that wants a new tab is
known only from the page Chromium made for it (15 to 511 ms, measured, and that path doesn't pass `permissions.ts`), the path's
lookup (up to 1.1 s on macOS), and a background tab's wait (up to 5 minutes). So at the moment it would open, all of these are asked
again, and if any fails, the card comes in its place (or nothing, for an agent's tab):

- the tab is still one of the person's, and not an agent's;
- the assistant isn't acting in it, nor was in the last 6 s (`userTabCatching`);
- the row is still there;
- the app the system names now, by name and resolved path, is still the row's, and on macOS still in an Applications folder.

Then it opens as a yes to the card does (`AppLinks.open`), and the toast comes.

**A yes with the box ticked** opens and keeps the row only once `AppLinks.open` has looked the app up again, by name **and**
resolved path, and (on macOS) its folder (B1). If the app changed meanwhile, nothing opens and nothing's kept, as for a yes today.

## Code

- `app-links/always.ts` (new): when it may be offered, and whether a row is for this link now. Pure, table-driven units.
- `asker.ts`: `oneSite`.
- `asking.ts`: a request that a row allows takes the ask and waits for the tab to be on screen, as a card does, but asks nothing.
  `answer` gets whether the box was ticked.
- `broker.ts`:
  - the path with the icon, both kept by card (`id`), so two windows' cards don't take each other's (S4);
  - the box in the prompt, the opening without a card and its checks, the toast;
  - private windows' map, and `forgetScope`.
- `linux-program.ts`: the desktop file's path.
- `core`: the state, the command and its guards, restoring; `data`: the table, the migration, load and save; `ipc`:
  `AppLinkPrompt.always` (the box's words, or null) and the answer's flag.
- Settings' Site permissions: the rows. Popover: the box.

About 500 lines and their tests.

## Its limits, said

- **Windows:** apps that are run by a shared program (`node.exe`, `python.exe`) share its name and path, so *Always* for one is
  *Always* for another that takes the same kind of link. Apps whose path has their version in it (Squirrel's, MSIX's) lose *Always*
  at each update: the card comes again, with the box (S2).
- **macOS:** an app outside an Applications folder is never offered *Always*.

## Tests

- **Units:**
  - when it's offered (each rule as a table: secure or not, `oneSite`, typed, path known or not, the macOS folders with
    `/ApplicationsEvil`);
  - when a row is used (same app, another name, another resolved path, a private window's own, an agent's tab, the assistant
    acting);
  - each check again at open time (the assistant starting, the row taken back, the app changed, all while waiting);
  - the ask taken, the background tab waiting;
  - a private window's *Stop always* and Undo touching nothing saved, and `forgetScope`;
  - the reducer's guards, restoring and the load dropping what isn't whole, and left out of sync, export and import;
  - the icon and path kept by card.
- **E2E**, with a kind of link of the test's own, as 2a's are, on the three systems: the box ticked, then a later click opens it with
  the toast and no card; *Stop always* brings the card back; Settings lists and removes it; a private window's is gone when it
  closes, and never in Settings.

## Not in this

- Peek, mini windows and another site's frame (slice 5), where links stay refused.
- *Always* for a whole app, or for every site.
