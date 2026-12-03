# S24: what an extension asks for

*2026-12-03 · [#732](https://github.com/anaremore/chord-browser/issues/732) and
[#591](https://github.com/anaremore/chord-browser/issues/591), 0.18.0 · a plan: nothing is built. Reviewed once (3 blockers, 14
should-fix, 6 nits, all taken in below).*

**The question.** An extension that asks for a site or a permission while you use it is always told *no*. One you add, or that
updates to ask for more, gets everything its manifest requires without a word. How does Chord ask you, and how does a yes really
work?

**In short.** Chord shows one card in three places: as you add an extension, as an update asks for more, and as it asks while in
use. The same code makes its words each time. A yes puts what you allowed among what the extension's manifest requires, and
loads the extension again. Chromium then enforces it, and taking it back is the same step the other way.

What was measured is in [evidence.md](evidence.md). What could go wrong is in [threat-checklist.md](threat-checklist.md).

## The decision

- **Chromium enforces it, not Chord.** Electron has no way in to what Chromium checks (scripts in pages, `fetch` with your
  cookies, registered scripts). Doing it in Chord's own code didn't work (evidence, *Way 2*), and would be a second set of rules.
- **The record decides, never the file.** What you allowed is kept in chord-data. The extension's own manifest is kept beside its
  folder before Chord first changes the one inside. Whenever that kept one exists, Chord writes the manifest again from it and the
  record before every load. So a crash halfway leaves the extension with less, never with more.
- **One queue for each extension.** Every load, unload and manifest write of one extension in one profile waits its turn: an
  update, a yes, *Remove*, a new proxy, Undo. Each makes the manifest from the record as it is when its turn comes.
- **Taken out first, then loaded, from the same folder.** Loaded over itself, its page's first `fetch` failed (measured).
- **What was open goes on.** The click that asked finishes its job. This is the part that takes the most code.

## What the person sees

**The owner approved the look of the cards on 2026-12-03:** the one as you add an extension, and the one when it asks for more.

| When | The card | Highlighted |
| --- | --- | --- |
| Adding one that asks for a lot | *Add Page Helper to Work?* · *From the Chrome Web Store* · *It will be able to:* and the list | *Cancel* |
| Adding one that asks for little | the same, with *Read and change notes.example* | *Add* |
| Adding one that asks for nothing special | *It doesn't ask to see your sites or sign-ins.* | *Add* |
| An update that asks for more | *Note Clipper's update asks for more* · *It keeps working as it is until you choose* · *It would also be able to:* and what's new, in the same lines as at install · *Keep the old version*, *Update* | *Keep the old version* |
| It asks while in use | *Note Clipper asks for more* · *You clicked something in it that needs this* · what's new · *Not now*, *Allow* | *Not now* if it's a lot, else *Allow* |
| After *Allow*, a toast | *Note Clipper works on charts.example after a reload* · *Reload* | |

**These words are the mocks', as approved.** Added to them:

- **On the update card,** a second quiet line: *It won't get updates, including security fixes, until you allow this*.
- **Ordinary lines of the list,** where they apply: *also over connections that aren't secure* (a site over `http:`), *and 12 more*
  (it opens the rest), *Use something Chord doesn't know: "name"*, and *Read and change every site you open DevTools on*.

- **Only what's new** is listed on the last two cards. If the new part makes the rest wider, the line says the whole: *every site*,
  not *every other site*.
- **Settings → Extensions** shows what each one can do in the same words. Under that comes *You've allowed*, with each thing
  and *Remove*. One whose update waits says so, and since when.

## The words

One function, in core, from a manifest's lists to lines. Chromium's own rules are the source for what needs saying
(`chrome_permission_message_rules.cc`). The words are Chord's.

- **Sites** are `host_permissions`, the sites in `permissions` for Manifest V2, **and the sites in `content_scripts`**. Those also
  give the worker `fetch` with your cookies there (measured), so they're never less than *Read and change*.
- **Patterns have ports,** as Chromium's do (`https://bank.example:443/*`). **One that Chord can't read is never dropped:** it's
  shown as it's written (cleaned and cut), counts as a lot, and counts as new in every comparison.
- **Every site:** `<all_urls>`, `*://*/*`, `https://*/*`, `http://*/*`. A whole ending, such as `*://*.com/*` or `*://*.co.uk/*`,
  is *Read and change every site ending in .com*, and counts as a lot.
- **One site and everything under it:** *notes.example and its subdomains*.
- **Three or fewer sites** are named. With more, the first three are, then *and 12 more*, which opens the whole list.
- **`devtools_page`** counts as access to every site you open DevTools on, and is a lot.
- **An unknown permission is never left out.** Its name is the extension's text, so it's cleaned and cut like the extension's own.
  It counts as a lot. A unit test fails when Electron's list has a name the table doesn't.
- **A permission that does nothing in Chord yet** (`downloads`, `debugger`) isn't listed, and isn't agreed to either. If a later
  Chord makes it work, that's *more*, and Chord asks then.
- **Each line is true both ways.** For each line there's a test that an extension without it can't do that.

**What's a lot:** every site or a whole ending, every site you open DevTools on, your sign-ins, apps on this computer, reading the
clipboard, and what isn't known or can't be read.

## When it may ask

All of these, or it's told *no* with no card. Chrome gives an error for the first two, and so does Chord.

1. **Its own manifest lists it as optional.** Chord reads the pattern into parts and writes it out again. The card, the check and
   the manifest all get that one text. A pattern that doesn't come out the same is refused.
2. **You clicked, or pressed Enter or Space,** within the last 5 s in one of its own pages, or on its button or its menu item. Other
   keys don't count. Chord hears that itself, and the page's word isn't used. The assistant's and agents' input don't count. One
   click gives one ask.
3. **Its page is the top one.** A click and an ask count only where the page in the tab, popup or window is that extension's own. Its
   page framed in a website, or in another extension's page, is refused, since the click could have been meant for what's around it.
4. **Nothing of it waits or runs:** it's not being added, updated or loaded.
5. **No other card of an extension's is up** in that window.
6. **You haven't said *Not now* twice to the same list** since Chord started.

What it already has is a yes at once, with no card, as in Chrome.

The card belongs to what asked. It goes, as a no, when that page closes or goes elsewhere, the window closes, the extension is
removed, or after 5 minutes. If its worker asked, the card doesn't go because the worker is stopped for being idle.

## What a yes does

All of it in the extension's queue, in this order. Nothing is taken out until everything that can fail on the way is done:

1. Its own manifest is kept beside its folder, if it isn't yet, and is on the disk.
2. The session's proxy is waited for.
3. The manifest to be is written to another file in the folder, and is on the disk. A full disk stops here: the extension was never
   out, and the answer is *no*.
4. The extension is taken out, that file takes the manifest's name, and the extension is loaded.
5. **Chromium is asked what it has:** its own `permissions.getAll()`, from #690's empty page. `extension.manifest` isn't asked, as it's
   only the file's text. It has to be the same ID, and exactly what the record and this yes say.
6. What you allowed is written to the record, and the record is on the disk.
7. Its worker is up, and Chromium has read its scripts (#721's two turns). Both together wait at most 3 s.
8. Its open pages are brought back.
9. The answer goes to the page that asked, and `permissions.onAdded` to its pages and worker.

If 4, 5 or 6 fails, the manifest is made again from the record as it was, and loaded. The answer is *no*, and a toast says it didn't
work.

**Manifest V2:** #690's empty page is for V3 only, since in V2 Chromium runs the background scripts in it. Slice 2 looks for another
page that can ask Chromium (step 5). If there's none, a V2 extension's asks stay refused, as today.

**Bringing its pages back.** An extension's open page keeps running, but its `chrome.*` calls are dead. A hidden frame of the same
extension, made in that page, has living ones. The library's script in the page makes that frame, passes each call to it, and
listens again for what the page listened for. Everything in it is the extension's own, so the frame gives it nothing new.

- **V3 only,** for the same reason.
- **A page that can't be brought back is left as it is:** a V2 one, one whose own rules allow no frames, or one that doesn't answer
  within 3 s. Chord never reloads an extension's page by itself, because it can hold a half-written note. A toast offers *Reload*.
- The popup stays open while the card is up, though the focus leaves it.
- **The messages such a page sends** come from the hidden frame, so `sender.url` may be the frame's address and not the page's. Slice 2
  measures that. If it's so, the library puts the page's own address there, or it's a stated limit.

**The library keeps, through that load only:** `storage.session` and who may read it, menu items, the button's badge, icon and
title, and what open pages listen for.

**What's lost:** what the worker kept in memory, its open ports and answers on their way, and a running native host. Chromium stops
an idle worker by itself too, so an extension has to cope with most of that. If the *worker* asked, the code after the question
doesn't go on. It hears `onAdded`.

**Its scripts in open tabs stop** until each tab reloads. That already happens at every update, unseen. After a yes you're right
there, so **a toast comes whenever it had scripts in any open tab**. With one such tab it's the approved one, with that tab's site:
*Note Clipper works on charts.example after a reload* · *Reload*. With several, it says how many, and has no *Reload*.

**Not for a site that was only just allowed:** what it runs there by itself works at once (measured), so a reload isn't needed. The
toast comes for that site only if the extension has a script registered for it, which Chromium runs as a page loads.

## Taking it back

- ***Remove* in Settings,** with Undo, or `permissions.remove` by the extension itself.
- **The other way round from a yes:** the record first, on the disk, and then the load. A crash between them leaves less.
- It then hears `onRemoved`. One that changes nothing is answered at once, with no load.
- **Only what you allowed while using it.** What its manifest requires goes with the extension.
- **If it asks again, you're asked again.** Chrome doesn't ask again for what the extension gave back itself.
- **Removing the extension** forgets what you allowed. Undo brings it back with the rest.

## Updates

- **Compared with what you agreed to,** not with the old manifest, and by meaning: `*://*.example.com/*` covers
  `https://www.example.com/*`. Nothing new: it installs as now.
- **What you agreed to is what the installed version requires,** set again after each update. So it shrinks too: what one version gives
  up, a later one has to ask for.
- **More: it's held.** The old version runs on untouched. Chord keeps the new version's number and list, and deletes its files. That
  version isn't downloaded again at each check.
- **Where you're told:** a toast with *Review*, once for each new list, and a row in Settings. Never a card by itself while you're
  doing something else.
- ***Update*:** downloaded and checked again. If the store has a newer one by then, the card is for that one.
- ***Keep the old version*** keeps it for good, until an update asks for something else. A newer version with the same list stays held
  without a word. Settings still offers it, and says that it gets no updates, with security fixes among them, and since when.
- **What you allowed while using it** stays if the new version still lists it, as optional or required. Otherwise it's dropped.
- **Extensions from before this** count as agreed to with what they require the day Chord first runs this. Nobody is asked about
  what they've had for months.
- **After #690:** the manifest is written once the new version is unpacked and let through, before its stand-in is made. The
  stand-in copies the permission lists from it, so it has them too.

## What's kept

- **`extension.access`,** one JSON column in chord-data (a migration after 28): what you agreed to, what you allowed since, and the
  held version with its list and its day. Null or junk reads as nothing allowed, and as agreed to what it requires now.
- **The extension's own manifest,** beside its version folder. `removeOrphanFolders` and `splitShared` know it: it goes with its
  folder, and is copied with it.
- **The kept manifest is missing or junk, and something was allowed:** Chord doesn't know what's the extension's own, so it isn't
  loaded until that version is downloaded again. If the store has only a newer one, it's handled as an update. Settings says it
  didn't load.
- **An older Chord** never reads the column. After going back, it loads the folder as it is, with what you'd allowed, and its next
  update drops that.

It belongs to one extension in one profile on this computer. Extensions aren't exported or synced (S15), and neither is this.

## Slices

Drafts from `main`, in this order. One is open at a time.

| | What | About |
| --- | --- | --- |
| 1 | **Patterns and words** (core). Reading, writing and comparing patterns, with ports and with those it can't read; what's new between two lists; the lines; what's a lot. Tables of cases, no effects | 600 lines |
| 2 | **The queue, and loading again** (the library and `host.ts`). Every load, unload and manifest write of an extension goes through one queue, with **a seeded simulation**: an update, a yes, *Remove*, a new proxy and Undo in every order, with a crash at each step. After each, what's loaded is what the record says, or less. Then the manifest from the record, what's kept, and pages brought back. No card, and no way to reach it but a test's. E2E with a made-up extension that asks from its popup, its options page and its worker, **on Linux, macOS and Windows** | 900 |
| 3 | **The asking,** no effects. A module of its own with a simulation: never a yes without a card for exactly that, never two cards, never an answer after its page is gone | 500 |
| 4 | **#732's card,** the migration, Settings' *You've allowed*, and what an update does with what was allowed: it carries it over, drops what's no longer listed, and sets again what was agreed to | 900 |
| 5 | **#591's card as you add one** | 500 |
| 6 | **#591's held updates** | 700 |

2, 3 and 4 get both reviewers. If 2 comes to over about 1,500 lines, the queue goes first by itself. #690 and #721 change the same
files, so 2 starts after both. 5 waits for #743, since the card says what an extension can't see.

## Not in this

- **`activeTab`,** which is #744. It gives nothing on this Electron (measured). Loading the extension again at every click would cut
  off its scripts each time, and give the whole site for as long as it lasts.
- **Unpacked folders** (development only). Chord never writes in one, and another folder means another ID. They're still refused.
- **Permissions Electron doesn't have at all.**
- **`permissions.addHostAccessRequest`.**
- **Asking Electron for it.** Chromium's own `permissions.request` is in this Electron, and fails only because nothing shows its
  prompt. An event for that, and a call that grants `activeTab`, could take the place of most of slice 2. Whether to ask is decided
  after slice 2 shows what's needed.

## Decided

| Question | Decision |
| --- | --- |
| Say that its scripts in open tabs stop? | Yes, a toast, for any open tab that had them |
| *Keep the old version* for good? | Yes, until an update asks for something else. Settings shows that one is waiting |
| `activeTab` here? | No: #744 |
| The look of the cards | Approved by the owner, 2026-12-03, with their words |
