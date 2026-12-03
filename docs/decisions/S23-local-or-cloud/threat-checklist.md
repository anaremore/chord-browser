# S23: threat checklist

*For review before any code. Each row: what could go wrong, what stops it, and the test. Everything is a design, not built.
"Today" is what the code does, read. The words are [plan.md](plan.md)'s: `by`, `from`, `sent`, `left` and `held` are what a chat
remembers, and `toCloud()` and `resultForCloud()` are the two ways out. Third version, after two design reviews. The first added A13, B11,
B12, E12, F8 to F11, G11, I6 and I7. The second changed E8, A13 and F1 most, and added E13, G12 and G13.*

**Who we defend against:** a page, and what it gets a local model to write; Chord's own code, in a path nobody thought of;
the person's own haste. **What must not happen:** text from a site kept here reaches a cloud app, in any form; or anything
from a chat that stayed here goes without being asked about; or Chord says *on this computer* when it isn't so.

**Not against:** a program on this computer that reads Chord's files or Ollama's, and the person choosing to copy something
out.

## A. Ways out of a chat that aren't *Send*

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| A1 | A path gives a cloud session text without asking: a new one next year, too | `toCloud()` makes the only type those sessions take, and `resultForCloud()` the only one their tools may return (A13) | The types; a unit that lists every caller of a session's `send` | 1a |
| A2 | Switching app sends the chat’s newest turns with the next message | Until 1b, #711's stopgap for a local chat: a new one, with nothing of this one. Between Claude Code and Codex the turns go as today, through `toCloud()`. From 1b only ticked items go, and picking an app sends nothing | E2E with a fake Claude: switch, write, and look at every byte it got | 1b |
| A3 | A saved session is gone, and the new one gets the newest turns, local ones too (today) | Only items that app was given already (`sent`). Not known to have been: not given again by this way. The chat then says that the app's copy is gone, and offers the card | unit, E2E: resume fails | 1a |
| A4 | *Make it with Codex* switches and sends in one step (today) | Through the card, as any other | E2E | 1b |
| A5 | **Queued:** the chat's app is changed while a message waits, and it goes there (today) | It's kept with where it was to go. If that isn't the chat's app any more, it waits with *Send* | unit table: queued here or there, then switched, kept, turned off, Ollama stopped | 1b |
| A6 | **Queued behind a card,** and sent by the answer to another | One card for one message. The next is judged on its own when its turn comes | unit | 1b |
| A7 | **Retry** after an error goes to another app than the message did | To where that message went. Elsewhere is a new choice, with the card | unit, E2E | 1b |
| A8 | **Edited and sent again:** the old wording, its answer or its images go along | An edit is a new message. The old one is an earlier item like any other: its own row, its own tick | unit | 1b |
| A9 | Two answers at once: a local one finishes after the card opened, and isn't on it | The card's list is fixed as it opens. What came later isn't sent, and the next message asks about it | unit | 1b |
| A10 | Chord stops between sending and saving that it was sent: the next start says *Nothing was sent* | `sent`, `left`, `held` and `asked` are saved in one write before the text goes. If that can't be saved, nothing goes | unit: the save fails | 1a |
| A11 | Effects sends a kept page's structure for a patch | Its request is `toCloud()`'s too, and a kept site isn't offered | unit | 3b |
| A12 | The chat's name, the app's instructions, a file name or a command line carries a chat's words | None has any today. The test looks at everything the fake app gets: its arguments, its files, its input | E2E | 1a |
| A13 | **A tool gives a cloud app a kept site's text,** by a way nobody thought of: a refusal with a title in it, a note, a tool added next year | A tool leaves kept and held pages out, and lists the addresses of what's in its result. `resultForCloud()`, the only maker of what a cloud session's `onTool` may return, is the net: one kept or held in the list, and the result is dropped. **No list: unknown, so dropped once any site is kept** | the types; every tool run with a kept tab, frame and result whose words are markers: none reach a fake app, **and the others do** (a list of tabs with one bank in it) | 1a, 3b |

