# S23: threat checklist

*Reviewed twice before code. Design, not built.* Words are [plan.md](plan.md)'s; `toCloud()` and `resultForCloud()` are the two ways out.

**Defended against:** a page and what it makes a local model write; Chord's own code; the person's haste. **Must not happen:** kept-site text reaches a cloud app; a chat's older text goes unasked; Chord says *on this computer* when it isn't so. **Not against:** local programs reading files; the person copying.

## A. Ways out of a chat that aren't *Send*

| | Risk | Stop | Test | Slice |
| --- | --- | --- | --- | --- |
| A1 | A path gives a cloud session text unasked | `toCloud()` is the only type they take; `resultForCloud()` the only tool return | Types; every caller of `send` | 1a |
| A2 | Switching app sends the newest turns | Until 1b, #711's stopgap starts a new chat; then only ticked items go | E2E, fake Claude: every byte | 1b |
| A3 | A gone session gets the newest turns | Only items that app was given (`sent`); else the chat offers the card | Unit, E2E: resume fails | 1a |
| A4 | *Make it with Codex* switches and sends at once | Through the card | E2E | 1b |
| A5 | A queued message goes to the new app | Kept with its target; waits with *Send* if not the chat's app | Unit table | 1b |
| A6 | Queued behind a card, sent by another's answer | One card per message | Unit | 1b |
| A7 | Retry after an error goes to another app | To where that message went | Unit, E2E | 1b |
| A8 | Edited and resent: old wording or images go along | An edit is a new message | Unit | 1b |
| A9 | A late local answer is on the card | The card's list is fixed as it opens | Unit | 1b |
| A10 | Stop between sending and saving that it was sent | Flags saved in one write before sending; failure sends nothing | Unit: save fails | 1a |
| A11 | Effects sends a kept page's structure | Its request is `toCloud()`'s; kept sites not offered | Unit | 3b |
| A12 | A chat's words reach the app's name or files | None does today | E2E: all the fake app gets | 1a |
| A13 | **A tool gives a cloud app a kept site's text** | Tools leave kept and held pages out; `resultForCloud()` drops results naming one; no list: dropped once any is kept | Types; marker-word tabs | 1a, 3b |

## B. What a chat holds

| | Risk | Stop | Test | Slice |
| --- | --- | --- | --- | --- |
| B1 | A summary of a kept page is sent | The answer has the page's site in `from` | Unit, E2E | 1a, 3b |
| B2 | A later answer still has a kept page | `from` is all the session was told; never shrinks | Unit: five turns | 1a, 3b |
| B3 | A new Ollama session starts clean | Starts with every turn's `from` it's given | Unit: idle, relaunch | 1a |
| B4 | An old page let go leaves its answer's `from` | Never taken off | Unit | 1a |
| B5 | Chat read by one app, answered by the other | `from` is the reader's session's | Unit | 1a |
| B6 | Retry or edit drops an answer but not its reads | Reads stay in the session, so in `from` | Unit | 1a |
| B7 | Answer stopped or failed midway: no record | `from` saved **before** the model gets the text; if the save fails, it isn't given | Unit: stopped, crashed | 1a |
| B8 | Text carried to another chat arrives clean | Keeps its `from` in the box until empty | Unit: relaunch, `reuseImages` | 1a |
| B9 | A kept page's text pasted into a Claude chat | Not stopped; said in Settings | None: a limit | 3b |
| B10 | Record damaged, or over 200 addresses | Unknown, the worst case | Unit | 1a |
| B11 | Nothing recorded read as *not sent* in one place, *sent* in another | *Unknown* is its own value, asked and labelled and refused as such | Table: empty, filled, unknown | 1a |
| B12 | A file copies a kept page; `file:` has no site | Unknown; refused in the cloud once any site is kept | Unit, E2E | 1a, 3b |

## C. Reading, and a page that moves

