# S24: what an extension asks for

*2026-12-03 · [#732](https://github.com/anaremore/chord-browser/issues/732) and
[#591](https://github.com/anaremore/chord-browser/issues/591), 0.18.0 · a plan: nothing is built. Reviewed twice (4
blockers, 24 should-fix, 18 nits, all taken in below).*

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
- **The record decides, never the file.** What you allowed is kept in chord-data. Chord marks in the manifest itself what it added
  (`chord_given`), so the extension's own is always known from the file. Before every load the file is made to say what the record does.
  So a crash halfway leaves the extension with less, never with more. *(The plan had the extension's own manifest kept beside its folder. That
  was one more thing to lose, copy and clean up. A package can't bring the key: the unpacker takes it out. In a folder from before that, a forged
  one only makes the extension have less.)*
- **What's given is what was read.** Chord reads each pattern into parts and writes it out again. The card, the check and the manifest
  get that one text. A table of patterns is loaded by the real Electron in CI, so its reading and Chord's can't drift apart.
- **One queue for each extension.** Every load, unload and manifest write of one extension in one profile waits its turn: an
  update, a yes, *Remove*, a new proxy, Undo. Each makes the manifest from the record as it is when its turn comes.
- **An extension can load itself again,** with `chrome.runtime.reload()`. Electron does that from the folder, without Chord. So the queue
  also listens for loads and unloads it didn't make. What's loaded then is what Chord last wrote.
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

**These words are the mocks', as approved.**

**Waiting for the owner:** what isn't in those mocks. It's drawn on one page, [mock.html](mock.html), and nothing here is shown before a yes:

| Where | What |
| --- | --- |
| On the update card, a second quiet line | *It won't get updates, including security fixes, until you allow this* |
| A long list | *and 12 more*, and the list it opens |
| Settings → Extensions | *You've allowed*, with *Remove*. A row for an update that waits, and since when |
| A toast for a held update | *Note Clipper's update asks for more* · *Review* |
| A toast for a yes that didn't work | *Couldn't give Note Clipper that* |
| A toast for scripts that stopped in several tabs | *Note Clipper works in 3 open tabs after you reload them* |
| A toast for a page of its own that couldn't be brought back | *Note Clipper's page needs a reload to use this* · *Reload* |

Ordinary lines of the list, where they apply, are agreed: *also over connections that aren't secure* (a site over `https:` and `http:`),
*only over connections that aren't secure* (`http:` alone), *Use something Chord doesn't know: "name"*, and *Read and change every site
you open DevTools on*.

- **Only what's new** is listed on the last two cards. If the new part makes the rest wider, the line says the whole: *every site*,
  not *every other site*.
- **Settings → Extensions** shows what each one can do in the same words. Under that comes *You've allowed*, with each thing
  and *Remove*. One whose update waits says so, and since when.

## The words

One function, in core, from a manifest's lists to lines. Chromium's own rules are the source for what needs saying
(`chrome_permission_message_rules.cc`). The words are Chord's.

- **Sites** are `host_permissions`, the sites in `permissions` for Manifest V2, **and the sites in `content_scripts`**. Those also
  give the worker `fetch` with your cookies there (measured), so they're never less than *Read and change*.
- **Patterns have ports,** as Chromium's do (`https://bank.example:443/*`). A host with letters outside ASCII is turned into its `xn--…`
  form first, as Chromium does.
- **One that Chord still can't read is never dropped.** It's shown as it's written (cleaned and cut) and counts as a lot. It's new in every
  comparison, unless the very same text was agreed to.
- **`file:` gives nothing in Chord,** so it isn't listed, and is refused when asked for. Any scheme but `http`, `https`, `*` and `file`
  can't be read.
- **Every site:** `<all_urls>`, `*://*/*`, `https://*/*`, `http://*/*`. A whole ending, such as `*://*.com/*` or `*://*.co.uk/*`,
  is *Read and change every site ending in .com*, and counts as a lot.
- **One site and everything under it:** *notes.example and its subdomains*.
- **Three or fewer sites** are named. With more, three are, then *and 12 more*, which opens the whole list. Which three is Chord's choice
  (by the widest, then by name), never the manifest's order.
- **`devtools_page`** counts as access to every site you open DevTools on, and is a lot.
- **An unknown permission is never left out.** Its name is the extension's text, so it's cleaned and cut like the extension's own.
  It counts as a lot.
- **Where the list of names comes from:** a copy in the repo, made by a script from Electron's and Chromium's `_permission_features.json` at
  the version's tags (Electron's package doesn't have them). A unit test fails when the copy's Electron isn't `package.json`'s, or has a name
  the table doesn't.
- **A permission that does nothing in Chord yet** (`downloads`, `debugger`) isn't listed, and isn't agreed to. It can start to work only with
  another Electron, and a unit test fails at each new one until the table has been looked at. **The Chord that makes one work writes it out of
  the manifests that have it, and asks.** Not before: an extension whose worker uses `chrome.proxy` as it starts would break without it (the
  API is there, and refuses).
- **Each line is true both ways.** For each line there's a test that an extension without it can't do that.

**What's a lot:** every site or a whole ending, every site you open DevTools on, your sign-ins, apps on this computer, and what isn't
known or can't be read. *(Reading the clipboard was here too. It gives nothing in Chord today, measured, so it isn't listed until it does.)*