## B. What a chat holds

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| B1 | **A summary of a kept page is sent,** being an answer and not the page | The answer has the page's site in `from` | unit, E2E | 1a, 3b |
| B2 | A later answer, about something else, still has it | `from` is everything that session was told. It never shrinks | unit: five turns on | 1a, 3b |
| B3 | Ollama's session is dropped after ten minutes, and the new one starts with a clean `from` | A new session starts with the `from` of every turn it's given | unit: idle, relaunch, model changed | 1a |
| B4 | An old page was let go to make room, so it's taken off `from`; but an answer made from it is still there | Never taken off | unit | 1a |
| B5 | A chat that was read by one and answered by the other gets only its own sites | A turn's `from` is the reader's session's, whoever asked | unit | 1a |
| B6 | Retry or edit drops an answer but not what it read | Reads stay in the session, so they stay in `from` | unit | 1a |
| B7 | The answer is stopped or fails half way: no record | `from` is saved **before** the model is given the text, at each read, also for a reply that never has words. If that can't be saved, the text isn't given | unit: stopped, crashed, quit, no words, and the save fails | 1a |
| B8 | **Text Chord carries from one chat or answer to another** (a draft put in the message box, an answer reused, its images) arrives clean | It keeps its `from` in the box until the box is empty. The marks are saved with the draft, and go with images put back by *Edit and send again* | unit: the same after a relaunch; `reuseImages` | 1a |
| B9 | The person pastes a kept page's text into a chat with Claude | Not stopped: Chord doesn't guess from text. Said in Settings | none: a limit | 3b |
| B10 | The record is damaged, or a list too long is cut to a wrong one | Unreadable, or more than 200 addresses: unknown, the worst case in every use (B11) | unit | 1a |
| B11 | **Nothing recorded is read as *not sent* in one place and as *sent* in another,** and one of them is wrong | *Unknown* is a value of its own. Asked about as if it was never sent, labelled as if it was, refused as if it came from a kept site | a table: empty, filled and unknown, for `from`, `sent`, `by` and `held`, in each use | 1a |
| B12 | **A file is a saved copy of a kept page:** `file:` has no site to compare | Unknown. Refused in the cloud once any site is kept, with every answer made from it | unit, E2E: a file read here, then Claude asked about the answer | 1a, 3b |

## C. Reading, and a page that moves

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| C1 | **The tab goes to a kept site while Claude reads it** | As *Never read*: every address is checked before the card, after it, after the load and after the read, and the read gives the address of the very document it read. One kept: nothing is given | the *Never read* race tests, run with a kept site | 3b |
| C2 | The same with a local model: the answer is marked with the site it began on only | Marked with all of them: the tab's, before, after and the read's own | unit, E2E: a redirect in the middle | 1a |
| C3 | The read takes several parts (a long page), and the site changes between them | Each part is a read of its own | unit | 1a |
| C4 | **A PDF** on an ordinary site is downloaded from a kept one; the local model read it, and Claude then reads on from Chord's copy | Each session has its own copies. The result's list has where the download ended up | unit: the redirect, then the cloud with `start` above 0 | 1a, 3b |
| C5 | **A kept site in a frame:** its text is read with the page | A page's text never includes frames. An outline opens some. **Until every frame in it is listed, an outline is unknown.** Then those of kept sites are closed to the cloud, as *Never read* frames are, and listed for a local model | unit, E2E with a frame in each position | 1a, 3b |
| C6 | **A picture of the page shows the kept frame** | **A picture is unknown until every frame is listed.** Then #734's way: every frame is followed, also one that came and went, and one kept means no picture for the cloud | #734's tests, with a kept site | 1a, 3b |
| C7 | A frame with no address of its own (`about:blank`, `srcdoc`, `blob:`) inside a kept one | Its origin decides. None at all: unknown, if any frame above it isn't known not to be kept | unit | 3b |
| C8 | The person's own picture of a page, or *Ask about this image*, from a kept site | Marked with the page and its frames as it's taken. It goes to a local model that can see, or nowhere | E2E: both ways | 3b |
| C9 | A pasted or dropped image | The person's own, like pasted text | none: a limit | |
| C10 | The kept site by another name: `www.`, a subdomain, capitals, a dot at the end, another alphabet, a port | *Never read*'s rule and its tests, word for word | its table | 3b |
| C11 | **The same text at another site:** a translation, a cached copy, a mail shown by another service | Not stopped. Chord goes by the address | none: a limit, said in Settings | 3b |
| C12 | A page that's asleep is loaded for the local model, and redirects to a kept site | C2 | unit | 1a |

