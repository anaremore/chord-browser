# S23: threat checklist

*For review before any code. Each row: what could go wrong, what stops it, and the test. Everything is a design, not built.
"Today" is what #711's code does, read. The words are [plan.md](plan.md)'s: `by`, `from` and `sent` are what a chat
remembers, and `toCloud()` is the one way out.*

**Who we defend against:** a page, and what it gets a local model to write; Chord's own code, in a path nobody thought of;
the person's own haste. **What must not happen:** text from a site kept here reaches a cloud app, in any form; or anything
from a chat that stayed here goes without being asked about; or Chord says *on this computer* when it isn't so.

**Not against:** a program on this computer that reads Chord's files or Ollama's, and the person choosing to copy something
out.

## A. Ways out of a chat that aren't *Send*

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| A1 | A path gives a cloud session text without asking: a new one next year, too | `toCloud()` makes the only type those sessions take | The types; a unit that lists every caller of a session's `send` | 1a |
| A2 | Switching app sends the chat's newest turns with the next message (today) | Only ticked items go. Picking an app sends nothing | E2E with a fake Claude: switch, write, and look at every byte it got | 1a |
| A3 | A saved session is gone, and the new one gets the newest turns, local ones too (today) | Only items that app was given already (`sent`) | unit, E2E: resume fails | 1a |
| A4 | *Make it with Codex* switches and sends in one step (today) | Through the card, as any other | E2E | 1a |
| A5 | **Queued:** the chat's app is changed while a message waits, and it goes there (today) | It's kept with where it was to go. If that isn't the chat's app any more, it waits with *Send* | unit table: queued here or there, then switched, kept, turned off, Ollama stopped | 1a |
| A6 | **Queued behind a card,** and sent by the answer to another | One card for one message. The next is judged on its own when its turn comes | unit | 1a |
| A7 | **Retry** after an error goes to another app than the message did | To where that message went. Elsewhere is a new choice, with the card | unit, E2E | 1a |
| A8 | **Edited and sent again:** the old wording, its answer or its images go along | An edit is a new message. The old one is an earlier item like any other: its own row, its own tick | unit | 1a |
| A9 | Two answers at once: a local one finishes after the card opened, and isn't on it | The card's list is fixed as it opens. What came later isn't sent, and the next message asks about it | unit | 1a |
| A10 | Chord stops between sending and saving that it was sent: the next start says *Nothing was sent* | `sent` is saved before the text goes. If that can't be saved, nothing goes | unit: the save fails | 1a |
| A11 | Effects sends a kept page's structure for a patch | Its request is `toCloud()`'s too, and a kept site isn't offered | unit | 3 |
| A12 | The chat's name, the app's instructions, a file name or a command line carries a chat's words | None has any today. The test looks at everything the fake app gets: its arguments, its files, its input | E2E | 1a |

## B. What a chat holds

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| B1 | **A summary of a kept page is sent,** being an answer and not the page | The answer has the page's site in `from` | unit, E2E | 1a, 3 |
| B2 | A later answer, about something else, still has it | `from` is everything that session was told. It never shrinks | unit: five turns on | 1a, 3 |
| B3 | Ollama's session is dropped after ten minutes, and the new one starts with a clean `from` | A new session starts with the `from` of every turn it's given | unit: idle, relaunch, model changed | 1a |
| B4 | An old page was let go to make room, so it's taken off `from`; but an answer made from it is still there | Never taken off | unit | 1a |
| B5 | A chat that was read by one and answered by the other gets only its own sites | A turn's `from` is the reader's session's, whoever asked | unit | 1a |
| B6 | Retry or edit drops an answer but not what it read | Reads stay in the session, so they stay in `from` | unit | 1a |
| B7 | The answer is stopped or fails half way: no record | `from` is saved with the first text and at each read, not at the end | unit: stopped, crashed, quit | 1a |
| B8 | **Text Chord carries from one chat or answer to another** (a draft put in the message box, an answer reused, its images) arrives clean | It keeps its `from` in the box until the box is empty | unit | 1b |
| B9 | The person pastes a kept page's text into a chat with Claude | Not stopped: Chord doesn't guess from text. Said in Settings | none: a limit | 3 |
| B10 | The record is damaged, or a list too long is cut to a wrong one | Unreadable, or more than 200 sites: unknown, the worst case | unit | 1a |

