# S23: what stays on this computer, and what may go to the cloud

*2026-12-03 · [#725](https://github.com/anaremore/chord-browser/issues/725), 0.18.0 · a plan. What's built, and where it differs: [as-built.md](as-built.md). It stands on [#711](https://github.com/anaremore/chord-browser/pull/711), a model on this computer. Third version, after two design reviews: what changed is at the end.*

**The question.** With a local model beside Claude Code and Codex, how does Chord keep its word about what stays here, when
one chat can use both?

**In short.** Chord writes down, for every message, answer and tool result, **where its contents came from and where it has been
sent.** Two functions, one for what's sent and one for what a tool gives back, are the only ways to hand a cloud app anything.
What isn't known counts as the worst case each time, for asking and for what Chord says. The cloud app gets its own session, its
own permissions, and no way to read a kept site. The look and the rule for asking were approved on 2026-12-03.

*Here* means this computer. *The cloud* means Claude Code or Codex, which run here and send what they're given to their makers.
A *kept* site is one set to stay here. What could go wrong is in [threat-checklist.md](threat-checklist.md).

## Where things stand

| | Now |
| --- | --- |
| A cloud app picked in a local chat | **#711's stopgap:** a new chat starts, with nothing of the old one. Nothing of a local chat goes to the cloud, and no card is needed. Slice 1b takes its place |
| The app switched, and the first app's saved copy | #735: deleted at the switch |
| A site dropped from *Never read* by sync | #736: each site is a record of its own. Kept sites are made the same way from the start |
| A picture that shows a *Never read* frame | #734 |

## What a chat remembers

On each message and answer, in the body Chord already saves:

| | What | Example |
| --- | --- | --- |
| `by` | Who answered, and where that ran | `ollama`, `gemma4:e4b`, here |
| `from` | Every site whose text was in what the model had been told by then, or **unknown** | `mail.example.com`, `news.example.com` |
| `sent` | Each cloud app that was given it, and when; or **unknown**; or an empty list, which says *nobody* | `claude`, 3 December |

And on the chat:

| | What |
| --- | --- |
| `left` | **Something of this chat has left this computer, or may have.** Once set, never cleared, also if what left is deleted from the chat |
| `held` | For each cloud app, the pages of this chat that it hasn't been given and the person hasn't ticked. It's refused each of them |
| `asked` | For each cloud app, the last item that was on a card for it: what's been asked about, ticked or not |

**Unknown is a value of its own,** never read as *nobody* or as *no sites*. It's always the worse of the two:

| | Known to be empty | Unknown |
| --- | --- | --- |
| **Ask before it's sent?** | Yes | **Yes,** as if it was never sent |
| **May Chord say *Nothing was sent*, or show green?** | Yes | **No,** as if it was sent. It says only *Made on this computer.* |
| **Refuse it in the cloud, once any site is kept?** (`from`) | No | **Yes,** as if it came from that site |

A chat from before this, one from a file, a record that can't be read, and a list over 200 sites are unknown in all of it,
and have `left` set. `by` can be unknown too: such an answer is called nothing at all, neither *Made on this computer* nor an app's.

**An item** is a question or an answer, as text. Never a step, a card, a divider, a passage shown in a note, or a quote's source: what
they hold is in the answers' `from`. An earlier one goes without its *Attached:* line and its images. The request's own row shows its
images, and **each attached tab has a row of its own.**

**`from` grows and never shrinks within a session.** A model has one stream of text, so an answer can hold anything the model was
told before it. A session starts with what its earlier turns hold, each read adds its sites, and each answer gets the whole
list. So a summary of a kept page is marked, and so is the joke told three messages later.

**It's sites, not a yes or no,** and not addresses ([as-built.md](as-built.md) says why). Whether a site is kept is asked when something is about to be sent, by Settings as they are
then. So a site kept tomorrow covers what was read today.

**It's saved before it's used.** `from` is saved **before** the model is given the text it's about, and so is it for a reply that
ends with no text of its own. If the save fails, the text isn't given. `sent` is the same the other way: saved, then sent. Before
there's an answer to save it on, it's kept in that app's row of the chat's table (below), and copied onto the answer.

**What sets `left`:** anything given to a cloud app; anything unknown; **a reply that turns out to have come from another
computer** (#711 stops it and says so, but the question has gone); and **dictation with a cloud engine,** when its words go into
the box. That half lands with whichever of the two, dictation or this, comes second. For a chat that doesn't exist yet, `left` goes
with the draft.

**The person's own words aren't marked.** Chord can't tell a pasted paragraph from a typed one, and doesn't guess. Text that Chord
itself puts in the box (a draft, an answer carried over) keeps its marks until the box is empty. **They're saved with the draft,**
so a relaunch doesn't clean them, and they go with images put back in the box for *Edit and send again* (`reuseImages`).

**A file's address is unknown.** Once any site is kept, a `file:` page is refused in the cloud, and so is anything with a mark from
one: a saved copy of a kept page is a file. With no kept sites, files work as they do today.

**Pictures and outlines, until every frame is listed** (slice 3), are unknown: they can show a frame of any site.

## Two ways out, and no third

**What's sent: `toCloud()`** in main makes the only type that a cloud session's `send` takes. Sending, retrying, editing, the
queue, *Make it with Codex*, a session started again, and Effects' requests all go through it. It:

1. Takes the message, and the earlier items the person ticked, by their IDs.
2. Leaves out every item whose `from` has a kept site, or is unknown while any site is kept.
3. Cleans each one as page text is cleaned, and marks earlier turns as untrusted data, as now.
4. Writes `sent` on each, and `left` and that app's `held` and `asked` on the chat, and saves them all, **before** the text goes.

**It takes the ticks and the list of kept sites as arguments,** and reads no setting itself: so 1a can build and test it whole, with no
card and no kept sites yet. **In 1a, what sends earlier turns today goes on sending them,** through `toCloud()`: switching between
Claude Code and Codex, a saved session that's gone, and a chat from a file. Each passes *every turn ticked*, up to today's 6,000
characters. 1b narrows them to the card.

**What a tool gives back: `resultForCloud()`** makes the only type that a cloud session's `onTool` may return. This is the bigger
of the two, since a tool can answer with anything: a page, a list, a refusal with a tab's title in it (`notThatTab(named.title)`
does that today), a note about a popup.

- **Every tool result lists the addresses it came from,** next to its text: the tab as Chord knows it, the page before and after
  the read and the one the read itself gives, where a PDF's download ended up, every frame that was read, and every tab or page in
  a list. A result in Chord's words alone lists none, and says so with an empty list.
- **No list is unknown,** so a new tool that forgets it gives the cloud nothing once a site is kept, instead of everything.
- **A tool leaves kept and held pages out by itself,** and lists only the addresses of what it kept in: a list of tabs with one bank in it
  is the others, as with *Never read* today. Without that, one kept tab would mean that Claude can never list tabs.
- **`resultForCloud()` is the net under it:** if any address it lists is kept or held, the whole result is dropped, and the app gets one
  fixed sentence with no name in it.
- **The same list is the read's `from`** for a local answer. One list, made in one place, for both.

`earlierTurns` stays for local sessions, which may have everything. **A session started again** (its saved copy is gone) gets only
the items whose `sent` has that app. Unknown isn't that app. If any are unknown, the chat says that Claude's copy is gone and offers the
card, instead of going on as if the chat were short.

## Each app by itself

- **Each has its own session in a chat:** one ID for each app, in a table (below), where #735 has one ID and deletes the copy at a
  switch. Going back to Claude goes on with Claude's own session, which never had what was said here in between.
  *Delete* deletes them all, and so do *Keep chats for…*, *Clear all chats* and an import's Undo, which hand back one ID for each chat
  today. They all use #735's list.
- **Each has its own permissions and memory:** attached tabs, *Allow for this chat*, PDFs already read, element references. **After a
  restart too:** today the tabs of every message go back into one `attached` set for the chat. Each app gets back **the tabs of messages
  sent to it as its own request,** never of an earlier question that was ticked on a card: that gave it the words, not the tab.
- **What the chat has read isn't the app's to read again.** When a chat first goes to a cloud app, `held` for that app is **every site
  in the chat's `from` that it hasn't been given,** and every tab if any of that is unknown. A page is refused while it's held, **at
  every scope,** in the next message as in this one, after a restart, and in any tab on that site. Ticking its row on a card takes one off. Nothing else does.
  - *Why not only the pages that were on a card:* the tab on screen attaches by itself, the local model may have read others, and
    both would reach the app unasked.
  - *Why not "ask every time" instead:* people are asked once, and again only for something new.
- **A held page on screen is treated as a kept one:** it isn't attached, the box says so before Send, and offers the card.

**The table** (a migration, 29, on a branch stacked on #711): a row for each chat and app, with the session's ID, `held`, `asked`, and the
`from` of what the app has been told since its last answer. Filled from `provider_session_id`. No `CHECK` on the app's name, so that a
later one needs no new table. `left` is a column on the chat. No message is rewritten: a missing mark is unknown, and a missing `left`
means set. **`local` stays on every message answered here:** a Chord with only the stopgap then still sees that a chat was partly local.
0.17.1 and before see nothing of it, which the release notes say.

## One list for each audience

Today `neverSites` is read in many places, and two of them compare the list themselves to see whether it changed
(`assistant/service.ts`, `agents/chords.ts`). A kept site added beside it would be missed by whichever place nobody thought of. So,
first of all:

| Audience | Its list |
| --- | --- |
| A local model | *Never read* |
| A cloud app | *Never read* and kept (and, in its own chat, what's held from it) |
| Outside agents | *Never read* and kept |
| Effects' requests to a cloud app | *Never read* and kept |

**One function gives the list for an audience, and one signal says that it changed.** Nothing else reads the setting. A test goes
through every use of `neverSites` and of the new setting in the code, and fails on one that isn't in its table with a reason.

For the cloud, a kept site is then a *Never read* site, and the checks there are today hold: before the card, after it, after the
load and after the read, on every address. **When a page changes site while it's read,** the cloud gets nothing if any of the
addresses is kept. A local answer is marked with all of them.

## Where a message goes

**A chat that's with the cloud stays with the cloud.** With a kept site on screen, the tab isn't attached, and the box says so
**before** Send: *This site stays on this computer, so Claude won't see this tab.* The chat goes on, and *Ask here* starts a chat with
a local model and that tab. Nothing is sent somewhere else because of the tab, and the person isn't told afterwards.

**A new chat, or one with a local model,** by what's pressed, never by the words:

1. **It carries a kept site** (an attached tab, or an image from one): here.
2. **A button with a kind of work** (*Summaries*, *Writing*): as Settings says for that kind. **A pick in the chat doesn't change it.**
3. **A typed message, *Everything else*:** what the person picked in this chat, else Settings.

- **Only a real pick counts:** someone chose an app in the chat's menu. The app a new chat starts with isn't a pick. So it's recorded.
- **A button set to *here*, in a chat that's with the cloud,** has two honest ends: the answer is made here in a chat of its own, or
  the page goes to the cloud. So it always gets the card, with the page on it.
- **A button that goes somewhere other than the header says names it:** *Summarize on this computer*, *Draft with Claude*.

It's settled when the person presses Send, and kept with the message. **If it can't be done there when its turn comes, it waits and
says so.** It never goes elsewhere by itself.

## The card

*Write this with Claude Code? So far, this chat has stayed on this computer. Choose what to send:* (the first sentence only when
`left` isn't set)

- **What's on it:** the request with its images, each tab attached to it, and the earlier items that app hasn't been given, or isn't known
  to have been, and that aren't kept. Each has its size in words, and opens to show exactly what would go. The whole page is last, and
  not ticked.
- **How many rows a long chat gets:** the newest items that fit today's 6,000 characters, each its own row and ticked. Everything before
  them is one row, *Earlier messages*, not ticked, with its size.
- **What's ticked is what goes.** Chord builds the text as the card opens and sends that, not a fresh reading. If something changed
  meanwhile (a new answer, a site now kept), the card is made again, and the earlier press does nothing.
- **The page, ticked,** is read once by Chord and sent as text. **Not ticked, it stays refused** (above). Its *Attached:* line isn't
  sent either: an unticked page's site and title aren't for the app.
- ***Write it here*** has the focus. *Send to Claude* does nothing for its first 500 ms, and Enter in the message box is never its
  yes, as with the cards there are.
- **Again only for something new:** an item after `asked`, or a page that's new to the chat. What was left unticked isn't asked about
  again by itself. The card can always be opened from the chat's menu, to tick it after all.
- **On a kept site** there's no *Send*: *This stays on this computer*, with *Change for this site* and *Write it here*.

## What it says, and when that's true

| It says | Only when |
| --- | --- |
| *On this computer*, green, in the header | The next message goes to a model Chord has just found here (#711's check), **and `left` isn't set** |
| *Local · gemma4*, not green | The same, with `left` set |
| *Claude Code* or *Codex* | The next message goes there |
| *Made on this computer. Nothing was sent.* | `by` is here, **`left` isn't set,** `sent` is known to be empty for the answer and for the question, and each read behind it was made here |
| *Made on this computer.* | `by` is here, and any of that isn't so, or isn't known: also when only its question was sent later |
| *Made on this computer. Sent to Claude Code on 3 December.* | The person later ticked that answer |

They're worked out each time and never stored. One line under an answer is enough. *Nothing was sent* is about the question, the
pages and the answer. Reading a tab that's asleep still loads it from its site.

## Slices

Each is true by itself: nothing it says needs a later one.

| | What | Where | About |
| --- | --- | --- | --- |
| **1a** | **The record and the two ways out, with nothing new to see.** `by`, `from`, `sent`, `left`, each with *unknown*. `toCloud()` and `resultForCloud()` with their types, and an address list on every tool result. Each app's own session, permissions and `held`, also after a restart. **#711's stopgap stays on,** so nothing of a local chat goes to the cloud yet, and between two cloud apps all is as today. A seeded simulation (below). **Two pull requests:** the record, the table and the ways out; then each app's own permissions and `held` | main, data, control | 700 lines |
| **1b** | **The card and the labels, in the stopgap's place.** The request, its tabs and the earlier items on the card, the box's line for a held page, the header's label, the queue, retry, edit and *Make it with Codex* through it. Every page the chat has read stays held: there's no row that gives one yet | the panel, main | 450 |
| **1c** | The whole page on the card, which takes its site off `held`. **The card names the site,** since that's what it frees: another page there can be asked for again, by the usual card for a tab. Once `held` is unknown, no tick can take a page off, so the card has to say that instead of offering it. **A `sent` from a chat an older Chord went on with isn't complete:** it gave its app turns without writing it down, so *Nothing was sent* goes by `left`, never by `sent` alone; the line under an answer; *Draft a reply* and *Ask more* | the panel, main | 300 |
| **2** | **The kinds of work:** four rows in Settings, each button's kind, its name when it goes elsewhere | core, Settings, the panel | 350 |
| **3a** | **One list for each audience,** one signal, and the test of every use. Nothing changes for anyone | core, main, control, agents | 250 |
| **3b** | **Sites kept here:** the fifth row, the refusals, old chats and saved sessions, pictures and frames, agents and Effects | core, main, control, Settings | 500 |

- **To draw before their slices, as one page,** since the approved mock hasn't them: the *Local · gemma4* label, the box's line for a kept or
  a held tab, the card for a button set to *here* in a chat with the cloud, the menu entry that opens the card, a message that waits, and
  Settings' list of what isn't covered.
- **1a is the one to get right,** and it can be: with the stopgap on, a mistake in it shows in a test and not in someone's chat.
- 1a, 1b, 3a and 3b are tier A. 1c and 2 are tier B.
- **The simulation** plays random turns from a seed: read, answer, switch, tick or not, queue, retry, edit, stop, quit and come back,
  keep a site, take it off, bring a chat in from a file. Beside it runs a plain model of what each app has been given. After every
  step: no cloud app has anything that wasn't ticked or that came from a kept site, and no label says more than the model knows. A
  failure prints its seed.

## When a site is kept

- **A chat whose `from` has that site, or is unknown,** isn't gone on with in the cloud: every message would send the whole session
  again. The chat says so, and offers a model here, or a new chat. Chats from before this are unknown, so they're refused too: the
  promise is *never*, and a card that says *Chord can't tell* would be asking the person to guess.
- **Claude's and Codex's saved copies of such a chat are deleted as the site is kept,** not at the next message, which may never come.
- **A session that's open or answering** is closed at once. What was read before that has been sent, and the chat says so.

**Settings says what isn't covered,** under the list:
- a kept site's files and pictures on another address (`files.example.net` for `mail.example.com`);
- its sign-in, when that's another site;
- its address inside another site's link, which can carry a name or a search;
- the same text on another site: a translation, a cached copy;
- what the person pastes.

## Other computers, and other versions

- **Kept sites travel by sync, one record for each site,** as #736 does for *Never read*: one added on either computer is kept on both, and
  one taken off is taken off. Here there's no older list to fit in with. In a file they're a list, and **a file only ever adds.** On a
  computer with no local model they simply aren't read by the cloud, and Chord says why.
- **The kinds of work don't travel.** Which models are here is this computer's.
- **A chat from a file** can claim anything about itself, so its marks aren't believed: unknown, with `left` set.
- **An older Chord** doesn't know any of this. One on another computer, or an older version put back on this one, sends as it always
  did. The marks it doesn't write are unknown to this one afterwards.

## Settled

1. **#711 goes first, with the stopgap.** Slice 1b takes its place.
2. **The chat's pick comes before the kind of work, for typed messages only** (S6 of the review).
3. **Chats from before a site was kept are refused in the cloud.**
4. **Green only if nothing was ever sent.**
5. **One line under the answer is enough.**

## What the first review changed

| | Was | Is |
| --- | --- | --- |
| B1 | An unticked page was refused to that message | To that app in that chat, until it's ticked |
| B2 | Nothing recorded meant *not sent* | *Unknown* is a value: asked about as unsent, labelled as sent. A chat-wide `left` that never clears |
| B3 | Files weren't mentioned | Unknown, and refused once any site is kept, with everything made from one |
| B4 | Kept sites were to join *as Never read does*, which dropped sites | One record for each site |
| B5 | Only what's sent had one way out | Tool results have one too, each with the addresses it came from |
| S1–S3 | Marks ended at a relaunch, or came after the text | Saved with the draft and its images; saved first; each app gets back its own tabs |
| S4 | Two places watched the list themselves | One list for each audience, one signal, every use in a table |
| S5 | A kept tab in a Claude chat was answered here, inside it | It isn't attached, the box says so before Send, and the chat goes on |
| S6 | A pick in the chat beat every kind of work | Only *Everything else* |
| S7 | Pictures were marked with their frames from the start | Unknown until the frames are listed |
| S8 | Slice 1a was everything at once | The record first, with the stopgap on; then the card and the labels |
| S9 | Only `toCloud()` counted as sending | So do an answer that came from elsewhere and cloud dictation |

## What the second review changed

| | Was | Is |
| --- | --- | --- |
| B6 | `held` had only pages that were on a card, so the tab on screen, what else the local model had read, and the tabs of ticked questions could reach a cloud app unasked | Everything the chat has read and that app hasn't been given, from the first message on. Saved with `sent`, before the text goes |
| B7 | *Nothing was sent* looked at that answer only | And `left` isn't set |
| S10 | 1a sent only ticked items, with no card to tick them on | What sends earlier turns today goes on, through `toCloud()`, until 1b |
| S11 | A result with one kept address was dropped whole | The tool leaves it out. The drop is the net under it |
| S12 | A held page on screen had no line of its own | As a kept one: not attached, said before Send, with a way to the card |
| S13 | What had been asked about wasn't kept, and a long chat's card had no end | `asked`, and the newest 6,000 characters as rows with the rest as one |
| S14 | *A small table* | The table, what fills it, and what an older Chord sees |
| N4–N12 | | Where `from` waits, what an item is, *unknown* for `by` and `held`, the arguments of `toCloud()`, dictation's half, every way a chat is deleted, files, what to draw, two pull requests for 1a |

## Not in this

A default for each chord. Keeping a kind of text here by what it says (a phone number, a name): Chord would be guessing.
Stopping the person from copying an answer by hand.