## D. Names and crumbs

The cloud must not learn what a kept site is about from the edges.

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| D1 | A kept tab's title or site is in the list of tabs, or in what history and the archive found | Left out for the cloud, as *Never read* is | unit | 3b |
| D2 | `Attached: tab t3 · mail.example.com` at the end of a message | A kept or held tab is never attached to a message for the cloud. An earlier question goes without its line. Nor is the line sent for a page left unticked on the card | unit: the tab on screen, a tab added by hand, a question ticked on a card | 1a, 1b, 3b |
| D3 | **A refusal names the tab:** *you can act only in "Your test results"* | A refusal lists the tab it's about, as any result lists its addresses. Kept, or not listed: the app gets one fixed sentence with no name in it (A13). *Today `notThatTab` puts in the title* | a table of every refusal and note, each tried with a kept tab whose title is a marker word | 1a, 3b |
| D4 | What a page set off is told to the model: a popup's address, a download's name, where a link went | The same rule as *Never read* for those notes | its tests, with a kept site | 3b |
| D5 | The cloud asks for a kept tab, and the refusal says it's there | *That tab isn't one I can read*, the same as for one that doesn't exist | unit | 3b |
| D6 | The time an answer takes, or that a turn is missing | Not hidden. The cloud app may be told that part of the chat stayed here, in Chord's words alone | none: a limit | 1b |

## E. The card, and what a page can make it look like

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| E1 | **The summary is the whole page:** a page gets the local model to repeat it all, and a ticked *summary* sends everything | Each row has its size in words, and opens to show all of it. Over 600 words: not ticked | unit, E2E | 1b |
| E2 | Invisible characters, or text that reads the other way, make the row look like something else | Cleaned as page text is, then shown as plain text. What's shown is what's sent, to the byte | unit | 1b |
| E3 | A page's text, in an answer, looks like Chord's label or card (*Made on this computer. Nothing was sent.*) | The labels are outside the answer, in the panel's own frame. An answer's Markdown can't draw them | E2E, with a picture | 1b |
| E4 | The answer tells the person to press *Send to Claude* | The card's words are Chord's, and don't change. A limit beyond that | none | 1b |
| E5 | Enter, meant for the message, sends | The focus is on *Write it here*. *Send* does nothing for 500 ms. Enter in the box is never an answer | E2E: typing as it comes | 1b |
| E6 | **What's sent isn't what was shown:** the page changed, an answer was finished, a site was kept meanwhile | The text is made as the card opens, and that text goes. Settings are asked again at the press: anything now kept, and the card is made again | unit | 1b, 3b |
| E7 | The card is answered in two windows, or after its chat was left or deleted | It has an ID, and one answer. Leaving the chat is *no* | unit | 1b |
| E8 | **Claude reads a page it wasn’t given,** as the chat may read tabs in this chord: the one left unticked, the one on screen that attaches by itself, another that the local model had read; in this message or in **the next one** | From the chat's first message to that app on, `held` is every address in its `from` that the app hasn't been given, and every tab if any of that is unknown. Refused at every scope until its row is ticked on a card | E2E: at *All your tabs*; the tab on screen; a second tab only the local model read; with the second message; after a relaunch; in another tab with the same address; with an unknown turn in the chat | 1a, 1b |
| E9 | *Allow for this chat*, given while the model was local, lets Claude read | Permissions are each app's own, also as a chat is read again after a restart: only the tabs of messages sent to it as its own request, never of an earlier question that was ticked | E2E, and a unit: relaunch, then Claude asks for the tab only the local model had | 1a |
| E10 | Asked so often that people stop reading | Once a chat, and again only for an item after `asked` or a page that's new to it. What was left unticked doesn't bring it back; the chat's menu opens it | unit: the same after a relaunch | 1b |
| E11 | *Send*, with nothing ticked | It's off until the request is ticked | unit | 1b |
| E12 | What was left unticked can never be ticked again, and the person gives up and pastes it all | The chat's menu opens the card | E2E | 1b |
| E13 | **A long chat’s card has a hundred rows,** so nobody reads them and everything is sent | The newest items that fit 6,000 characters are rows, ticked. All before them is one row, *Earlier messages*, with its size, not ticked | unit: 3, 30 and 300 turns | 1b |