## C. Reading, and a page that moves

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| C1 | **The tab goes to a kept site while Claude reads it** | As *Never read*: every address is checked before the card, after it, after the load and after the read, and the read gives the address of the very document it read. One kept: nothing is given | the *Never read* race tests, run with a kept site | 3 |
| C2 | The same with a local model: the answer is marked with the site it began on only | Marked with all of them: the tab's, before, after and the read's own | unit, E2E: a redirect in the middle | 1a |
| C3 | The read takes several parts (a long page), and the site changes between them | Each part is a read of its own | unit | 1a |
| C4 | **A PDF** on an ordinary site is downloaded from a kept one; the local model read it, and Claude then reads on from Chord's copy | Each session has its own copies. The mark is of where the download ended up | unit: the redirect, then the cloud with `start` above 0 | 1a, 3 |
| C5 | **A kept site in a frame:** its text is read with the page | A page's text never includes frames. An outline opens some: those of kept sites are closed to the cloud, as *Never read* frames are, and marked for a local model | unit, E2E with a frame in each position | 3 |
| C6 | **A picture of the page shows the kept frame.** Today that's so for *Never read* sites too: only the page's own address is looked at | Every frame in the page is looked at before and after: one kept, no picture for the cloud. I'd fix *Never read* the same way, now | E2E: a frame that comes as the picture is taken | 3 |
| C7 | A frame with no address of its own (`about:blank`, `srcdoc`, `blob:`) inside a kept one | Its origin decides. None at all: counts as kept, if any frame above it is | unit | 3 |
| C8 | The person's own picture of a page, or *Ask about this image*, from a kept site | Marked with the page and its frames as it's taken. It goes to a local model that can see, or nowhere | E2E: both ways | 3 |
| C9 | A pasted or dropped image | The person's own, like pasted text | none: a limit | |
| C10 | The kept site by another name: `www.`, a subdomain, capitals, a dot at the end, another alphabet, a port | *Never read*'s rule and its tests, word for word | its table | 3 |
| C11 | **The same text at another site:** a translation, a cached copy, a mail shown by another service | Not stopped. Chord goes by the address | none: a limit, said in Settings | 3 |
| C12 | A page that's asleep is loaded for the local model, and redirects to a kept site | C2 | unit | 1a |

## D. Names and crumbs

The cloud must not learn what a kept site is about from the edges.

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| D1 | A kept tab's title or site is in the list of tabs, or in what history and the archive found | Left out for the cloud, as *Never read* is | unit | 3 |
| D2 | `Attached: tab t3 · mail.example.com` at the end of a message | A kept tab is never attached to a message for the cloud | unit | 3 |
| D3 | **A refusal names the tab:** *you can act only in "Your test results"* | A refusal for a kept tab has no name in it. Every refusal and note is tried with a kept tab whose title is a marker word | a table of all of them | 3 |
| D4 | What a page set off is told to the model: a popup's address, a download's name, where a link went | The same rule as *Never read* for those notes | its tests, with a kept site | 3 |
| D5 | The cloud asks for a kept tab, and the refusal says it's there | *That tab isn't one I can read*, the same as for one that doesn't exist | unit | 3 |
| D6 | The time an answer takes, or that a turn is missing | Not hidden. The cloud app may be told that part of the chat stayed here, in Chord's words alone | none: a limit | 1a |

## E. The card, and what a page can make it look like

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| E1 | **The summary is the whole page:** a page gets the local model to repeat it all, and a ticked *summary* sends everything | Each row has its size in words, and opens to show all of it. Over 600 words: not ticked | unit, E2E | 1a |
| E2 | Invisible characters, or text that reads the other way, make the row look like something else | Cleaned as page text is, then shown as plain text. What's shown is what's sent, to the byte | unit | 1a |
| E3 | A page's text, in an answer, looks like Chord's label or card (*Made on this computer. Nothing was sent.*) | The labels are outside the answer, in the panel's own frame. An answer's Markdown can't draw them | E2E, with a picture | 1a |
| E4 | The answer tells the person to press *Send to Claude* | The card's words are Chord's, and don't change. A limit beyond that | none | 1a |
| E5 | Enter, meant for the message, sends | The focus is on *Write it here*. *Send* does nothing for 500 ms. Enter in the box is never an answer | E2E: typing as it comes | 1a |
| E6 | **What's sent isn't what was shown:** the page changed, an answer was finished, a site was kept meanwhile | The text is made as the card opens, and that text goes. Settings are asked again at the press: anything now kept, and the card is made again | unit | 1a, 3 |
| E7 | The card is answered in two windows, or after its chat was left or deleted | It has an ID, and one answer. Leaving the chat is *no* | unit | 1a |
| E8 | **The page was left unticked, and Claude reads it anyway,** as the chat may read tabs in this chord | That tab is refused for that message, at every scope | E2E: at *All your tabs* | 1a |
| E9 | *Allow for this chat*, given while the model was local, lets Claude read | Permissions are each app's own | E2E | 1a |
| E10 | Asked so often that people stop reading | Once a chat, and again only for something new. What was left unticked doesn't bring it back | unit | 1a |
| E11 | *Send*, with nothing ticked | It's off until the request is ticked | unit | 1a |

