# S22: threat checklist

*Reviewed twice before code. Each row: risk, stop, test. "Measured" is in [evidence.md](evidence.md). Sections A to E and H are built as slices 0 to 2a and 4; *Always*, Peek and mini windows are still a design.*

**Defended against:** a website, an ad's frame in it, a site it redirects to, an extension, and an agent or the assistant acting in a page. **They'd want:** a program the person didn't choose opened, the right program opened with a harmful address, or the person worn down until they click.

## A. Opening what the person didn't choose

| | Risk | Stop | Test |
|---|---|---|---|
| A1 | A yes for one page opens a link from a page that's gone (measured) | Electron's request refused at once; Chord opens it only if the asking document is still the tab's, its window open and the card shown | E2E: page goes on, tab closes, then *Open* |
| A2 | Two requests, and *Open Zoom* opens the other | The card has an ID and one address, kept in main; the renderer sends the ID and box only | Unit |
| A3 | A click meant for the page lands on the card as it appears | Card buttons ignore 500 ms, never take focus; Enter in the page isn't the card's | E2E: click and Enter as it comes |
| A3a | The page brings or takes away a card under a click | Every card in the popover ignores clicks 500 ms after one came, went or moved | E2E: both up, one removed by navigation |
| A4 | The page draws over the card, or fullscreen draws a fake one | Card in Chord's own view; waits until a page's fullscreen ends | E2E |
| A5 | The system's app for the kind changed after *Always* | *Always* is for that app too (name and path); another: the card again | Unit, E2E |
| A6 | Chord is the app (`chord:`, or `http:` where default): a loop | `chord:` never opened; nor a link whose app is Chord | Unit |
| A7 | macOS: an app unpacked in Downloads takes a kind under its own name | *Always* only for apps in /Applications, /System/Applications or the person's own; its path up to 1.1 s late, nothing opens before it's checked | Unit |
| A8 | *Always* site opens the app unseen | Each time, a toast: *Opened Zoom · Stop always*; from a background tab it waits | E2E |

## B. The wrong name on the card