## F. What Chord says is true

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| F1 | ***Nothing was sent*, under an answer that was later sent** | Worked out from `sent` each time, never stored: it becomes *Sent to Claude Code on …*. **Not known, or only its question was sent, or `left` is set: only *Made on this computer.*** | unit: empty, sent and unknown, for the question, the answer, a read and `left` | 1c |
| F2 | *On this computer*, over a chat part of which went to Claude | Green only while `left` isn't set. It's never cleared, also if what left is deleted from the chat | unit: each thing that sets it, then that thing deleted | 1a, 1b |
| F3 | The local model isn't local: Ollama's cloud, another computer, a name given to another model | #711's check, before every message. Not sure: not called so, and nothing sent | #711's tests | #711 |
| F4 | Ollama stopped, and the header still says *On this computer* | It says where the next message would go. Not found: it says it isn't running | E2E | 1b |
| F5 | **It falls back:** the local model can't, and Claude does it | Nothing chooses another app but the person | unit table: every local failure leaves the fake app with nothing | 1b |
| F6 | *Summaries stay here*, and a typed *summarize this* goes to Claude | It does, if *Everything else* is Claude's, or Claude was picked: by the button, never the words. The header says so before it's sent. Settings says it plainly | E2E | 2 |
| F7 | A button's kind is wrong, or a new button has none | The kind is required by its type. None is possible only for typed text | the types | 2 |
| F8 | **The question left all the same:** a reply turned out to come from another computer (#711 stops it), or the words were dictated with a cloud engine | Both set `left`, so there’s no green and no *Nothing was sent* after that, **on any answer in the chat.** For a chat that doesn’t exist yet, it goes with the draft | unit: each | 1a |
| F9 | **A button goes elsewhere than the header says,** and the person finds out afterwards | The button names it: *Summarize on this computer* | E2E: each kind, each way | 2 |
| F10 | A button set to *here*, in a chat that's with Claude, sends the page because the chat was picked | A pick counts only for what's typed. That button always gets the card, with the page on it | unit table: kind, pick, header | 2 |
| F11 | **A kept tab on screen in a chat with Claude,** or one that’s held: the person asks about it and Claude answers about something else | The tab isn't attached, and the box says so **before** Send: for a kept one with *Ask here*, for a held one with the card. The chat goes on | E2E, with a picture | 1b, 3b |

## G. Saved sessions, and chats from before

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| G1 | **Claude's own session is gone on with, and sends all it holds again,** with a site kept since. Every message sends the whole session | **As the site is kept:** that session is closed and its saved copy deleted, not at the next message, which may never come. Before each message too: a site in what that session holds that's kept now, and it isn't gone on with. The chat says so, and offers here or a new chat | unit, E2E: keep the site between two messages, and with no message after | 3b |
| G2 | The same for Codex | The same. Its copy is deleted by its own command, which is given nothing of the chat | unit | 3b |
| G3 | That session is open now, or answering, as the site is kept | Closed at once. What was read before that has been sent, and the chat says so | E2E | 3b |
| G4 | The person goes on with the saved session in Claude Code itself | The copy is gone (G1). One made before this and not found: a limit | none | 3b |
| G5 | **Two apps in one chat, and one ID for both** (#735: the copy is deleted at the switch) | One for each app, in a table. *Delete*, *Clear all chats*, *Keep chats for…* and an import's Undo delete them all, by #735's list | unit: switch twice, then each of the four, and look at the folder | 1a |
| G6 | **A chat from before this:** what it read isn't known. Some of its steps have the address, and lists, searches, outlines and forms don't | Unknown. With no kept sites, it goes on as it did. With any: not in the cloud | unit: one of each step | 3b |
| G7 | A chat with #711's local model, from before this | Its turns' `sent` is unknown, and `left` is set: asked about, and never called *Nothing was sent* | unit | 1a |
| G8 | **A chat from a file** says it's clean | Its marks aren't read. Unknown, with `left` set | unit: a file with `from: []` | 1a |
| G9 | An older Chord opens the profile, or syncs with it, and sends as it did | Not stopped, and said in the notes | none: a limit | |
| G12 | A Chord with only #711’s stopgap opens a chat that this one mixed, and takes it for a cloud chat | `local` is still written on every message answered here | unit: #711’s own `localPart` on such a chat | 1a |
| G13 | The upgrade writes marks on old messages that nobody knows | No message is rewritten. A missing mark is unknown, and a missing `left` means set | unit: a profile from 28, and one from 27 | 1a |
| G10 | Claude Code or Codex reads its other chats, or Chord's folder | They have no tools but Chord's, in an empty folder, as now | today's tests | |
| G11 | The app a new chat starts with is taken for a pick, and beats Settings | Only a choice in the chat's menu is recorded as one | unit | 2 |

## H. Outside agents, and the assistant acting

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| H1 | An outside agent reads a kept site in a tab shared with it, or in its own chord | Kept sites are *Never read* for agents: not shared, not opened, and a share ends as the site is kept | the *Never read* agent tests, with a kept site | 3b |
| H2 | **Claude acts** on a page, and the click leads to a kept site: the result describes it | Refused and described as a *Never read* site is | the same | 3b |
| H3 | A local answer is typed into a page by Claude acting | Claude hasn't got it, unless it was ticked | E2E | 1b |
| H4 | *Write it here* posts something | It writes a draft in the chat. The person posts | E2E | 1c |

## I. Settings

| | What could go wrong | What stops it | Test | Slice |
| --- | --- | --- | --- | --- |
| I1 | A site kept on one computer isn’t on the other, or is dropped by a change there (*Never read* had that: #736) | One record for each site, from the start. One taken off is taken off on the others. A file only ever adds | #736's tests, with a kept site | 3b |
| I2 | **A site is taken off the list elsewhere,** and what it gave chats here can go | It's the person's own change. The card still asks about what hasn't been sent | unit | 3b |
| I3 | *Change for this site*, pressed in haste on the card, lets that message go | It opens the choice for that site and sends nothing. The message is sent again by the person | E2E | 3b |
| I4 | A file or sync sets the kinds of work to the cloud | They don't travel, and a file's are ignored | unit | 2 |
| I5 | The list is on a page other sites can read or fill | It's in Chord's own settings, as *Never read* is |  | 3b |
| I6 | **A place that checks *Never read* doesn't know about kept sites,** or isn't told when one is added: two places compare the list themselves today | One function gives each audience its list, and one signal says it changed | a test that finds every use of both settings in the code, and fails on one that's not in its table | 3a |
| I7 | The person thinks a kept site is covered everywhere | Settings says what isn't: its files on another address, its sign-in elsewhere, its address inside another site's link, the same text on another site, and what's pasted | E2E: the words are there | 3b |

## What to look at hardest

1. **A13:** a tool can answer with anything, so it's the widest way out, and the one the first version missed.
2. **B2 and G1.** They're the promise. Everything else is a way around them.
3. **E8 and E9:** the card is worth nothing if the app can fetch what wasn't ticked, then or a message later. Both reviews found a way.
4. **B11:** each *unknown* has two wrong readings, and they're opposite.
5. **A3:** nobody presses anything, and turns go.

All of them are in slice 1a, with #711's stopgap still on, and in its **seeded simulation:** random turns, beside a plain model of what
each app was given. After every step, no cloud app has anything that wasn't ticked or that came from a kept site, and no label says
more than the model knows.

## Limits, said plainly

- The person can copy anything anywhere.
- Chord goes by the address. The same text on another site is another site's. So are a kept site's files on another address, its sign-in
  elsewhere, and its address inside another site's link.
- What was sent before a site was kept has been sent. Chord says so, and sends no more.
- *On this computer* can't see a port that the person has forwarded to another one (S21).
- An older Chord knows none of this.