## F. What Chord says is true

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| F1 | ***Nothing was sent*, under an answer that was later sent** | Worked out from `sent` each time, never stored: it becomes *Sent to Claude Code on …* | unit, E2E | 1b |
| F2 | *On this computer*, over a chat part of which went to Claude | Green only while nothing in it was ever sent | unit | 1a |
| F3 | The local model isn't local: Ollama's cloud, another computer, a name given to another model | #711's check, before every message. Not sure: not called so, and nothing sent | #711's tests | #711 |
| F4 | Ollama stopped, and the header still says *On this computer* | It says where the next message would go. Not found: it says it isn't running | E2E | 1a |
| F5 | **It falls back:** the local model can't, and Claude does it | Nothing chooses another app but the person | unit table: every local failure leaves the fake app with nothing | 1a |
| F6 | *Summaries stay here*, and a typed *summarize this* goes to Claude | It does, if *Everything else* is Claude's: by the button, never the words. The header says so before it's sent. Settings says it plainly | E2E | 2 |
| F7 | A button's kind is wrong, or a new button has none | The kind is required by its type. None is possible only for typed text | the types | 2 |

## G. Saved sessions, and chats from before

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| G1 | **Claude's own session is gone on with, and sends all it holds again,** with a site kept since. Every message sends the whole session | Before each message: a site in what that session holds that's kept now, and it isn't gone on with. The chat says so, and offers here or a new chat. The saved copy is deleted | unit, E2E: keep the site between two messages | 3 |
| G2 | The same for Codex | The same. Its copy is deleted by its own command, which is given nothing of the chat | unit | 3 |
| G3 | That session is open now, or answering, as the site is kept | Closed at once. What was read before that has been sent, and the chat says so | E2E | 3 |
| G4 | The person goes on with the saved session in Claude Code itself | The copy is gone (G1). One made before this and not found: a limit | none | 3 |
| G5 | **Two apps in one chat, and one ID for both** (today the other is forgotten at a switch, and *Delete* leaves its copy on the disk) | One for each app, and *Delete* deletes all | unit: switch twice, delete, look at the folder | 1a |
| G6 | **A chat from before this:** what it read isn't known. Some of its steps have the address, and lists, searches, outlines and forms don't | Unknown. With no kept sites, it goes on as it did. With any: not in the cloud (question 3 in the plan) | unit: one of each step | 3 |
| G7 | A chat with #711's local model, from before this | Its turns have no `sent`: they're asked about | unit | 1a |
| G8 | **A chat from a file** says it's clean | Its marks aren't read. Unknown | unit: a file with `from: []` | 1a |
| G9 | An older Chord opens the profile, or syncs with it, and sends as it did | Not stopped, and said in the notes | none: a limit | |
| G10 | Claude Code or Codex reads its other chats, or Chord's folder | They have no tools but Chord's, in an empty folder, as now | today's tests | |

## H. Outside agents, and the assistant acting

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| H1 | An outside agent reads a kept site in a tab shared with it, or in its own chord | Kept sites are *Never read* for agents: not shared, not opened, and a share ends as the site is kept | the *Never read* agent tests, with a kept site | 3 |
| H2 | **Claude acts** on a page, and the click leads to a kept site: the result describes it | Refused and described as a *Never read* site is | the same | 3 |
| H3 | A local answer is typed into a page by Claude acting | Claude hasn't got it, unless it was ticked | E2E | 1a |
| H4 | *Write it here* posts something | It writes a draft in the chat. The person posts | E2E | 1b |

## I. Settings

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| I1 | A site kept on one computer isn't on the other, or is dropped when they join | They join as *Never read* does: the two lists together | the merge's tests | 3 |
| I2 | **A site is taken off the list elsewhere,** and what it gave chats here can go | It's the person's own change. The card still asks about what hasn't been sent | unit | 3 |
| I3 | *Change for this site*, pressed in haste on the card, lets that message go | It opens the choice for that site and sends nothing. The message is sent again by the person | E2E | 3 |
| I4 | A file or sync sets the kinds of work to the cloud | They don't travel, and a file's are ignored | unit | 2 |
| I5 | The list is on a page other sites can read or fill | It's in Chord's own settings, as *Never read* is | | 3 |

## What to look at hardest

1. **B2 and G1.** They're the promise. Everything else is a way around them.
2. **E8 and E9:** the card is worth nothing if the app can fetch what was left unticked.
3. **C6, D3 and C4:** places where *Never read* has an edge of its own, or could have one, and a kept site would inherit it.
4. **A3:** nobody presses anything, and turns go.

## Limits, said plainly

- The person can copy anything anywhere.
- Chord goes by the address. The same text on another site is another site's.
- What was sent before a site was kept has been sent. Chord says so, and sends no more.
- *On this computer* can't see a port that the person has forwarded to another one (S21).
- An older Chord knows none of this.
