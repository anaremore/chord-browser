# S11: Ad and tracker blocking

**Result: both ways work, and they block the same requests.** Neither alone covers what D5 asks for, so Chord uses both:

- **Chords' sessions:** EasyList and EasyPrivacy as `declarativeNetRequest` rules, in an extension of Chord's own. Chromium matches every request in its own code; main runs no JavaScript per request, and other extensions keep working.
- **Private windows:** Ghostery's engine, through one `onBeforeRequest` dispatcher per session, with the engine in a worker thread rather than in main. Electron loads no extension into an in-memory session, so the rules can't reach them.
- **Element hiding, everywhere:** the engine's `display: none` rules for each page's site, applied by main with `insertCSS`. No script goes into any page.
- **Safe Browsing is separate.** It has its own lists and its own worker (ARCHITECTURE.md [§14.5](../../ARCHITECTURE.md#145-safe-browsing)), and doesn't share the blocker's engine or rules.

Built 2026-10-24 (ARCHITECTURE.md §9, D5 "As built").

## Why not one of them alone

**Engine on `webRequest` everywhere breaks extensions.** Electron sends a session with any `session.webRequest` listener through its own proxy. From then on, the extensions' `chrome.webRequest` listeners and their `declarativeNetRequest` rules no longer apply to that session ([electron_browser_client.cc @ v45.0.0](https://github.com/electron/electron/blob/v45.0.0/shell/browser/electron_browser_client.cc)). An ad-blocking extension would stop blocking in that chord. The engine also costs main more: a 12.7 ms task to load it, 7 MB more of main's heap, and cold matches up to 0.6 ms.

**Rules alone** can't reach private windows, can't hide elements, and their per-site switch, as Chrome writes it, doesn't work in Electron (below).

## The numbers

Electron 45.0.0 on Linux x64, in the E2E container, with EasyList and EasyPrivacy from 2026-10-24. The fixture is a heavy news-style article of **368 requests** when nothing is blocked, with a full ad and tracking stack, every host served locally with a fixed delay. Each mode ran in a fresh profile, 15 measured loads, three rounds, and the table gives the median.

| Per page load | No blocking | (a) engine in main | (a′) engine in a worker | (b) rules |
|---|---|---|---|---|
| Requests that reached the server | 357 | 163 | 163 | 163 |
| Main thread CPU, ms | 201 | 173 | 162 | **156** |
| JavaScript in the request listener | — | 3.2 ms | 2.1 ms | **none** |
| Event-loop delay p99, ms | 2.6 | 1.8 | 1.8 | 1.8 |
| Browser process memory, MB | 188 | 198 | 203 (the worker) | **188** |

- **Agreement:** on the first load, the hosts that got through under (a) and (b) are identical, request for request.
- **Blocking saves main more than it costs:** with nothing blocked, main does about 45 ms more per page, handling twice the requests.

**Starting up:** (a) deserializes 4.3 MB in one 12.7 ms task on main, so (a′) moves it to the worker. (b) turns its rulesets on once per profile (22 ms of main's CPU in small pieces); later launches keep them at no measurable cost.

**The lists** compile at build time to about 12,900 rules, under Chromium's 30,000 per extension. Filters that differ only in their host share a rule.

## What the extension's rules do in Electron 45

- **Rulesets** the manifest enables are off at load. Once the extension turns them on, Chromium keeps them across launches.
- **A list update in place fails** (Chromium checks the new files against the old checksums). What works: remove the extension, rewrite the rules, delete Chromium's index, load it, and turn the rulesets on. That's about 0.4 s without blocking, with the new rules applying after a relaunch too.
- **Removing the extension** stops all blocking in that session at once; loading it again brings back its rulesets and dynamic rules.
- **Per-site exceptions:** `allowAllRequests`, which is how Chrome turns a site off, **doesn't work** in Electron: it never attaches Chromium's per-frame helper that records the decision. An `allow` rule with **`topDomains`** works, from the page and from third-party frames on it, because Chromium finds a request's top-level frame from its frame host. Chord uses it for the sites you turn off.
- **The control page:** main runs those calls in an empty page of the extension's own, opened for a change and closed after. No preload or IPC is involved, and nothing runs in the extension otherwise.

## What each can do

| | (a) engine via `webRequest` | (b) `declarativeNetRequest` rules |
|---|---|---|
| Private windows | ✅ | ✗ no extension loads in an in-memory session |
| Chords where extensions run | ✗ switches off extensions' `webRequest` and DNR in that session | ✅ beside them |
| Element hiding | ✅ from the engine, applied by main | ✗ |
| A site turned off | ✅ in the listener | ✅ `allow` + `topDomains` |
| `$redirect` / `$rewrite` | blocks | blocks |
| `$csp`, popups | ✗ | ✗ |
| Main's work per request | 8–15 µs of JavaScript, plus Electron's marshalling | none |

## Decision

1. **Chords: (b).** It costs main nothing per request, and leaves extensions alone.
2. **Private windows: (a), with the engine in a worker (a′).** The one place nothing else can do the job, and the session has no extensions to break. In a worker, main's CPU per page was no higher.
3. **Element hiding: the engine, for every page.** The same worker answers each page's site with `display: none` rules, filtered again in the worker so nothing else can get through (no other declaration, at-rule, comment or `url(`). Main inserts them as a user stylesheet. Generic rules indexed by class and id need the page's DOM, which would mean a script in the page: not done.
4. **Lists:** compiled at build time from copies in the repository (`apps/desktop/build/ad-blocking`, refreshed with `pnpm --filter @chord/desktop lists`), refreshed when they say they expire (4 days), and compiled in a short-lived worker, never on main.
5. **No native module:** nothing here needed one.

## Limits

- ⚠ **At launch**, Chord waits for each chord's extension to load before any page does. Its rules load a moment later, about 0.2 s, so a page's first requests in that moment can get through.
- **Not covered:** generic element hiding by class and id, procedural filters and scriptlets, which all need code in pages. `$redirect` and `$rewrite` block instead of serving a stand-in. Popup filters do nothing.
- ⚠ **Measured on Linux only,** in a container, with a local page. Windows and macOS weren't measured, and neither were real sites.
- ⚠ Electron could attach the per-tab helper in a later version. If it does, `allowAllRequests` starts to work, and `topDomains` keeps working.

## Sources

- Ghostery's adblocker (MPL-2.0); EasyList and EasyPrivacy ([licence](https://easylist.to/pages/licence.html)); Chromium's `declarativeNetRequest` sources and Electron 45.0.0's extension sources.
- S9: [S9-extensions.md](S9-extensions.md).