| | Risk | Stop | Test | Slice |
| --- | --- | --- | --- | --- |
| C1 | Tab goes to a kept site while Claude reads | As *Never read*: checked before, after, after load and read | *Never read* race tests | 3b |
| C2 | The same with a local model | Answer marked with every site it began on | Unit, E2E: redirect | 1a |
| C3 | Long page read in parts, site changes between | Each part is a read of its own | Unit | 1a |
| C4 | PDF on an ordinary site downloads from a kept one | Each session has its own copies | Unit: redirect, cloud from `start` | 1a, 3b |
| C5 | Kept site in a frame, read with the page | Frames excluded; **outline unknown until every frame is listed** | Unit, E2E: frame in each position | 1a, 3b |
| C6 | Picture of the page shows a kept frame | **Picture unknown until every frame is listed** | #734's tests | 1a, 3b |
| C7 | Frame with no address inside a kept one | Its origin decides; none: unknown | Unit | 3b |
| C8 | The person's own picture, or *Ask about this image* | Marked with the page's sites; local model or nowhere | E2E: both ways | 3b |
| C9 | A pasted or dropped image | The person's own, like pasted text | None: a limit | |
| C10 | Kept site by another name (`www.`, case, port) | *Never read*'s rule and tests, word for word | Its table | 3b |
| C11 | Same text at another site (translation, cache) | Not stopped; said in Settings | None: a limit | 3b |
| C12 | Sleeping page loaded for the local model redirects to a kept site | C2 | Unit | 1a |

## D. Names and crumbs

| | Risk | Stop | Test | Slice |
| --- | --- | --- | --- | --- |
| D1 | Kept tab's title in the tab list, history or archive | Left out for the cloud, as *Never read* is | Unit | 3b |
| D2 | `Attached: tab t3 · host` ends a message | A kept or held tab is never attached; its line is dropped | Unit: on screen, added, ticked | 1a, 1b, 3b |
| D3 | A refusal names the tab | Names it only if not kept; kept: one fixed sentence (A13) | Every refusal, kept title as a marker | 1a, 3b |
| D4 | A page's set-off notes: popup address, download name | The *Never read* rule | Tests, with a kept site | 3b |
| D5 | Cloud asks for a kept tab; refusal says it's there | *That tab isn't one I can read* | Unit | 3b |
| D6 | Time an answer takes, or a turn missing | Not hidden: the app may be told part stayed here | None: a limit | 1b |

## E. The card, and what a page can make it look like

| | Risk | Stop | Test | Slice |
| --- | --- | --- | --- | --- |
| E1 | A ticked *summary* sends the whole page | Each row shows its size and opens to all; over 600 words: not ticked | Unit, E2E | 1b |
| E2 | Invisible or reversed characters disguise a row | Cleaned as page text is; shown plain; what's shown is sent | Unit | 1b |
| E3 | Page text in an answer looks like Chord's card | Labels outside the answer, in the panel's frame | E2E, with a picture | 1b |
| E4 | The answer tells the person to press *Send to Claude* | The card's words are Chord's | None | 1b |
| E5 | Enter, meant for the message, sends | Focus on *Write it here*; *Send* ignores 500 ms | E2E: typing as it comes | 1b |
| E6 | What's sent isn't what was shown | Text made as the card opens; settings asked again at the press | Unit | 1b, 3b |
| E7 | Card answered in two windows, or after leaving | One ID, one answer | Unit | 1b |
| E8 | **Claude reads a page it wasn't given** | `held` is every address the app wasn't given, from the first message; refused until ticked | E2E: *All your tabs*, relaunch | 1a, 1b |
| E9 | *Allow for this chat*, given while local, lets Claude read | Permissions are each app's own, also after restart | E2E; unit: relaunch | 1a |
| E10 | Asked so often people stop reading | Once per chat, then per new item or page | Unit: relaunch | 1b |
| E11 | *Send* with nothing ticked | Off until something is ticked | Unit | 1b |
| E12 | Unticked items can't be ticked again | The chat's menu opens the card | E2E | 1b |
| E13 | Long chat's card, all sent | Newest 6,000 characters are rows; the rest is one unticked row | Unit: 3, 30, 300 turns | 1b |

## F. What Chord says is true

| | Risk | Stop | Test | Slice |
| --- | --- | --- | --- | --- |
| F1 | ***Nothing was sent*** under an answer later sent | Worked out from `sent`; unknown: only *Made on this computer.* | Unit: each state | 1c |
| F2 | *On this computer* over a chat partly sent to Claude | Green only while `left` isn't set; never cleared | Unit: each setter, then deleted | 1a, 1b |
| F3 | The local model isn't local | #711's check before every message; unsure: not called local | #711's tests | #711 |
| F4 | Ollama stopped, header still says local | Says where the next message would go | E2E | 1b |
| F5 | **It falls back** to Claude when the local model fails | Nothing chooses another app but the person | Unit table | 1b |
| F6 | *Summaries stay here*, and a typed *summarize this* goes to Claude | Only by the button, never the words | E2E | 2 |
| F7 | A button's kind is wrong, or missing | Kind required by its type | The types | 2 |
| F8 | **Question left anyway:** reply from another computer, or dictated with a cloud engine | Both set `left`: no green, on **any answer in the chat** | Unit: each | 1a |
| F9 | A button goes elsewhere than its header says | The button names it | E2E: each kind | 2 |
| F10 | A *here* button in a Claude chat sends the page | A pick counts only for what's typed | Unit table | 2 |
| F11 | Kept or held tab on screen; Claude answers about another | Not attached; the box says so **before** Send | E2E, with a picture | 1b, 3b |