## When it may ask

All of these, or it's told *no* with no card. Chrome gives an error for the first two, and so does Chord. The click is looked for first, as in Chrome: without one, nothing
of what it asks for is read.

1. **Its own manifest lists it as optional, and Chord can give it.** If the ask has anything that does nothing in Chord, all of it is refused,
   with an error that says Chord can't give it. Never half a yes. So is an ask for more than 1,000 things, or 100,000 characters, at once.
2. **You clicked, or pressed Enter or Space,** within the last 5 s in one of its own pages, or on its button or its menu item. Other
   keys don't count. Chord hears that itself, and the page's word isn't used. The assistant's and agents' input don't count. One
   click gives one ask.
3. **Its page is the top one.** A click and an ask count only where the page in the tab, popup or window is that extension's own. Its
   page framed in a website, or in another extension's page, is refused, since the click could have been meant for what's around it.
4. **Nothing of it runs:** it's not being added, updated or loaded. An update that's held is at rest, and doesn't count.
5. **It has no other card up anywhere,** and no other extension's card is up in that window. If one comes there later, this one goes, as a no.
6. **You haven't said *Not now* twice in a row to its cards** since Chord started, whatever they said (decided 2026-12-04). After that it isn't asked about again until
   Chord starts again, whatever it asks for. *Allow* starts the count anew. *(It was twice to a card that says the same. One more site each time made another card.)*
7. **It's Manifest V3.** A V2 extension's asks stay refused, as today.

What it already has is a yes at once, with no card. It needs a click too, as in Chrome, but doesn't use it up.

**What there's nothing to say of has no card either,** as `alarms`, `idle`, or `webNavigation` beside `tabs`. An install and an update say nothing of these, so a
card for them would be empty. It needs the same click and the same page, and is given the same way. Two *Not now* don't stop it, as nothing is asked of you.

**A click is used up** by the first ask it could have been for, whatever comes of that. One made while the card is up is never for the next card: it goes with it. Nor is
one in the half second after your answer, which is the second of a double click and falls into the page beneath. So a double click can't bring a second card.

**Only *Not now* counts towards the two.** A card that went with its page doesn't, and *Allow* starts them again.

**A site that another one in the ask covers is left out.** It gives nothing more, and the card doesn't name it.

**A site's path counts for nothing,** as in Chrome, whose own example asks for `https://www.google.com/`. What's read, shown and given is the whole site.

