# S22: threat checklist

*Reviewed twice, before any code; the findings are in. Each row: what could go wrong, what stops it, and the test. "Measured" is in
[evidence.md](evidence.md). Sections A to E and H are as slices 0 to 2a and 4 were built; *Always*, Peek and mini windows are still a design.*

**Who we defend against:** a website, an ad's frame in it, a site it redirects to, an extension, and an agent or the
assistant acting in a page. **What they'd want:** to open a program the person didn't choose, to open the right program with
an address that harms, or to wear the person down until they click.

## A. Opening what the person didn't choose

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| A1 | A yes given for one page opens a link from a page that's gone (measured: Electron does that) | Electron's request is always refused at once. Chord opens it itself, and only if the document that asked is still the tab's, its window is open and the card is the one shown | E2E: the page goes on, the tab closes, the window closes, then *Open* |
| A2 | Two requests, and *Open Zoom* opens the other one | The card has an ID and one address, kept in main. The renderer sends the ID and the box, never an address | unit |
| A3 | A click meant for the page lands on the card as it appears | The card's buttons do nothing for its first 500 ms, it never takes the focus, and Enter in the page isn't the card's | E2E: a click and Enter right as it comes |
| A3a | The page brings another card, or takes one away, under a click: a permission's *Allow* is where *Open* was, or the other way round | **Every card in the popover** takes no clicks for 500 ms after one came, went or moved (the window resized, Peek, a page's full screen over them), counted from when it's drawn | E2E: both cards up, one taken away by a navigation that never commits |
| A4 | The page draws over the card, or is fullscreen and draws a fake one | The card is in Chord's own view, over the page. In a page's fullscreen, it waits until that ends | E2E |
| A5 | The system's app for the kind of link changed after *Always* (another program took `zoommtg:`) | *Always* is for that app too (its name and path; on Linux two apps can share a path). Another app: the card again, with its name | unit, E2E |
| A6 | Chord itself is the app (`chord:`, `http:` where it's the default browser): a loop, or Chord's own pages | `chord:` is never opened, nor a link whose app is Chord | unit |
| A7 | On macOS, an app that was only unpacked in Downloads takes a kind of link, under a name it chose (published, not tried here) | The card still asks. *Always* is never offered or used for an app outside `/Applications`, `/System/Applications` and the person's own Applications. Its path comes late (up to 1.1 s): no box, and nothing opened by *Always*, before it's checked | unit |
| A8 | A site with *Always* is taken over, and opens the app unseen | Each time, a toast: *Opened Zoom · Stop always*. From a background tab it waits, as the card does | E2E |

## B. The wrong name on the card

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| B1 | **A redirect:** A links to B, B redirects to the link. Electron says A (measured). B would use the person's trust in A, or A's *Always* | The site named is the last one that redirected, from `will-redirect`. *Always* only if who started it, the page and every address on the way are that origin. So a site that links to A's redirector, or frames it, never spends A's *Always* | unit, from the evidence's rows; E2E for each redirect row |
| B1a | A redirect that began with Chord's own load (a bookmark, a typed `https:` address, a restored tab) | Refused in the first release: nobody's page asked | unit |
| B2 | **A frame of another origin** asks, or is redirected: named as the page (measured) | Refused in the first release. Who asked is the navigation event's **initiator**, never the frame that goes, and never the request's word | unit, E2E: the rows of *Each way in* |
| B2b | **That frame sends the whole page** (`top.location = 'zoommtg:x'`): the frame that goes is the page. Or another tab does (`w.location`). It would have the page's name, click and *Always* | The same rule: the initiator isn't the page's origin, so it's refused. **No initiator** (the frame was removed at once, the other tab closed): refused | unit, E2E: the three rows |
| B2a | `window.open` and `target="_blank"`: the handler gets no frame, and `noreferrer` takes the referrer | The page Chromium makes for it says who started it (its first navigation's initiator), and is closed, never shown. Then the same rules as any link. Before a real window is allowed, so none is left, with a size or not. From Peek, a mini window or a popup: refused | unit, E2E |
| B2c | That hidden page is a way to something else: windows, dialogs, sound, or out of the assistant's sight | It opens nothing, shows no dialog and is muted. One at a time for a page, within the popup cap, only while the page itself could ask, and 2 s at most. It's of its opener's group for the assistant, whatever the page does to its `opener` | unit, E2E: the rows fail without each of the first two |
| B3 | Chord loading an address for something else (an extension's `tabs.update`, a link route, a restored tab, a bookmark, sync, the assistant) is taken for the page's (measured) | **One gate in every loader** (tabs, history moves, extensions, Peek, mini windows, the command bar): only the web's addresses and Chord's own load. It lands before any request is honoured. And a request with no navigation event of a page's own right before it, in the same tab, is refused (another tab that sends this one off has its request in its own tab: measured) | a unit that finds every loader in the source (as the audit of page loads does), and one for each |
| B4 | No site: `data:`, a frame with `sandbox` at A's own address, which the request names as A (measured) | **The origin, read from the frame, never from its address.** `null`, or not `http:` or `https:`: refused | unit, E2E: the sandboxed row |
| B5 | A site's name that looks like another, or is long enough to hide its end | The same name as the permission card's, with the same rules | unit, with its cases |
| B6 | The app's name is the system's text: long, or with characters that turn it around | Cut to 60 characters, control and direction characters taken out, shown in its own direction | unit |
| B7 | The kind of link is the page's text (*No app opens this link*) | Chromium's grammar (letters, digits, `+-.`), cut to 32 characters | unit |
| B8 | On plain `http:`, anyone on the network can ask as the site, and the card would read as the real one | Only with a click or key in that document, and shown with `http://`. Never *Always*. The same when any address on the way was `http:`, so an `https:` redirector gives an `http:` page no ask without a click | unit, E2E |
| B9 | An address the person typed is given a site's name, or is dropped behind a page's card | *You entered this address.* and no *Always*. It asks like a link: a paste can be someone else's text. It takes the place of a page's waiting card, belongs to no document, and goes with the tab or a newer address. Section C applies | E2E |
| B10 | An address that's refused before it loads (the loader gate, #749) stays behind: an existing tab sent to `zoommtg:x` keeps that as its saved address while the old page is still there, and an agent's tab whose first address is refused stays "first load pending", so its tool calls wait | In 2a: the tab keeps the address of the page that's there, and an agent's tab stops waiting, with the refusal said | unit, E2E |

## C. Kinds of link

Refused in the first release, and never asked about, on every system (a list for each system would miss a file share that works on another):

| Why | Kinds |
| --- | --- |
| The browser's own, another browser, or a page in disguise | `microsoft-edge…`, `http`, `https`, `ws`, `wss`, `file`, `filesystem`, `data`, `blob`, `about`, `javascript`, `vbscript`, `view-source`, `chrome*`, `devtools`, `edge`, `msedge…`, `firefox…`, `x-safari-…`, `local+…`, `chord*`, `jar`, `res`, `mk`, `ie.*` (anything of that form) |
| Files, and other computers' files (a share also sends the person's Windows sign-in) | `smb`, `cifs`, `afp`, `nfs`, `dav`, `davs`, `dav+sd`, `davs+sd`, `webdav`, `webdavs`, `ftp`, `ftps`, `sftp`, `fish`, `admin`, `disk`, `disks`, `search`, `search-ms`, `shell`, `explorer.…`, `trash`, `ms-its`, `its`, `mhtml` |
| System tools with a history of running things | `ms-msdt`, `ms-officecmd`, `ms-help`, `hcp`, `ms-appinstaller`, `ms-cxh…`, `applescript`, `x-man-page`, `man`, `info`, `help`, `ghelp`, `x-help…`, `shortcuts`, `apt`, `apt+…`, `appstream`, `snap`, `flatpak…`, `itms-services`, `jnlp`, `jnlps`, `vnd.ms.radio` |
| Say nothing on a card that only names the app: what they reach is in the address | `ssh`, `telnet`, `rlogin`, `tn3270`, `ldap`, `ldaps`, `rdp`, `vnc`, `tel`, `sms`, `smsto`, `mms`, `callto`, `facetime…`, and Office's (`ms-word`, `ms-excel` and the like, `onenote…`: they open a file from elsewhere) |
| Everything else a system adds over time | any other `ms-…` **but `ms-teams`**, and any `x-apple…` |
| Not in use, and an old client's problem | `nntp`, `news`, `snews` |
| A drive letter on Windows | any kind of one letter |

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| C1 | One that harms isn't in the list | Every other kind asks and names the app. Chromium's own list is copied beside ours, with its version; the person doing an Electron update reads it again (a line in the update's checklist) | unit: the copy is all in ours |
| C2 | `ms-teams` is let through where other `ms-…` are not | It's a meeting's. It asks as any app does | unit |
| C3 | Written otherwise: `SHELL:`, spaces, a tab inside | The kind is read as Chromium reads it, in one place (`address-kind.ts`), never by whether Node can read the rest: Chromium takes `steam://a<b` as it is. What's judged is what's opened | unit |
| C4 | The list is right and the app is the danger (a program that runs its address) | The person chose that app and sees its name. A limit, as in Chrome | none |

## D. The address

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| D1 | Quotes or spaces break out of the program's command | Escaped as Chromium does, by Chord, on every system: `shell.openExternal` doesn't on Linux (measured). One argument, no shell. Escaping twice is the same as once: Electron does it again on Windows and macOS | unit, with that property; E2E that reads what the program got, on each system |
| D2 | What's opened isn't what was judged | Escaped first, then judged, then kept. Nothing is parsed again after | unit |
| D3 | A mail link puts one of the person's files in the message: `attach=` (Evolution and others), or words that end a field where the system starts Thunderbird with `to='…',subject=…` (`xdg-email`, which Electron opens mail links with) | **Only the known fields stay** (`to`, `cc`, `bcc`, `subject`, `body`, `in-reply-to`, `references`), with quotes, semicolons, further question marks and, outside the people's, commas escaped, and no quote at the end of a person's address (Xfce reads the escapes before it starts Thunderbird). On Linux it's opened with `xdg-open`, as every other kind: whole, and by the app the card names | unit; E2E that reads what the program got |
| D4 | Too long: cut short, or refused with an error | Over 2,048 characters on Windows (the issue; 9,015 did work) or 32,768 elsewhere: not opened. Judged after escaping | unit |
| D5 | A zero character, or a line break into a log or a file | Escaped (D1). The address is never logged | unit |

## E. Wearing the person down

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| E1 | A card after *Not now*, again and again, or the same one by another kind of link (`zoommtg:`, then `zoomus:`) | That **app** stays quiet for the document, clicks or not, whichever site the link is sent through. Otherwise one ask in all for each click or key, until the person's next. Only a press down counts, so a click is one. Reloading, redirecting or going on gives no other | the simulation; E2E: a page that reloads itself |
| E1a | A click on A counts for the page that comes next: a link to B, and B asks "with a click", then once more without | A gesture belongs to the document it was in, and goes as the main frame commits another. B has the one ask that click gave, as any `https:` page, and no more | the simulation, E2E |
| E1b | A key that wasn't for the page gives an ask | A key going down that the page gets. Not a lone modifier, Escape, a key held down or a shortcut of Chord's | unit |
| E2 | Many tabs, each with its one | Popups are counted already (#621). A tab a page opened, with a click or not, shares its opener's one ask, until the person clicks in it | unit, the simulation, E2E |
| E3 | A hidden frame of another site keeps trying, until the person clicks anywhere | Refused (B2). Chord can't know whose click it was: such a frame can take the focus (measured) | E2E: the retrying frame |
| E4 | *No app opens this link* as the way to pester, with made-up kinds (`a1:`, `a2:`) | One such card in a document, and the same limits. Sixteen kinds are looked up between two clicks, no more | the simulation, unit |
| E5 | A background tab's card comes up as the person switches to it | One, for a page that's still there, and not after 5 minutes. Its buttons wait too (A3) | the simulation, E2E |
| E6 | *Always*, then the page opens the app without end | *Always* skips the card, not the limits | E2E |

## F. Agents and the assistant

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| F1 | An agent's tab opens a program | Refused first, before anything else is looked at, *Always* too. The agent is told, as it is of a window it opened (today it hears nothing) | E2E |
| F2 | The assistant's click in the person's tab opens one | Refused during the click and 6 s after (S18, A6), and said in the chat, as today. *Always* too. Its input is never a gesture | E2E: the rows there are, plus *Always* |
| F3 | A card is up as the assistant starts acting | It can't reach Chord's card. *Open* still needs the person | unit |

## G. What it gives away

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| G1 | A page learns which apps are installed | Electron's answer is no, at once, every time. The page can still notice that it lost the focus as an app opened, after a yes: a limit, as in Chrome | E2E: same timing with and without an app |
| G2 | A private window's *Always* is kept, or it uses a saved one | Its own, in memory, gone with the window, as its permissions. It never reads the saved ones | E2E |
| G3 | *Always* goes to another computer | Not synced and not exported: the apps are this computer's | unit |
| G4 | *Always* for a site over plain `http:`, which anyone on the network can be | Offered only for `https:`, and this computer's own `localhost` | unit |

## H. Not getting in the way

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| H1 | Looking up the app holds Chord up: 132 to 176 ms the first time on Linux (measured) | Only once a page has asked and may, and on Linux in a process of its own (`xdg-mime`), for 3 s at most | unit |
| H2 | The icon is slow (1.1 s on macOS) or missing (Linux fails the whole call) | The card doesn't wait for it | unit |
| H3 | Windows opens a box of its own for a link with no app, or reads an unregistered `name.ext:x` as a file's path (from memory, not tried) | The name is looked up first. No name: never opened | E2E on Windows, with such a file there |
| H4 | The app went away, or another took the kind, between the card and the yes | Looked up again on the yes. Not the one on the card: not opened, and *Chord couldn't open Zoom.* An app that fails after that says nothing on Linux: a limit | unit |
| H4a | Which app has it can't be told (no `xdg-mime`, or too slow) | No card for a page's link, since *No app opens this link* may not be true. For an address the person entered, a toast | unit |
| H5 | Chord in a package that can't see the apps (Flatpak) | Not supported yet. Looked at with Flatpak itself | none |

## Limits, said plainly

- Chord can't judge what a program does with its address. It shows whose link it is and which app would open.
- After a yes, a page can guess from the lost focus that an app opened.
- An extension's script in a page asks as that page's site.
- A PDF's links and links in another site's frame do nothing at first, as today.
- Another site's frame can keep the one hidden page a tab may have for 2 s, as often as the popup cap lets it.
- On Linux, an app that's gone, or that fails to start, says nothing.
