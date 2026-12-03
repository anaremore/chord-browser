# S22: what Electron gives for a link that opens an app

*Measured 2026-12-03 on Electron 45.6.0, in CI on Ubuntu 24.04 (x64), Windows (10.0.26100, x64) and macOS (arm64), with a
bare Electron app, hidden windows and a scheme of its own (`chordprobe:`). The probe is on the branch `spike/712-app-links`
(never merged): `zz-links-main.cjs`. "A" and "B" are two sites. Rows marked *read* are from Electron's source, not measured.*

## The request

- **One event, on all three systems:** `openExternal` in the session's permission request handler, with `externalURL`,
  `requestingUrl` and `isMainFrame`. The same cases asked on all three.
- **A link with a click, a script, a form, `meta refresh`, `window.open` and a frame's `src` all ask.** A `fetch` and an
  image don't.
- **It doesn't say whether there was a click.** Electron knows, and doesn't pass it on (*read*).
- **Nothing limits how often.** Three in a row from one load asked three times. Chrome lets one through until the person's
  next click or key (*read*).
- **The page stays** as it was, whatever the answer.

## Who asked

| Case | What the request says | Right? |
| --- | --- | --- |
| A's page, or its own frame's `src` | A, main frame | yes |
| A frame from B in A's page, itself | B, not the main frame | yes |
| That frame, through `top.location` or `window.open` (with a click) | B, not the main frame | yes |
| A `srcdoc` frame of A's | `about:srcdoc` | **no site.** `will-frame-navigate`'s initiator has the origin |
| A goes to B, and B redirects to the app link | **A, main frame** | **no.** B chose the link |
| A to A to B, and B redirects | **A, main frame** | **no** |
| A frame in A's page whose address is B's, and B redirects | **A, main frame** | **no** |
| Chord itself loads B, and B redirects | B, main frame | yes |
| Chord itself loads the app link | **the page that's there** | **no.** Nobody's page asked |
| A `data:` page | the `data:` address | no site |

- `will-redirect` comes first, with the app link's address, in every redirect case. So main can tell.
- **Sandboxed frames:** refused by Electron without `allow-popups`, `allow-top-navigation`,
  `allow-top-navigation-to-custom-protocols`, or `allow-top-navigation-by-user-activation` and a click. No request comes.
  With one of them, a frame with an opaque origin is named by its address.

## Each way in, and its events

*Measured 2026-12-03 in a second probe (the same branch), with the windows shown. The order and the frames were the same on the
three systems. "By" is the event's `initiator`. The request came 0 to 3 ms after the event before it.*

| Way in | Events, in order | The frame that goes | By |
| --- | --- | --- | --- |
| A link (click, Enter), a script, `location.replace`, a form, `meta refresh` | `did-start-navigation`, `will-frame-navigate`, `will-navigate`, request | the page | the page |
| A frame of A's with the link as its `src`, at once or set later; a frame of B's that A sends there by name | `did-start-navigation`, `will-frame-navigate`, request | the frame | **the page (A)** |
| A frame of B's, itself | the same | the frame | the frame, origin B |
| A frame with `sandbox`, at A's own address | the same | the frame | the frame, **origin `null`** (the request says A's address) |
| An `about:blank` frame that A wrote | the same | the frame | the frame, origin A (the request says `about:blank`) |
| A link to B, which redirects | the two for B's address, `will-navigate`, then **`will-redirect`** with the app link, request | the page | the page (A) |
| A frame whose address is B's, which redirects | the two for B's address, then **`will-redirect`**, request | the frame | the page (A) |

- **Someone else sends the page** (a third probe; the same on the three systems):

| Way in | The frame that goes | By | The request |
| --- | --- | --- | --- |
| A frame of B's sets `top.location`, with a click | the page (A) | **the frame, origin B** | B, not the main frame |
| The same, and the frame is removed at once (by the page, by its parent in B, or in the same script) | the page (A) | **still the frame, origin B** | B |
| Another tab (B, which opened this one) sets its `location` | the other tab's page (A) | **B's page** | B, and **it comes for B's tab**, where nothing navigated |
| The same, and B closes itself at once | the same | **still B's page** | the same |

  So the initiator was there each time. Electron's typings say it can be `null` once its frame is gone, so that's refused all the
  same.
- **Every other request had an event with the same address, in the same tab, right before it:** `will-frame-navigate`, or `will-redirect` after a
  redirect. The event has the frame and who started it, so Chord takes them from there, never from the request.
- **Two at once** came as two whole sequences, one after the other.
- On Linux, the two plain link rows (a click, Enter) are from the third probe: in the second, its first window took no input.

## Whose click it was