The card belongs to what asked. It goes, as a no, when that page closes, goes elsewhere or is no longer the one shown, the window closes, the
extension is removed, or after 5 minutes. If its worker asked, the card doesn't go because the worker is stopped for being idle.

**Its buttons are dead until it's on screen, and for 500 ms from then.** That time starts again at every click or key in that window while they are, and whenever the card moves. Main counts it. Whoever draws the card says that it's
there; until that's heard, the buttons do nothing, however late it is. So someone clicking or
typing fast never hits one.

**Limits:** a keyboard shortcut, and a click in a website where its content script runs, don't count as a click on the extension. Chrome counts
the shortcut.

## What a yes does

All of it in the extension's queue, in this order. Nothing is taken out until everything that can fail on the way is done:

1. Its own manifest lists all of it as optional, and Chord can give it.
2. The session's proxy is waited for.
3. The manifest to be is written to a file beside the one that's there, and is on the disk. A full disk stops here: the extension was never
   out, and the answer is *no*.
4. The extension is taken out, that file takes the manifest's place, and the extension is loaded.
5. What you allowed is written to the record, and the record is on the disk.
6. Its worker is up, and Chromium has read its scripts (#721's two turns). Both together wait at most 3 s.
7. Its open pages are brought back.
8. The answer goes to the page that asked, and `permissions.onAdded` to its pages and worker.

If it isn't over in the time an extension's turn has, it's a *no*, with the same toast, and it can ask again.

If 4 or 5 fails, the manifest is made again from the record as it was, and loaded. The answer is *no*, and a toast says it didn't work.

**Bringing its pages back.** An extension's open page keeps running, but its `chrome.*` calls are dead. A hidden frame of the same
extension, made in that page, has living ones. The library's script in the page makes that frame, passes each call to it, and
listens again for what the page listened for. Everything in it is the extension's own, so the frame gives it nothing new.

- **In place:** `chrome.tabs` and the like stay the same objects, with their insides changed. Polyfills and scripts keep them from the start.
- **An API that came with the yes is added** (`cookies`, `notifications`, `webNavigation`, `contextMenus`, native messaging), and the library
  makes those, not the frame.
- **Only for extensions that can ask:** pages of a V3 extension that lists something optional. No other page's listeners are wrapped.
- **A page that can't be brought back is left as it is:** one that doesn't answer in time, say. One whose own rules allow no frames is brought back too, as
  an extension's own frame isn't asked about (measured). Chord
  never reloads an extension's page by itself, because it can hold a half-written note. A toast offers *Reload*.
- The popup stays open while the card is up, though the focus leaves it.
- **The messages such a page sends** come from the hidden frame, and `sender.url` is the frame's address (measured: in a frame, the extension's own
  pages have living APIs; an empty frame, `srcdoc` and `about:blank` have none). So the frame's address has the page's in it, and the library gives whoever of the extension hears it the page's, and frame 0.
  A content script still sees the frame's. **A limit:** a worker that answers with `tabs.sendMessage(tab, …, { frameId: sender.frameId })` doesn't reach such a page, as what
  listens is in the hidden frame (measured). Without `frameId`, or with `documentId`, it does. So do ports and the message's own answer.