| | Risk | Stop | Test |
|---|---|---|---|
| B1 | **Redirect:** A links to B, B redirects to the app link; the card names A | The last site that redirected (`will-redirect`); *Always* only if the page and every address on the way are one origin | Unit from the evidence rows; E2E each |
| B1a | A redirect begun by Chord's own load (bookmark, typed `https:`, restored tab) | Refused in the first release | Unit |
| B2 | **A frame of another origin** asks, or is redirected: named as the page | Refused; who asked is the navigation event's **initiator**, never the frame or the request's word | Unit, E2E: *Each way in* rows |
| B2b | That frame sends the whole page (`top.location`), or another tab does | Initiator not the page's origin: refused; no initiator: refused | Unit, E2E: three rows |
| B2a | `window.open`, `target="_blank"`: no frame to ask | The page Chromium makes names its starter and is closed, never shown; then the same rules; from Peek, mini windows or popups: refused | Unit, E2E |
| B2c | That hidden page: windows, dialogs, sound, or out of the assistant's sight | Opens nothing, shows no dialog, muted; one per page within the popup cap, 2 s at most; in its opener's group | Unit, E2E: rows fail without each of the first two |
| B3 | A load for something else (extension, link route, restored tab, sync, assistant) taken for the page's | **One gate in every loader:** web addresses and Chord's own load only, and a page's navigation right before it in the same tab | A unit that finds every loader in the source |
| B4 | No site: `data:`, or a `sandbox` frame at A's address named as A | **Origin read from the frame, never its address**; `null` or not `http(s)`: refused | Unit, E2E: sandboxed row |
| B5 | A site's name that looks like another, or long enough to hide its end | The permission card's name, with its rules | Unit |
| B6 | The app's name is the system's text: long, or turning the line | Cut to 60 characters; control and direction characters removed | Unit |
| B7 | The kind of link is the page's text | Chromium's grammar (letters, digits, `+-.`), cut to 32 characters | Unit |
| B8 | On plain `http:` anyone on the network can ask as the site | Only with a click or key in that document, shown with `http://`; never *Always*; same if any address on the way was `http:` | Unit, E2E |
| B9 | A typed address given a site's name, or dropped behind a page's card | *You entered this address.*, no *Always*; takes a waiting card's place; goes with the tab | E2E |
| B10 | A refused address stays (`zoommtg:x` as a tab's address; "first load pending") | The tab keeps the address of the page that's there; an agent's tab stops waiting, with the refusal said | Unit, E2E |

## C. Kinds of link

Refused in the first release, and never asked about, on every system (a list per system would miss a file share that works on another):

| Why | Kinds |
|---|---|
| The browser's own, another browser, a page in disguise | `microsoft-edge…`, `http`, `https`, `ws`, `wss`, `file`, `filesystem`, `data`, `blob`, `about`, `javascript`, `vbscript`, `view-source`, `chrome*`, `devtools`, `edge`, `msedge…`, `firefox…`, `x-safari-…`, `local+…`, `chord*`, `jar`, `res`, `mk`, `ie.*` |
| Files, and other computers' files (a share sends the sign-in too) | `smb`, `cifs`, `afp`, `nfs`, `dav`, `davs`, `dav+sd`, `davs+sd`, `webdav`, `webdavs`, `ftp`, `ftps`, `sftp`, `fish`, `admin`, `disk`, `disks`, `search`, `search-ms`, `shell`, `explorer.…`, `trash`, `ms-its`, `its`, `mhtml` |
| System tools with a history of running things | `ms-msdt`, `ms-officecmd`, `ms-help`, `hcp`, `ms-appinstaller`, `ms-cxh…`, `applescript`, `x-man-page`, `man`, `info`, `help`, `ghelp`, `x-help…`, `shortcuts`, `apt`, `apt+…`, `appstream`, `snap`, `flatpak…`, `itms-services`, `jnlp`, `jnlps`, `vnd.ms.radio` |
| A card naming only the app says too little: the address holds the rest | `ssh`, `telnet`, `rlogin`, `tn3270`, `ldap`, `ldaps`, `rdp`, `vnc`, `tel`, `sms`, `smsto`, `mms`, `callto`, `facetime…`, and Office's (`ms-word`, `ms-excel` and the like, `onenote…`) |
| Added by a system over time | any other `ms-…` **but `ms-teams`**, and any `x-apple…` |
| Not in use | `nntp`, `news`, `snews` |
| A drive letter on Windows | any kind of one letter |

| | Risk | Stop | Test |
|---|---|---|---|
| C1 | One that harms isn't in the list | Every other kind asks and names the app; Chromium's list copied beside ours, with its version, re-read on an Electron update | Unit: the copy is all in ours |
| C2 | `ms-teams` let through where other `ms-…` aren't | It's a meeting's; it asks as any app does | Unit |
| C3 | Written otherwise: `SHELL:`, spaces, a tab inside | The kind is read as Chromium reads it, in one place (`address-kind.ts`) | Unit |
| C4 | The list is right, the app is the danger | The person chose that app and sees its name; a limit, as in Chrome | None |

## D. The address

| | Risk | Stop | Test |
|---|---|---|---|
| D1 | Quotes or spaces break out of the program's command | Escaped as Chromium does, by Chord, on every system (`shell.openExternal` doesn't on Linux); one argument, no shell | Unit; E2E reads what the program got |
| D2 | What's opened isn't what was judged | Escaped, judged, then kept; nothing parsed again | Unit |
| D3 | A mail link attaches a file (`attach=`), or ends a field where Thunderbird starts | **Only known fields stay** (`to`, `cc`, `bcc`, `subject`, `body`, `in-reply-to`, `references`), with quotes, semicolons, `?` and commas escaped; on Linux `xdg-open` | Unit; E2E reads what the program got |
| D4 | Too long: cut short, or refused with an error | Over 2,048 characters on Windows or 32,768 elsewhere: not opened; judged after escaping | Unit |
| D5 | A zero character, or a line break into a log | Escaped (D1); the address is never logged | Unit |