- Main heard each click this probe sent: `before-mouse-event` and `input-event`. Neither says which frame it was for.
- **`focusedFrame` can't tell.** A 20-pixel frame of B's that called `window.focus()` every 150 ms was the focused frame as the
  person clicked on A, on all three systems.
- **The page's own `navigator.userActivation` can't tell main.** It was right (A active, B never), but main can only read it in the
  frame's own world, where B can put another answer. Electron has no separate world for a frame.
- `sendInputEvent` gives a click to the page, never to another site's frame. So no real click in such a frame was seen.

**So Chord can't know that a click was in another site's frame.**

## Which links come through

- **Chromium stops these itself** (no request): `file:`, `javascript:`, `data:`, `blob:`, `view-source:`, `chrome:`,
  `devtools:`, `chrome-extension:`, `about:`, `ws:`, `filesystem:`.
- **These did ask, on every system:** `shell:`, `ms-msdt:`, `search-ms:`, `ms-settings:`, `vbscript:`, `res:`, `hcp:`, `afp:`,
  `smb:`, `nfs:`, `ftp:`, `ssh:`, `telnet:`, `ldap:`, `jar:`, `x-apple.systempreferences:`, and **`chord:`**. Chrome refuses
  some of them with a list of its own, which Electron doesn't have (*read*, Chromium's main on 2026-12-03): `afp`,
  `applescript`, `data`, `disk`, `disks`, `file`, `hcp`, `ie.http`, `javascript`, `mk`, `ms-help`, `nntp`, `res`, `shell`,
  `vbscript`, `view-source`, `vnd.ms.radio`.
- `a:b` asked on Linux and macOS, and not on Windows.

## Opening it

- **An answer kept for later still opens the link** after the page went on to another, and after its window closed.
- **Electron's two ways differ.** Answering yes escapes the address on every system. `shell.openExternal` escapes it on
  Windows and macOS, and **not on Linux**, where `a b"c` reached the program as it was.
- **No shell:** the program got the address as one argument, with `` ` ``, `$(`, `&` and `%PATH%` not acted on.
- **Length:**

| | 2,115 characters | 9,015 | 40,015 |
| --- | --- | --- | --- |
| Windows | whole | whole | refused: *The system cannot find the file specified* |
| macOS, Linux | whole | whole | whole |

## The app

| | Name (`getApplicationNameForProtocol`, on main's thread) | Icon (`getApplicationInfoForProtocol`) | No app for the link |
| --- | --- | --- | --- |
| Windows | under 2 ms. The program's own description (here *Node.js JavaScript Runtime*) | 24 to 128 ms, 48 px | name empty. **Opening it anyway succeeded** after 90 ms |
| macOS | 1 to 16 ms | 150 to 1,130 ms, 32 px | name empty; opening fails |
| Linux | **132 to 176 ms the first time**, then under 1 ms | 4 ms after that. **The whole call fails if the icon is missing** | name empty. **Opening it "succeeds"** |

- **On Linux the name is the desktop file's own `Name=`** (here *Chord Probe*; *read*: GLib's display name). The icon's call works there
  in 45.6, though Electron's typings say macOS and Windows only, and its path is the program's, which many apps can share.
- **The app gone since:** Windows and macOS say so when it's opened. Linux doesn't. macOS then names it *Chord Probe.app*.

## A link that wants a new tab

`window.open`, with and without a size, and `target="_blank"`. Linux and Windows; macOS isn't measured.

- **Chord's handler isn't told which frame asks.** The page Chromium makes is: its first `did-start-navigation` has the document that
  started it as its `initiator`. Right for the page's own link, `noopener`, `noreferrer`, `about:blank` first and its address after,
  another site's frame, a frame with limits (an opaque origin), and one removed at once (none).
- **It comes soon:** after 15 to 24 ms on Linux, 15 to 511 ms on a slowed one.
- **What the page that asked can do with it till it's closed** (Linux):

| | Unprotected | As built |
| --- | --- | --- |
| `open` on it | a real window each time, closed with it within about 30 ms | `null`, no window |
| `alert` on it | native windows on screen | none (`disableDialogs`) |
| `print()` on it, at once | no dialog | no dialog |
| The keyboard, after a real click on the link | not tried | stays with the page |

- **`print()` from a timer in a popup that main closes just then** can crash the page that opened it, an ordinary popup's too. It's
  Electron's, and its own process alone.

## Not measured

- Packages that keep Chord from the system (Flatpak, Snap), where it may not see the apps.
- A real click in a cross-site frame: the first probe's rows used a script with a user gesture.
- macOS taking the kinds of link of an app that was only unpacked in Downloads (published, not tried here).
- Windows reading an unregistered `name.ext:x` as a file's path (from memory, not tried).
- Real apps (Zoom, Slack, Teams): no runner has them.
- What Windows showed when there was no app. Nobody can look at a runner's screen.