- **A function the page took from `chrome`** before it was brought back (`const send = chrome.runtime.sendMessage`, or a polyfill's bound copy) stays dead.
  Calls through the objects go on.
- **A page that was loaded again meanwhile,** or opened after its extension was taken out, has living APIs of its own, and is left alone.
- **It says again what it listens for** as it's brought back. If the extension went in an ordinary way before that (an update, a reload of its own), its pages were cut off and
  Chord had forgotten that.

**The library keeps, through that load only:** `storage.session` and who may read it, menu items, the button's badge, icon and
title, and what open pages listen for. What was set with a permission that's gone by then goes with it: its menu items do, and a page's events of an API that was
taken back, so an API that's given again is as in a page that's just opened.

**What's lost:** what the worker kept in memory, its open ports and answers on their way, and a running native host. Chromium stops
an idle worker by itself too, so an extension has to cope with most of that. If the *worker* asked, the code after the question
doesn't go on. It hears `onAdded`, once its worker is up, however long that takes. Its pages hear it then too.

**Its scripts in open tabs stop** until each tab reloads. That already happens at every update, unseen. After a yes you're right
there, so **a toast comes whenever it had scripts in any open tab**. With one such tab it's the approved one, with that tab's site:
*Note Clipper works on charts.example after a reload* · *Reload*. With several, it says how many. If it had none, there's no toast: what it
runs by itself on a site it was just given works at once (measured).

## Taking it back

- ***Remove* in Settings,** with Undo. **The other way round from a yes:** the record first, on the disk, and then the load. A crash between
  them leaves less. It then hears `onRemoved`. If it was loading itself again just then, nothing of it was there to hear, so it's told once it's back with its
  worker up, and not of what it's been given again since.
- **By the extension itself** (`permissions.remove`): the record at once, and what Chord's library checks. It isn't loaded again for that, so
  Chromium's part goes at its next load, at the latest when Chord starts. It's the extension giving something up, so nothing is lost by that.
- **Only what you allowed while using it.** What its manifest requires goes with the extension.
- **If it asks again, you're asked again.** Chrome doesn't ask again for what the extension gave back itself.
- **Removing the extension** forgets what you allowed. Undo brings it back with the rest.
- **A script it registered** for a site that was taken back doesn't run there any more (measured, in both worlds), so Chord does nothing about
  it. It stays registered, and runs again by itself if you allow the site again.

## Updates

- **Compared with what you agreed to,** not with the old manifest, and by meaning: `*://*.example.com/*` covers
  `https://www.example.com/*`. Nothing new: it installs as now.
- **What you agreed to is what the installed version requires,** set again after each update. So it shrinks too: what one version gives
  up, a later one has to ask for.
- **More: it's held.** The old version runs on untouched. Chord keeps the new version's number and list, and deletes its files. That
  version isn't downloaded again at each check.
- **A manifest Chord can't read** (Chromium allows comments in one, `JSON.parse` doesn't): refused as you add it, and as it updates. The old
  version runs on. There's no card for it, since there's no list to say yes to.
- **Where you're told:** a toast with *Review*, once for each thing that's asked, in its window once you're in it, and a row in Settings. Never a card by itself while you're
  doing something else.
- ***Update*:** downloaded and checked again. If the store has a newer one by then, the card is for that one.
- ***Keep the old version*** keeps it for good, until an update asks for something else. A newer version with the same list stays held
  without a word. Settings still offers it, and says that it gets no updates, with security fixes among them, and since when.
- **What you allowed while using it** stays if the new version still lists it, as optional or required. Otherwise it's dropped. If the new version
  requires that very thing, nobody's asked. What's only covered by a wide one you allowed is new: the wide one can be taken back, and what came in
  under it as required couldn't. Once you've allowed all that a held update asks for, its card and its row in Settings go, and the next check
  puts it in.
- **Extensions from before this** count as agreed to with what they require the day Chord first runs this. Nobody is asked about
  what they've had for months.
- **After #690:** the manifest is written once the new version is unpacked and let through, before its stand-in is made. The
  stand-in copies the permission lists from it, so it has them too.

## What's kept

- **`extension.access`,** one JSON column in chord-data (migration 29): what you agreed to, and the held version with its list and its day,
  and what you've been told of. And `given`, what you allowed since. An extension from before
  this is marked so by the migration, and agreed to what it requires the first time Chord starts with it. **Without that mark, what isn't
  written wasn't agreed to:** a row an older Chord makes, a key that's forgotten, and what can't be read of a record (one site, say, and
  not the rest). The extension runs on as it is, and its next update is held. Nobody is asked until then. Its card then has words of its
  own, *Note Clipper's update needs your OK*, and lists what it has already apart from what would be new.