## G. Saved sessions, and chats from before

| | Risk | Stop | Test | Slice |
| --- | --- | --- | --- | --- |
| G1 | **A saved Claude session is gone on with, sending all it holds,** with a site kept since | Closed and its copy deleted when the site is kept, not at the next message; checked before each message | Unit, E2E: keep a site, with and without a later message | 3b |
| G2 | The same for Codex | The same; its copy deleted by its own command | Unit | 3b |
| G3 | Session open or answering as the site is kept | Closed at once; the chat says what was read was sent | E2E | 3b |
| G4 | Saved session continued in Claude Code itself | The copy is gone (G1); one not found: a limit | None | 3b |
| G5 | Two apps in one chat, one ID (#735) | One copy per app; each delete path deletes all | Unit: switch, each of the four | 1a |
| G6 | Chat from before: some reads unknown | Unknown; with no kept sites as before, with any not in the cloud | Unit: one of each step | 3b |
| G7 | Chat with #711's local model from before | `sent` unknown, `left` set | Unit | 1a |
| G8 | Chat from a file claims to be clean | Marks not read: unknown | Unit: `from: []` | 1a |
| G9 | Older Chord opens or syncs the profile | Not stopped; said in the notes | None: a limit | |
| G12 | Chord with only #711's stopgap takes a mixed chat for cloud | `local` written on every message answered here | Unit: `localPart` | 1a |
| G13 | Upgrade writes marks on old messages nobody knows | Nothing rewritten; missing mark unknown; missing `left` set | Unit: profiles 28 and 27 | 1a |
| G10 | Claude Code or Codex reads other chats or Chord's folder | Only Chord's tools, in an empty folder | Today's tests | |
| G11 | The new chat's starting app is taken for a pick | Only a choice in the chat's menu is a pick | Unit | 2 |

## H. Outside agents, and the assistant acting

| | Risk | Stop | Test | Slice |
| --- | --- | --- | --- | --- |
| H1 | Outside agent reads a kept site in a shared tab | Kept sites are *Never read* for agents; a share ends as the site is kept | *Never read* agent tests | 3b |
| H2 | Claude's click on a page leads to a kept site | Refused, as *Never read* is | As H1 | 3b |
| H3 | A local answer typed into a page by Claude | Not given to Claude unless ticked | E2E | 1b |
| H4 | *Write it here* posts something | Writes a draft; the person posts | E2E | 1c |

## I. Settings

| | Risk | Stop | Test | Slice |
| --- | --- | --- | --- | --- |
| I1 | Kept site missing on the other computer, or dropped (#736) | One record per site; one removal removes everywhere; a file only adds | #736's tests | 3b |
| I2 | Site taken off elsewhere frees what it gave chats here | The person's own change; the card still asks | Unit | 3b |
| I3 | *Change for this site*, pressed in haste, lets the message go | Opens the choice; sends nothing | E2E | 3b |
| I4 | A file or sync sets the cloud kinds | They don't travel; a file's are ignored | Unit | 2 |
| I5 | The list is on a page others can read or fill | In Chord's own settings | | 3b |
| I6 | A place checking *Never read* misses kept sites | One function gives each audience its list; one signal | Test finding every use | 3a |
| I7 | The person thinks a kept site is covered everywhere | Settings says what isn't covered | E2E: the words are there | 3b |

## Look at hardest

A13 (a tool can answer with anything), B2 and G1 (the promise), E8 and E9 (the card is worth nothing if the app can fetch what wasn't ticked). All are in slice 1a and in a **seeded simulation**: after every step, no cloud app has anything unticked or from a kept site.

## Limits, said plainly

- The person can copy anything anywhere.
- Chord goes by address: the same text on another site is another site's; so are a kept site's files on another address, its sign-in elsewhere, and its address in another site's link.
- What was sent before a site was kept has been sent; Chord sends no more.
- *On this computer* can't see a port forwarded to another computer (S21).
- An older Chord knows none of this.
