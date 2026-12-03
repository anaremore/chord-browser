# S22: threat checklist

*For review before any code. Each row: what could go wrong, what stops it, and the test. "Measured" is in
[evidence.md](evidence.md). Everything else is a design, not built.*

**Who we defend against:** a website, an ad's frame in it, a site it redirects to, an extension, and an agent or the
assistant acting in a page. **What they'd want:** to open a program the person didn't choose, to open the right program with
an address that harms, or to wear the person down until they click.

## A. Opening what the person didn't choose

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| A1 | A yes given for one page opens a link from a page that's gone (measured: Electron does that) | Electron's request is always refused at once. Chord opens it itself, and only if the document that asked is still the tab's, its window is open and the card is the one shown | E2E: the page goes on, the tab closes, the window closes, then *Open* |
| A2 | Two requests, and *Open Zoom* opens the other one | The card has an ID and one address, kept in main. The renderer sends the ID and the box, never an address | unit |
| A3 | A click meant for the page lands on the card as it appears | The card's buttons do nothing for its first 500 ms, it never takes the focus, and Enter in the page isn't the card's | E2E: a click and Enter right as it comes |
| A4 | The page draws over the card, or is fullscreen and draws a fake one | The card is in Chord's own view, over the page. In a page's fullscreen, it waits until that ends | E2E |
| A5 | The system's app for the kind of link changed after *Always* (another program took `zoommtg:`) | *Always* is for that app too (its name and path). Another app: the card again, with its name | unit, E2E |
| A6 | Chord itself is the app (`chord:`, `http:` where it's the default browser): a loop, or Chord's own pages | `chord:` is never opened, nor a link whose app is Chord | unit |

## B. The wrong name on the card

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| B1 | **A redirect:** A links to B, B redirects to the link. Electron says A (measured). B would use the person's trust in A, or A's *Always* | Chord follows `will-redirect`: the site named is the last one that redirected. *Always* is used and offered only if every address on the way was that site's | E2E: the three redirect rows of the evidence |
| B2 | **A frame's redirect** is said to be the page's, main frame (measured) | The same, by frame: named as the frame's site, and so without *Always* and only with a click | E2E |
| B3 | Chord loading an address for something else (an extension's `tabs.update`, a link route, the assistant) is taken for the page's (measured) | No loader of Chord's takes an address that isn't the web's or Chord's own. A request with no navigation of the page's own behind it is refused | unit for each loader |
| B4 | No site at all: `about:srcdoc`, `data:`, an opaque frame | The origin of the frame that started it. Not `http:` or `https:`: refused | unit |
| B5 | A site's name that looks like another, or is long enough to hide its end | The same name as the permission card's, with the same rules | unit, with its cases |
| B6 | The app's name is the system's text: long, or with characters that turn it around | Cut to 60 characters, control and direction characters taken out, shown in its own direction | unit |
| B7 | The kind of link is the page's text (*No app opens this link*) | Chromium's grammar (letters, digits, `+-.`), cut to 32 characters | unit |

## C. Kinds of link

Never opened and never asked about, on every system (a list for each system would miss a file share that works on another):

| Why | Kinds |
| --- | --- |
| The browser's own, or a page in disguise | `http`, `https`, `ws`, `wss`, `file`, `filesystem`, `data`, `blob`, `about`, `javascript`, `vbscript`, `view-source`, `chrome*`, `devtools`, `edge`, `chord*`, `jar`, `res`, `mk`, `ie.*` (anything of that form) |
| Files, and other computers' files (a share also sends the person's Windows sign-in) | `smb`, `cifs`, `afp`, `nfs`, `dav`, `davs`, `disk`, `disks`, `search`, `search-ms`, `shell`, `trash`, `ms-its`, `its`, `mhtml` |
| System tools with a history of running things | `ms-msdt`, `ms-officecmd`, `ms-help`, `hcp`, `ms-appinstaller`, `ms-cxh`, `ms-cxh-full`, `applescript`, `x-man-page`, `jnlp`, `jnlps`, `vnd.ms.radio` |
| Not in use, and an old client's problem | `nntp`, `news`, `snews` |
| A drive letter on Windows | any kind of one letter |

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| C1 | One that harms isn't in the list | Every other kind asks, every time, and names the app. The list is in one file, with a reason for each. Chromium's own is checked against it at each Electron update | unit: Chromium's list is in ours |
| C2 | One that runs something with one yes: `ssh`, `telnet`, `shortcuts`, `ms-settings`, `x-apple.systempreferences`, `apt` | These ask with a click only, and *Always* is never offered | unit |
| C3 | Written otherwise: `SHELL:`, spaces, a tab inside | Chromium's parsed address, in lower case, is what's judged and what's opened | unit |
| C4 | The list is right and the app is the danger (a program that runs its address) | The person chose that app and sees its name. A limit, as in Chrome | none |

## D. The address

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| D1 | Quotes or spaces break out of the program's command | Escaped as Chromium does, by Chord, on every system: `shell.openExternal` doesn't on Linux (measured). One argument, no shell | unit; E2E that reads what the program got, on each system |
| D2 | What's opened isn't what was judged | Escaped first, then judged, then kept. Nothing is parsed again after | unit |
| D3 | `mailto:` with `attach=`: some mail programs on Linux would attach a file of the person's | `attach` and `attachment` are taken out of a `mailto:` | unit |
| D4 | Too long: cut short, or refused with an error | Over 2,048 characters on Windows (the issue; 9,015 did work) or 32,768 elsewhere: not opened. Judged after escaping | unit |
| D5 | A zero character, or a line break into a log or a file | Escaped (D1). The address is never logged | unit |

## E. Wearing the person down

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| E1 | A card after *Not now*, again and again | One ask for each click or key, and one without, until the next click or key in that tab. Reloading, redirecting or going on gives no other | E2E: a page that reloads itself |
| E2 | Many tabs, each with its one | Popups are counted already (#621). A tab a page opened by itself shares its opener's one ask | unit |
| E3 | Many frames | A frame from another site needs a click. The page's own frames share the page's one | unit |
| E4 | *No app opens this link* as the way to pester | The same limits: it's the same card | unit |
| E5 | A background tab's card comes up as the person switches to it | One, for a page that's still there. Its buttons wait too (A3) | E2E |
| E6 | *Always*, then the page opens the app without end | *Always* skips the card, not the limits | E2E |

## F. Agents and the assistant

| | What could go wrong | What stops it | Test |
| --- | --- | --- | --- |
| F1 | An agent's tab opens a program | Refused first, before anything else is looked at, *Always* too | E2E |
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
| H1 | Looking up the app holds Chord up: 132 to 176 ms the first time on Linux (measured) | Only once a page has asked and may. To look at in slice 2: away from main's thread | measured |
| H2 | The icon is slow (1.1 s on macOS) or missing (Linux fails the whole call) | The card doesn't wait for it | unit |
| H3 | Windows opens a box of its own for a link with no app | The name is looked up first. No name: never opened | E2E on Windows |
| H4 | The app went away between the two | Windows and macOS say so: *No app opens this link*. Linux doesn't: a limit | E2E |
| H5 | Chord in a package that can't see the apps (Flatpak) | Not supported yet. Looked at with Flatpak itself | none |

## Limits, said plainly

- Chord can't judge what a program does with its address. It shows whose link it is and which app would open.
- After a yes, a page can guess from the lost focus that an app opened.
- On Linux, an app that's gone, or that fails to start, says nothing.
