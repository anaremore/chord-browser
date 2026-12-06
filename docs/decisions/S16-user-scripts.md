# S16: User scripts (Tampermonkey)

*2026-10-25 · ROADMAP.md, Later · nothing is built yet.*

**Decided 2026-11-15 by the maintainer: (d), upstream first.** Turn Chromium's userScripts implementation on in Electron, then use it in Chord. If Electron says no, or the patch isn't merged by mid-December, build (b) in Chord instead.

**In short.** In Manifest V3, Tampermonkey runs your scripts through `chrome.userScripts`. Chord doesn't bind that API, so Tampermonkey says "Please enable the `Allow User Scripts` extension setting" and nothing runs.

- **Electron ships Chromium's implementation, switched off.** It registers the functions, but never supplies the availability check or a way to set an extension's *Allow* switch. A store for registered scripts arrived 2026-10-23 (electron/electron#55155). The gaps are asked upstream in [electron/electron#55337](https://github.com/electron/electron/issues/55337).
- **Tampermonkey 5.5.1 uses part of the API:** `register`, `unregister`, `getScripts`, `configureWorld` (with messaging), and the `onUserScriptMessage` and `onUserScriptConnect` events. It never calls `execute`.
- **(d) costs nothing per navigation.** Chromium keeps one copy of the scripts per renderer process. Chord's own way (§2) copies the code into every matching frame.
- **Recommendation: (d),** time-boxed, with (b) as the fallback.

---

## 1. What Tampermonkey needs

- **The `USER_SCRIPT` world** is an isolated world per extension, exempt from the page's CSP and invisible to the page and to other extensions. Its CSP is whatever `configureWorld` sets.
- **Messaging is off by default.** With it on, the world gets `runtime.sendMessage`, `connect`, `onMessage`, `onConnect` and `lastError`, and its messages reach the extension on the `onUserScriptMessage` and `onUserScriptConnect` events.
- **Matching** is `matches` *or* `includeGlobs`, minus the exclusions. That's an OR, unlike content scripts.
- **Its two modes:** the default registers two scripts at `document_start` in every frame (about 95 KB together); the dynamic mode registers each of your scripts on its own, from `@match`, `@include`, `@exclude` and `@noframes`.
- **Its notice** asks you to turn on *Allow User Scripts* (Chrome 138+) and checks again every few seconds.
- **The switch** is per extension. While it's off, `chrome.userScripts` is undefined and registered scripts stop injecting, but stay registered.

**GM functions and where Chord stands:**

| Function | Chrome APIs | In Chord today |
|---|---|---|
| `GM_xmlhttpRequest`, `@connect` | `fetch`, an offscreen document, DNR session rules, `webRequest`, `cookies` | DNR, `webRequest`, `cookies` ✓; `chrome.offscreen` ⚠ untested |
| `GM_setValue`, `GM_getValue` | `storage.local`, a port per frame | `storage.local` ✓; the ports are this work |
| `GM_registerMenuCommand`, `GM_openInTab`, `GM_cookie` | the popup, `contextMenus`, `tabs.create`, `cookies` | ✓ |
| `GM_notification` | `notifications` | title, text, icon; no buttons |
| `GM_download` | `downloads`, an optional permission | ✗ |
| `GM_setClipboard` | the offscreen document | ⚠ as offscreen |
| `GM_addStyle`, `GM_addElement` | the world's CSP | this work |


## 2. What Electron gives Chord, and what Chord could build

- **Electron 45.0.0 has the pieces, unbound.** The functions are registered and the manager exists. `ElectronExtensionSystem` has no delegated availability check, and nothing sets the switch. Registered scripts persist since #55155.
- **Chord's own build** would use a preload per registered script, which runs in Electron's isolated world 999 (where IPC lives), with `webFrame.executeJavaScriptInIsolatedWorld` for each world. Three limits:
  - Electron runs preloads in the main frame only, unless `nodeIntegrationInSubFrames` is set. Chord's tabs set it (#922), so a preload would run in every iframe; it decides where it acts.
  - Preload URL filters (Electron #54903, backported to 45.x in #55181) let main match each frame in C++, but they're not in 45.0.0.
  - Electron reads each matching preload from disk, hashes it and sends it with every frame commit, on main's UI thread. Apps get no shared memory, so one copy per process isn't possible.
- **Prior art:** electron-browser-shell PR #187 adds `chrome.userScripts` to the library Chord vendors. It injects through `tabs.executeScript`, doesn't guarantee `document_start`, delivers messages on `onMessage`, and keeps registrations in memory.- **Private windows** load no extensions. **Peek and mini windows** get session preloads but their messages lack `sender.tab` until adopted.

## 3. Security

User scripts are code the extension supplies, usually written by you, run on the sites it can reach. That's why Chrome puts them behind a switch.

- **A switch per extension, per profile: *Allow user scripts*.** Off by default. It appears only for extensions that ask for `userScripts`, on their row in Settings → Extensions. Its line: "Lets Tampermonkey run scripts you add to it, on the sites it can reach. A script can read and change those pages, including what you type. Takes effect on pages you open or reload." No prompt at install. Kept with the extension across updates; goes with it on removal. Turned off, the scripts stop on the next page load and stay registered.
- **Where scripts never run:**
  - Chord's own `chord://` pages (no extension can load there, S9).
  - Other extensions' pages, the PDF viewer, and `file:` pages.
  - The Chrome Web Store, which Chrome itself refuses. Chord excludes its addresses from every registration.
  - Private windows.
  - Peek and mini windows **do** run, as content scripts already do.
- **Worlds and CSP.** Each extension, and each `worldId`, gets its own world, never world 999. The world's CSP applies only to what that world does.
- **IPC.** This is a second exception to "web content gets no IPC" (ARCHITECTURE.md §8), narrower than the first: it exists only where scripts are allowed, in frames they match, and carries only that extension's messages. Main checks the sender frame, the allowance, a matching script and a size cap. Under (d), Chromium's messaging does this.
- **Not exported or synced.** Registered scripts stay with the extension (S15).

## 4. Performance

With no extension allowed, both cost nothing: no preload, no IPC.

With Tampermonkey's default mode (about 95 KB at `document_start` in every frame):

| | (d) Chromium's own | (b) Chord's own |
|---|---|---|
| Matching | in the renderer, per frame | in main, per frame commit |
| Code delivery | one read-only shared copy per renderer process | read from disk, hashed and copied into every matching frame |
| Work on main per navigation | none | ⚠ 0.1–0.3 ms per frame: 2–6 ms over a 20-frame page |
| Iframes | Chromium's own | needs `nodeIntegrationInSubFrames`, which Chord's tabs set (#922); its cost is measured (S17 M0 §5) |

**Measure either** with a 10-iframe perf case (no extensions, switch off, a 95 KB all-frames script, and 50 scripts for (b)): main's busiest task, time to `DOMContentLoaded`, and renderer memory.

## 5. Options

| | What you get | Effort ⚠ |
|---|---|---|
| **(a) The whole API, in Chord** | Tampermonkey, Violentmonkey and ScriptCat: (b), plus `MAIN` worlds, `execute`, world IDs, offscreen documents and downloads | about 5 weeks |
| **(b) Tampermonkey's subset, in Chord** | Tampermonkey's two modes: `register`, `update`, `unregister`, `getScripts`, `configureWorld` (default world only), `USER_SCRIPT` only, matching, `allFrames`, `runAt`, messaging and ports, the switch, scripts kept across restarts, iframes. Violentmonkey still fails (it needs `execute`). | about 3 weeks |
| **(c) Not building it** | Tampermonkey installs; your scripts don't run. Effects (D13) covers style-only changes. | none |
| **(d) Chromium's own, turned on in Electron** | The whole API as Chrome has it, for all three managers, with no file reads or copies on main per navigation. Electron adds the availability check and `session.extensions` methods to set and read the switch; Chord adds the switch. | Electron patch 1.5–2 weeks, including a first build on a cloud machine (about 100 GB ⚠); Chord 3–4 days |

Separate items either way: `chrome.offscreen` (about 2 days ⚠), and `downloads` with an optional-permission prompt for `GM_download`.

**Why (d), time-boxed.** It's the only way with no file reads or copies on main per navigation, and it adds the least code. Its risk is that Electron calls Chrome-extension compatibility a non-goal, though it has taken `chrome.scripting` and the preload filters this year. Ask first. If the answer is no, or the patch isn't merged by mid-December, build (b) behind `ExtensionHost`, where (d) can later replace it.

## 6. Tests

- **Fixture (planned):** an MV3 extension beside `apps/desktop/test/fixtures/extension/`, with `userScripts` and `<all_urls>`. Its worker registers a `document_start` probe, an all-frames script, an `@include`-style script with an exclusion, a script that inserts an inline `<script>` into a strict-CSP page, and a messaging script.
- **Journeys:** (1) allow, reload and check each script ran in the top frame and an iframe, the page can't see the world, and messages round-trip; turn off, and the next load runs nothing. (2) Relaunch: the first restored page runs its scripts before the worker starts. An update clears the scripts. (3) Nothing runs in a private window, the Web Store, `chord://`, a PDF, or another profile.
- **Unit tables:** matching with Chrome's rules; validation with Chromium's messages; and, for (b), preload filters and world assignment.
- **Real managers:** Violentmonkey (MIT) can run in CI as a smoke test. Tampermonkey can't (its terms don't allow redistribution), so it gets a hand checklist in `docs/testing/`, run on Windows.

## 7. Open questions

1. **(d) first, or (b) now?** I recommend (d), with (b) if it stalls by mid-December.
2. **Where would an Electron build run?** Not your PC (about 100 GB ⚠).
3. **With (b), iframes:** turn on preloads in every frame for profiles where a script manager is allowed? I recommend yes, measured first.
4. **Peek and mini windows:** run user scripts there? I recommend yes.
5. **The Web Store:** never, as in Chrome? I recommend yes.
6. **The switch only in Settings → Extensions,** with no prompt at install? I recommend yes.
7. **Tampermonkey's tests:** a hand checklist, with Violentmonkey in CI? I recommend yes.
8. **`GM_download`:** leave it out, as an item of its own? I recommend yes.

## Not verified

Electron's own `chrome.offscreen`, `alarms` and `idle`; whether Electron takes the patch and what a build costs; every cost in §4; V8's compile cache across preload contexts; `process.isMainFrame` in a sandboxed preload; which 45.x release carries the preload filters.

**Sources:** Chrome's and Chromium's userScripts docs and sources; Electron 45.0.0 and its PRs #54903 and #55181; Tampermonkey 5.5.1 (read for review only); Violentmonkey; ScriptCat; electron-browser-shell PR #187.
