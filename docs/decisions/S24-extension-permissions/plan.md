# S24: what an extension asks for

*2026-12-03 · [#732](https://github.com/anaremore/chord-browser/issues/732) and
[#591](https://github.com/anaremore/chord-browser/issues/591), 0.18.0 · a plan: nothing is built, and nobody has reviewed it yet.*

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
- **The record decides, never the file.** What you allowed is kept in chord-data. Before each load, Chord writes the manifest it
  wants: the extension's own, and what you allowed. So a crash halfway leaves the extension with less, never with more.
- **Its own manifest is kept beside its folder.** What's optional is always read from that one.
- **Taken out first, then loaded, from the same folder.** Loaded over itself, its page's first `fetch` failed (measured).
- **What was open goes on.** The click that asked finishes its job. This is the part that takes the most code.

## What the person sees

The look follows the mock for #591. **The owner hasn't said yes to it yet, so no card is merged before that.** #732's card isn't
in that mock, so it needs one of its own in the same style.

| When | The card | Highlighted |
| --- | --- | --- |
| Adding one that asks for a lot | *Add Page Helper to Work?* · *From the Chrome Web Store* · *It will be able to:* and the list | *Cancel* |
| Adding one that asks for little | the same, with *Read and change notes.example* | *Add* |
| Adding one that asks for nothing special | *It doesn't ask to see your sites or sign-ins.* | *Add* |
| An update that asks for more | *Note Clipper's update asks for more* · *It keeps working as it is until you choose* · what's new | *Keep the old version* |
| It asks while in use | *Note Clipper wants more* · *It will be able to:* and what's new · *Not now*, *Allow* | *Not now* if it's a lot, else *Allow* |

- **Only what's new** is listed on the last two. If the new part makes the rest wider, the line says the whole: *every site*, not
  *every other site*.
- **Settings → Extensions** shows what each one can do in the same words. Under that comes *You've allowed*, with each thing
  and *Remove*.

## The words

One function, in core, from a manifest's lists to lines. Chromium's own rules are the source for what needs saying
(`chrome_permission_message_rules.cc`). The words are Chord's.

- **Sites** are `host_permissions`, the sites in `permissions` for Manifest V2, **and the sites in `content_scripts`**. Those also
  give the worker `fetch` with your cookies there (measured), so they're never less than *Read and change*.
- **Every site:** `<all_urls>`, `*://*/*`, `https://*/*`, `http://*/*`. A whole ending, such as `*://*.com/*` or `*://*.co.uk/*`,
  is *Read and change every site ending in .com*, and counts as a lot.
- **One site and everything under it:** *notes.example and its subdomains*.
- **Three or fewer sites** are named. With more, the first three are, then *and 12 more*, which opens the whole list.
- **An unknown permission is never left out.** If it isn't in the table, the line says *Use something Chord doesn't know: "name"*,
  and it counts as a lot. A unit test fails when Electron's list has a name the table doesn't.
- **A permission that does nothing in Chord yet** (`downloads`, `debugger`) isn't listed, and isn't agreed to either. If a later
  Chord makes it work, that's *more*, and Chord asks then.
- **Each line is true both ways.** For each line there's a test that an extension without it can't do that.

**What's a lot:** every site or a whole ending, your sign-ins, apps on this computer, reading the clipboard, and what isn't known.

## When it may ask

All of these, or it's told *no* with no card. Chrome gives an error for the first two, and so does Chord.

1. **Its own manifest lists it as optional.** Chord reads the pattern into parts and writes it out again. The card, the check and
   the manifest all get that one text. A pattern that doesn't come out the same is refused.
2. **You clicked or pressed a key** within the last 5 s in one of its own pages, or on its button or its menu item. Chord hears
   that itself, and the page's word isn't used. The assistant's and agents' input don't count. One click gives one ask.
3. **It's loaded and at rest:** not being added, updated or loaded.
4. **No other card of an extension's is up** in that window.

What it already has is a yes at once, with no card, as in Chrome.

The card belongs to what asked. It goes, as a no, when that page closes or goes elsewhere, the window closes, the extension is
removed, or after 5 minutes.

## What a yes does

In this order:

1. The extension is taken out.
2. Chord writes the manifest with what you allowed, and loads the extension from the same folder.
3. Chord checks the loaded extension: the same ID, and exactly what was wanted.
4. What you allowed is written to the record.
5. Its open pages are brought back.
6. The answer goes to the page that asked, and `permissions.onAdded` to its pages and worker.

If 2 or 3 fails, the old manifest is written back and loaded, the answer is *no*, and a toast says it didn't work.

**Bringing its pages back.** An extension's open page keeps running, but its `chrome.*` calls are dead. A hidden frame of the same
extension, made in that page, has living ones. The library's script in the page makes that frame, passes each call to it, and
listens again for what the page listened for. Everything in it is the extension's own, so the frame gives it nothing new.

- A page that says no frames may be in it (its own CSP), or that doesn't answer within 3 s, is loaded afresh instead.
- The popup stays open while the card is up, though the focus leaves it.

**The library keeps, through that load only:** `storage.session` and who may read it, menu items, the button's badge, icon and
title, and what open pages listen for.

**What's lost:** what the worker kept in memory, its open ports and answers on their way, and a running native host. Chromium stops
an idle worker by itself too, so an extension has to cope with most of that. If the *worker* asked, the code after the question
doesn't go on. It hears `onAdded`.

**Its scripts in open tabs are cut off** until the tab reloads. That already happens at every update, unseen. After a yes you're
right there, so a toast says so if it has scripts running in an open tab (question 1).

## Taking it back

- ***Remove* in Settings,** with Undo, or `permissions.remove` by the extension itself. Either way it's loaded again without it, as
  above, and hears `onRemoved`.
- **Only what you allowed while using it.** What its manifest requires goes with the extension.
- **If it asks again, you're asked again.** Chrome doesn't ask again for what the extension gave back itself.
- **Removing the extension** forgets what you allowed. Undo brings it back with the rest.

## Updates

- **Compared with what you agreed to,** not with the old manifest, and by meaning: `*://*.example.com/*` covers
  `https://www.example.com/*`. Nothing new: it installs as now.
- **More: it's held.** The old version runs on untouched. Chord keeps the new version's number and list, and deletes its files.
- **Where you're told:** a toast with *Review*, once for each held version, and a row in Settings. Never a card by itself while
  you're doing something else.
- ***Update*:** downloaded and checked again. If the store has a newer one by then, the card is for that one.
- ***Keep the old version*:** not asked again for that version. Settings still offers it.
- **What you allowed while using it** stays if the new version still lists it, as optional or required. Otherwise it's dropped.
- **Extensions from before this** count as agreed to with what they require the day Chord first runs this. Nobody is asked about
  what they've had for months.
- **After #690:** the manifest is written once the new version is unpacked and let through, before its stand-in is made. The
  stand-in copies the permission lists from it, so it has them too.

## What's kept

`extension.access`, one JSON column in chord-data (a migration after 28): what you agreed to, what you allowed since, and the
held version with its list. Null or junk reads as nothing allowed, and as agreed to what it requires now. An older Chord never
reads the column, so after going back it loads the folder as it is, with what you'd allowed, and its next update drops that.

It belongs to one extension in one profile on this computer. Extensions aren't exported or synced (S15), and neither is this.

## Slices

Drafts from `main`, in this order. One is open at a time.

| | What | About |
| --- | --- | --- |
| 1 | **Patterns and words** (core). Reading, writing and comparing patterns; what's new between two lists; the lines; what's a lot. Tables of cases, no effects | 600 lines |
| 2 | **Loading again** (the library and `host.ts`). The manifest from the record, what's kept, pages brought back. No card and no way to reach it but a test's. E2E with a made-up extension: one that asks from its popup, its options page and its worker | 700 |
| 3 | **The asking,** no effects. A module of its own with a seeded simulation: never a yes without a card for exactly that, never two cards, never an answer after its page is gone | 500 |
| 4 | **#732's card,** the migration, and Settings' *You've allowed* | 800 |
| 5 | **#591's card as you add one** | 500 |
| 6 | **#591's held updates** | 700 |

**4, 5 and 6 wait for the owner's yes to their look.** 1 to 3 don't. 2, 3 and 4 get both reviewers. #690 and #721 change the same
files, so 2 starts after both.

## Not in this

- **`activeTab`.** It gives nothing on this Electron (measured). Loading the extension again at every click would cut off its
  scripts each time, and give the whole site for as long as it lasts. It needs an issue of its own (question 2).
- **Unpacked folders** (development only). Chord never writes in one, and another folder means another ID. They're still refused.
- **Permissions Electron doesn't have at all.**
- **`permissions.addHostAccessRequest`.**

## Questions

1. **After a yes, its scripts in your open tabs stop until those tabs reload.** Say so in a toast, with *Reload this tab* if it's
   the tab on screen? Or say nothing, as at an update? *I recommend the toast. Running the scripts again by itself could do things
   twice.*
2. **Ask Electron for it?** Chromium's own `permissions.request` is in this Electron, and fails only because nothing shows its
   prompt. An event for that, and a call that grants `activeTab`, would take the place of slice 2. *I recommend asking, after
   slice 2 shows what we need. It's public, so it's the owner's to say.*
3. ***Keep the old version* for good?** Chrome turns the extension off until you agree. The mock keeps the old one running, which
   also leaves it without fixes. *I recommend the mock's way, with the row in Settings.*
