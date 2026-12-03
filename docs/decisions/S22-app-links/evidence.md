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
| Windows | under 2 ms. The program's own description | 24 to 128 ms, 48 px | name empty. **Opening it anyway succeeded** after 90 ms |
| macOS | 1 to 16 ms | 150 to 1,130 ms, 32 px | name empty; opening fails |
| Linux | **132 to 176 ms the first time**, then under 1 ms | 4 ms after that. **The whole call fails if the icon is missing** | name empty. **Opening it "succeeds"** |

- **The app gone since:** Windows and macOS say so when it's opened. Linux doesn't. macOS then names it *Chord Probe.app*.

## Not measured

- Packages that keep Chord from the system (Flatpak, Snap), where it may not see the apps.
- A real click in a cross-site frame (the hidden windows got none): those rows used a script with a user gesture.
- Real apps (Zoom, Slack, Teams): no runner has them.
- What Windows showed when there was no app. Nobody can look at a runner's screen.