## E. Wearing the person down

| | Risk | Stop | Test |
|---|---|---|---|
| E1 | A card after *Not now*, again, or the same by another kind (`zoommtg:`, then `zoomus:`) | **That app** stays quiet for the document, whatever the site. Only a press down counts; reloads, redirects give no other | Simulation; E2E: a page that reloads itself |
| E1a | A click on A counts for the next page: a link to B asks "with a click", then again without | A gesture belongs to the document it was in; goes as the main frame commits another; B has the one ask that click gave | Simulation, E2E |
| E1b | A key that wasn't for the page gives an ask | Only a key the page gets: not a lone modifier, Escape, a held key or a Chord shortcut | Unit |
| E2 | Many tabs, each with its ask | Popups counted (#621); a tab a page opened shares its opener's ask until the person clicks in it | Unit, simulation, E2E |
| E3 | A hidden frame of another site keeps trying until a click | Refused (B2); Chord can't know whose click it was | E2E: the retrying frame |
| E4 | *No app opens this link* pestering, with made-up kinds | One such card per document; sixteen kinds looked up between two clicks | Simulation, unit |
| E5 | A background tab's card comes up as the person switches to it | One, for a page still there, not after 5 minutes; buttons wait (A3) | Simulation, E2E |
| E6 | *Always*, then the page opens the app without end | *Always* skips the card, not the limits | E2E |

## F. Agents and the assistant

| | Risk | Stop | Test |
|---|---|---|---|
| F1 | An agent's tab opens a program | Refused first, *Always* too; the agent is told, as of a window it opened | E2E |
| F2 | The assistant's click in the person's tab opens one | Refused during the click and 6 s after (S18, A6), and said in the chat; *Always* too; its input is never a gesture | E2E |
| F3 | A card is up as the assistant starts acting | It can't reach Chord's card; *Open* still needs the person | Unit |

## G. What it gives away

| | Risk | Stop | Test |
|---|---|---|---|
| G1 | A page learns which apps are installed | Electron's answer is no, at once, every time; lost focus after a yes is a limit | E2E: same timing with and without an app |
| G2 | A private window's *Always* is kept, or uses a saved one | Its own, in memory, gone with the window; never reads the saved ones | E2E |
| G3 | *Always* goes to another computer | Not synced or exported | Unit |
| G4 | *Always* for a site over plain `http:` | Only `https:` and this computer's own `localhost` | Unit |

## H. Not getting in the way

| | Risk | Stop | Test |
|---|---|---|---|
| H1 | Looking up the app holds Chord up (132 to 176 ms on Linux) | Only once a page asked and may; on Linux in its own process (`xdg-mime`), 3 s at most | Unit |
| H2 | The icon is slow (1.1 s on macOS) or missing (Linux fails the call) | The card doesn't wait for it | Unit |
| H3 | Windows opens a box for a link with no app, or reads `name.ext:x` as a path | The name is looked up first; no name: never opened | E2E on Windows, with such a file |
| H4 | The app went, or another took the kind, between card and yes | Looked up again on the yes; else not opened, and *Chord couldn't open Zoom.* On Linux a failing app says nothing: a limit | Unit |
| H4a | Which app has it can't be told (no `xdg-mime`, or too slow) | No card for a page's link; for an address the person entered, a toast | Unit |
| H5 | Chord in a package that can't see the apps (Flatpak) | Not supported yet | None |

## Limits, said plainly

- Chord can't judge what a program does with its address; it shows whose link it is and which app would open.
- After a yes, a page can guess from lost focus that an app opened.
- An extension's script in a page asks as that page's site.
- A PDF's links and links in another site's frame do nothing at first, as today.
- Another site's frame can keep the one hidden page a tab may have for 2 s, as often as the popup cap lets it.
- On Linux, an app that's gone, or that fails to start, says nothing.
