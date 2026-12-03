# S23: what stays on this computer, and what may go to the cloud

*2026-12-03 · [#725](https://github.com/anaremore/chord-browser/issues/725), 0.18.0 · a plan: nothing is built. It stands on [#711](https://github.com/anaremore/chord-browser/pull/711), a model on this computer.*

**The question.** With a local model beside Claude Code and Codex, how does Chord keep its word about what stays here, when
one chat can use both?

**In short.** Chord writes down, for every message and answer, **where its contents came from and where it has been sent.**
Only one function can give text to a cloud app. It takes what the person ticked, and leaves out anything from a site kept
here. The cloud app gets its own session, its own permissions, and no way to read a kept site. The look and the rule for
asking were approved on 2026-12-03.

*Here* below means this computer. *The cloud* means Claude Code or Codex, which run here and send what they're given to
their makers. What could go wrong is in [threat-checklist.md](threat-checklist.md): **that's the one to review first.**

## What happens today, that the rules don't allow

Read in #711's code:

| What the person does | What Chord does now |
| --- | --- |
| Switches a local chat to Claude Code, and writes | The chat's newest turns go with the message (up to 6,000 characters), with no card. The only sign is *Switched to Claude Code* |
| The same, with a page the local model had read | Claude may read that page without asking: a chat's attached tabs, and *Allow for this chat*, belong to the chat and not to who answers |
| Claude's saved session is gone (deleted, or a new version) | Chord starts another with the chat's newest turns, whoever answered them |
| Presses *Make it with Codex* | The chat switches and the last message is sent again, in one step |
| Switches while a message waits in the queue | It goes to whichever app the chat has by then |
| Switches from Claude Code and later deletes the chat | Claude's saved copy stays on the disk: its ID was forgotten at the switch. This one is on main too |

**So #711 shouldn't reach a release without slice 1,** or without a stopgap: choosing a cloud app in a local chat starts a
new chat. Which of the two is the first question below.

## What a chat remembers

On each message and answer, in the body Chord already saves (no migration):

| | What | Example |
| --- | --- | --- |
| `by` | Who answered, and where that ran | `ollama`, `gemma4:e4b`, here |
| `from` | Every site whose text was in what the model had been told by then | `mail.example.com`, `news.example.com` |
| `sent` | Each cloud app that was given it, and when | `claude`, 3 December |

**`from` grows and never shrinks within a session.** A model has one stream of text, so an answer can hold anything the model
was told before it. A session starts with what its earlier turns hold. Each read adds the sites it touched. Each answer gets
the whole list. So a summary of a kept page is marked, and so is the joke told three messages later.

**It's a list of sites, not a yes or no.** Whether a site is kept is asked when something is about to be sent, by Settings as
they are then. So a site kept tomorrow covers what was read today.

**It's recorded from slice 1,** before there's a setting for sites, so that those chats aren't unknown later.

**No record counts as the worst case:** not sent to anyone (so it's asked about), and from anywhere (so it's refused, once any
site is kept). That's chats from before this, chats from a file, and anything that can't be read.

**What marks a read:** the address of the tab as Chord knows it, of the page before the read and after, and the one the read
itself gives; where a PDF's download ended up; every frame that was read, or is in a picture; each tab in a list of tabs, and
each result of a history or archive search, since their titles are that site's words; and, for an image Chord took from a
page, the page and its frames.

**The person's own words aren't marked.** Chord can't tell a pasted paragraph from a typed one, and doesn't guess. Text that
Chord itself puts in the box (a draft, an answer carried over) keeps its marks until the box is empty.

## One way out

`toCloud()` in main is the only function that can make what a cloud session takes. Its result is a type of its own, so
`ClaudeSession` and `CodexSession` don't compile with anything else. Sending, retrying, editing, the queue, *Make it with
Codex*, a session started again, and Effects' requests all go through it. It:

1. Takes the message, and the earlier items the person ticked, by their IDs.
2. Leaves out every item whose `from` has a kept site, or isn't known while any site is kept.
3. Cleans each one as page text is cleaned, and marks earlier turns as untrusted data, as now.
4. Writes `sent` on each, and saves it, **before** the text goes.

`earlierTurns` stays for local sessions, which may have everything.

**A session started again** (the saved copy is gone) gets only the items whose `sent` has that app.

## The cloud and this computer never share a session

- **Each app has its own session in a chat,** kept by app and not one for the chat (a small table: chat, app, session ID). Going
  back to Claude goes on with Claude's own session, which never had what was said here in between. *Delete* deletes them all.
- **Each has its own permissions and memory:** attached tabs, *Allow for this chat*, PDFs already read, element references.
  What a local model was let read isn't what Claude is.
- **For a cloud session, a kept site is a *Never read* site.** The list it's given is *Never read* plus the kept ones. All the
  checks there are today then hold: before the card, after it, after the load and after the read, on every address; in lists,
  searches, frames, PDFs, diagnostics and acting. That includes outside agents, and Effects' requests. For a local session,
  the list is *Never read* alone.

**When a page changes site while it's read:** the cloud gets nothing if any of the addresses is kept, as with *Never read*
today. A local answer is marked with all of them.

## Where a message goes

The button decides, never the words: each button sends its kind of work (`summary`, `writing`), and a typed message is
*Everything else*, also when it says *summarize*. In this order:

1. **A kept site in what it carries** (an attached tab, or an image from one): here, whatever else says. Take the tab off the
   message, and it carries nothing of that site.
2. **What was picked in this chat.**
3. **The kind of work,** in Settings.

It's settled when the person presses Send, shown in the header before that, and kept with the message. **If it can't be done
there when its turn comes, it waits and says so.** It never goes elsewhere by itself.

*The issue says both "the strictest wins" and "the site, then the chat's own pick, then the kind of work". They differ when
Summaries stay here and the person picked Claude in this chat. I've taken the second: the pick is newer and nearer.*

## The card

*Write this with Claude Code? So far, this chat has stayed on this computer. Choose what to send:*

- **What's on it:** the request, and each earlier item that cloud app hasn't been given and that isn't kept. Each has its size
  in words, and opens to show exactly what would go. The whole page is last, and not ticked.
- **What's ticked is what goes.** Chord builds the text as the card opens and sends that, not a fresh reading. If something
  changed meanwhile (a new answer, a site now kept), the card is made again, and the earlier press does nothing.
- **The page, ticked,** is read once by Chord and sent as text. **Not ticked, it's refused** to that message, whatever the chat
  may read. Later messages ask as any read does.
- ***Write it here*** has the focus. *Send to Claude* does nothing for its first 500 ms, and Enter in the message box is never
  its yes, as with the cards there are.
- **Again only for something new.** What was left unticked isn't asked about again by itself.
- **On a kept site** there's no *Send*: *This stays on this computer*, with *Change for this site* and *Write it here*.

## What it says, and when that's true

| It says | Only when |
| --- | --- |
| *On this computer*, green, in the header | The next message goes to a model Chord has just found here (#711's check), **and nothing in this chat has ever been sent** |
| *Local · gemma4*, not green | The same, in a chat that has sent something |
| *Claude Code* or *Codex* | The next message goes there |
| *Made on this computer. Nothing was sent.* | `by` is here, and `sent` is empty. It's worked out each time and never stored |
| *Made on this computer. Sent to Claude Code on 3 December.* | The person later ticked that answer |

*Nothing was sent* is about the question, the pages and the answer. Reading a tab that's asleep still loads it from its site.

## Slices

Each is true by itself: nothing it says needs a later one.

| | What | Where | About |
| --- | --- | --- | --- |
| **1a** | **Nothing goes by itself.** `by`, `from` and `sent`; `toCloud()` and its type; a session, permissions and memory for each app; the queue, retry, edit, *Make it with Codex* and a lost session through it. The card, with the request and the earlier answers. The header's label | main, data, the panel | 700 lines |
| **1b** | The whole page on the card; the line under an answer; *Draft a reply* and *Ask more* | the panel, main | 300 |
| **2** | **The kinds of work:** four rows in Settings, and each button's kind | core, Settings, the panel | 350 |
| **3** | **Sites kept here:** the fifth row, the list a cloud session gets, the refusals, old chats and saved sessions, pictures and frames, agents and Effects | core, main, control, Settings | 600 |

- **1a can't be smaller and true.** A card without the choke point would be one way of several. Without permissions of its
  own, Claude could read the page that was left unticked.
- 1a and 3 are tier A. 2 is tier B.
- **The header label alone isn't a slice:** *On this computer* over a chat that sends its turns at the next switch would be
  untrue.

## Other computers, and other versions

- **Kept sites travel by sync and export,** like *Never read*, and join: one added on either computer is kept on both. On one
  with no local model they simply aren't read by the cloud, and Chord says why.
- **The kinds of work don't travel.** Which models are here is this computer's.
- **A chat from a file** can claim anything about itself, so its marks aren't believed: unknown.
- **An older Chord** doesn't know any of this. One on another computer, or an older version put back on this one, sends as it
  always did.

## Questions

To settle in review:
1. **#711 alone, or with 1a?** I'd hold #711's release for 1a. The stopgap (a cloud app picked in a local chat starts a new
   chat) is about 30 lines, if it has to go first.
2. **The order of *pick* and *kind of work*** (above).
3. **Chats from before this, once a site is kept.** Chord can't always tell what they read. I'd refuse to go on with them in
   the cloud, and offer a new chat, since the promise is *never*. The softer choice is a card that says Chord can't tell.

About the look:
4. **Green only while the whole chat has stayed here?** I'd say yes: people will read it as being about the chat.
5. **A kept site in a chat that's with Claude.** The answer is made here and stays out of Claude's session, so the chat can go
   on with Claude, which won't know that part. I'd show the line under that answer and nothing more.

## Not in this

A default for each chord. Keeping a kind of text here by what it says (a phone number, a name): Chord would be guessing.
Stopping the person from copying an answer by hand.
