# S22: what Electron gives for a link that opens an app

*Measured 2026-12-03 on Electron 45.6.0, in CI on Ubuntu 24.04, Windows (10.0.26100) and macOS (arm64), with a bare Electron app and a scheme of its own (`chordprobe:`). Probe on branch spike/712-app-links (never merged). "A" and "B" are two sites. Rows marked *read* are from Electron's or Chromium's source, not measured.*

## The request

- **One event on all three systems:** `openExternal` in the permission handler, with `externalURL`, `requestingUrl` and `isMainFrame`.
- A link with a click, a script, a form, `meta refresh`, `window.open` or a frame's `src` asks; a `fetch` and an image don't.
- It doesn't say whether there was a click (*read*), and nothing limits how often: three in a row from one load asked three times.

## Who asked

| Case | The request says | Right? |
| --- | --- | --- |
| A's page, or its own frame's `src` | A, main frame | yes |
| A frame from B in A's page, itself; or that frame via `top.location` or `window.open` (with a click) | B, not the main frame | yes |
| A `srcdoc` frame of A's | `about:srcdoc` | **no site** |
| A goes to B, which redirects to the app link; or A to A to B | **A, main frame** | **no.** B chose the link |
| A frame whose address is B's, which redirects | **A, main frame** | **no** |
| Chord itself loads B, which redirects | B, main frame | yes |
| Chord itself loads the app link | **the page that's there** | **no.** Nobody's page asked |
| A `data:` page | the `data:` address | no site |

- `will-redirect` comes first, with the app link's address, in every redirect case.
- Sandboxed frames are refused by Electron unless they allow popups or top navigation, and a click.

## Each way in

*"By" is the event's `initiator`. The request came 0 to 3 ms after the event before it.*

| Way in | The frame that goes | By |
| --- | --- | --- |
| A link, a script, `location.replace`, a form, `meta refresh` | the page | the page |
| A frame of A's with the link as its `src`; a frame of B's that A sends there | the frame | **the page (A)** |
| A frame of B's, itself | the frame | the frame, origin B |
| A `sandbox` frame at A's own address | the frame | the frame, **origin `null`** (the request says A's address) |
| A link to B, which redirects; a frame whose address is B's, which redirects | the page or frame | the page (A) |

**Someone else sends the page** (same on all three):

| Way in | By |
| --- | --- |
| A frame of B's sets `top.location`, with a click (also if the frame is removed at once) | **the frame, origin B** |
| Another tab (B, which opened this one) sets its `location` (also if B closes at once) | **B's page** |

## Whose click it was

- Main hears each click (`before-mouse-event`, `input-event`), but neither says which frame it was for.
- **`focusedFrame` can't tell:** a 20-pixel frame of B's that called `window.focus()` every 150 ms was the focused frame as the person clicked A.
- The page's `navigator.userActivation` was right, but main can read it only in the frame's own world, where B can answer differently.
- **So Chord can't know that a click was in another site's frame.**

## Which links come through

- **Chromium stops these itself** (no request): `file:`, `javascript:`, `data:`, `blob:`, `view-source:`, `chrome:`, `devtools:`, `chrome-extension:`, `about:`, `ws:`, `filesystem:`.
- **These asked, on every system:** `shell:`, `ms-msdt:`, `search-ms:`, `ms-settings:`, `vbscript:`, `res:`, `hcp:`, `afp:`, `smb:`, `nfs:`, `ftp:`, `ssh:`, `telnet:`, `ldap:`, `jar:`, `x-apple.systempreferences:`, and **`chord:`**. Chromium refuses more with a list Electron lacks (*read*).
- `a:b` asked on Linux and macOS, not on Windows.

## Opening it

- An answer kept for later still opens the link after the page went on, and after its window closed.
- Escaping: answering yes escapes the address everywhere; `shell.openExternal` escapes on Windows and macOS, **not on Linux**, where `a b"c` reached the program as it was.
- No shell: the program got the address as one argument; `` ` ``, `$(`, `&` and `%PATH%` weren't acted on.
- Length: 2,115 and 9,015 characters opened whole everywhere; 40,015 was refused on Windows.

## The app

- **Name** (`getApplicationNameForProtocol`): under 2 ms on Windows, 1 to 16 ms on macOS; on Linux 132 to 176 ms the first time, then under 1 ms. With no app, the name is empty everywhere.
- **Icon** (`getApplicationInfoForProtocol`): 24 to 128 ms on Windows; 150 to 1,130 ms on macOS; on Linux 4 ms after the first call. **On Linux the whole call fails if the icon is missing.** Its typings say macOS and Windows only.
- **No app:** on Windows, opening the link anyway succeeded after 90 ms; on macOS, opening fails; on Linux, opening "succeeds". Linux's name is the desktop file's `Name=`.
- **An app gone since:** Windows and macOS say so when opened; Linux doesn't (macOS then names it *Chord Probe.app*).

## A link that wants a new tab

`window.open` (with and without a size) and `target="_blank"`; Linux and Windows measured, macOS not.

- **Chord's handler isn't told which frame asks.** The page Chromium makes is: its first `did-start-navigation` has the starting document as `initiator`, for the page's own link, `noopener`, `noreferrer`, `about:blank`, another site's frame, an opaque-origin frame, and one removed at once.
- It comes after 15 to 24 ms on Linux, 15 to 511 ms on a slowed one.
- Until it's closed, unprotected, `open` made a real window and `alert` showed native windows; as built, `open` gives `null` and `alert` none (`disableDialogs`).
- `print()` from a timer in a popup main closes just then can crash the page that opened it: Electron's, in its own process.

## Not measured

Packages that keep Chord from the system (Flatpak, Snap); a real click in a cross-site frame (the first probe used a script with a user gesture); macOS taking kinds of an app unpacked in Downloads; Windows reading `name.ext:x` as a path (from memory); real apps (Zoom, Slack, Teams); what Windows showed with no app.