- **Only keys are added to that column,** and none changes its meaning, so a Chord a version back reads what a later one wrote.
- **What Chord put in a manifest,** in that manifest, under `chord_given`. It goes with its folder, and is copied with it. An extension that has
  less than its record says, because a disk was full, runs as it is until its next load. One that has more isn't loaded.
- **An older Chord** never reads the column. After going back, it loads the folder as it is, with what you'd allowed, and may update the
  extension, which makes a new folder. Back on this one, what you allowed is put in that folder's manifest, as far as it still lists it, and what it requires beyond what you'd agreed to is asked about, as a held update
  is, with the version that's there left running.

It belongs to one extension in one profile on this computer. Extensions aren't exported or synced (S15), and neither is this.

## Slices

Drafts from `main`, in this order. One is open at a time.

| | What | About |
| --- | --- | --- |
| 1 | **The queue.** Every load, unload and folder write of an extension that Chord does today goes through one queue for each, and it hears of those it didn't make. **No change in what Chord does.** With a seeded simulation: an update, *Remove*, Undo, an install, a new proxy, `runtime.reload()` and quitting, in every order | 600 lines |
| 2 | **Patterns and words** (core). Reading, writing and comparing patterns; what's new between two lists; the lines; what's a lot; the copy of the names. Tables of cases, and the pattern table loaded by Electron | 700 |
| 3 | **Held updates,** with their card, toast and Settings row. It closes the gap in #591, where an update that asks for more installs unseen. It needs only 1 and 2, and the migration, since a held version and its day are remembered | 800 |
| 4 | **#591's card as you add one** | 500 |
| 5 | **The manifest from the record:** what you allowed written in, taken out again, and what an update does with it. The simulation gets a yes, a *Remove* and a crash at each step: after each, what's loaded is what the record says, or less. No card, and no way to reach it but a test's | 700 |
| 6 | **Pages brought back,** with E2E on Linux, macOS and Windows: a made-up extension that asks from its popup, its options page and its worker, for a site and for an API | 600 |
| 7 | **The asking,** no effects. A module of its own with a simulation: never a yes without a card for exactly that, never two cards, never an answer after its page is gone | 500 |
| 8 | **#732's card,** and Settings' *You've allowed* | 600 |

1, 3, 5, 6 and 7 get both reviewers. #690 and #721 change the same files, so 1 starts after both, or on top of them. 4 waits for #743, since
the card says what an extension can't see. 3, 4 and 8 wait for the owner's yes to what's on [mock.html](mock.html).

## Not in this

- **`activeTab`,** which is #744. It gives nothing on this Electron (measured). Loading the extension again at every click would cut
  off its scripts each time, and give the whole site for as long as it lasts.
- **Unpacked folders** (development only). Chord never writes in one, and another folder means another ID. They're still refused.
- **Permissions Electron doesn't have at all.**
- **Manifest V2's asks.** They stay refused.
- **`permissions.addHostAccessRequest`.**
- **Asking Electron for it.** Chromium's own `permissions.request` is in this Electron, and fails only because nothing shows its
  prompt. An event for that, and a call that grants `activeTab`, could take the place of slices 5 and 6. Whether to ask is decided
  after slice 6 shows what's needed.

## Decided

| Question | Decision |
| --- | --- |
| Say that its scripts in open tabs stop? | Yes, a toast, for any open tab that had them |
| *Keep the old version* for good? | Yes, until an update asks for something else. Settings shows that one is waiting |
| `activeTab` here? | No: #744 |
| The look of the cards | Approved by the owner, 2026-12-03, with their words. What isn't in those mocks is on [mock.html](mock.html), and waits |
| Ask Chromium, after a load, what the extension has? | No. The library stands in for `chrome.permissions` in every page of an extension, so the check could never fail. Chromium's own answer has other lists in it (content scripts, `file:`, paths as `/*`) and would undo good yeses. The strict reader and its table are the guard |
| Load it again for its own `permissions.remove`? | No |
