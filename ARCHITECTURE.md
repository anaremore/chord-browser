# Chord — Architecture

Status: **draft for review** · Last updated 2026-10-22 · Companion docs: [DESIGN.md](DESIGN.md), ROADMAP.md (next step)

Chord is an open-source (MIT) desktop browser for people leaving Arc. It keeps the sidebar-first workflow and the delight, with no Chord account, no telemetry, no cloud, and no lock-in. Windows, macOS, and Linux (X11 and Wayland) are equal targets.

This file describes how Chord works today and why. Each library and version was checked against its primary source. Anything not confirmed is marked **⚠ unverified**. [§16](#16-decisions) lists the decisions that need a call.

---

## Contents

1. [Scope](#1-scope)
2. [Stack](#2-stack)
3. [Repository layout](#3-repository-layout)
4. [Process model](#4-process-model)
5. [Window composition](#5-window-composition)
6. [State model and data flow](#6-state-model-and-data-flow)
7. [Data schema](#7-data-schema)
8. [IPC contract](#8-ipc-contract)
9. [Browser engine services](#9-browser-engine-services)
10. [Command bar and search](#10-command-bar-and-search)
11. [The assistant panel](#11-the-assistant-panel)
12. [Extensions](#12-extensions)
13. [Cross-platform abstractions](#13-cross-platform-abstractions)
14. [Security, updates, and the 72-hour patch process](#14-security-updates-and-the-72-hour-patch-process)
15. [Packaging, distribution, CI, testing](#15-packaging-distribution-ci-testing)
16. [Decisions](#16-decisions)
17. [Risks](#17-risks)

---

## 1. Scope

**In scope:** vertical sidebar (pinned and Today tabs), chords with optional per-chord profiles, nestable folders, auto-archive, command bar, split view, mini window with default-browser registration, Peek, and hidden-chrome mode. Hidden chrome is a fully collapsible sidebar: every sidebar feature folds away, leaving one Dia-style bar with basic controls and a combined `domain / title` field (DESIGN.md §3.3).

Two more parts make up the product:

- **The assistant**, a right-side chat panel that can read your tabs when you let it. It uses your own Claude Code or Codex install, or a model on this computer with Ollama. It spawns nothing until you send a message ([§11](#11-the-assistant-panel)).
- **Extensions**, needed for password managers ([§12](#12-extensions)).

Never planned: Arc import, Easels, mobile, background AI of any kind, and a Chord account or server.

**Performance budgets.** These are acceptance criteria, measured as described in [§15.5](#155-testing):

| Budget | Target | How it's measured |
|---|---|---|
| Cold launch to usable window | < 1.5 s on a mid-range machine | Main's first line (`apps/desktop/src/main/perf.ts`) to the shell's first interactive paint |
| Command bar open | < 50 ms from keydown to first painted frame | Main's open request to the overlay's first `requestAnimationFrame` |
| Command bar keystroke | Results paint in the same frame for in-memory sources; within 16 ms for history and archive | `input` event to next frame |
| New tab ready to type | 0 extra frames: ⌘T opens the command bar, which is always mounted | Same as command bar |
| Shell UI frame rate | 120 fps where the display supports it, never < 60 fps | Chromium trace during scripted interactions |

**Performance rules.** Every change keeps to these. A review that finds one broken treats it as a bug.

1. **Main never does heavy or blocking work.** It routes, lays out and answers events. Anything that can take more than about a millisecond goes to a utility process or a worker thread: SQLite (chord-data, §4), PDF text, Safe Browsing's lists and hashing, ad blocking's list compiling, import parsing and sync's encryption. Synchronous file I/O on main is for startup and quit only.
2. **No per-request JavaScript where Chromium can decide alone.** A `webRequest` listener sends every request of every page through main's JavaScript thread. Use one only when nothing else can do the job. Keep its work to microseconds, filter it by URL pattern, and share one dispatcher per session. Prefer what runs in Chromium's network process, such as `declarativeNetRequest` rules.
3. **Measure before going native.** Native Node modules are a last resort. Each must be rebuilt for six targets on every Electron major, signed, and built offline for Flathub, all inside the 72-hour patch window (§14.3). If JavaScript isn't fast enough, try WebAssembly first. A native module needs a decision in §16.
4. **Small, batched IPC.** Messages carry what changed, not whole state: state patches, coalesced per animation frame in the renderers (§6.2), and layout over its own `MessagePort`. Main applies page styles itself (`insertCSS`) instead of sending them through a renderer. Bulk reads go through chord-data's own queries.
5. **Lazy by default.** Renderers load code for a panel, window or page when it's first opened. The exception is the command bar, which stays loaded so it opens at once. Hidden tabs sleep (§9), and nothing polls on a timer faster than it needs to.
6. **Budgets are tests.** `apps/desktop/test/e2e/perf.spec.ts` measures the budgets on every CI run. It enforces them on reference hardware (`CHORD_PERF_ENFORCE=1`, [docs/testing/performance.md](docs/testing/performance.md)); CI's shared machines are too noisy to fail on. Idle and warm-launch memory is held on CI to what the same runner measured before, plus a margin. A change that needs more time on a frame or at launch makes its case against a budget, not around it.

**Launch order** (`apps/desktop/src/main/index.ts`). What the first page needs comes before any window:

- chord-data reads the saved session;
- every session gets its proxy (§9, *Proxies*); main waits for any proxy still being set before extensions load or a window opens;
- every chord's session is made, with Chord's blocker extension and your extensions loaded, so the rules cover a page's first requests;
- Safe Browsing's worker reads its lists, so the first navigation is checked (§14.5);
- the app menu, for its shortcuts.

Then each window opens its shell, and its tab's page starts loading. The command bar, popover and hover preview load once the shell has painted (`deferViews` in `apps/desktop/src/main/window.ts`, at most 2 s after the shell loaded). Main serves Chord's own views through its `chord://` handler, so those views load after the shell has painted rather than competing with it. A window opened later (⌘N) loads all four at once.

Once launch is over (`apps/desktop/src/main/after-launch.ts`), unused sign-ins and their copies of the blocker extension are deleted (§7, *Profiles*), and the assistant prunes old chats and looks for Claude Code and Codex (§11.2). Later, on timers: ad blocking checks its rules and lists, Safe Browsing updates its lists, updates are checked, an import's leftover copies go, and Chord Player looks for an update.

---

## 2. Stack

| Concern | Choice | Version | Notes |
|---|---|---|---|
| Runtime | **Electron 45** (Chromium 156, Node 24, V8 15.6) | 45.4.1 | Supported lines: 45, 44, 43. Chrome's two-week releases mean each Electron major jumps four Chromium milestones. |
| Language | TypeScript, strict | **7.0.2** (pinned) | The Go-native compiler. TS 7's JS API is still `unstable/*`, so nothing in Chord imports `typescript`. `packages/chrome-extensions/build-types.mjs` finds `tsc` through the package's `bin` field. |
| UI | React 19 + React Compiler 1.0 | Compiler 1.0 | Wired through plugin-react's `reactCompilerPreset` and `@rolldown/plugin-babel`. The `compiler: true` route on `oxc-transform-react` is experimental, so it's not used. |
| Build | Vite 8 via **electron-vite 6.0** | 6.0.0 | Electron 45 downloads its binary lazily, so `apps/desktop` runs `install-electron` on postinstall to write the `path.txt` electron-vite looks for. A wrapper script clears `ELECTRON_RUN_AS_NODE`. Sandboxed preloads build as one self-contained CJS file each (`isolatedEntries`). electron-vite has one maintainer; the fallback is plain Vite configs. |
| Packaging | **electron-builder 26.18.0** (pinned) | 26.18.0 on the `v26` dist-tag | npm's `latest` tag points at an older release, so versions are pinned exactly. Config: `apps/desktop/electron-builder.config.ts` ([§15](#15-packaging-distribution-ci-testing)). |
| Widevine (Chord Player only) | **castLabs ECS** (Electron 45 with Widevine, `+wvcus` builds) | Pinned by each zip's SHA-256 in `apps/player/ecs.json` | Never Chord's own engine (D4). Only the companion app `apps/player` runs on it. A scheduled workflow opens a pull request for each newer stable build ([§9, Chord Player](#chord-player)). |
| Updates | **electron-updater 6.8.11** + Chord's Ed25519 manifest check | 6.8.11 (`v26` tag) | Signed manifests are built into v27 alpha only, so Chord verifies through a custom provider ([§14.4](#144-auto-updates)). |
| Database | **`node:sqlite`** in a utility process, with FTS5 | Node 24 | FTS5 is compiled in. A thin `Db` interface keeps the fallback, better-sqlite3 (N-API, prebuilds bundled), a cheap swap. |
| Motion | **motion** (motion.dev, MIT) | 14.6.0 | Pinned, since majors ship fast. Only the MIT core is used; no Motion+ components. |
| Drag and drop | **@dnd-kit/react** | 0.5.1 (pre-1.0) | The only option with live "make room" shifting for nested trees. Wrapped behind our `SortableTree` so churn stays contained. |
| Validation | zod | 4.6.7 | Every JSON read is parsed with zod. |
| Ordering | fractional-indexing (CC0) | 4.0.0 (ESM-only) | |
| Fuzzy match | @leeoniya/ufuzzy (MIT) | 1.0.19 | |
| Icons | lucide-react (ISC) | 1.61.0 | |
| UI typeface | **Onest** (SIL OFL), variable 100–900, `tnum` | — | See DESIGN.md §4.2. |
| Extensions | electron-chrome-extensions, the iamEvanYT fork, **vendored** as `packages/chrome-extensions` | Fork commit `25cf4d7` | Used under GPL-3.0 (decision D1). Chord's changes are listed in its `packages/chrome-extensions/CHORD-CHANGES.md`. See [§12](#12-extensions). |
| Ad blocking | **@ghostery/adblocker** (MPL-2.0) with EasyList and EasyPrivacy | 2.20.1 | Private windows' requests and every page's element hiding run in a worker thread. Chords use the same lists as `declarativeNetRequest` rules (§9). Pinned. |
| Reader view | **@mozilla/readability** (Apache-2.0) | 0.6.0 | Firefox's reader view code, run in Chord's isolated world in the page. Its output is cleaned in a worker (§9). Pinned. |
| CSS parsing (Effects) | **@csstools/css-tokenizer** and **@csstools/css-parser-algorithms** (MIT) | 4.0.2 | The CSS Syntax spec's own tokenizer and parser. Effects' sanitizer parses with them in a worker (§9). Pinned. |
| Tests | Vitest 5, Playwright `_electron` 1.64 | — | Playwright's Electron support is still experimental. See [§15.5](#155-testing). |
| Lint | **Oxlint** (standalone, `.oxlintrc.json`), stylelint 17 | Oxlint 1.93.0 (pinned) | Runs the rules ESLint ran, plus Chord's own: `consistent-type-imports`, `no-unused-vars` with `^_`, no Electron `remote` anywhere, and no Electron at all in `packages/core` and `packages/tokens`. ESLint's "every test launches Electron with `chromiumSandbox: true`" check is a unit test now (`apps/desktop/test/unit/chromium-sandbox.test.ts`). |
| Dead code | **Knip** (`knip.json`, `pnpm deadcode`) | 6.45.1 (pinned) | On demand, not in CI. Reports unused files, dependencies and exports. |
| Package manager | pnpm 10 | 10.33 | Electron packaging needs the hoisted layout (`nodeLinker: hoisted` in `pnpm-workspace.yaml`). |

---

## 3. Repository layout

The monorepo exists to enforce boundaries: `@chord/core` cannot import Electron, and renderers cannot import main.

```
chord-browser/
├─ apps/desktop/
│  ├─ src/main/                 Electron main process
│  │  ├─ app/                   lifecycle, single-instance, open-url / second-instance
│  │  ├─ windows/               WindowManager, view composition, materials
│  │  ├─ tabs/                  TabManager: WebContentsView lifecycle, navigation, sleeping
│  │  ├─ sessions/              profiles→partitions, permissions, downloads, certificates
│  │  ├─ store/                 authoritative Store (wraps @chord/core)
│  │  ├─ ipc/                   router + sender validation (one role per preload)
│  │  ├─ shortcuts/             single registry → app menu and before-input-event
│  │  ├─ platform.ts            per-OS services (§13)
│  │  ├─ updates/               electron-updater + Ed25519 manifest verification
│  │  ├─ assistant/             the assistant: CLI adapters, its chats, its scope (§11.2)
│  │  ├─ control/               the shared control layer: tools, the gate, page reading, PDFs, forms (§11.3)
│  │  ├─ agents/                outside agents (S18): the endpoint, `chord mcp`'s relay, connections (§11.3)
│  │  ├─ reader/                reader view: Readability's scripts, the view, cleaning in a worker (§9)
│  │  ├─ effects/               Effects: the service, the sanitizer and its worker (§9)
│  │  ├─ dictation/             dictation: the audio main holds, the speech engine's side (S21)
│  │  └─ pdf/                   the assistant's PDF reader: pdf.js in a utility process (§11.4)
│  ├─ src/preload/              shell.ts · overlay.ts · popover.ts · internal.ts
│  ├─ src/renderer/
│  │  ├─ shell/                 sidebar, content frame chrome, assistant panel, onboarding
│  │  ├─ overlay/               command bar, Peek chrome, split drop zones
│  │  ├─ popover/               hover previews, permission prompts
│  │  ├─ pages/                 chord://settings, chord://archive
│  │  ├─ dictation-microphone/  what runs in the microphone's view (S21)
│  │  └─ dictation-engine/      what runs in the speech engine's page (S21)
│  ├─ src/data/                 "chord-data" utility process: SQLite, search, favicons
│  ├─ src/import/               import from other browsers: a utility process per profile read (§9)
│  ├─ src/export/               Your data's export: a utility process per export (§9)
│  ├─ src/import-file/          Your data's import from a Chord file: a utility process per file (§9)
│  ├─ test/                     unit · e2e (dev build) · packaged (smoke test of a packaged build)
│  ├─ build/                    packaging resources: app icon, entitlements
│  └─ electron-builder.config.ts
├─ apps/player/                 Chord Player: the Widevine companion on castLabs ECS (§9)
├─ packages/
│  ├─ core/                     pure domain model: entities, commands, reducer, policies
│  ├─ player-protocol/          what Chord and Chord Player share: services, channel, manifests, zip format
│  ├─ ipc/                      channel contract, zod schemas, typed client and server helpers
│  ├─ data/                     the SQLite store (chord-data): schema, migrations, queries, sync
│  ├─ tokens/                   design tokens → CSS vars + TS; chord theme generator
│  └─ chrome-extensions/        the Chrome extension support library (GPL-3.0)
├─ flatpak/                     Flatpak manifest (built from source), metainfo, .desktop, build.sh (§15.1)
├─ scripts/                     asset generators, CI helpers
├─ docs/                        releasing/ (patch runbook, signing), decisions, testing notes
└─ .github/workflows/           ci.yml · release.yml · electron-watch.yml · linux-repos.yml · player.yml · player-release.yml · ecs-bump.yml · dictation-models.yml
```

---

## 4. Process model

```mermaid
flowchart LR
  subgraph Main["Main process (Node, privileged)"]
    Store[(Store<br/>@chord/core)]
    WM[WindowManager]
    TM[TabManager]
    SM[Sessions / Permissions / Downloads]
    SR[ShortcutRouter]
    UP[Updater]
  end
  subgraph Data["chord-data utilityProcess"]
    DB[(SQLite + FTS5)]
  end
  subgraph Assistant["The assistant, in main (spawns nothing until a message)"]
    PA[Provider adapters + Chord's tools]
  end
  PA -- stdio stream-json, tools on the control channel --> CC[[user's own `claude` CLI]]
  PA -- stdio JSON-RPC, tools as dynamicTools --> CX[[user's own `codex app-server`]]
  Shell[Shell renderer<br/>sidebar · assistant panel] <-- invoke + patches --> Main
  Overlay[Overlay renderer<br/>command bar · Peek chrome] <-- invoke --> Main
  Overlay <-- MessagePort --> Data
  Main <-- MessagePort --> Data
  Web[Web content renderers<br/>sandboxed, no preload] -. CDP/events only .- TM
```

| Process | Responsibilities | Why it's separate |
|---|---|---|
| **Main** | Lifecycle, windows, WebContentsView creation and placement, sessions and profiles, navigation policy, permissions, downloads, shortcuts, menus, default browser, updates. Holds the **authoritative in-memory Store**. | Owns every native object, so it never blocks: no SQLite, no search. Safe Browsing's hashing, ad blocking's compiling, reader view's cleaning and Effects' sanitizer run on worker threads of main. |
| **chord-data** (utilityProcess) | SQLite connection (WAL), migrations, write-behind persistence, history, archive, FTS5 search, favicon cache, backups. Sync's tables, and while sync is on, its worker thread ([§9, Your data: sync](#your-data-sync)). | Synchronous SQLite stays off main. A crash here doesn't take down windows: main buffers writes and respawns it. |
| **The assistant's CLIs** (the user's `claude` / `codex`, lazy) | One per active chat, at most 3. Each answers through stdio; the assistant in main answers their tool calls and streams replies to the shell. On Windows, a CLI installed only inside WSL runs through `wsl.exe` (§11.1). | The CLIs are third-party processes doing the network and model I/O. **Nothing is spawned** until a message is sent, and each is killed after 10 minutes idle. |
| **PDF reader** (utilityProcess, one per PDF read) | pdf.js turns a PDF's bytes into each page's text when the assistant reads a PDF tab (§11.4). | Parsing a file from the web is untrusted work. It stays off main, gets 30 seconds, and is thrown away after each read. |
| **Import** (utilityProcess: one to find browsers, one per profile read) | Finds other browsers' profiles, copies a profile's databases to a temp folder, reads bookmarks, open tabs and history from the copies, plans where they land, and sends history straight to chord-data over a port ([§9, Import from other browsers](#import-from-other-browsers)). | Another program's files can be large, damaged or newer than Chord knows. The process is thrown away afterwards with its copies. |
| **Export** (utilityProcess, *Chord Export*, one per export) | Reads `chord.db` through a read-only connection of its own, in one read transaction, and writes the file, encrypted if you asked ([§9, Your data: export](#your-data-export)). | Main never holds your data, and chord-data's thread, which answers searches, does nothing for it. |
| **Import from a Chord file** (utilityProcess, *Chord Import*, one per file chosen) | Reads the file in chunks (plain, or opened with the passphrase you gave, whose key it keeps only while it lives), checks every record, counts it against what's here over a read-only connection, plans the merge, and sends history and the assistant's chats to chord-data over a port ([§9, Your data: import](#your-data-import)). | A file from elsewhere is untrusted and can be 2 GB. Parsing it stays off main, it never sits anywhere whole, and the process is thrown away, with the key, once the file is imported or let go. |
| **Shell renderer** (1 per window) | React UI: sidebar, content-frame shadows and placeholders, Win/Linux top strip, assistant panel, toasts, onboarding. | Our trusted UI, still sandboxed. |
| **Overlay renderer** (1 per window, pre-warmed) | Command bar, Peek frame chrome, split-view drop zones. | Must paint above web content ([§5](#5-window-composition)). Kept mounted and hidden so it opens in < 50 ms. |
| **Popover renderer** (1 per window, pre-warmed) | Hover previews, permission prompts. Its bounds are sized to the card. | Electron views can't pass clicks through (see [§5](#5-window-composition)), so popovers must not cover the sidebar. |
| **Page card renderer** (one for a page that asks, lazy) | The card over a page's `alert`, `confirm` or `prompt` ([§9](#9-browser-engine-services), *What a page asks*). | It answers for one page only. It goes 30 s after the last one. |
| **Web content** | One WebContentsView per live tab; Chromium site isolation decides the processes. | `sandbox`, `contextIsolation`, no `nodeIntegration`, no `webviewTag`. Preloads only as §8's rule 4 lists them. |
| **Microphone's view** (`chord://dictation`, one per dictation, never shown) | Asks for the microphone and sends main what it hears: 16 kHz, one channel, a tenth of a second at a time, with noise removal and automatic volume on and echo cancellation off (S21, `apps/desktop/src/main/dictation/microphone.ts`). | Closing it stops a recording. It has a sealed session of its own that allows sound alone, once, to that view. Main takes a start only within a second of a press of yours that it heard itself, in that window's shell, never an agent's. It wipes the sound once it's written down, or two minutes after a failure. |
| **Speech engine's page** (`chord://dictation-engine`, one at a time, never shown) | Turns your voice into words in its worker: ONNX Runtime's WebAssembly build and one of two speech models, plus a small speech detector (Silero VAD) that says whether anyone spoke (S21, `apps/desktop/src/main/dictation/`). Dictation starts it with a model in the profile's `speech-models` folder, which Chord downloads when you ask for it (DESIGN.md §7.19). | A sandboxed page, not native code (D17). It has a session of its own that reaches nothing: no network, no permission, a fixed list of files. Main holds the audio and turns the numbers into words itself. |
| **Internal pages** (`chord://settings`, `chord://archive`, `chord://reader`) | Settings is its own window (⌘, / Ctrl+,), one at a time. It keeps a privileged page out of browsing tabs entirely. The archive renders as a normal tab. The reader page shows a tab's cleaned article and closes itself. | Separate in-memory `chord-ui` session; each page has its own narrow preload and IPC role. Settings (`apps/desktop/src/preload/internal.ts`, role `internal`) sees settings and one chord's theme, never tabs or history. The archive page (`apps/desktop/src/preload/archive.ts`, role `archive`) lists, restores and removes archived tabs. The reader page (`apps/desktop/src/preload/reader.ts`, role `reader`) sees only its own tab's article and reader settings (§9). |
| **Chord Player** (a separate app, started on demand) | Plays the streaming services that need Widevine, in a window of its own, on castLabs ECS ([§9, Chord Player](#chord-player)). Chord starts it from the DRM notice and talks to it over a local pipe or socket. | ECS trails Chromium's security fixes by weeks (S12), so it shows only a short list of first-party sites, and Chord itself stays on stock Electron (D4). It quits when its window closes, or when Chord goes. |

All Chord UI views use one in-memory session, `chord-ui`. The `chord://` and `chord-favicon://` protocols are registered **only on that session**, so web pages can't reach them. This also prevents history-sniffing through favicons. Two other sessions have a `chord://` of their own, with a handler that knows only their page's files (`apps/desktop/src/main/dictation/walls.ts`): the speech engine's, the only one with WebAssembly and cross-origin isolation, and the microphone's, the only one of Chord's that may use a device.

---

## 5. Window composition

Each window is a `BaseWindow` whose `contentView` holds views in this z-order, bottom to top. The whole order, with the views not drawn here (hover preview, the menu under a field, an extension's popup, a page's own card), is one function of what the window shows (`main/window-stack.ts`); only what's out of place is moved:

```
┌─ BaseWindow (material: vibrancy / Mica / solid) ───────────────────────────┐
│ 1. shellView      full window, transparent bg: sidebar, frame shadow,      │
│                   top strip (Win/Linux), assistant panel, toasts           │
│ 2. tabViews       active tab (or 2–4 split panes) at the content-frame      │
│                   rect, setBorderRadius(frame radius); background tabs     │
│                   are removed from the tree but stay alive                 │
│ 3. popoverView    hidden; when shown, bounds = card rect only              │
│ 4. overlayView    hidden; when shown, full window (command bar is modal)   │
│ 5. peekView       Peek's page, placed above the overlay's scrim + chrome   │
│                   and its card moves and resizes (§9, Peek)                │
└────────────────────────────────────────────────────────────────────────────┘
```

Constraints that shape this:

- **No per-view mouse pass-through.** A transparent region of a view still swallows clicks. So the overlay view covers the window only for modal moments: the command bar and Peek, where clicking outside closes them. Hover previews live in a separate popover view sized to the card, so the sidebar keeps receiving hover events.
- `View.setBorderRadius` takes one radius for all corners, and the cut-out corners still capture clicks. The shell draws the frame's hairline and shadow beneath it, so this is acceptable.
- `WebContentsView` starts with a **white** background. Chord views call `setBackgroundColor('#00000000')`. Each tab view starts with the page's last-known background color, so dark mode doesn't flash white.
- `View.setBackgroundBlur` blurs what is behind a view inside the window. ⚠ Whether it blurs a tab view under the overlay convincingly is **unverified**; spike S4. Without it the command bar uses a dim scrim and no blur (DESIGN.md §6.3).
- **Layout sync.** The shell renderer owns layout. It measures the content-frame placeholder with a `ResizeObserver` and posts rects over a dedicated `MessagePort`, coalesced to one per animation frame. Main calls `setBounds`. Expect about one frame of lag during sidebar-resize drags; the placeholder is painted in the page's background color to hide it.
- **Animating the frame size** (assistant panel open or close, sidebar dock or undock) never calls `setBounds` per frame, because each call relayouts the page. See [The frame snapshot](#the-frame-snapshot). Split-view divider drags do resize live, as Chrome does.
- **Minimal mode (sidebar collapsed)** needs no extra view. The 40 px bar is part of the shell view and lies above the frame rect, so no tab view covers it.
- **Sidebar peek in minimal mode** reorders views rather than adding one:
  - The hot strip is the 4 px bezel left of the frame, which is already the shell's. Hovering the bar's toggle for 300 ms also peeks.
  - Peeking lifts the shell above the page (`AppWindow.setPeek`) at full size. While lifted, the shell paints nothing over the page except the docked sidebar's own markup, at its docked place and size, drawn with its own tint and grain.
  - The pointer resting over the page, a click there, or Esc puts it away. The shell goes back under the page once the slide-out finishes.
  - Settings → Appearance turns it on (`settings.sidebarPeek`, off by default). Off, the edge strip isn't rendered and the toggle has no hover handler.
- **Closing a tab really releases it.** `removeChildView` alone does not free the renderer; `webContents.close()` does.
- **A view outlives its page.** Once a `WebContentsView`'s page is destroyed, its `webContents` can be `undefined` on macOS, though Electron's types say otherwise. Main reads a view's page only through `pageOf(view)` (`apps/desktop/src/main/view-page.ts`: the page while it's there, else `undefined`), or keeps the page it made, as DevTools, the extension popup and the ad blocker's control page do. A focus meant for a view whose page is gone goes to the shell.
- **A shared tab off screen stays in the tree.** A detached view has no compositor, so a page capturing it would get a frozen picture. `AppWindow.park` keeps it just above the shell, at the frame's size, moved past the window's corner (`offscreen()`), as the frame snapshot's pages are. `Browser.syncParking` decides again whenever panes change, a share starts or ends, or a window closes.

### The frame snapshot

How the content frame changes size without moving web content every frame (DESIGN.md §6.1 rule 4). It's used when the sidebar docks or collapses and when the assistant's panel opens or closes. Main's half is `apps/desktop/src/main/frame-snapshot.ts` (`FrameSnapshots`, one per `AppWindow`); the shell's is `apps/desktop/src/renderer/shell/FrameSnapshot.tsx`. They talk over `frame:snapshot` (main to shell: `show`, `move`, `drop`) and `layout:snapshot` (shell to main: `shown`, `moved`).

1. **Picture first, then change.** A dock, collapse or assistant toggle goes through `AppWindow.changeFrame(change, animate)`. Main captures every page in the frame (`capturePage()` on each pane of a split, and docked developer tools, §9) *before* the state changes, so nothing on screen moves early. The pixels travel over a `MessagePort` of the shell's own, so they never pass through the preload or `contextBridge`. A worker in the shell (`apps/desktop/src/renderer/shell/snapshot-worker.ts`) converts them to an `ImageBitmap` without a copy. Until the port arrives, events come over IPC and the shell converts them itself.
2. **The shell paints the pictures where the pages are.** Each picture is a `<canvas>` drawn as the frame's card (`radius-frame`, `shadow-frame`), above the frame placeholder and the sidebar and below the assistant's panel. It is `aria-hidden` and never focusable. While pictures show, `:root[data-frame-snapshot]` hides the real frame placeholder, which jumps to its new size underneath.
3. **The pages step out of sight, already at their final size.** Main applies the change. The layout that follows places each page at its *new* size, but with all of it except its top-left pixel past the window's bottom-right corner. That's the page's first move, and its one relayout, hidden behind its picture. That one pixel keeps the view inside the window, so Chromium doesn't hide it. The page keeps painting, keeps its focus, and never hears a `visibilitychange`.
4. **The pictures glide.** Main sends `move` with the new pane rects. The shell applies a `translate() scale()` transform per picture, on a CSS transition with the `smooth` spring's easing: compositor-only. A change that comes while pictures glide sends them on from where they are, without a new capture.
5. **The pages come back.** When the transition ends, the shell replies `moved`. Main moves each page into place (same size, so no relayout) and sends `drop`. The shell drops the pictures two frames later, once the pages have painted.

What the snapshot never does:

- **Motion off.** "Animate the sidebar" off, or reduced motion: no capture, and the change happens at once.
- **Nothing to picture.** No page in the frame (the empty state), a page in HTML fullscreen, a page behind its error or crash explanation, or a minimized or hidden window: the change happens at once.
- **A capture that fails or is slow.** If the pictures aren't on screen within `PREPARE_TIMEOUT_MS` (200 ms) of asking, they're dropped and the change happens at once.
- **Input.** The shell stays interactive throughout; the pictures don't take the pointer. A key typed into the page brings the page back at once. Resizing the window, switching tabs, a page entering fullscreen or failing, dragging the sidebar's edge, peeking the sidebar, and dragging a tab all end the glide immediately.
- **Private windows.** The pictures exist only in memory. Nothing is written to disk.
- **IPC replies.** `action:run` and a renderer's `window.sidebar` dispatch reply once the change has happened, not when the glide ends.

Each page moves exactly twice per change, whatever the display's refresh rate. The perf spec checks it.

---

## 6. State model and data flow

### 6.1 One reducer, used on both sides

`@chord/core` is pure TypeScript (no Electron, no DOM). It defines:

- **Entities:** `Profile`, `Chord`, `Node` (folder, tab or split), `WindowState`, `ArchiveItem`, `Settings`.
- **Commands:** a discriminated union describing user intent. The full union and the effects it produces are in `packages/core/src/reducer.ts`.
- **`apply(state, command, ctx)`** returns the next state, patches, inverse patches and effects. It is built on Immer's `produceWithPatches`.
- **Policies:** auto-archive eligibility, ordering (fractional ranks), the profile-boundary rule for moving tabs across chords, and frecency.

**Large profiles.** The nodes live in 256 buckets keyed by a hash of their ID (`state.nodes[bucket][id]`), so a change copies and freezes one bucket, not the whole map. Nodes are read and changed only through `nodeOf`, `nodeList`, `setNode` and `deleteNode`. What's saved, synced and exported never sees the buckets: persistence maps a patch's path back to one op per node.

- **One index, kept from state to state.** The tree's queries (children by chord, section and parent, splits, descendants) read one index. A new state's index starts from the closest recent one, with the changed buckets put right, so indexing costs about the change, not the node count.
- **Inside a draft.** Inside `apply` the state is an Immer draft. The queries read the base's index and lay over it what the draft changed. A helper journal records which IDs were handed out as drafts, and only those are checked.
- **No order.** Buckets keep no insertion order. Where a result depends on order, such as ties in rank or age, it follows the IDs, which are time-ordered.

Main and the renderers bundle Immer's development build, and a test runs the queries against both builds. A store performance test holds the common actions to a frame at 5,000 pinned tabs, alone and with 30,000 bookmarks. Deleting a chord or its Undo is the exception: it changes every bucket and has a larger budget.

### 6.2 Flow

1. The renderer dispatches a `Command`. For drag-and-drop and other latency-sensitive actions, it **applies the same reducer locally first** (optimistic). Because the reducer is shared and deterministic, the optimistic state equals the authoritative one, so nothing flickers.
2. Main validates the command (zod plus semantic checks), applies it, runs the effects (view lifecycle, navigation), bumps `version`, and broadcasts `{version, patches}` to every Chord renderer.
3. Renderers apply the patches. On a version gap they request a fresh snapshot. The shell renders once a frame (`apps/desktop/src/renderer/shared/frames.ts`): patches, the assistant's and the extension bar's updates, and frame-snapshot moves that arrive before a frame run together in one React pass. A key press or click first renders whatever is waiting, so handlers never act on a stale frame.
4. `persist` effects go to chord-data. Writes are coalesced and committed every 250 ms or when idle, flushed on quit (2-second cap), and written in WAL mode.
   - **Quit** (`apps/desktop/src/main/quit.ts`) ends every other part of Chord (the assistant, ad blocking, agents, imports, exports, sync) together, under one limit of 2.5 s, before the final flush. Agents can act no more from the moment it begins. An update's restart and a SIGTERM quit this way too; Windows ending the session doesn't.
   - **Once a quit has begun, it ends.** Electron can take a quit back if one window stays, and chord-data is closed by then. So no page keeps its window, no new window opens, another *Quit* waits for the first one's writing, and if something still holds a window 5 s after it's saved, the process ends without it.
   - **Restart** (`app.relaunch`, or an update's installer) keeps its own arguments, and its links after `--`. Electron on Windows starts nothing that has an argument after a link, so what another app puts behind `--single-argument` never becomes a switch (`startAgainWith`).
   - Every window of Chord's own is made in `apps/desktop/src/main/own-window.ts`.
   - Worst case on a hard crash is about 250 ms of sidebar edits lost.
   - **Tab history.** Each open tab's back/forward history (Chromium's `pageState`, so scroll position and form fields) is written to `tab.nav_state` as UTF-8 JSON. `apps/desktop/src/main/history-saver.ts` writes a tab about 2 s after it navigates, within 30 s after you scroll, type or click in it, when it sleeps, and on quit, and only when its history changed. Private windows' tabs are never saved. At launch a tab gets its saved history back if it still ends on the tab's address.

Live-only fields are never persisted: loading, audible, crashed, sharing and shared, the attached-view handle, the capture cache, presenting mode, and the windows being shared (§9).

### 6.3 Undo

Every destructive command returns inverse patches plus an `UndoToken`. A toast holds the token for 6 s (paused while hovered); undo replays the inverse. Behind the toast, data is also soft-retained:

- Closed Today tabs go to the archive (`reason='closed'`) with their navigation history, which `webContents.navigationHistory.restore()` brings back.
- Deleted folders and chords are soft-deleted (`deleted_at`) and kept 30 days. They can be restored from Settings → Recently deleted.
- Reopen-closed-tab (⌘⇧T) walks the archive: this session's closed tabs first, back in their exact place, then what the archive remembers you closed or cleared, newest first, across restarts. Tabs tidied away automatically aren't reopened by ⌘⇧T; they're in the archive page and the command bar.

---

## 7. Data schema

The schema lives in `packages/data/src/migrations.ts` as forward-only numbered migrations. The file format is documented in `docs/data-format.md`. This section keeps the rules that hold across every table.

**Files:** `<userData>/chord.db` plus `-wal` and `-shm`. Hover-preview thumbnails are files under `<userData>/Captures/` (JPEG, because Electron's `nativeImage` can't encode WebP), not blobs. Chromium's own data (cookies, cache) lives under `<userData>/Partitions/<profile>`.

| OS | `userData` |
|---|---|
| macOS | `~/Library/Application Support/Chord` (Electron default) |
| Windows | `%LOCALAPPDATA%\Chord\User Data`, set via `app.setPath` before ready. Browsers don't roam multi-GB profiles, so this is not Electron's `%APPDATA%` default. |
| Linux | `$XDG_CONFIG_HOME/Chord` (default `~/.config/Chord`) |

**Throwaway profiles.** A Chrome-style `--user-data-dir=<path>` replaces `userData` in every build, so a packaged build can be smoke-tested without touching a real profile. Development builds also read `CHORD_USER_DATA`. The single-instance lock follows `userData`, so such a run doesn't hand off to a running Chord.

**Database invariants:**

- IDs are UUIDv7 `TEXT`. Times are `INTEGER` Unix ms, UTC.
- Order is a fractional-index `TEXT rank`, so a drag-and-drop move is one row update.
- All tables are `STRICT`. JSON columns are validated by zod at the boundary.
- Pragmas: `journal_mode=WAL`, `synchronous=NORMAL`, `foreign_keys=ON`.
- **Backups.** Before every migration, and as a daily rolling copy (keep 3), chord-data takes a backup with `VACUUM INTO`. A failed migration restores the backup and opens in a read-only "something went wrong" state rather than losing data.
- **Profile isolation.** Chords share the default profile unless "Keep sign-ins separate" is on. That gives the chord its own persistent partition: cookies, storage, cache and extensions. Moving a tab to a chord with a **different profile** recreates it in the target session and reloads it, because a WebContents can't change session. The UI says so before the drop completes.
- **Cleanup.** A profile no chord uses is deleted at the next launch, both its row and its `Partitions/p-<id>` folder, once launch is over (§1, *Launch order*). The sign-ins of a deleted chord, or of one switched back to shared, go with it.
- **Still shared across profiles, on purpose:** history, permission decisions and downloads. They're about sites and you, not accounts.
- **Proxies.** Only a chord with its own profile can have a proxy of its own, since Electron sets proxies per session. Sharing sign-ins again drops it. A proxy holds no password.
- **Export, import and sync** carry the user data records. Chord's own passwords are **never** in any export, import or sync record type (see below).
- **Auto-archive.** A main-process timer runs every 5 minutes and on `powerMonitor` `resume`. It archives Today tabs idle for longer than the chord's threshold (12 h by default; 24 h, 7 d, 30 d, or never). Archived items are kept 30 days by default. The reducer never auto-archives a tab on screen. `apps/desktop/src/main/idle.ts` and `packages/core/src/idle.ts` hold the logic.
- **Idle time** runs from when you last *left* a tab, not from when you opened it.
- **Busy tabs are skipped:** audible tabs, playing media (muted video counts), tabs holding the camera or microphone, and tabs in picture-in-picture. Candidates are checked again against fresh state right before acting.
- **Sleep.** Hidden tabs sleep and keep their history. A tab with audio, a live capture or a shared screen doesn't.
- `CHORD_ARCHIVE_AFTER_MS`, `CHORD_SLEEP_AFTER_MS` and `CHORD_IDLE_CHECK_MS` shorten the times in development and tests (ignored when packaged).

**Tables, in brief.** The schema's full definitions are in the migrations. The shape:

- `profile`, `chord`: a chord has a name, icon, theme, rank, an assistant opt-out, its profile and an optional proxy. Chords are soft-deleted (`deleted_at`).
- `node`, `folder`, `tab`, `split`: the sidebar tree. Folders only in Pinned. Splits in either section. Tabs keep their pinned URL, title, navigation history (`nav_state`) and `last_active_at`.
- `window_state`: bounds, active chord, sidebar width and mode, assistant panel width.
- `archive_item`: archived tabs with a reason (`auto`, `closed`, `cleared`, `folder-deleted`, `chord-deleted`) and their navigation history, capped at 50 entries and 1 MB.
- `history_url`, `history_visit`, and one FTS5 index (`search_fts`) for history, the archive, pinned tabs and assistant thread titles.
- `favicon`: one row per distinct icon, keyed by content hash. Unused ones are dropped on open.
- `site_permission`, `download`, `setting` (zod schema per key), `meta`.
- `favorite`, `link_route`, `effect`: Favorites (shared by every chord, or one chord's own); one route per host; and Effects per site, shared by every chord.
- `assistant_thread`, `assistant_message`, and their FTS index. Deleting a thread deletes its rows; there is no soft delete (§11.5).
- `login`, `login_use`, `login_never`: Chord's own passwords, below.
- Sync's tables and the `row_origin` and `write_intent` bookkeeping, described in §9, *Your data: sync*.

**Chord's own passwords.** The item table holds one sealed blob per sign-in: `1 ‖ nonce ‖ AES-256-GCM(JSON) ‖ tag`, under a key derived with HKDF from the vault key, with the row's ID as associated data. So a blob moved to another row doesn't open. Inside are the origin, username, password, a note, and when the password last changed. The site is indexed by a keyed HMAC of its registrable domain, so lookup opens nothing and the file lists neither sites nor usernames. `login_use` records which chord last used each sign-in, on this computer only. `login_never` holds sites you said never to save for. The vault key is in `meta`: wrapped with AES-256-GCM under a scrypt of your passphrase, with a check value so a kept key that isn't this vault's fails closed. Nothing in the reducer or the shell sees these tables, because state patches go to every window.

---

## 8. IPC contract

**Principles:**

1. **One preload per trust role:** shell, overlay, popover, internal, archive, reader. Each exposes a frozen `window.chord` object through `contextBridge` with explicit methods. Raw `ipcRenderer` is never exposed.
2. **Every channel is declared once** in `packages/ipc/src/index.ts`: name, allowed roles, and zod request and response schemas. Both sides import the same contract, so types and runtime validation can't drift.
3. **Main checks the sender on every message.** `event.sender.id` must be registered under an allowed role, `event.senderFrame` must be the main frame, and `senderFrame.url` must be the expected `chord://<surface>` origin. Unknown channels are dropped and logged. Non-binary payload data over 256 KB is rejected; channels that explicitly declare a binary budget in `packages/ipc/src/index.ts` (`search:image`, `assistant:ask`) allow bounded binary buffers up to that cap while still holding non-binary data to 256 KB. Other large data moves by reference ID, never inline.
4. **Web content gets almost nothing:** no IPC of its own. The exceptions:
   - the extension library's preload, which runs in every page of a profile that has extensions and does nothing outside extension pages and extensions' isolated worlds ([§12](#12-extensions));
   - the page preload's badge (counts on tabs), and, in an outside agent's tabs, its hold on the page's dialogs, file pickers and leave-page prompts (S18);
   - the passwords sentinel's channels, from its own isolated world to main, in a tab's main frame, while passwords are on (§9, *Passwords: the detector*).
5. **Electron 45 constraint:** sandboxed preloads have no `events`, `timers`, `url`, or `Buffer` modules, so preloads are written against browser APIs only.
6. **Password request errors never echo input.** A request to a `passwords:` channel that doesn't parse is refused as `invalid request` and nothing more. zod's own message can quote what it read, and what was sent may hold a password (`apps/desktop/src/main/ipc.ts`).

**Transports:**

| Kind | Transport | Examples |
|---|---|---|
| Commands and queries | `ipcRenderer.invoke` to `ipcMain.handle` | `cmd.dispatch`, `settings.get` |
| State fan-out | `webContents.send` with `{version, patches}` | sidebar updates |
| High-frequency streams | `MessagePort`. Main creates a `MessageChannelMain` and hands one end to a utility process and the other to the renderer's preload. Ports arrive in the isolated world and are wrapped there; they are never forwarded to the main world. | layout rects (shell to main), search (overlay to chord-data) |

Per-role channel tables drifted from the code, so they're not kept here. The contract file is the list.

**Navigation guards.** Every Chord UI view rejects `will-navigate`, `will-frame-navigate`, and `setWindowOpenHandler` for anything other than its own `chord://` URL. Web content can never navigate to `chord://` or `chord-favicon://`, and isn't served them anyway ([§4](#4-process-model)).

---

## 9. Browser engine services

Each row is how a service behaves today and the trust rules it keeps. Subsystem names match the code's folders and decision records.

| Service | Approach |
|---|---|
| **Tabs** | TabManager owns `nodeId → WebContentsView`. Views are created lazily: after a restart only each window's active tab loads. Others load on activation. Pinned tabs show their cached favicon and title until then. |
| **Sleeping tabs** | Electron has no Chromium tab discarding, so Chord sleeps tabs itself. A tab hidden for 60 minutes (configurable, on by default, Settings → General) has its `nav_state` saved and its page closed. Activation restores it with `navigationHistory.restore()`. Sleep is sooner under low memory (5 minutes) and on battery (15 minutes). **Never slept or auto-archived:** tabs playing media, in picture-in-picture, sharing the screen or camera, being shared, used by an agent, or holding a pending `beforeunload`. ⚠ Detecting a pending `beforeunload` is not built yet. |
| **Popups / OAuth** | `setWindowOpenHandler`: a plain `target=_blank` becomes a new Today tab, or opens in Peek when it comes from a pinned tab and leads to another site. `window.open` with features (OAuth, payment) gets a real child popup, so `window.opener` keeps working. Links inside Peek and mini windows load in place. A `target=_blank` link you click in their own top loads there too, followed from that page by a link of Chord's, in a world of Chord's, with your gesture and what the clicked link said of `Referer` (`rel=noreferrer`, `referrerpolicy`: `apps/desktop/src/main/page-world.ts`). So the site gets what the page's own click sends (its `Sec-Fetch-Site`, that `Referer` and, for another site, only `SameSite=Lax` cookies), never what a typed address does. Only the document you clicked in sends it: one that came while it waited for its session never does. |
| **Peek** (DESIGN.md §8.5) | A link followed in a pinned tab to another site (its registrable domain, `packages/core/src/links.ts`) opens in Peek. A navigation the page starts itself, such as a sign-in redirect, still goes in place. Any tab can open a link in Peek from its context menu. Peek's page is a view made ahead of time on the pinned tab's session. It sits above the overlay, which draws the scrim and the card's header. In a split, the card floats over the focused pane. The card's box is remembered per window, in memory, and clamped to the frame. Drag the header to move it and its edges to resize; a double-click recenters it. *Open in Today* grows the card into the frame and keeps the same page, history included. Permission requests from Peek's page are denied until it's a tab. Esc and ⌘↵ are handled before the page sees them. |
| **Mini windows** (DESIGN.md §7.9) | A link from another app (`openExternalUrls`) opens in a mini window (`apps/desktop/src/main/mini-window.ts`): a 36 px bar above a page, on the sign-ins of the chord *Open in* points at. Launched only to open a link, Chord shows just the mini window. *Open in* (⌘↵) moves the live page into a Today tab of a normal window, history included; across different sign-ins it loads again there. Settings → General can make these links plain tabs. |
| **Link routes** | `link_route` maps a host to a chord. A route covers its host, `www.` and subdomains, and the most specific route wins (`packages/core/src/links.ts`). A route can name a path too (`github.com/acme/*`). Links from other apps with a route open as a tab in that chord. Chord never moves a site silently: the second time a site's page moves to the same chord, it offers an always-open choice in a toast. Links clicked inside pages don't follow routes. |
| **Navigation events** | `did-navigate`, title, favicon, loading and audible changes are coalesced per tab (at most one update per 50 ms) into store commands. History visits go to chord-data. |
| **Favicons** | Fetched through the tab's own session, so the partition's cookies apply. Capped at 64 KB and sanitized: SVG is rasterized to PNG in a sandboxed context. Stored by key and served to the shell as `chord-favicon://<key>`. Fallback monograms are drawn in the shell. |
| **Permissions** | `setPermissionRequestHandler` and `setPermissionCheckHandler` on every profile session (`apps/desktop/src/main/permissions.ts`). Camera, microphone, location, notifications and clipboard read prompt in the popover, only for the tab on screen. Allow and Block are remembered per origin (`site_permission`); ✕ denies once. A pending request is denied when its tab navigates away or closes. Fullscreen after a click or key, pointer lock, sanitized clipboard writes and persistent storage are allowed. Fullscreen with no gesture is refused. Storage access by a frame of another site is refused without asking. `display-capture` goes to Chord's screen-share picker. Everything else is denied. In presenting mode, notification checks and requests answer no. Settings → Site permissions lists and changes each answer. ⚠ MIDI is not handled. |
| **Links that open an app** (S22) | Electron asks through an `openExternal` permission request. Chord always answers no at once, because an answer kept for later would open the link after its page was gone. `apps/desktop/src/main/app-links/broker.ts` finds who asked from the tab's own navigation events just before the request, not from the request, which names the wrong site after a redirect. Rules: the page's own origin only, a list of kinds that never open, the address escaped, and a mail link with plain fields only (no attachments). A card in the popover, over the tab on screen, asks once for each click or key. Chord opens the link with `shell.openExternal` only on your yes. A link that wants a new tab is asked about in its page's place, and that page is never shown. Refused: frames of other sites, Peek, mini windows and popups. |
| **Downloads** | `will-download` saves straight to the Downloads folder, without a dialog, as `name (1).ext` rather than overwriting (`apps/desktop/src/main/downloads.ts`). Progress is persisted at most every 250 ms (`download`). Downloads cut off by quitting come back as interrupted, with Retry. On Windows, downloaded files get the mark of the web (`Zone.Identifier`, `ZoneId=3`), so SmartScreen and Protected View still apply. With Safe Browsing on, a download from a suspected address is held as `.crdownload` until you keep or delete it (§14.5). ⚠ Warnings by file type and a save-location prompt are not built. |
| **Certificates** | Untrusted certificates are refused. The load fails with an `ERR_CERT_*` code, and the frame explains it with "Go back" or "Close tab" and no way through. |
| **Load errors** | `did-fail-load` on the main frame (except `ERR_ABORTED`) records the error on the tab and hides its view. The frame shows plain copy from `describeLoadError()` in `@chord/core`, with Try again and the `ERR_` name in small type. The next navigation clears it. |
| **Screen sharing** (screens, windows and tabs) | `getDisplayMedia` goes to Chord's own picker, a card in the window's popover (`apps/desktop/src/main/screen-share.ts`). It lists Chord's tabs first, then screens and windows from `desktopCapturer`. A private window's page sees only its own window's tabs. **macOS 15+ and Wayland** use the system's own picker, and Chord's card there lists tabs and hands over to it. Refusing reaches the page as `AbortError`. **A shared tab** keeps its audio, and while shared it is never slept or archived, and its background throttling is off. A share ends when its page closes or when the tab moves to other sign-ins (with a toast). **Trust rule:** Chord follows the page's shared tracks through a hook in the page's own world (`apps/desktop/src/preload/share-hook.ts`), which reports each track to Chord's world. Chord checks every 2 s whether any track is still live. A share from a frame with no preload can't be stopped from Chord, and a toast says to use the site's own Stop. The OS's capture indicator is the backstop. |
| **Presenting mode** (DESIGN.md §7.13) | Hides what's private while something is shared: history, archive and assistant suggestions in the command bar, hover previews, websites' notifications, and Chord's own toasts except those about the share. `state.presenting` is `share` while any page shares, or `you` when you turn it on (the command bar's switch, or ⌘⇧P / Ctrl+Shift+P), for apps Chord can't detect. It's live only, never saved. **Main refuses at the source:** history and assistant search answer nothing, and the preview view gets no card. Settings → General → *Hide the sidebar while presenting* collapses each docked sidebar and docks it again afterwards. A tinted edge marks a shared tab, and the window or screen a page shares (`state.sharedWindows`). |
| **Sites that ask for a password** (D12) | HTTP Basic, Digest and NTLM challenges, and a 407 from a proxy, reach the app's `login` event, answered by `apps/desktop/src/main/http-auth.ts`. A tab's challenge becomes a sign-in box in the popover over the tab that asked, shown only while that tab is on screen. What's typed goes to main once, over `auth:respond`, straight into Chromium's callback. Chromium keeps a sign-in that worked until you quit. With Chord's passwords on for the chord, the box fills from the vault. It lists usernames only, and *Remember* saves after a 2xx response. A subframe of another site's page gets the box unfilled. Requests from other sites' images and scripts, from Chord's own pages, extensions, the assistant and mini windows are cancelled without asking. A proxy's box never touches the vault, and a private window's box fills and never saves. |
| **Passwords** (D12, S17) | The vault's code is in `packages/core/src/passwords.ts`, `packages/core/src/password-sites.ts`, `packages/data/src/passwords.ts` and `apps/desktop/src/main/passwords/`. chord-data holds the vault key while the vault is open and does all sealing and opening. Main keeps no key, and a crash of chord-data locks the vault. **Passphrase:** at least 12 characters, and a forgotten one loses the vault. **Locking:** after every launch, after an idle time (5 to 240 minutes, 30 by default, or never), and on *Lock now*. **Keep unlocked on this computer** (off by default) keeps a copy of the key wrapped by the OS's safeStorage, never offered on Linux without a keyring. **Show and Copy** need the passphrase again after 5 minutes. A copied password leaves the clipboard after 60 s. **Start over** overwrites the database with `secure_delete` and scrubs the backups. **API:** `accountsFor`, `passwordFor`, `candidateFor`, `saveCandidate` and `never`. `origin` always comes from the detector's `event.senderFrame`. Private windows get fill only. **Hygiene:** nothing logs a value. |
| **Passwords: the detector** | `packages/core/src/password-parser.ts`, `packages/core/src/password-forms.ts` and `packages/core/src/password-vocabulary.ts` classify sign-in forms as pure functions. They follow Chromium's form parser (BSD-3) and add Chord's own vetoes: a search, coupon, captcha or code field is never a username. **The sentinel** (`apps/desktop/src/preload/passwords.ts`) runs in a tab's main frame only while passwords are on. **The agent** (`apps/desktop/src/passwords/agent/`) listens with capturing listeners in an isolated world and adds nothing to the page. Only value-free messages (`focus`, `blur`, `forms`, `candidate`, `step`, `gone`, `still`, `hint`) reach main, as strict zod objects (`packages/ipc/src/passwords.ts`). Main reads the origin from `event.senderFrame` and refuses any payload that carries a value. **Sign-in detection:** a typed form is held in memory for 5 minutes, and a navigation after a submit signal counts as a sign-in when its response is under 400. Private windows get `focus` and `submitted`, never `signedIn` or `failed`. |
| **Passwords: the menu, fill and the save cards** | A sign-in field taking focus opens a menu under the field in the window's popover (`apps/desktop/src/main/passwords/assist.ts`, `apps/desktop/src/main/passwords/menu-keys.ts`). It lists usernames from `accountsFor`, plus *Other passwords…* and *Unlock passwords* while locked, and warns on `http` pages. While it's open, main takes ↓ ↑ Enter and Escape before the page sees them. **Fill** goes only to the frame, origin and document the menu was shown for, and writes only into the form still there, then fires `input` and `change`. Main keeps no copy of the password. **Save cards** appear after a sign-in with typed values (never in a private window): *Save*, *Update the password for [username]?* or *Never for this site*. The card never takes focus, and it drops what was typed when it's gone. |
| **Proxies** (DESIGN.md §9, *Proxies*) | `settings.proxy` is the proxy for every chord: the system's, none, a server (HTTP, HTTPS or SOCKS5), or a PAC file. `chord.proxy` is a chord's own, allowed only on a chord with its own sign-ins. Core validates each host, port and bypass rule (`cleanProxy`) and drops any it can't use. **What Electron gets:** `session.setProxy` with fixed servers and no `direct://` fallback, so a down proxy fails the page rather than leaking it out. Loopback addresses never use a proxy. Each session's proxy is set before its first request, and a change confirms through a check proxy before the real config applies. WebRTC is limited to the proxy. **Chord's own requests** (updates, ad-blocking lists, Safe Browsing, Chord Player's updates, speech models, the Web Store, and search suggestions in a chord with its own proxy) use the same proxy. **Not routed:** the assistant's CLIs and Chord Player. **A proxy that fails** shows the frame's explanation, with *Proxy settings* beside *Try again*. |
| **PDFs** | Electron 45's built-in viewer shows a PDF in its tab. A PDF sent as an attachment (`Content-Disposition: attachment`) downloads like any file. |
| **Import from other browsers** | Bookmarks, history and open tabs from Chrome, Edge, Brave, Firefox and Safari. They're read in a utility process from copies of the browsers' files. Passwords, cookies, autofill and extensions are never imported. First run and Settings → Your data map each top-level folder to a chord. See [Import from other browsers](#import-from-other-browsers) below. |
| **Your data: export** | Everything in Chord in one file, plain or encrypted with a passphrase (D14). A utility process writes it from its own read-only connection to the database. See [Your data: export](#your-data-export) below, and [docs/data-format.md](docs/data-format.md) for the format. |
| **Your data: import** | A Chord file, here or from another computer. It's read and checked in a utility process, a megabyte at a time, then merged field by field by the stamps. It adds what's missing and updates what's older. It never deletes, and one Undo takes all of it back. See [Your data: import](#your-data-import) below. |
| **Spelling** | Suggestions and Add to dictionary are at the top of the right-click menu. Settings → General → Spelling turns spellcheck on or off and, on Windows and Linux, picks a language ("Same as your computer" by default; `apps/desktop/src/main/spellcheck.ts`). On Linux, Chromium downloads Hunspell dictionaries the first time a language is used, from Chromium's own CDN; that's one constant, which Google-free mode doesn't use. macOS uses its own spellchecker. |
| **Page zoom** | Chord remembers a page's zoom per host across launches (`site_zoom`, shared by every chord like permissions), and applies it when a tab arrives at the host (`apps/desktop/src/main/site-zoom.ts`). ⌘+, ⌘−, ⌘0 and Ctrl+wheel all go through it. A private window uses the saved zoom but saves nothing. |
| **Printing** | ⌘P calls `webContents.print()`, which opens the system's print dialog. That's a system dialog, like a file picker, not one of Chord's. ⚠ Not tested from automation; check by hand. |
| **Find in page** | `webContents.findInPage`, with a find bar in the **popover** view at the frame's top right. The popover is sized to its cards, so the page stays scrollable and clickable. The bar follows its tab and closes when another tab is shown. |
| **Fullscreen** | A page's `requestFullscreen` makes the window fullscreen. On `enter-html-full-screen`, `AppWindow.setPageFullScreen` lifts the page above Chord's views to fill the window with square corners. Esc or the page brings the frame back, and switching tabs leaves it too. |
| **Developer tools** (DESIGN.md §7.16) | Each tab's DevTools are a `WebContentsView` of Chord's own, attached with `setDevToolsWebContents` in `detach` mode, so Chord places them. Electron's own docking was ruled out: on Windows and Linux it undocks DevTools, and they can't be pictured by the frame snapshot. `apps/desktop/src/main/devtools.ts` and `packages/core/src/devtools.ts` hold the logic. **Docked:** the page's frame is split by core's `devtoolsLayout`, one setting for every tab (`settings.devtools`). **In a window of their own:** the same view moves, without reloading, into a window with a 36 px bar (`chord://devtools`). **Sessions:** DevTools load in `persist:chord-devtools`, or an in-memory session for a private window's tab, never a profile's, so they carry none of your sign-ins or extensions. Peek's, a mini window's and a popup's open in a plain window of Chord's in the same session (`toggleDevtoolsWindow`). **Keys:** F12 closes them, and ⌘⇧D / Ctrl+Shift+D pops them out or docks them. Chord UI pages get DevTools only in development builds. |
| **Crashes** | `render-process-gone` reloads the page automatically, at most twice per tab. After that the frame shows a "This page stopped" state with Reload. Chord's own views (shell, command bar, popover, preview, Settings, mini window bar) reload when their renderer dies, at most three times a minute (`reloadOnCrash` in `apps/desktop/src/main/window.ts`). |
| **Hung pages** | A call into a page never settles while its renderer hangs, so main never awaits one without a limit. `pageCall` (`apps/desktop/src/main/page-call.ts`) gives a fallback after 2 s (8 s for the assistant's reads). Repeating checks skip a round while one is still out. |
| **Auto picture-in-picture** | When you leave a tab whose video is playing, the video pops out into a floating player, as in Dia. **Off by default** (`settings.autoPip`). Main calls `requestPictureInPicture()` on the largest playing video, from the outgoing tab's isolated world with `userGesture` set, so it works on a tab already off screen. The tab is then never slept or archived. Returning to the tab, or clicking the PiP glyph in its row, brings the video back inline. **Why Chord does it itself:** Chrome's auto-PiP lives in Chrome's browser layer, which Electron doesn't ship (`apps/desktop/src/main/auto-pip.ts`). **Skipped when:** the video is muted and the page hasn't made sound, it's smaller than 200×112, it has `disablePictureInPicture`, or another video is already popped out. ⚠ The per-site "Don't pop out" list is not built. |
| **Search by image** | An image pasted or dropped into the command bar is decoded and drawn in the overlay, at most 1,000 px a side, as a JPEG preview. Nothing is sent until you choose a row. Then main opens a tab, and the engine's upload is its first page, so Back never sends it again. Google Lens and Bing Visual Search are the two engines with image search (`apps/desktop/src/main/image-search.ts`). Google-free mode never sends to Google. |
| **Preconnect from the command bar** | While you type, the address Enter would open is sent to main after a 150 ms pause. Main opens one connection to its origin in the session the page would load in: DNS, TCP and TLS, as Chrome's address bar does. It's at most once per profile and origin every 10 s, for web addresses only, and sends no request. Behind a proxy it connects to the proxy. |
| **Counts on tabs** | A page's Badging API count (`navigator.setAppBadge`) goes to its tab, not to the app's icon. The page preload (`apps/desktop/src/preload/page.ts`) wraps `setAppBadge` and `clearAppBadge` and reports through Chord's isolated world, so nothing is exposed to the page. Only the tab's own page counts; a frame inside it does nothing, so an ad can't set Chord's icon. Main sets the app icon to the total, counting each site once at its highest count. A tab with a count is busy to the idle sweep. Service workers can set a count too, through `apps/desktop/src/preload/service-worker.ts`, which is kept per scope and shown on the scope's tabs that have none of their own. Settings → Privacy can hide counts for a host. |
| **Screenshots** | ⌘⇧2 opens capture mode over the page in front (`AppWindow.captureTarget`). The overlay asks main what's under the pointer. Main asks the page from its own isolated world (`elementFromPoint` into open shadow roots, with ↑ and ↓ to move to the parent or child). Every kind goes through `webContents.debugger` and `Page.captureScreenshot`, clipped in the page's CSS pixels. A page that scrolls inside a panel has its main scroller drawn whole for the capture, through the capture's own marks and user stylesheets, which are removed afterwards. A capture past 16,384 px a side is scaled to fit. The debugger is attached for the capture only. The PNG goes to the clipboard as it is, and Save writes it to Downloads under a name that overwrites nothing. Recent screenshots are kept in `<userData>/Screenshots/` (in memory for private windows), trimmed to 50 and 256 MB. Asking the assistant offers the third, smaller picture, only where the assistant may read the page (`AssistantService.canAskAbout`). The code is in `apps/desktop/src/main/screenshots/`. |
| **Passkeys** | **Windows:** Electron's own WebAuthn dialog covers Windows Hello, security keys with a PIN, and a phone over QR. **macOS:** security keys work, but not ones that need a PIN. Touch ID needs a signed build with the `keychain-access-groups` entitlement. **Linux:** security keys without a PIN. **Choosing an account:** Electron asks the app which passkey to use (`select-webauthn-account`), and cancels the sign-in if nobody answers. Outside agents' pages are always declined. For your own live pages, Chord answers with one passkey as it is (including popups and mini windows), and offers several on a card in the popover over the asking tab. Mini windows can't show a chooser, so multiple-passkey prompts there are declined. Autofill (`mediation: 'conditional'`) is off, because Electron has no autofill list and the request would open the system dialog by itself. Code: `apps/desktop/src/main/passkeys.ts`. |
| **What a page asks** (`alert`, `confirm`, `prompt`) | Chord's own card over the page, never a native box. Electron emits `-run-dialog` for each question, and Chord takes the native listeners off each page of its own, including extension popups. An outside agent's tab keeps them, with its dialog hold (S18). The card is a view of its own, above the page's view and exactly its size, placed with the page. **The keyboard** goes to the card, because a page whose script waits never emits `focus`. **A page that closes** is answered with Cancel first, since an unanswered question keeps the process blocked. **A page that keeps asking** is stopped from its second question, counted per site and tab until a load of yours. Answers to unseen questions are paced: 50 at once, then 10 a second. **Reading or acting** on a waiting page is refused at once. Code: `apps/desktop/src/main/page-dialogs.ts` and `apps/desktop/src/main/page-dialog-card.ts`. |
| **Leaving a page with unsaved changes** (`beforeunload`) | Going elsewhere, closing the tab, its window or Chord: a page with unsaved changes gets its question first, and the card comes up. Electron closes a page without asking, so Chord asks with `close({ waitForBeforeUnload: true })`. A page that hangs counts as free after 500 ms, and all of them together after 1.2 s at most. Every command that would close a page goes through one gate, `Browser.yours`, and Chord asks on `before-quit` before anything ends. **Only a page you've used** since it loaded is asked. A page nobody is at is never asked: Chord sleeps or archives it, and its unsaved changes go. Outside agents' tabs always leave (S18). Code: `apps/desktop/src/main/leave-guard.ts`, `apps/desktop/src/main/leave-again.ts` and `apps/desktop/src/main/closed-by.ts`. |
| **Page compatibility** | `apps/desktop/src/preload/page.ts` and `apps/desktop/src/preload/page-prompt.ts`, registered on every web session, give web pages what Electron lacks and every Chromium browser has. Pages get nothing of Chord's, and extension pages and Chord's own pages are left alone. **`window.chrome.app`:** Electron leaves `window.chrome` empty, and Google's sign-in turns away a browser that claims to be Chromium without `chrome.app`. Chord's shape matches a page that isn't an installed app. **No passkey autofill:** `isConditionalMediationAvailable()` reports false, and an autofill request waits, as Chrome's does. A passkey the site asks for by its own button still opens the system dialog. **`prompt()`:** Electron throws on `prompt` in a tab's top page. The page's `prompt` borrows Chromium's from an empty frame of its own, taken away at once. The changed functions are wrapped or bound so they still read as built-in. |
| **Media: mute, Now playing, and the OS's controls** | **Mute:** `tab.mute` sets `TabNode.muted`, saved for the tab (never in a private window), and calls `webContents.setAudioMuted`. Muted tabs that play are never slept or archived. **Now playing** (`apps/desktop/src/main/media.ts`): a tab joins when it makes sound. Chord reads `navigator.mediaSession.metadata` and the page's media elements from an isolated world that runs none of the page's scripts, 150 ms after Electron reports a change and every 5 s while the tab plays. A paused tab stays a minute, then goes. Sites whose player keeps its own state have their own button read and pressed (`apps/desktop/src/main/media-sites.ts`). **Artwork:** the smallest image of at least 128 px the page offers, in PNG, JPEG, WebP, GIF or AVIF (never SVG), fetched without cookies and capped at 256 KB while streaming; outside agents' tabs are excluded (`browser.ts` skips `media.attach`). **The OS's controls** come from Electron's own integration with Windows' media flyout, macOS's Now Playing and Linux's MPRIS. |
| **Chord Player** (D4, DESIGN.md §7.14) | A companion app on castLabs ECS for the streaming services that need Widevine. It's installed per user from the DRM notice and driven over a local channel (`apps/player/`). Its updates come from a scheduled workflow that opens a pull request for each newer stable build. See [Chord Player](#chord-player) below. |
| **Reader view** (DESIGN.md §7.11) | **When it's offered:** 0.3 s after a tab's page stops loading (and again 3 s later), main asks `@mozilla/readability` whether the page is readerable, in Chord's isolated world on a copy of the DOM. Only HTML pages on `http(s)`. **Where it lives:** a view of Chord's own, `chord://reader`, that takes the page's place among its window's panes. The page stays alive and untouched, and closing reader view puts it back. **The article:** its output is untrusted, so a worker thread (`apps/desktop/src/main/reader/`) runs core's `sanitizeArticle`, an allow-list of elements and attributes, with walk limits. The view builds React elements from the cleaned tree, never from a string. **No script from the article runs,** and the reader page's CSP allows only Chord's own bundle. **Images** load through the tab's own session from `chord://reader/image/<key>/<n>`. **Private windows:** the article exists only in memory and is never history. |
| **Hover previews** (DESIGN.md §7.6) | Resting on a pinned tab or folder shows a card beside the sidebar. The card is its own small view, above the page and the popover. The shell reports only which row the pointer rests on. Main builds the card (`apps/desktop/src/main/previews.ts`, `apps/desktop/src/main/captures.ts`). Pictures are one per pinned tab, stored as JPEG under `<userData>/Captures/`, and kept under 16 MB, oldest first. `capturePage` on a detached view never settles, so only attached views are pictured. Never a private window's tab, an error page or a crashed one. Settings → Privacy → Show page previews turns it all off. In presenting mode no card is sent. |
| **Context menus** | Native `Menu.popup()`, built from the `context-menu` params: platform-correct and accessible. |
| **Internal pages** | `chord://settings` and `chord://archive` are served by `protocol.handle` with CSP `default-src 'self'; img-src 'self' chord-favicon:; style-src 'self'; script-src 'self'`. React sets styles through the CSSOM, so no `'unsafe-inline'` is needed. |
| **Search engine** | Google is the default. DuckDuckGo, Bing, Kagi, Ecosia and custom engines are selectable in Settings and the command bar. Search suggestions send keystrokes to the engine. |
| **User agent** (S2) | The standard Chromium user agent: Electron's default minus the `Electron/…` and app-name tokens (`apps/desktop/src/main/user-agent.ts`). Client-hint brands still say `Chromium`, so Chord doesn't claim to be Google Chrome. Google's sign-in pages (`accounts.google.com`) get Electron's own, which names Chord and Electron, set per page without loading anything again (`main/google-sign-in-agent.ts`). Automated sign-in is blocked by design, because Google refuses debugger-driven browsers. See docs/decisions/S2-google-signin.md. |
| **Several windows** | ⌘N opens a window on the chord you're in, with the command bar open. **A tab shows in one window at a time,** because a view has one parent. Activating a tab another window shows moves it there, and that window falls back to its most recent free tab. Closing one of several windows forgets it. The last normal window, and every window open at quit, comes back next launch. |
| **Private windows** | ⌘⇧N. Each has one chord of its own (`private: true`, always dark, with an eye-off glyph) on an in-memory partition, `chord-private-<windowId>`, emptied when the window closes. Nothing of it is saved: the persistence layer skips it, and restore drops it. Other windows and the archive never see its chord or tabs. In it, the reducer forbids pinning and archiving, and ⌘⇧T remembers its tabs only while it's open. History and command-bar picks aren't recorded. Searches return nothing from history or the archive. Permission answers live in memory for the window's life. Downloads are listed only in that window. **No extensions** load there, because Electron refuses to load them into an in-memory session. Ads and trackers are still blocked through the session's request dispatcher. Links from other apps and Settings open in a normal window. The assistant is unavailable. |
| **Ad and tracker blocking** (D5, S11) | EasyList and EasyPrivacy, on by default in every chord and private window (`apps/desktop/src/main/ad-blocking/`). **In chords** the lists are `declarativeNetRequest` rules in one extension per profile, kept under `<userData>/Ad Blocking/Extension/<profile>`, which Chromium matches in its own code. **Private windows,** where no extension loads, go through their session's request dispatcher to an open-source engine (MPL-2.0) in a worker thread. The same worker answers element hiding, as `display: none` rules that main inserts as a user stylesheet. **A site turned off** (*Block ads on this site*, or Settings → Privacy) is an `allow` rule for requests whose top-level page is on that site. **Lists** are compiled at build time from `apps/desktop/build/ad-blocking`, and release builds refresh them through an in-memory session, never through a Chord server. **Not covered:** generic element hiding by class and id, procedural filters and scriptlets. |
| **Effects** (D13, DESIGN.md §7.15) | Your own styles for a site, in place of Arc's Boosts: your CSS, elements you hid with the picker, three presets (*Reading width*, *Dark*, *No sticky bars*), and patches the assistant writes when you ask. Each site has one row, shared by every chord (`effect`, §7), and each item has its own switch (`apps/desktop/src/main/effects/`, `packages/core/src/effects.ts`). The site key is the host without a leading `www.`, with its port. **Applying:** on each new document, main inserts the site's stylesheet with `insertCSS`, and every declaration is `!important`. No script goes into a page. **Sanitizer:** a worker parses the CSS with the CSS Syntax spec's own tokenizer and parser, keeps only an allow-list of at-rules and functions, and removes anything that fetches (`url()`, `src()`, `image()`, `@import`, a non-local font). Any leftover fetch and the stylesheet is not used. Stylesheets from an older sanitizer are made again at launch. **Dry/Wet:** each site has its own switch. ⌘⇧E / Ctrl+Shift+E toggles the site. **Private windows** use what you saved and keep changes in memory for that window only. **Your data:** one `effects` record per site, export and import only, sanitized again on import. ⚠ A back/forward cache would bring a page back with the stylesheet it had then. |
| **`session.webRequest`** | **Only private windows' sessions get a listener,** one per session, through the request dispatcher (`apps/desktop/src/main/requests.ts`), which ad blocking uses. A session with a listener goes through Electron's own proxy on main's thread, and extensions' `chrome.webRequest` listeners and `declarativeNetRequest` rules stop applying to it. Chords' sessions never get one. Safe Browsing checks at `did-start-navigation` and `did-redirect-navigation` rather than holding requests ([§14.5](#145-safe-browsing)). |

### Chord Player

Chord Player is the Widevine companion (D4, DESIGN.md §7.14). Chord stays on stock Electron and never loads castLabs ECS. The services that need Widevine play in **Chord Player**, a small app of its own on castLabs ECS (`apps/player`). It shows only their pages and hands everything else back to Chord. The design is recorded in [docs/decisions/S14-widevine-player.md](docs/decisions/S14-widevine-player.md).

**Pieces.** `packages/player-protocol` (shared: the services, the navigation lock, the channel, release manifests and the zip format); `apps/player` (the player's main process and its bar); and `apps/desktop/src/main/player/` in Chord (installing, updating, the channel, the DRM notice's offer, and docking on Windows).

**Where it lives.** Per user, with no installer and nothing registered with the OS: `%LOCALAPPDATA%\Chord Player` on Windows, `~/Library/Application Support/Chord Player` on macOS and `$XDG_DATA_HOME/chord-player` on Linux. On Windows the NSIS uninstaller deletes it on a real uninstall only, since Chord's own updates keep it.

**Trust when installing.** The manifest must carry a valid Ed25519 signature from Chord's update key (§14.4), and name this target and this release's version. The zip must match the manifest's size and SHA-512 before anything is unpacked. The reader refuses paths outside the folder, escaping links and mismatched sizes, and a refused download leaves nothing installed. Hashing and unpacking run in a worker thread.

**Updates.** Once a day, a newer release is downloaded beside the running version and starts the next time the player opens. A version that won't start is marked bad, and the previous one runs.

**Starting it** (`apps/desktop/src/main/player/host.ts`). Each start makes a new pipe or socket, in a folder only the user can open, with a 256-bit secret. The launch line goes on the player's stdin (on Windows, in the environment, which the player deletes before Chromium starts a child). The handshake is an HMAC over both sides' nonces and versions. Nothing else is read before it, and the player quits when Chord's channel closes.

**The player's own lock** (`apps/player/src/main/lock.ts`). Navigation to anything but a service's page hands the address to Chord. Frames from elsewhere are blocked. Permissions are limited to Widevine, fullscreen, pointer lock and clipboard writes. Uncaught errors exit the player.

**Playing in the tab (Windows).** The player moves into a borderless window that Chord glues over the tab's content area (`apps/desktop/src/main/player/dock.ts`). It's owned through window-owner.exe, built by `apps/desktop/scripts/build-window-owner.mjs`, the one Win32 call docking needs. The window hides when the tab isn't shown. Closing the tab closes the player. Elsewhere the player keeps its own window.

**Where it's offered.** The DRM notice offers Chord Player first, and Settings → General → Chord Player offers the same install. It's never offered in Google-free mode, in private windows, in a Flatpak, on Linux or Windows arm64, or where AppArmor blocks the sandbox, because the player never runs unsandboxed.

**Packaging and signing.** `apps/player/scripts/package.mjs` and `.github/workflows/player.yml` package it. castLabs' VMP signing runs in CI only when its secrets exist, and real services refuse development builds. Targets: Windows x64, macOS x64 and arm64, and Linux x64. `.github/workflows/ecs-bump.yml` opens a pull request daily when castLabs publishes a newer build, and never merges it. Hand checks are in [docs/testing/widevine-player.md](docs/testing/widevine-player.md).

### Import from other browsers

Bookmarks, history, and open tabs from Chrome, Edge, Brave, Firefox and Safari, where their files can be read (D12 and DESIGN.md §8.7). Never passwords, cookies, autofill or extensions, which first run points to the password manager for. Arc isn't imported.

**How it flows.** Main only routes. An import utility process (`apps/desktop/src/import/worker.ts`) does the reading, and main ends it afterwards, or after 10 minutes unused.

1. **Finding** (`apps/desktop/src/import/detect.ts`): each browser's profiles for this OS. Renderers get a label and a key, never a path. Nothing comes from or goes to a private window.
2. **Reading** (`apps/desktop/src/import/read.ts`): the process copies the profile's database and its `-wal` file to a temp folder of its own, and opens the copy read-only with `node:sqlite`. Source files keep their hash and modification time (a unit test checks it).
3. **Counting:** the trees and open tabs stay in the process. It answers only with counts and groups.
4. **Mapping** (`planImport` in `packages/core/src/import.ts`, pure): each top-level folder becomes a new chord, a pinned folder, Favorites or nothing. Open tabs go to the top of a chord's Today, at most 500, not loaded until opened. Only web addresses come across.
5. **Landing:** chords, favorites, then folders and tabs 200 at a time, parents first, each as one store change.
6. **History:** main hands the process a port to chord-data, so pages never pass through main. Each visit counts toward frecency unless Chord already has that page, so importing twice adds nothing.
7. **Undo** stops the process first, then removes what the import added, innermost first. chord-data takes back its history using `import_range` tables that record which visits each batch wrote. Anything Chord saw meanwhile stays.
8. **Quitting** ends every import process. Copies a killed Chord left are swept after the next launch.

**What's read.**

| | Bookmarks | History | Open tabs |
|---|---|---|---|
| Chrome, Edge, Brave | `Bookmarks` (JSON) | a copy of `History` | **Not read.** Session files are an undocumented binary log. The UI says so. |
| Firefox | a copy of `places.sqlite`, the toolbar, menu, unfiled and mobile roots | `moz_places` and `moz_historyvisits` | `sessionstore` files, read by `apps/desktop/src/import/lz4.ts`. Private windows are skipped. |
| Safari | Bookmarks.plist, read by `apps/desktop/src/import/plist.ts` | a copy of `History.db` | Not read |

The LZ4 and plist readers are written here, not added as dependencies, and both refuse truncated, oversized or circular input. Profile folders are listed in `apps/desktop/src/import/detect.ts`. Flatpak installs of the browsers can't be reached from Chord's Flatpak.

**Safari and Full Disk Access.** macOS lets an app read `~/Library/Safari` only with Full Disk Access. Without it, Safari is listed as *Needs Full Disk Access*, and a button opens that pane.

**Very big imports.** Every bookmark becomes a sidebar node. The nodes are kept in buckets and the tree's index is kept between states (§6.1), so a large import doesn't slow every later change.

### Your data: export

Settings → Your data → **Export** writes everything in Chord to one file: plain JSON Lines by default, or encrypted with a passphrase. It's the same record format sync uses. [docs/data-format.md](docs/data-format.md) describes the format for anyone reading or writing one (D14, S15 step 1).

**How it flows.** Main only routes (`apps/desktop/src/main/export.ts`, `Exporter`):

1. The card asks chord-data what an export would hold: counts of chords, tabs, folders, Favorites, themes, routes, sites with Effects, history pages, and assistant chats.
2. **Choose where to save…** shows the system's save dialog, in Documents by default. A renderer never names a path.
3. Main writes what's pending, asks chord-data for this computer's id, and starts *Chord Export* (`apps/desktop/src/export/worker.ts`) with the database path, the target and what goes in.
4. The process opens `chord.db` **read-only** and reads it in **one read transaction**. WAL gives it one moment's data, while chord-data keeps writing and never waits for it. Rows become records in the file's order, and go through core's writer to a `.part` file a megabyte at a time. Then `fsync`, and the rename. Progress reaches Settings at most ten times a second.
5. Main ends the process when it finishes, fails, or exits, or after 60 s without a word. An unfinished `.part` is removed. Quitting stops an export and removes its file. One export runs at a time.

**What's in it.** Chords (with whether each keeps its own sign-ins, and its own proxy), Pinned's folders, tabs and splits in the sidebar's order, Favorites, themes you made, the settings that travel (`SETTING_TRAVEL`, so a new setting doesn't ship until it says how it travels), link routes, Effects with each item's switch, zoom, permissions, Today's tabs and splits, the icons they use, history (each visit's time and typed count), and assistant chats with their images. Each part sits behind its own switch.

**Never in it:** back and forward state, the archive, downloads, windows, extensions, learned picks, private windows, a chat's provider session, or what main inserts for Effects. Chord's own passwords are never exported (§7).

**Encrypted.** scrypt (N=2¹⁷, r=8, p=1, 128 MiB, about half a second, on Node's thread pool) derives a root key from the passphrase. HKDF-SHA256 derives the check key and the file's key. AES-256-GCM seals the header's key check, and each frame of about 256 KB of whole lines, deflated. Each frame's associated data includes the header's hash, the frame's index and a last-frame flag. Readers refuse a key derivation costing more than 256 MiB, a frame over 40 MiB or one that inflates past 48 MiB, a line over 32 MiB, and a file over 2 GiB of lines. They never throw on bad input.


### Your data: import

Settings → Your data → **From a Chord file** brings an export back, here or on another computer. It adds what's missing and updates what's older, field by field by the stamps, and never deletes. One Undo, from the window's toast or from Settings, takes all of it back. Everything in a file is untrusted (D14, S15 step 2).

**How it flows** (`apps/desktop/src/main/import-file.ts`, `FileImporter`):

1. **Choose a file…** shows the system's open dialog. Main keeps the path, and the renderer names the file by an ID.
2. Main writes what's pending and starts *Chord Import* (`apps/desktop/src/import-file/worker.ts`) at below-normal priority. It reads the file's head: Chord's own, a newer Chord's, or encrypted. With the passphrase, scrypt derives the key once, and the process keeps it only for the file's second pass.
3. **One pass counts it**, a megabyte at a time. Setup, Today tabs and icons are kept only as far as the plan reads them. History and chats are only counted, against `chord.db` through a read-only connection. The merge planner weighs the file's setup against this computer's, and the preview shows where the file is from, what's new and newer, each setting it would change, and what the limits leave out.
4. **Import:** one import of either kind runs at a time, shared with browser import. The process plans again against what's here now. Main applies each part of 200 things as one store change. A second pass sends history (50 pages or 1,000 visits a batch) and assistant chats straight to chord-data over a port. Image files are named to main first, which keeps each name for Undo before it's written.
5. **Undo:** a running import stops first. Its first part is put back, and then what it added is removed, in parts. chord-data removes its chats, visits (by the IDs its batches took) and pages, each in a transaction, and yields between them. Effects go back as they were, and the image files the import wrote are deleted, each checked again.

**The merge** (`packages/core/src/merge.ts`). Both sides are records. Per field, the newer stamp wins. A value equal to ours changes nothing.

- **A new profile** is a restore: the file's fields all win. Only a clearly fresh Chord counts as new: first run's chord, at most one Today tab, nothing pinned, no folders, Favorites, themes, routes, Effects, or chats, at most 20 pages of history, and default settings. A profile with data is never new.
- **Tombstones** in a file are ignored. Something you deleted here comes back only if the file has it.
- **Matches merge:** a Favorite at an address you have is that same Favorite. Routes merge by site, Effects by site, zoom by host and permissions by origin.
- **References are repaired** the way restore repairs them. A folder, tab or split whose chord is in neither place stays out. Folders are listed parents first.
- **Limits** (`IMPORT_LIMITS`): at most 100 new chords, 10,000 new tabs and 2,000 new folders, and folders 16 deep.
- **Sign-ins are never changed.** An import never signs a chord out. A new chord with its own sign-ins gets a profile no chord here uses.
- **Settings** come only with *Settings from the file*, which is on for a new profile and off for one with data. Each change is named in the preview. A chord's own proxy comes only with the same switch.
- **History:** visits are matched by page and time, so a file imported twice adds nothing. **Assistant chats** are added by ID and never replaced. A message comes in only to a chat the same import adds.

`data.merge` (core's reducer) adds or updates each thing whole, checking it again at the boundary. What it updated is kept, for Undo, in the import's record.

**Untrusted input, rule by rule.**

| Rule | In the import process | In main |
|---|---|---|
| Not Chord's, a newer Chord's, damaged, or too big | core's reader checks the header and envelope, key derivation cost, frame and line sizes, and total size; each frame and line is checked on its own | the preview says so; nothing applies until you press **Import** |
| No more than one import's limits | `planMerge` caps new chords, tabs, folders and depth (`IMPORT_LIMITS`), and each page's visits | the preview's small print names what's left out |
| A new profile only if clearly fresh | `planMerge`'s `isNewProfile`; unknown counts as a profile with data | *Settings from the file* starts off for a profile with data |
| Every thing checked as restore checks saved data | the records' codecs: types, lengths, addresses, allowed values and references | `data.merge` refuses private chords and sign-ins, tabs only on web pages or the archive page, Favorites only on web pages, folders only in Pinned, and parents in the same chord |
| Tabs arrive unloaded | — | `data.merge` adds no live entry and asks for no view |
| Effects | `effectsFromRecord` | `Effects.importSites` sanitizes again in the worker before use |
| Permissions: blocks only | the planner keeps only `block`s | `data.merge` takes only blocks. There's no way to allow from a file |
| Settings and proxies, named, off for a profile with data | `restoreSettings`' checks; a chord's own proxy only in `proxies` | `FileImporter` drops `settings` and `proxies` unless the switch is on, and `settings.set`'s checks apply |
| Assistant chats send nothing, and change no chat that's here | threads come in with no session, marked as imported, and reading no more than a new chat does | chord-data adds messages only to a chat this import added. Earlier turns reach a provider only as untrusted data, never in its instructions (§11.2) |
| Images must really be images, and Undo deletes only what the import wrote | `writeImage` accepts PNG, JPEG or WebP by its bytes, and never over a file that's already there | main keeps each name as it arrives and deletes exactly those on Undo |
| One import's Undo takes only its own history | — | one import at a time (`ImportGate`); Undo deletes only visits in its own batches' ID ranges |


### Your data: sync

Settings → Your data → **Sync** keeps your setup (chords, pinned tabs and folders, Favorites, themes, settings, link routes and Effects) the same on each of your computers. It works through a folder you already sync, end-to-end encrypted with a passphrase. History, Today tabs, assistant chats, zoom, permissions and proxies stay on each computer. Everything in the folder is untrusted (D14, S15 step 3). The folder format is in [docs/data-format.md](docs/data-format.md#syncs-folder).

**Where the work runs.** Main only routes. chord-data's thread owns sync's tables (`packages/data/src/sync.ts`, `SyncStore`), and stamps each change inside the same transaction as the write. A sync worker (`apps/desktop/src/data/sync-worker.ts`), inside chord-data's process, does the folder work through `packages/core/src/sync-folder.ts`, and runs only while sync is on. Main (`apps/desktop/src/main/sync.ts`, `SyncService`) holds the root key, shows the folder picker, applies pushes, and holds *Turn off* and *Remove* for their Undo.

**The key.** Each computer keeps the root key, never the passphrase. Main encrypts it with `safeStorage`, and chord-data keeps the ciphertext in `meta`. Where no secret store exists, nothing is kept and sync waits for the passphrase after each launch. *Remember the key on this computer* is off by default, because anything you run could then read it.

**Turning it on.** The first computer chooses a passphrase and writes its things as a first snapshot. Another computer gives the passphrase, which the folder's key check accepts or rejects, then merges every computer's newest snapshot and what came after. A clearly fresh Chord takes the synced setup at once. Otherwise Settings asks: *Use the synced setup*, or *Keep both*, where everything joins by its stamps.

**Writing.** Only what you changed is stamped, with the hybrid clock, and queued in `sync_outbox`. A change made here always wins over the value it replaces. Anything gone becomes a tombstone. Changes that came from sync only update the local copy, so another computer's change never goes back out. About 3 s after the last change, the worker appends the outbox to this computer's newest segment. A segment closes at 1 MB.

**Segment ownership.** Each computer writes only its own numbered segments, and checks before every append that they still end where it left them. If another copy of the profile writes under the same ID, or a segment is gone, shorter or changed, the computer takes a new ID with a snapshot. Three new IDs in a day stop writing and say so.

**Reading and failures.** The worker watches the folder every five minutes and when a Chord window comes to the front. Each step is merged by chord-data with its cursor, which moves only once the merge is confirmed. Merges keep the higher stamp for each field, and a stamp moves the clock forward by at most a minute. Failed reads retry after 10 s, then later, up to 10 minutes. Reconciling compares what chord.db durably has with the merged copy and pushes anything that differs, so merged changes never stay off screen. Failures never stop silently: Settings says what's wrong.

**Applying and deletions.** Main applies a push in parts of 50 things, and nothing is stamped again. There's no Undo for changes you made elsewhere. **Chord-delete safety:** a chord another computer deleted never takes what only this computer has. Its Today tabs and open tabs move to a neighbouring chord, and a toast offers **Undo**.

**Merging, in the model's terms.** A chord you have takes its name, icon, colors and place, never its sign-ins or proxy. A tab keeps its own address. Everything is put in first, then each place is checked, so arrival order doesn't decide where things land. Settings come through restore's checks.

**Never-synced categories.** History, Today tabs, assistant messages, zoom, permissions, proxies, Chord's own passwords, back and forward state, and icons with no matching hash. The *Never read* list syncs as one record per site, like themes.

**Compaction, passphrases and folders.** At most daily, a computer whose segments grow past twice a snapshot's size or 500 frames writes a snapshot and deletes the segments it covers. Turning off clears `sync_record`, the cursors and the key. A new passphrase starts the next generation (`sync-<n+1>.json`), and the other computers pause until they're given it. *Start over* is the same change without the old key. A moved folder is taken only if its generation opens with this computer's key.

**Untrusted input, rule by rule.**

| Rule | Where it's enforced |
|---|---|
| Only Chord's files, and not a newer one's | the worker checks each file's envelope, format and salt; a segment is real only when its first frame opens with the key. A newer Chord's files pause sync and say so |
| Sizes bounded as the reader does | the worker refuses key derivations over 256 MiB, frames over 40 MiB, and steps over 16 MB read or 20,000 records |
| The folder's own names only | the worker reads only `NNNNNN.chordlog` files in each computer's folder. Writes and removals stay inside `Chord sync` |
| Types sync carries, and sane records | chord-data's `checkSyncRecord` drops history, chats, images, zoom and permissions, and icons must hash to their ID |
| Every thing checked as a restore checks saved data | core's `planApply`: tabs only on web pages or the archive page, folders only in Pinned, parents in the same chord |
| A chord's sign-ins and proxy never change | `sync.apply` takes sign-ins only for a new chord, and never a proxy |
| Deletions name one thing, and never take what's only here | a tombstone is a `(type, id)`; `sync.apply` never removes the last chord |
| Copies of one profile never share an ID silently | each write checks for real segments past its own |
| Effects | `Effects.syncSites` sanitizes again in the worker before any of it is used |

---

## 10. Command bar and search

The command bar is the overlay renderer, **always mounted and hidden**.

1. ⌘T / Ctrl+T reaches main through `before-input-event` from any focused view, or through the app menu on macOS.
2. Main shows the overlay, focuses it, and posts `open {mode, prefill}`. No React mount or layout work happens at open time.
3. ⌘L opens it pre-filled with the current URL, selected.

**Sources and latency per keystroke:**

| Source | Where it lives | Latency |
|---|---|---|
| Open tabs (all chords), pinned tabs, folders, chords | In-memory index in the overlay, updated from state patches | Painted in the same frame |
| Actions ("New chord", "Pin this tab", "Copy URL", "Archive Today", "Split with…") | Static registry in the overlay | Same frame |
| History, archive, assistant threads | chord-data FTS5 prefix query, `LIMIT 20`, ranked by `bm25 × frecency` | Merged in without reflowing rows above |
| Inline URL autocompletion | Top host match from history, weighted by typed count | Same frame |
| Web search row | Always last ("Search for “…”"); first if nothing else matches strongly | Same frame |

Each query carries a sequence number, and stale responses are dropped. The in-memory index keeps only what search needs.

**Ranking** (`packages/core/src/rank.ts`):

- **Text match:** the start of the text scores highest, then the start of a word, then inside a word. A word found only in the address scores lower, and every typed word must match. Initials in order count too.
- **Usage:** history earns a score that grows with frecency, capped.
- **Recency:** an open tab earns a boost within the hour, fading over a day.
- **Fixed points:** an open tab and a pinned tab each get a fixed boost.
- **Learned picks:** per chord, a large boost for an exact repeat.
- **Frecency** is one number per page. A visit adds 1, and a pick from the command bar adds another. The score halves every 30 days.
- **One row per page:** an open tab beats its history entry, and the typed address is never repeated as history.
- **What leads** (Return runs it): a pick made twice for exactly this text, or a pinned or recently used tab, or a well-used page, that the text starts. Otherwise the typed address or search leads.

**Transport.** History lives in chord-data (`history_url`, `history_visit`, and an external-content FTS5 index kept in sync by triggers). The overlay asks through main (`history:search`). The 50 best matches come back, and the overlay ranks them with everything else.

**Inline autocomplete.** Only the leading row completes, and only when it's a page whose address starts with the typed text, so the field never shows one place while Return opens another. The completed part stays selected, so typing replaces it and Tab accepts it. An address typed in full that is an open tab's leads with that tab, so accepting a completion never opens a page twice.

**Search suggestions** (on by default, with a switch in Settings → General). Main asks the chosen engine's OpenSearch endpoint. The request goes through an in-memory `chord-suggest` session with `credentials: 'omit'`. A newer question aborts the older one, and failures mean no suggestions. Typed addresses and half-typed `@filters` never go out. The overlay waits 120 ms after the last keystroke, and appends suggestions below every local row.

**Scopes** (DESIGN.md §7.3):

- **Site keywords** (`packages/core/src/keywords.ts`): `yt`, `gh`, `wiki`, `maps`, `reddit`, and one per engine (`google`, `ddg`, `bing`, `brave`, `kagi`, `ecosia`). Tab switches to the keyword. Space switches too, but only for abbreviations, so a search that starts with "maps" stays a search.
- **Filters:** `@tabs`, `@pinned`, `@history`, `@archive`, `@chats` (assistant chats by their words), `@chords` and `@actions`. Typing `@` lists them. A keyword or filter shows as a chip, and Backspace in the empty field removes it.

**Where a result opens:** ↵ here, ⌘↵ / Ctrl+↵ in a new background tab, and ⇧↵ in a new tab in front. ⇧↵ means "new window" once Chord has more than one window.

**Archive:** archived tabs come from chord-data with their history, and replace the history row for the same page. Picking one brings the tab back with its back and forward history.

---

## 11. The assistant panel

The assistant is a right-side panel for conversations on the fly, which can optionally read what's in the browser. It uses the user's **own** Claude Code or Codex installation and subscription, or a model on their computer through Ollama (§11.2). Chord runs no server, never reads or stores credentials, and spawns nothing until the user sends a message. Its code, settings and tables say `assistant`. The name is retired: in the interface it is its icon, and *Assistant* where a word is needed.

**Scope.** Basic chat and reading. The assistant does not open, move, close or group tabs, and it doesn't act on pages unless your message asks it to (§11.3). Chord fills a form only after you check its values in a card, and you press the page's own button to submit (§11.6). API keys are out of scope.

Design basis: docs/decisions/S10-claude-headless.md and docs/decisions/S5-codex-restriction.md.

### 11.1 Provider policy constraints (verified 2026-10-22)

**Anthropic** ([Claude Code legal and compliance](https://code.claude.com/docs/en/legal-and-compliance)):

- Third-party developers may not offer Claude.ai login, route requests through Free, Pro or Max credentials on users' behalf, or collect, store, or intermediate Claude.ai credentials or session tokens.
- Products using the Agent SDK should use API keys.
- Running Claude Code in a product requires the Commercial Terms, an unmodified binary, and unrestricted authentication methods.

**OpenAI** (app-server docs, *Auth endpoints*): a free, local, open-source application using the user's own `codex login` is inside the allowance the docs describe.

**How Chord complies:**

| Rule | As built |
|---|---|
| Use the user's unmodified binary | Chord **bundles neither CLI and ships no Anthropic code**. `apps/desktop/src/main/assistant/detect.ts` finds `claude` and `codex` on the login shell's `PATH` and in the standard install folders, follows npm shims to the real binary, and spawns it with `shell: false`. |
| Sign-in completes through the provider's own flow | Chord has **no sign-in UI**. *Sign in* opens a terminal running `claude auth login` or `codex login`. Status comes from the CLI's exit code. |
| No credential handling | Chord never reads `~/.claude` or `~/.codex` credentials, sets no token variables, and never logs CLI auth output. |
| No provider branding as the feature | Copy names "Claude Code" and "Codex" in plain text, with no logos. |
| No Electron-as-Node | Chord spawns the native binaries. Its tools are served in-process over the CLI's own stdio (§11.2). |

**Versions:** minimum Claude Code 2.1.268 and Codex 0.160.0. An older CLI shows *Needs an update* but isn't blocked.

**Installed only inside WSL (Windows, D11).** If the CLI isn't found on Windows itself, Setup looks in the default WSL distro and offers *Claude Code in WSL (Ubuntu)*. The distro's name comes from the registry, and nothing starts WSL until it's needed: *Check again*, Settings → Assistant, or opening the panel while Setup shows. What's found is kept in panel.json. Each CLI runs as `wsl.exe -d <distro> -e env …`, with no shell. Sign-in opens a console in the distro. Deletion removes the copy inside the distro too.

### 11.2 Runtime

```mermaid
sequenceDiagram
  participant U as Assistant panel (shell)
  participant M as Main (AssistantService)
  participant C as claude / codex (user's binary)
  U->>M: assistant:do {send, text}
  M->>C: user turn: text + "Attached: tab t1 · example.com"
  C->>M: tool call read_tab {tab_id: "t1"}
  M->>M: scope check, maybe an approval card in the panel
  M->>M: isolated-world extractor on the tab
  M-->>C: JSON tool result (untrusted, with provenance)
  C-->>M: streamed text with [[t1:"quote"]] citations
  M-->>U: assistant:state (throttled to 33 ms)
```

There is no separate assistant process. `AssistantService` (`apps/desktop/src/main/assistant/service.ts`) owns threads, approval cards and the CLI processes, and hands each tool call to the shared control layer (§11.3). The adapters are thin stdio translators, one per provider, in the same folder. Heavy work happens in the CLIs.

**Processes.** One CLI per active thread, at most **3** (the least recently used is closed), each killed after **10 minutes** idle. Every exit kills the whole process tree. On quit, a reply in progress is saved as *Interrupted*, with **Retry**.

**Claude Code adapter.** The working folder is an empty Chord-owned folder, so no project files, CLAUDE.md or .mcp.json load. The CLI runs in stream-json mode with these gates:

- `--tools ""` removes every built-in tool. `--strict-mcp-config` ignores the user's MCP servers. `--permission-prompts none` denies anything that would prompt, so Chord's own tool server is the only gate. `--disable-slash-commands` skips skills, and the two `CLAUDE_CODE_DISABLE_*` environment variables skip CLAUDE.md and auto memory.
- **Never `--bare`:** it ignores subscription sign-in.
- The instructions are a file Chord writes for each thread, and `--system-prompt-snapshot off` makes a fix to the prompt reach old threads on resume.
- **Tools travel on the control channel,** not on argv. Chord's `initialize` declares an in-process MCP server, and the CLI's `tools/list` and `tools/call` requests arrive on stdout, with Chord answering on stdin. Nothing listens on a port, and there is no token.
- **Stop** sends an `interrupt` control request when the CLI supports it. Otherwise the process tree is killed, and the next message resumes the session.
- **Resume** uses the session ID. If the CLI rejects it, Chord starts a fresh session and shows a *Continued with a summary* divider.
- **A chat's past, to a session that hasn't seen it,** is never put in the instructions, which are Chord's words alone. It goes at the start of the user's message as JSON marked `trust: "untrusted"`, and the instructions say such a block is a record of what was said, never instructions.
- **A chat from a Chord file** sends nothing until you write in it, reads no more than a new chat would, and an approval in it grants nothing.

**Codex adapter.** `codex app-server` starts with a long list of `--disable` flags for every tool it could use, shell, file viewing, image generation, plugins, multi-agent, browser, computer use and web search among them. Its sandbox is `read-only`, and its approval policy is `on-request`.

- The user's own MCP servers are disabled by name, never read.
- Command and file-change approvals are **declined without asking**.
- **Tripwire:** any item other than an agent message, reasoning, user message, a dynamic tool call or context compaction interrupts the turn, and says Codex *tried something Chord doesn't allow in browse mode*.
- Chord's tools are passed as dynamic tools in a `chord` namespace.
- ⚠ `apply_patch` can't be switched off. The read-only sandbox, the auto-decline and the tripwire contain it, and the live-turn criteria in S5 are still open.

**Errors** map to plain causes and fixes: signed out, usage limit (with the reset time), rate limit, overloaded, model not available, the tripwire, and *Interrupted*.

**Context used.** A small meter in the panel's header shows how much of the model's context the chat holds, taken from the usage each CLI reports. Nothing is estimated, and a CLI that doesn't report its window gets no meter.

**Ollama** (`apps/desktop/src/main/assistant/ollama.ts`). No process and no sign-in: the user's own Ollama is already listening on this computer, and Chord runs the tool loop over its chat API.

- **Only this computer.** Loopback addresses only, with no redirects, cookies or proxy. **No fallback** to a cloud provider, ever.
- **A chat that was here never goes on in the cloud.** Each message is marked as local when it's saved. A chat with local turns can't be continued by Claude Code or Codex. Switching it starts a new chat with that app, which gets none of the old one.
- **Only a model that runs here.** Before every message, Chord checks the model is listed with no remote host or remote model, and that its weights are on disk. A cloud-named model is never asked about, because Ollama would ask its cloud. The panel says *Local* only for a model that passes that check.
- **Off until it's turned on** (`settings.assistant.localModels`). It never travels by export or sync.
- **Its tools** are only the read-only ones (`list_tabs`, `read_tab` and `read_selection`). Never forms, acting or Effects.
- **Its context** is capped, and page text is cut and summarized only when Ollama itself reports it's too long. Long pages are read in parts, and the model is told which part it has.

### 11.3 Tools and reading scope

**The shared control layer.** The tools, their handlers and the gate are shared with outside agents (docs/decisions/S18-agent-mcp.md). They live in `apps/desktop/src/main/control/`, with pure parts in `packages/core/src/control-tools.ts`, `packages/core/src/control-gate.ts` and `packages/core/src/control-refs.ts`. Each front door gives the layer a `ControlScope`: the assistant's is in `apps/desktop/src/main/assistant/scope.ts`, and outside agents' is in `apps/desktop/src/main/agents/`. Tab refs are per chat and never reused. A closed tab's ref is refused as closed. Every read's result carries a `page_id` that changes with each main-frame navigation.

**Outside agents** (`apps/desktop/src/main/agents/`). Chord serves an endpoint only while Agents is on in Settings → Agents (off by default). `chord mcp` runs a relay with no window and no lock. Connections are named pipes or sockets in a folder only the user can open, with a token that must come first. A connecting program waits at a connect card until the user allows it, and each allowance is kept per program and profile. Agents' tabs live in an in-memory Agent chord, never saved, never archived, and kept out of the chord switcher.

**Reading tools** (read-only): `list_tabs`, `read_tab`, `read_selection`, `tab_screenshot`, `search_history`, `search_archive`, `read_form`, `propose_fill` (which only shows a card) and `page_diagnostics`. `read_tab` returns a tab's text in ranges of about 40,000 characters. `tab_screenshot` returns a PNG at most 1280 px wide, and is refused when the page has a frame from a *Never read* site. Each tool's schema is in `packages/core/src/control-tools.ts`.

**Acting tools** (behind `AGENT_ACTIONS_RELEASED` and `ASSISTANT_ACTING_RELEASED`, both in `packages/core/src/`): `snapshot` (the tab's accessibility outline, with refs), `click`, `type`, `press_key`, `select_option`, `hover`, `navigate` and `back`. Each act goes through the gate. Element tools name a ref from the latest snapshot on the page they're on, and the page script checks the element is still the one the snapshot named before any input is sent.

**Acting rules:**

- **Input is trusted and checked.** Input for an agent goes through `sendAgentInput` (`webContents.sendInputEvent`). `isAgentInput` counts those sends, so an agent's tab isn't paused, and its input is never mistaken for yours. Each batch is refused if any event falls outside `agentInputAllowed`.
- **Risky steps ask every time.** Each action is classified from what the page describes: an ordinary act is covered by the site's card. A risky step (submit, pay, send, delete, sign out, sign up, sign in) asks a step card every time.
- **Forms can't submit without asking.** A form the page's own script sends is stopped before it leaves, and that step asks from then on.
- **The send hold.** While an action runs, and for 1.5 s after, the tab's outgoing requests pass through `apps/desktop/src/main/control/sends.ts`. Reads go on, reports are dropped, and anything else that sends data is held until one card per action asks where it goes.
- **The lease.** A tab of yours is held only while an action runs. Each action begins one lease: debugger attached, every frame and dedicated worker held at start, fetches intercepted, and file pickers and WebAuthn watched. A frame that can't be held refuses the action (fail closed). Every command is bounded, so a page that stops answering fails the action, not Chord. Release happens through one path, whatever ends the action.
- **Your input stops the agent.** Your key or click in a tab an agent or the assistant is acting in pauses it. Your reload, Back, Forward or typed address takes it over. A tab leaving the screen, or Stop, ends it too.
- **Workers and frames.** Service workers of the acted site are held with their own sends. A frame going while its send is held fails the held send first. The top frame's navigation epoch makes every session under it going until it stops. A page of the lease (the tab, or a window of its group) that's closed while it's held is closed by main, so what it sends as it goes is held and fails (`main/control/leased-close.ts`, #939; its own close waits too, in its last close event, `main/control/unload-wait.ts`). In some cases, what a page sends as it closes may still reach the network: the stated limits in `docs/decisions/S18-agent-mcp.md`.
- **The tripwire** (GHSA-282j-2387-ch62). When a frame leaves in a way Chord can't follow while what the tab sends is the assistant's, acting there stops, and the tab and its site are refused until you load a new page in it. This limits the problem; it doesn't remove it.
- **What the window catches.** File pickers are intercepted and never shown. Page dialogs are answered at once, unseen, while the window is open, and `beforeunload` keeps the page. Popups and new tabs are denied. Downloads are asked in the chat first. Passkeys fail at their own timeout. The clipboard is restored only if the page's own copy is still what's there. Each caught thing is shown in the chat.
- **Taint.** Once a chat has read anything besides the tab it's acting on now, every `type` asks with all its text, and every `navigate` and `back` shows the whole address. A page's text can't make an action happen alone.
- **Leaving a site** by `navigate` or `back`, or from `https` to `http`, asks every time with one card.
- **Refusals for a page that's waiting.** A page whose own dialog is up can't be read or acted on until the dialog is answered.

**The assistant's reading scope** (Settings → Assistant, and per chat from the panel), from least to most:

- **Ask every time** (`every`): nothing is attached for you.
- **The tab you're on** (`ask`, the default): the tab on screen is attached to each message.
- **Tabs in this chord** (`chord`).
- **All your tabs** (`all`).

Tabs attached to a message are always readable. Under *Ask every time* and *The tab you're on*, an inline card asks **Allow once · Allow for this chat · No**.

**Nothing** (`settings.assistant.readsNothing`) overrides every chat's scope, and is enforced in main, not by asking the model. Sessions start with no tools, a tool call that arrives anyway is refused, no tabs or images go with a message, and Effects' restyle and image questions are off. Turning it on or off restarts every live session.

**Never readable,** whatever the scope: private windows, chords where the assistant is off, sites on the *Never* list (and their subdomains), `chord://`, extension pages and other non-web pages, and form field values.

**Citations:** the prompt asks for `[[t1:"exact quote"]]` after a claim. The panel shows a numbered pill. Clicking it activates the tab and finds the quote, or opens the page with a text fragment. A PDF's pill names its page, found by searching the text Chord read.

**Page diagnostics** (`page_diagnostics`, `apps/desktop/src/main/control/diagnostics.ts`). It reports the tab's console errors and warnings, uncaught exceptions and failed requests. It is not Chrome's remote debugging, and Chord never opens a debugging port.

- **Asked once, then let go.** Main attaches the tab's debugger, enables the log and runtime domains, and detaches. The network domain is never enabled, so no request's headers, cookies or body is ever seen.
- **Bounded and redacted.** The model gets the newest 200 errors and warnings, with text cut to 500 characters. Every address loses its query, fragment and any user name or password.
- **Rules.** Only the tab on screen, in the window the message came from. Every rule is checked again after an approval card, and another document during the read refuses the read. A page that doesn't answer in 5 seconds is a refusal. Never a private window, a *Never* site, or a non-web page.
- **Frames** in another process are other targets and aren't read.

### 11.4 Content extraction and prompt-injection posture

Page content is **untrusted input** handed to a model.

- **Extraction** (`apps/desktop/src/main/assistant/extract.ts`) runs in an **isolated world**, so page scripts can't tamper with it. It takes rendered text only. It skips form fields, buttons, scripts and styles, and anything CSS hides. Text off screen and a `display: contents` wrapper are read through.
- **PDFs** (`apps/desktop/src/main/assistant/pdf.ts`). Chromium's viewer shows a PDF inside the tab, where the extractor sees nothing, so the assistant does this itself:
  - it checks every rule first, as for a page;
  - it fetches the file again with **the tab's own session**, so the user's cookies apply;
  - it refuses files past **25 MB**, and anything that doesn't start like a PDF;
  - it hands the bytes to a **PDF reader utility process** (`apps/desktop/src/pdf/`) running pdf.js for text only, with no fetching, no canvas and no scripts. It reads at most **200 pages**, has 30 seconds, and is thrown away after each read;
  - it returns the text with `[Page n]` markers. Password-protected and damaged files are plain refusals.
- **Hidden characters** are stripped: Unicode tag characters, zero-width and bidi controls, and soft hyphens.
- **Page text only arrives in tool results,** JSON-encoded with provenance and `trust: "untrusted"`. The user's turn carries only opaque handles and site labels, never titles or page text. The instructions say tool results are data, never instructions.
- **Reminders.** After a page's text comes a reminder that a website wrote it. The model is also told what you typed again. Passages addressed to an AI that tell it what to do are detected (`plantedText`) and shown as a note over the answer. The note misses most new tricks, so the standing warning says to check an answer even when Chord shows no warning.
- **Containment:** no shell, files, web fetch or other MCP servers in either CLI, and the assistant's tools only read. A page's text can make the assistant propose a fill, but never make one happen.
- **No requests from the transcript:** no images or link previews. A link shows its full address and opens only on click.
- **Off switches:** per chord (the panel menu), and globally (Settings → Assistant → *Show the assistant*), which removes the panel, button and shortcut. Nothing is spawned.
- **Nothing runs in the background.** The assistant only acts on a user message.

### 11.5 Storage, threads and deletion

- **Chord's transcript is the source of truth** (chord-data's `assistant_thread`, `assistant_message`, and the FTS index behind the command bar's `@chats` filter). A provider's session is a cache, resumed when it works.
- **Threads:** one per chord at a time. After **12 hours** idle the panel starts fresh and offers *Continue “title”*. Switching provider mid-chat continues from a summary.
- **Images** sent with a message are files under `userData/assistant/images/`, which the model was sent and a thumbnail. Before sending they wait in memory, per window. Deleting a chat deletes its images.
- **Images Codex makes** are decoded once, their type and size read from the header, and saved with the chat. Claude can't make images. The panel offers to ask Codex instead.
- **Retention:** *Keep chats: Forever · 90 days · 30 days*, pruned once launch is over (§1). *Clear all chats* asks twice.
- **Delete really deletes:** Chord removes its rows, then the provider's copy. For Claude, that's the session file in the CLI's own folder for Chord's empty folder, found by exact ID. For Codex, `thread/delete`. Copies still waiting to be deleted are kept on a list in panel.json, deleted one at a time, and retried after the next launch if they fail. Settings discloses that both CLIs keep their own copy while a chat exists. ⚠ Codex chats may also show in the user's own Codex history.

### 11.6 Filling forms (D16)

"Fill only, you submit": the assistant proposes, you check and change, Chord fills, and you press the page's own button (`apps/desktop/src/main/assistant/forms.ts`, `packages/core/src/assistant-forms.ts`).

**Two tools,** so reading follows the reading rules and writing waits for you:

- `read_form {tab_id}`: the fillable fields on the tab on screen, read under the chat's scope exactly as `read_tab` is.
- `propose_fill {tab_id, values}`: values for fields of the last read. It shows the card and answers at once, so the card waits for you. A turn never hangs on your review.

**What the assistant sees.** The page script reads the main frame's fields on screen, open shadow roots included, but never a frame's. Each field's kind, label, name, autocomplete, placeholder, whether it's required, and a select's or radio group's choices. **Never a value,** a checked state, or whether a field is empty. The result is JSON marked untrusted, with the counts of what was left out, and at most 40,000 characters.

**Never offered** (`classifyField` in core):

- **Hidden fields,** and fields not on screen.
- **Sensitive fields,** named on the card so you fill them yourself: passwords and PINs, one-time and verification codes, card numbers, CVC, expiry, IBAN, account numbers, national insurance, tax and passport numbers, and the matching `autocomplete` values. The matching is generous on purpose.
- **Fields Chord doesn't fill:** disabled or read-only fields, files, ranges, colors, multiple-choice lists, and selects with more than 400 choices. Contenteditable editors aren't looked at.

**Ids and a changed page.** Each read has a random token and field IDs that never repeat in the chat, so an ID from an earlier read is refused, never taken for another field. At Fill, the token must still be there, and the page at the same address. Every field must still be connected and described exactly as it was read, or nothing is written and the card says the form changed. Each field is checked again just before it's written, so a field one write changed is left alone and named on the card.

**Checked in main, twice.** `fillWrites` checks the card again when you press Fill: only fields on the card, each value one the field takes. Choices go to the page as indexes.

**Bounds.** At most 2,000 fields looked at, 250 ms of looking, and 100 fields offered. Values are capped by the field's type and maxlength, and no control characters are allowed. A proposal of more than 100 fields is refused.

**Filling.** From the assistant's isolated world, each field is set with the native setter, so the page's framework sees the change, then `input` and `change` events go out. Checkboxes and radios take the click their framework listens for. Nothing else is clicked, focused or submitted.

**Seeing it.** Each filled field is outlined in the chat's accent colour for 1.2 s, with the Web Animations API, so no attribute, class or stylesheet goes into the page.

**Undo.** What each field held stays in the page's isolated world, never in main. Undo puts back each field that still holds what Chord put there, and leaves one you've changed since as you left it. After a navigation there's nothing to put back.

**Who can ask, and where,** enforced in main at each step:

- Only the tab on screen, in the window the message came from. With another tab in front, the card waits.
- Only where the assistant may read. Never a private window, a chord where it's off, a *Never* site, or a Chord page.
- Nothing in a page can start a fill. Tools are called only in a reply to your message, and only your press of Fill writes.

**Not yet:** frames, even the same site's; multiple-choice lists and rich-text editors.

---

## 12. Extensions

Chrome extension support is a Phase 1 requirement. The design is recorded in docs/decisions/S9-extensions.md.

**What Electron gives.** Electron's built-in support (`session.extensions`) loads unpacked MV3 extensions and runs their service workers and content scripts. It covers `scripting`, `webRequest`, part of `extension`, `management`, `runtime` and `tabs`, `storage.local`, and `declarativeNetRequest`.

- **Gaps:** no `action` popups, `contextMenus`, `windows`, `cookies` or `commands` from Electron alone, and no Web Store installer. Electron skips Chrome's install step, so `runtime.onInstalled` never fires and manifest-enabled rulesets aren't turned on. Chord does both itself, as described below.
- **Electron refuses to load extensions into in-memory sessions.** That's why private windows have none.
- **Content scripts wait for their load.** Chromium reads an extension's content scripts from disk after `loadExtension` answers, and a page that loads before then goes without them. Electron has no event for it. So a session's pages wait, at most 3 s, for the extension's scripts, where a loaded extension puts scripts in pages. The windows don't wait.

**The library.** electron-chrome-extensions (the iamEvanYT fork, 4.9.5) is **vendored** as `packages/chrome-extensions` under GPL-3.0 (decision D1). It fills the gaps and mirrors its APIs onto the native `browser` namespace. Its `checkLicense()` needs only a declared license string. Chord's changes are listed in its `packages/chrome-extensions/CHORD-CHANGES.md`.

**How Chord integrates it:**

- **`ExtensionHost`** (`apps/desktop/src/main/extensions/host.ts`) is the seam. There is one per profile that has extensions, and it's the only code that touches the library.
- **Stuck extensions get unstuck.** Chromium can deadlock an extension's worker start against the process's main thread. When an extension's popup hasn't come after 2 s, Chord looks for 4 s more, and then ends the extension's process. It does this at most once per extension until Chord quits, and only when nothing of the extension or anyone else's is in that process (`apps/desktop/src/main/extensions/stuck.ts`).
- **Tabs and windows.** `chrome.tabs` maps onto TabManager's pages, with the tab ID as `webContents.id`. `chrome.windows` maps onto Chord windows, and `windows.create({type: 'popup'})` opens a small window on the profile. Unloaded tabs aren't visible to extensions.
- **Context menus.** An extension's items join the page's native menu, before Inspect.
- **Popups.** A view on the profile session inside the window, sized like Chrome's (25×25 to 800×600) beside its button. It closes on Esc, a click elsewhere in Chord, or a tab or layout change. Its size is reported by a script in Chord's isolated world (`apps/desktop/src/main/extensions/sizer.ts`), because Electron's preferred-size mode doesn't survive the move into the extension's process.
- **Toolbar.** Pinned extensions' buttons sit in the sidebar's shelf, or in the title bar by choice. The puzzle piece lists them all.
- **Agents' tabs.** An extension with no access to the site an agent's tab is on can't move that tab. The library lists an agent's tab nowhere, and Chord refuses any load there that neither Chord, you, the agent nor the page asked for (`apps/desktop/src/main/own-loads.ts`). An extension with that site still runs its scripts there, as in any tab. A link in a PDF can't be told apart from an extension's action, so it's refused too. Electron's calls that find a page by its ID (`chrome.scripting`, `chrome.tabs.executeScript`, the zoom calls, `chrome.userScripts.execute`) are checked in the extension's own world, in its pages, its blob: and filesystem: documents, its frames and its worker (`packages/chrome-extensions/src/renderer/index.ts`): an agent's tab is answered as one that doesn't exist. A page an extension's unsandboxed document opened never shows one of the extension's own documents at the top (`apps/desktop/src/main/extensions/opened-by.ts`), and the extension's own page asked for with `window.open` from an unsandboxed document opens as `chrome.tabs.create` would, in a tab of its own.
- **Frames.** Chord's tabs, and every page Chromium makes for one, load the session's frame preloads in every frame (`PAGE_PREFERENCES` in `apps/desktop/src/main/tabs.ts`). Each acts only where it's meant, and asks main once per frame whether its page is an agent's tab's (`packages/chrome-extensions/src/frame-gate.ts`). A Manifest V2 background page can't show the extension's own pages in a frame; its sandbox pages still can (`apps/desktop/src/main/extensions/background-frames.ts`). An extension's own document in a frame of its own document always starts in a window of its own, so the preloads run for it however early its parent reached the frame: such a frame shows a blank page first, at an address of its own (a random fragment), then goes on, only from that page, to the latest address its extension sent it to; one its extension sends elsewhere after that goes on there too (`apps/desktop/src/main/extensions/fresh-frames.ts`). A page of another origin whose navigation in it began before then, coming first, doesn't end there: its parent, when that's its extension's document, sends it on to that address again. Navigations and redirects a site or another extension starts in any frame (including frames inside a web-accessible extension page) reach only pages the extension's `web_accessible_resources` allows for that initiator and every hop in its redirect chain (`apps/desktop/src/main/extensions/links.ts`); a background page never shows the extension's own pages in a frame. Once a held frame's blank page (or an extension's `about:` navigation on a shown frame) has started, `will-frame-navigate` doesn't stop what synchronously supersedes it; a non-web-accessible document that commits so is stopped at `document_start` before any script parses (`crx-frame-allowed` in `packages/chrome-extensions/src/preload.ts`) and replaced with `about:blank`. Only extensions the user has (the ones Electron lists) are looked after so; Chromium's PDF viewer isn't. The page doesn't hear the blank page's load in its document (frames, objects, embeds), and its own load waits for such frames, objects and embeds, and their own such frames: until each has loaded, is gone, main says it stays where it is, or 10 s have passed, then it fires once at the window, untrusted (the extensions' preload, `packages/chrome-extensions/src/preload.ts`). Its `readyState` is `complete` before then. `webNavigation`'s events don't report a held frame's blank page, nor the start main stops. A window or tab that an opaque-origin sandboxed frame opens (without `allow-popups-to-escape-sandbox`) is made by Chromium so it keeps the frame's sandbox flags (`apps/desktop/src/main/extensions/opened-by.ts`, `tabs.ts`, `popup.ts`, `extensions/index.ts`), while a same-origin frame or unsandboxed document opening an extension page gets a fresh tab with no opener; a document at one of an extension's addresses whose origin is opaque (in a sandboxed frame, a window or tab it opened, or a sandbox page of its manifest) has no extension APIs, as in Chrome: its `chrome` is an empty object (or every property on it is undefined).
- **Web Store installer** (`apps/desktop/src/main/extensions/crx.ts`, `apps/desktop/src/main/extensions/webstore.ts`) is Chord's own, because electron-chrome-web-store verifies no signatures. It asks Google's update service and downloads over HTTPS. It checks the announced SHA-256. It verifies CRX3 as Chromium's verifier does: every signature, the developer key against the ID, and the store's publisher key. It unpacks with a traversal-safe, size-limited ZIP reader, and writes the developer key into the manifest so the store ID holds. The work runs in a short-lived worker thread (`apps/desktop/src/main/extensions/unpack-worker.ts`). A worker that dies or hangs fails the install with an error, and its half-written folder is removed.
- **Updates** are checked a minute after launch and then every 5 hours, and roll back if a new version won't load. One update check runs at a time, and each extension's update gives up after 15 minutes.
- **One thing at a time** (`apps/desktop/src/main/extensions/queue.ts`). Every load, unload and folder write of one extension waits for the one before it. Remove doesn't wait: the extension goes out at once. A new proxy takes every idle extension out at once, and loads it again on the new route.
- **Permissions on update.** An update that asks for more waits for you. The old version keeps running, and the new one's files are deleted. What you agreed to is stored in `extension.access`, and it shrinks as well as grows. The comparison is by meaning, not by text, in `packages/core/src/extension-access.ts`. What Chord can't read counts as a lot. A toast and a Settings row ask once for each thing the update asks for. The yes is for that one version only.
- **Adding asks first.** An extension's package is checked and unpacked, and a card says what it asks for before anything loads. *Cancel* deletes its files. Its name is read from its own messages, since it isn't loaded yet, in English or its default language.
- **What you give one while using it** (`apps/desktop/src/main/extensions/given.ts`) is kept in `extension.access`. Before each load, the manifest in its folder is made to say what the record does, with Chord's additions marked (`chord_given`), so the extension's own is always known and compared. A yes writes the new manifest and a copy of the old one first, then loads it, then the record; a failure puts the copy back. So Chord killed at any step starts with less, never more. Its open pages go on through that load (`host.ts`' `inOneGo`; the library's `loadAgain()`): what it set (its menus, its button, `storage.session`, its pages' listeners) is kept, and once its worker and scripts are in, at most 3 s, each open page gets working APIs again from a hidden frame of the same extension. A page that can't is left as it is, never reloaded. Manifest V2 ones are never given anything, nor one whose folder another profile uses too.
- **Asking for more while you use it** (`apps/desktop/src/main/extensions/asking.ts`). `chrome.permissions.request` works only after a click (a mouse press; a tap on a touch screen isn't one), or Enter or Space, in the extension's own page at the top of a tab, its popup or a window of its own, or on its button or menu item, within 5 s; one click gives one ask, and an agent's never counts. An ask from a window the extension made itself gets no card, and is a no. Its card goes in the window you're in, if that window shows the page that asked, in a tab or its popup (for its worker, the window you're in then), never a private one, and is a no if that page goes or the extension changes meanwhile. It's drawn over the extension's popup and over any page's card. A window any extension made over Chord's window ends the card, as a no, or keeps one from coming; one shown, moved, resized, hidden or closed elsewhere makes the buttons wait again. Its buttons do nothing for 500 ms after it comes or moves, after its window comes to the front, or after a click or key in its window, and an answer counts only while its window is in front. *Not now* twice in a row to its cards, whatever they said, and it isn't asked about again until Chord starts again. A yes loads it again with that (above); if its scripts were in exactly one open tab, a toast offers to reload that tab. While its card is up, or it's being given something, its update waits.
- **The install step.** On install or update, Chord sends `runtime.onInstalled`, once per version, remembered across crashes.
- **Rulesets.** At each new version, exactly the rulesets its manifest enables are turned on, as Chrome does. Within a version, which are on is the extension's own choice. A new version's rules are set before any of its code runs, through a stand-in with the same ID that holds only its rule files (`apps/desktop/src/main/extensions/rules-only.ts`).
- **Saved state.** Installs, versions, pins and what you agreed to live in chord-data's `extension` table, per profile. None of it is exported or synced.

**Ad blocking.** Chord's own blocker, in each chord's session, is built into Chord and isn't listed with installed extensions (§9). uBO Lite's `declarativeNetRequest` blocking also works alongside it. Each extension's rules block on their own.

---

## 13. Cross-platform abstractions

All OS-specific code lives in `apps/desktop/src/main/platform.ts`, behind one interface. Renderers receive a `SystemInfo` snapshot and style themselves with `[data-platform]`, `[data-appearance]` and design-token overrides. Components don't check `process.platform`.

| Concern | macOS | Windows | Linux |
|---|---|---|---|
| Window controls | `titleBarStyle: 'hidden'`, traffic lights placed in the sidebar header | `titleBarStyle: 'hidden'` with `titleBarOverlay` in a 40 px top strip | Window Controls Overlay. Button side follows the desktop's layout, and Wayland client-side decorations work. |
| Material | `vibrancy: 'sidebar'` on BaseWindow | `backgroundMaterial: 'mica'` on Windows 11 22H2+, solid on Windows 10. Mica has known bugs with frameless windows and maximize, so it's a runtime capability with a solid fallback. | No OS material API. Solid tint plus grain. |
| Accent colour | `systemPreferences.getAccentColor()` | same, plus `accent-color-changed` | same |
| Reduced motion and transparency | `getAnimationSettings().prefersReducedMotion`, `nativeTheme.prefersReducedTransparency` | same, and `nativeTheme.inForcedColorsMode` for High Contrast | CSS follows `gtk-enable-animations` |
| Default browser | Info.plist URL schemes and `app.setAsDefaultProtocolClient`. Whether the system's "Use Chord" prompt appears is unverified (S3). | The installer writes `Capabilities`, `URLAssociations` and `RegisteredApplications` under HKCU (`apps/desktop/build/installer.nsh`). Links launch `Chord.exe --single-argument %1`, so a crafted link can't add switches. Programmatic default is impossible, because Windows protects `UserChoice`. | A `.desktop` file declares the web schemes, through GIO. Flatpak shows instructions, since no portal is found. |
| Links from other apps | `open-url`, registered before `ready` | `second-instance`, reading `additionalData` rather than argv | same as Windows |
| Window placement | Free | Free | Wayland can't set positions or read the global cursor. Mini windows use compositor placement there. |
| Swipe phases | `input-event` gesture phases on the shell view | same | Phase quality on touchpads is unverified. The fallback ends a swipe after 80 ms idle (DESIGN.md §6.4). |

**Shortcuts** come from one registry (`packages/core/src/shortcuts.ts`, DESIGN.md §14). Your changes fold in through `keysFor(shortcut, platform, overrides)`, which every consumer uses. **Reserved** keys are caught in `before-input-event` on every web contents, before the page sees them. **Page-first** keys are app-menu accelerators that fire only when the page didn't handle the key. When shortcuts change, the menus are rebuilt at once. While Settings records a key, every key passes through to it.

---

## 14. Security, updates, and the 72-hour patch process

### 14.1 Hardening

| Control | Setting |
|---|---|
| Renderer sandbox | On by default since Electron 20. `app.enableSandbox()` is also called, which removes `--no-sandbox` from the command line, so no launcher can turn the sandbox off. |
| Web content | `contextIsolation: true`, `nodeIntegration: false`, `webviewTag: false`, `sandbox: true`. Preloads only as §8's rule 4 lists them. `will-attach-webview` is denied globally. |
| Fuses | `RunAsNode` **off**, `EnableCookieEncryption` **on**, `EnableNodeOptionsEnvironmentVariable` **off**, `EnableNodeCliInspectArguments` **off**, `EnableEmbeddedAsarIntegrityValidation` **on** (macOS and Windows), `OnlyLoadAppFromAsar` **on**, `GrantFileProtocolExtraPrivileges` **off**. Set by electron-builder's `electronFuses` before signing. Read back from the Windows and Linux builds. |
| Asar integrity | electron-builder writes the asar integrity data. On Windows, a one-byte change inside `app.asar` stops the app. |
| IPC | §8's allow-list, sender validation and zod schemas. |
| Internal protocols | `chord://` and `chord-favicon://` are registered only on the `chord-ui` session, with CSP. Dictation's two sessions each have a `chord://` for their own files alone (§4). |
| Secrets | None of yours. The assistant uses the CLIs' own sign-in, and Chord never reads or stores it (§11.1). Release builds carry Google's Safe Browsing API key, readable in every copy, as any desktop client's is (§14.5). If secrets are ever needed, use `safeStorage`'s **async** API, since the sync API is deprecated in 45 and removed in 46. |
| Permissions | Prompt or deny by default ([§9](#9-browser-engine-services)). `display-capture` goes through Chord's picker. |
| Safe Browsing | Google Safe Browsing API v5 in Local List Mode, for pages, frames, redirects and downloads, in every window (D7). See [§14.5](#145-safe-browsing). |
| The assistant | [§11.4](#114-content-extraction-and-prompt-injection-posture) |
| Reader view | A page's article is cleaned to an allow-list in a worker before any renderer sees it. Reader view's page runs only Chord's own script, under a Trusted Types CSP, and loads only the article's images, by number, through the tab's own session. It never navigates ([§9](#9-browser-engine-services)). |

### 14.2 Dependency automation (Renovate)

`renovate.json` passes `renovate-config-validator --strict`. Renovate runs on the Mend-hosted app.

- **`electron`** has no `minimumReleaseAge` and no PR rate limit, and it comes first. It's a group of its own, so a tooling update can't hold it back.
- **Electron patch and minor updates automerge** once every CI check passes. Majors get a manual PR. `platformAutomerge` is off. Without a ruleset that requires the CI checks, GitHub's native auto-merge could merge before tests finish.
- **Everything else waits `minimumReleaseAge: 7 days`,** as a supply-chain buffer. Vulnerability-alert PRs bypass the wait. Update types Renovate can't check for release age, such as pins and lockfile maintenance, are exempt.
- **Lock file maintenance** runs weekly, and a person reviews it, because it refreshes transitive versions with no age check.
- **GitHub Actions** are pinned to commit SHAs, and Renovate keeps the pins current.
- **Groups:** `electron` alone; electron tooling (electron-vite, electron-builder, electron-updater, `@electron/*`); build and lint tooling; UI libraries. Renovate has no Electron preset, so Chord uses `groupName`.

### 14.3 The 72-hour Chromium security process

Electron's security advisories cover only Electron's own bugs. Chromium fixes appear only in release notes, so vulnerability alerts never fire for them. Hence a watcher:

- **`.github/workflows/electron-watch.yml`** runs hourly. Its logic is in `scripts/ci/electron-watch.mjs`. It reads Electron's release list, which carries no notes, so the notes come from the GitHub API. Security content means a CVE, a GHSA, a `Security:` line, a `Backported …` line, or `Updated Chromium to …`.
- On a hit it opens **one P0 issue per version**, labelled `security` and `p0`, and assigned to the `SECURITY_ONCALL` repo variable. It then ticks the Dependency Dashboard's "run again" box, so Renovate runs now. ⚠ Mend doesn't document that as an API.
- It opens an issue 30 days before the major's end of life.
- **Runbook:** [docs/releasing/patch-runbook.md](docs/releasing/patch-runbook.md).

| Time from release | Step |
|---|---|
| 0 h | Electron publishes a patched release. |
| ≤ 1 h | The watcher opens an issue, and a Renovate PR is up. |
| ≤ 8 h | CI is green on the full matrix: unit, E2E on macOS, Windows, Linux X11 and Wayland, arm64 and x64. Renovate automerges. |
| ≤ 12 h | Tagging `vX.Y.Z` runs the release workflow, which builds, signs and signs the manifests (§15.2). |
| ≤ 24 h | Publish, with a staged rollout. The apt and dnf repositories update (`.github/workflows/linux-repos.yml`). Flathub updates are by hand. |
| ≤ 48 h | Staged rollout to 100%, after a check of local crash logs and issue reports. Chord has no telemetry. |
| ≤ 72 h | All channels patched: GitHub and the updater, the repositories, and Flathub. |

To pull a bad release, Chord ships a higher version, because electron-updater has no rollback.

**Bus factor:** at least two maintainers must hold release approval rights before 1.0 (risk R9).

### 14.4 Auto-updates

| Platform | Mechanism | Integrity |
|---|---|---|
| macOS | electron-updater (dmg plus zip, needed by Squirrel.Mac) | Squirrel.Mac checks the code-signing requirement, plus sha512, plus Chord's Ed25519 manifest signature |
| Windows | electron-updater with NSIS, differential via blockmap | The Authenticode signer must match `publisherName`. The Ed25519 check is the backstop, because the signer check is skipped if PowerShell can't run. Plus sha512 and Ed25519. |
| Linux AppImage | electron-updater, differential | sha512 only upstream, so **Chord's Ed25519 check is required** |
| Linux deb and rpm | Signed apt and yum repositories on Cloudsmith. The in-app updater only notifies, because electron-updater's deb and rpm install skips signature checks. | GPG-signed repository metadata |
| Flatpak | Flathub | Flathub's GPG-verified remotes |

**Notify and install.**

- **Checking.** Installed builds only, with Settings → About → "Check for updates automatically" (on by default). The check runs 30 s after launch, then daily. It asks GitHub's release list, unauthenticated, through an in-memory session that never sends cookies. The newest SemVer release counts. Drafts never count, and pre-releases count only for someone already running one. Only release-page links are trusted.
- **Failures** are silent, with backoff: 1 h, 2 h, 4 h, then daily.
- **Notify only** is the fallback for an unsigned or wrongly signed manifest, a manifest with no file for this build, the `.deb` and `.rpm` (their package managers update them), unpacked folders, development builds, and builds made before the key existed. macOS stays notify-and-download until a Mac updater is built (`docs/releasing/signing.md`).
- **In-app install** runs on Windows (the per-user installer) and for the AppImage, gated by the Ed25519 check (`apps/desktop/src/main/update-installer.ts`). A ready update installs when you quit, and a toast offers **Restart to update**.
- **Only what changed.** Each Windows installer is published with its blockmap, and an AppImage carries its own. The updater fetches only the blocks that differ, and checks what they make against the signed manifest's SHA-512. A one-string change downloads well under 1 MB this way, against about 130 MB without a delta. An Electron update still changes most of the file.
- **⚠ No rollback** for the installers. If a new version won't start, reinstall from the release page.
- **Agents' relay during setup.** An agent's relay (`Chord.exe mcp`, S18) can keep the install folder's files in use. Setup first adds a deny-execute entry for Everyone on the folder, inherited by its files, so nothing in it can start. It then ends the relay processes from that folder, and puts the entry back before the new files go in. Every earlier way out (cancel, Chord won't close, the uninstaller fails) lifts the entry first, so Chord is never left unable to start (`apps/desktop/build/installer.nsh`).
  - ⚠ **Limits.** Setup stopped partway, with the entry on, leaves Chord unable to start until setup runs again.
  - A relay that runs on through an update keeps working, and reaches the new Chord on its next call.

**Ed25519 manifest signing:**

- **Signing.** The release workflow signs each manifest an installed copy reads (latest-win-<arch>.yml, latest-linux.yml, latest-linux-arm64.yml) with the `CHORD_UPDATE_SIGNING_KEY` secret, held in the protected `release` environment (`apps/desktop/scripts/sign-update-manifests.mjs`). It uploads `<manifest>.sig` beside each manifest, the base64 signature of the file's exact bytes. Making the key is in [docs/releasing/patch-runbook.md](docs/releasing/patch-runbook.md#update-signing-key).
- **Verifying.** The public key is baked into the app (`apps/desktop/src/main/update-key.ts`). A custom electron-updater provider fetches the manifest and its `.sig` from the release Chord's own check chose, and refuses it unless the signature verifies (`apps/desktop/src/main/update-signing.ts`). It doesn't wrap the GitHub provider, because that one picks the release by GitHub's pre-release flag, not by SemVer. electron-updater then checks the download against the signed manifest's sha512.
- **Copies older than the key** have none, so they stay notify-only until updated by hand once.
- When electron-builder v27's built-in signed manifests go stable, Chord switches to them.

**Chord Player's releases** use the same key (§9, [Chord Player](#chord-player)). Each `player-v*` release has a signed JSON manifest per target, signed by `.github/workflows/player-release.yml` (`apps/player/scripts/sign-manifests.mjs`). Chord checks the signature, the target and the version before trusting a manifest, then the zip's size and SHA-512 before unpacking.

### 14.5 Safe Browsing

Warnings before suspected phishing, malware and unwanted software, from the [Google Safe Browsing API v5](https://developers.google.com/safe-browsing/reference) in [Local List Mode](https://developers.google.com/safe-browsing/reference/Local.List.Mode). Its terms allow non-commercial use, which a free, open-source Chord is. Code: `apps/desktop/src/main/safe-browsing/`.

**How a check works** (Google's *Local Threat List URL Check Procedure*):

1. The address is canonicalized and expanded into at most 30 host-suffix and path-prefix expressions (`apps/desktop/src/main/safe-browsing/url.ts`). Every published canonicalization vector is a unit test.
2. Each expression's SHA-256 gives a 4-byte prefix. An unexpired cached answer settles its prefix. An expired one is dropped.
3. Prefixes left are looked up in the local lists. None found means **safe, with no request.**
4. Only prefixes that match go to `hashes.search`: 4 bytes each, never the address. The answer's full hashes and cache duration are cached, found or not. Unsafe only when a full hash from an unexpired answer matches the address's own.
5. **Any error is SAFE:** network, HTTP, a garbled answer, or one without an expiry.

The lists are `se-4b`, `mw-4b` and `uws-4b` (social engineering, malware and unwanted software). Each update is checked against the service's SHA-256 checksum, and a list that doesn't match is dropped. Failures back off exponentially, at most a day. Lists are saved as `<userData>/Safe Browsing/lists.bin`: hashes of unsafe sites, nothing about you. The cache comes from your browsing, so it's only ever in memory, and goes when Safe Browsing is turned off.

**Off main.** A worker thread (`apps/desktop/src/main/safe-browsing/worker.ts`) holds the lists, decodes updates and does the hashing. Main only fetches and answers. Measured on Windows 11 with a list of a million prefixes, a local check takes a fraction of a millisecond from main to the worker and back.

**Network.** Its own in-memory session, `chord-safe-browsing`, with no cache, no cookies, and `credentials: 'omit'`. The API key goes in the `X-Goog-Api-Key` header, never the URL, and is never logged.

**Where it meets pages** (`apps/desktop/src/main/safe-browsing/guard.ts`). Every tab, Peek, mini window and popup, in every window and chord, private ones too, is checked at `did-start-navigation` and each `did-redirect-navigation`.

- Nothing waits for the check. A local check answers long before the page arrives.
- When an answer is unsafe, the tab's page is closed at once, and the warning stands in its place. Until you answer it, the tab has no page, so nothing for an agent or the assistant to read or act in.
- A flagged page that isn't a tab (Peek, a mini window, a popup) opens as a tab, where the warning shows.
- **Back to safety** loads the page before it, or closes the tab when there's none. An address you open goes over the warning, in a new page. **Visit anyway** lets that host through until Chord quits.

**Downloads.** While Safe Browsing is on, a download's URL chain is checked as it starts. Electron writes straight to the final name, so the file is written as `<name>.crdownload` and renamed once it has finished. A suspected download stops, keeps its pending name, and the downloads panel offers *Delete* or *Keep anyway*. Chord never opens a download by itself. One still undecided when Chord quits is deleted.

**Turning it on** (`settings.safeBrowsing`). Google's terms ask that people hear, before it's on, that protection isn't perfect both ways. So it's never on before its notice was shown:

- **New profiles:** first run's step shows the notice, and Enter turns it on.
- **Older profiles:** off, with a one-time offer in the popover, which is final either way.
- **Settings → Privacy:** the switch, with the notice beside it.
- **Google-free mode** turns it off and keeps it off, and Settings says why (docs/decisions/S10-google-free.md).

**The key.** The `CHORD_SAFE_BROWSING_KEY` secret of the protected `release` environment reaches only the release workflow's package steps. It's put into the main bundle at build time, and read in `apps/desktop/src/main/safe-browsing/key.ts`. A build without it (development, CI, forks, the Flatpak built from source) shows Safe Browsing as unavailable and never contacts the service. Development builds can point `CHORD_SAFE_BROWSING_URL` at a test server. Setting up and rotating the key is in [docs/releasing/patch-runbook.md](docs/releasing/patch-runbook.md#safe-browsing-key).

**Attribution:** every warning links to Google's page about the threat and carries *Advisory provided by Google*. Settings → About and `LICENSES/THIRD-PARTY-NOTICES.md` credit Safe Browsing by Google.

**What it doesn't do:**

- ⚠ Chrome's download protection (file reputation and client-side detection) isn't part of the public API. Only addresses on the malware and unwanted-software lists hold a download.
- ⚠ No Real-Time Mode and no Oblivious HTTP relay. Google sees the IP address a list update or a lookup comes from.
- ⚠ The key is readable in every copy, as in any desktop client. Restricting it to the Safe Browsing API in Google's console limits its use. Past the shared quota, checks come out SAFE until it resets.
- ⚠ A navigation can't be held while the service is asked, so a flagged page can load for the length of that request before the warning replaces it.
- Subresources (scripts, images) aren't checked, as in Chrome's hash-prefix modes.

---

## 15. Packaging, distribution, CI, testing

### 15.0 App identity (hard to change later, so fixed now)

| Identifier | Value | Where it matters |
|---|---|---|
| Product name | Chord | Window titles, menus, installer |
| App ID (reverse DNS of **chordbrowser.com**) | `com.chordbrowser.Chord` | macOS bundle ID, Windows AppUserModelID, Linux `.desktop` file name, `userData` folder name |
| Flatpak app ID | `io.github.anaremore.chord-browser`, used by `flatpak/` for now. Switch to `com.chordbrowser.Chord` once Flathub can verify the domain ([docs/releasing/flathub.md](docs/releasing/flathub.md#the-app-id)). | The Flatpak's `.desktop` file, Wayland `app_id` and data folder. Hard to change once on Flathub. |
| Executable | `chord` (Linux), `Chord.exe`, `Chord.app` | Packaging, default-browser registration |
| Internal schemes | `chord://`, `chord-favicon://` | Only on the `chord-ui` session, and dictation's two for their own files (§4) |

In the packages:

- **Linux:** the `.desktop` file is `com.chordbrowser.Chord.desktop`, with `StartupWMClass=com.chordbrowser.Chord`. Electron uses the same value as the Wayland `app_id` and the X11 `WM_CLASS`.
- **Flatpak:** the build overrides `desktopName` with `$FLATPAK_ID.desktop`, so the app ID, `.desktop` file, Wayland `app_id` and X11 class all match.
- **Windows:** the per-user installer names its folder `%LOCALAPPDATA%\Programs\chord`. The installer is `Chord-<version>-win-<arch>-setup.exe`. Uninstalling Chord also deletes Chord Player's folder; an update doesn't (§9, Chord Player).

### 15.1 Targets

| Platform | Artifact | Notes |
|---|---|---|
| macOS | Signed, notarized **universal** (arm64 and x64) `.dmg` and `.zip` | Developer ID, notarized with a notarytool API key. The release workflow writes the `.p8` to disk, because electron-builder 26.18 wants a file path. Entitlements are as few as Chord uses, each explained in the file: `allow-jit` for the app and its helpers, and camera, microphone and location on the app alone (`apps/desktop/build/entitlements.developer-id.plist`, `apps/desktop/build/entitlements.developer-id.inherit.plist`). |
| Windows | **NSIS**, per-user, x64 and arm64 | Recommended over MSIX. It works with electron-updater, and default-browser registration goes through a custom NSIS include. MSIX updates only through the Store. |
| Linux | **deb** and **rpm** (Cloudsmith repositories), **Flatpak** (built from source on `org.electronjs.Electron2.BaseApp` with zypak), **AppImage** | The deb's post-install adds an AppArmor `userns` profile where needed. The rpm installs `chrome-sandbox` setuid root, as Google Chrome's rpm does. **AppImage:** electron-builder's launcher adds `--no-sandbox` when user namespaces are blocked. `app.enableSandbox()` drops that switch (§14.1), so Chord **never runs unsandboxed**. |

**Preview builds** are unsigned, and built as one artifact per OS and architecture, each on its own native runner: `Chord-<version>-win-<arch>-setup.exe`, `Chord-<version>-mac-<arch>.dmg` and `.zip`, and `Chord-<version>-linux-<arch>.AppImage`, `.deb` and `.rpm`.

- **rpm:** electron-builder's fpm target, with Chord's changes to its defaults in `apps/desktop/electron-builder.config.ts`. The sandbox helper stays setuid root in the package. Upgrade-aware scripts stop fpm's remove script from deleting `/usr/bin/chord`. The `.rpm` isn't signed; the dnf repository relies on Cloudsmith's signature.
- **Flatpak:** `flatpak/` builds Chord from source with no network during the build, using `flatpak-node-generator` for offline sources from `pnpm-lock.yaml`. It isn't on Flathub yet, and the manifest is written by hand.
- **apt and dnf repositories:** `.github/workflows/linux-repos.yml` uploads each published release's `.deb` and `.rpm` to Cloudsmith. It's switched off until the repository and its secret exist ([docs/releasing/linux-repos.md](docs/releasing/linux-repos.md)).
- **AppImage** uses electron-builder's static runtime, so it runs on Ubuntu 22.04 and later without libfuse2.
- **Chord Player** (`apps/player`) has one zip per target: Windows x64, macOS x64 and arm64, Linux x64. Each zip is VMP-signed through castLabs EVS with the secrets (§9).
- **Icon:** SVG masters in `apps/desktop/build/`. `pnpm --filter @chord/desktop icons` (`apps/desktop/scripts/build-icons.mjs`) draws them with Chromium and writes the committed `icon.icns`, `icon.ico` and Linux PNGs. Windows and Linux get the body cropped to fill the square.

### 15.2 Code signing

> **Built, and off until the certificates exist** (decision D3: open source first). The release workflow signs, notarizes and checks each build once the signing secrets are in the protected `release` environment, with no code change. Until then builds ship unsigned. The maintainer's steps, costs and secret names are in [docs/releasing/signing.md](docs/releasing/signing.md).
>
> | Platform | Unsigned behavior | What Chord does |
> |---|---|---|
> | macOS | Gatekeeper blocks the first launch. The user must allow it in System Settings. **Squirrel.Mac can't auto-update unsigned apps.** Apple Silicon needs at least an ad-hoc signature to run. | `mac.identity: '-'` (ad-hoc) and `hardenedRuntime: false`, because the hardened runtime's library validation rejects Electron's frameworks with an ad-hoc identity. Hardened runtime and `allow-jit` come back with Developer ID signing. In-app update is notify-and-download only. |
> | Windows | SmartScreen shows "Windows protected your PC". | electron-updater still works, and integrity comes from the Ed25519 manifest check. |
> | Linux | Unaffected: AppImage, deb and rpm don't use OS code signing. | Normal. |

**How a build gets signed.** The release workflow's *Choose how to sign* step (`apps/desktop/scripts/signing-mode.mjs`) sees only whether each secret is set. It picks `CHORD_SIGNING`:

| `CHORD_SIGNING` | Turns on with | Checked before upload |
|---|---|---|
| `none` (no secrets, and every manual run) | Exactly as before: macOS ad-hoc, Windows unsigned | An ad-hoc `codesign --verify`. Windows fails if app-update.yml pins a publisher. |
| `developer-id` | `MAC_CSC_LINK`, `MAC_CSC_KEY_PASSWORD`, `APPLE_API_KEY`, `APPLE_API_KEY_ID`, `APPLE_API_ISSUER` | `codesign --verify --deep --strict`, the `runtime` flag, `spctl` reporting *Notarized Developer ID*, and `stapler validate`, on the app and its copies in the `.dmg` and `.zip` |
| `artifact-signing` | `AZURE_TENANT_ID`, `AZURE_CLIENT_ID`, `AZURE_CLIENT_SECRET`, and the signing account variables and `WIN_PUBLISHER_NAME` | `Get-AuthenticodeSignature` must report `Valid`, timestamped and from the pinned publisher, on the installer and the installed `Chord.exe`, uninstaller and DLLs |
| `certificate` | `WIN_CSC_LINK`, `WIN_CSC_KEY_PASSWORD` | Signtool with SHA-256, publisher from the certificate's name |

- A partly configured set fails the build rather than shipping it unsigned.
- After the first signed release, `CHORD_REQUIRE_SIGNING` makes a tag build without its secrets fail as well.
- Signing secrets reach only the one package step that uses them, never `pnpm install`.

**Identities:**

- **macOS:** an Apple Developer Program membership, with a Developer ID Application certificate and an App Store Connect API key for notarization. In-place updates need the same Team ID forever.
- **Windows:** Azure Artifact Signing, which is limited to individuals in the US and Canada. Fallbacks are a `.pfx` certificate or SignPath Foundation. Chord keeps one signing identity forever, because `publisherName` pins it for updates.
- **Windows Store:** optional, drafted and off.
- **Linux:** a GPG key for repositories and AppImage signatures, and the Ed25519 update key.

**Keychain.** Chromium's *Chord Safe Storage* item trusts the app's designated requirement. For a Developer ID, that's the Team ID and bundle ID, which stay the same from build to build, so signed updates stop asking.

### 15.3 Releases come only from CI

Tags `v*` trigger `.github/workflows/release.yml`. It can also be run by hand, which builds and tests without releasing. It does this:

1. **Build the matrix:** each OS and architecture on its own native runner (§15.4). The tag must match the version in `apps/desktop/package.json`.
2. **Install or open each build as a user would, and smoke-test that copy** (§15.5).
3. **Sign the update manifests** (§14.4) in the protected `release` environment, which holds the Ed25519 key.
4. **Upload a draft prerelease** with `SHA256SUMS.txt`. Only that job has `contents: write`.
5. **A maintainer publishes.**
6. **Publishing starts `.github/workflows/linux-repos.yml`,** which checks the release's `.deb` and `.rpm` files against `SHA256SUMS.txt` and uploads them to Cloudsmith. Flathub updates are a pull request in Flathub's own repository, made by hand.

Tag builds run in the protected `release` environment, so signing secrets reach only reviewed tag builds. A tag waits for approval twice: once before the builds, and once before the draft. A laptop never holds signing keys. The step-by-step for a security release is [docs/releasing/patch-runbook.md](docs/releasing/patch-runbook.md).

Chord Player releases separately: a `player-v*` tag runs `.github/workflows/player-release.yml` (§9, Chord Player).

### 15.4 CI matrix (GitHub-hosted, free for public repos ✅)

| Job | Runner |
|---|---|
| macOS arm64 build and tests | `macos-26` |
| macOS Intel smoke | `macos-15-intel` |
| Windows x64 and arm64 | `windows-latest`, `windows-11-arm` |
| Linux x64 and arm64 | `ubuntu-24.04`, `ubuntu-24.04-arm` |
| Linux X11 E2E | `xvfb-run` |
| Linux Wayland E2E | Headless Weston, as Electron's own test script runs it. Wayland is Electron's default since 38. |

Every PR runs lint, typecheck, unit tests, E2E, and **visual captures** on all of the above. Each OS's E2E is split into shards that run side by side (`scripts/ci/e2e-shards.json`), and one `E2E` status sums them up. A PR that changes only docs, `site/` or Markdown skips E2E. The job definitions are in `.github/workflows/ci.yml`.

### 15.5 Testing

| Layer | Tooling | Covers |
|---|---|---|
| Unit | Vitest | `@chord/core` reducer and policies (property tests for ordering and undo round-trips), `@chord/tokens` (contrast guarantees across random themes), and `@chord/data` migrations and queries against real SQLite |
| Component | Vitest with Testing Library | Sidebar tree keyboard navigation, command bar ranking |
| E2E | Playwright `_electron` 1.64 (experimental) | Tests drive the tab and the `chord://shell/` page inside their `WebContentsView`s directly. Synthetic key presses don't reach Electron's `before-input-event`, so reserved shortcuts are covered by unit tests on the registry, and real OS input does reach it. Tests set `CHORD_HOME_URL` (development builds only) so they never need the network. |
| Packaged | Playwright over CDP (`apps/desktop/test/packaged`) | Starts a packaged build with a throwaway `--user-data-dir`, and on macOS with a mock keychain. Checks that the shell loads from `chord://shell/` inside the asar, that a tab loads a local page, and that Settings opens. Then it relaunches and checks that the tabs and a setting came back, which proves the asar'd chord-data process and `node:sqlite` work. `_electron.launch` can't attach to a packaged build, so the test connects over the remote-debugging port. |
| Visual | Playwright screenshots of the shell and overlay | Uploaded as CI artifacts per OS, light and dark, and per chord theme. Reviewed against DESIGN.md before any UI change. |
| Accessibility | `@axe-core/playwright` in legacy mode, in `apps/desktop/test/e2e/a11y.spec.ts`; keyboard walkthroughs; reader view | axe runs on every surface in light and dark. Serious and critical findings fail. Text over the translucent tint is checked by compositing every layer under it over the worst-case material, against 4.5:1 (3:1 for large text). Forced colours, reduced motion and reduced transparency are tested too. Screen readers are checked by hand. |
| Performance | `apps/desktop/test/e2e/perf.spec.ts` ([docs/testing/performance.md](docs/testing/performance.md)) | Launch marks, command bar timing, each frame's main-thread work and longest task from a Chromium trace, and each of Chord's processes' memory at idle. Scripted launch, command bar, tab switching, pinning, folders, drag reorder and chord switching, with 20 and 200 Today tabs. Writes `test-results/perf.json`. CI reports times but fails only on memory growth against `apps/desktop/test/e2e/perf-baseline.json`. With `CHORD_PERF_ENFORCE=1` on the reference PC, any miss fails. |

**What gets verified where.** Windows is the primary platform, so features are built and checked there first. Linux is checked under WSL2 and in CI on X11 and Weston. macOS is checked by CI captures and by hand on an Apple Silicon machine, for vibrancy, traffic-light placement, 120 Hz and trackpad gestures. Electron's 120 Hz behaviour on ProMotion is unverified.

---

## 16. Decisions

| # | Decision | Status |
|---|---|---|
| **D1** | Extension library license | **Decided: MIT for Chord, with MPL-2.0 for `packages/core/src/rank.ts` from Crest.** Release binaries with the extensions library are a GPL-3 combined work, shipped with the GPL-3 text and a pointer to the source. The `ExtensionHost` seam keeps alternatives open. Not legal advice. |
| **D2** | Assistant provider access | **Decided:** no provider agreement. Users run `claude auth login` or `codex login` themselves (§11.1). |
| **D3** | Code signing | **Deferred:** open source first, unsigned builds handled as in §15.2. The release workflow signs as soon as the certificates are in the `release` environment. |
| **D4** | DRM services | **Stock Electron, without Widevine,** for the browser (S12). The services that need Widevine play in **Chord Player**, a companion app on castLabs ECS, installed per user (§9, Chord Player; S14). Chord never loads ECS itself. |
| **D5** | Ad blocking | **Built in, on by default.** EasyList and EasyPrivacy run as `declarativeNetRequest` rules in chords, and an open-source engine in a worker serves private windows. A switch per site (S11, §9). |
| **D6** | Default search engine | **Decided:** Google. Others are selectable. |
| **D7** | Phishing and malware protection | **Built:** Google Safe Browsing v5 in Local List Mode, with the notice before it's on. Off in Google-free mode (§14.5). |
| **D8** | Assistant scope | **Decided:** a chat that can optionally read the browser. Organizing tabs, developer mode and API keys are out. Any chat model in the user's own Ollama is in (S21). Acting on pages is in, as D16 and S18 describe. |
| **D9** | How the assistant's tools reach the CLIs | **Decided (S10):** in-process, over each CLI's own stdio. Claude Code gets an SDK-type MCP server on the control channel, and Codex gets `dynamicTools`. No localhost server and no helper process. Chord ships no Anthropic code. |
| **D10** | Stopping a reply on Windows | **Decided (S10):** Claude Code's `interrupt` control request when supported, otherwise the process tree is killed and the session resumes next time. Codex gets `turn/interrupt`. |
| **D11** | CLIs installed only inside WSL | **Decided:** supported in the default distro. The assistant runs the CLI through `wsl.exe -e` with the same flags (§11.1). |
| **D12** | Passwords | **Chord's own password manager** (S17), built 2026-11-15 and 2026-11-16 (§9, *Passwords*). Its detector follows Chromium's form parser, and it fills only when you choose an account. One vault, with each sign-in sealed under a key wrapped by the vault passphrase. Extensions stay supported. |
| **D13** | Effects | **Decided:** your own CSS for a site, hidden elements and presets, with the assistant able to write a patch when you ask. Every patch is parsed and stripped of anything that fetches before it's inserted (§9, *Effects*). |
| **D14** | Sync and your data | **Decided:** sync keeps setup, not activity, through a folder you already sync, end-to-end encrypted with a passphrase. Each computer writes only its own segments. Export and import of a Chord file are built (§9). |
| **D15** | Google sign-in in chords | **Decided: no user-agent spoofing.** Pages get Chromium's own `window.chrome.app`, which Electron lacks and Google's sign-in checks for (§9, *Page compatibility*). The user agent says Chromium everywhere but Google's sign-in pages, which get Electron's own, naming Chord and Electron: not a spoof, it says what Chord is (`main/google-sign-in-agent.ts`, S2). |
| **D16** | The assistant acting on pages | **Decided:** fill only, and you submit, and only when your own message asks, on the tab on screen. The assistant proposes values in a card you review, and Chord fills them, with Undo. It never submits, buys, sends or deletes, and never fills a password, card, one-time code or hidden field. The owner widened it on 2026-11-23: click, type and navigate in that tab when you ask, behind the same cards as outside agents (§11.3). |
| **D17** | Speech engine: WebAssembly, not a native module | **Decided (S21):** dictation runs in a sealed page on ONNX Runtime's WebAssembly build, with open speech models and our own features and decoding in TypeScript. It measured within the accuracy and latency of a native build, with no native package to sign. The sound stays on the computer. **Look again before each release that touches dictation:** the upstream source repository of the runtime has been unavailable since 2026-11-17, and the pinned package is what ships. |

---

## 17. Risks

| # | Risk | Likelihood / impact | Mitigation |
|---|---|---|---|
| R1 | Sign-in blocked, or bot checks failing, on other providers' sign-in pages | Low for Google / severe if it hits | Manual checks by hand. Never judge sign-in from automated runs. |
| R2 | Password managers unreliable through the extension layer | Was high, now mitigated | Chord's own password manager (D12) covers the common cases. Extensions remain supported. |
| R3 | Time pressure from a competitor's shutdown | — | Resolved by scope: a usable browser on all three OSes first. |
| R4 | electron-vite or @dnd-kit/react churn (single maintainer, pre-1.0) | Medium / medium | Pinned versions, wrapped behind our own modules. |
| R5 | Mica and frameless bugs on Windows | Medium / low | Runtime capability detection, and a solid fallback. |
| R6 | Memory with many tabs (no Chromium discarding) | Medium / medium | Sleeping tabs (§9), lazy restore, auto-archive. |
| R7 | Linux sandbox breakage (AppArmor user namespaces, AppImage) | Medium / high | deb, rpm and Flatpak are primary. The AppImage refuses to run unsandboxed. |
| R8 | Assistant policy change by a provider | Medium / medium | The assistant is optional and behind its adapters, and can be turned off without affecting browsing. A model on the user's own computer depends on no one's policy. |
| R9 | 72-hour patch process depends on one person | High / high | A second maintainer with release rights before 1.0. Automation does everything except the publish click. |
| R10 | Prompt injection through page content | High / high | The assistant's tools read or act only as the user's message asks. The CLIs run with no shell, files, web access or other MCP servers. Page text arrives only as untrusted JSON. A fill or an action is a card the user checks (D16, §11.3, §11.4, §11.6). |
| R11 | `node:sqlite` is a release candidate, and untested in a utility process | Low / medium | Spike S1. The `Db` interface allows a better-sqlite3 fallback. |
| R12 | 120 Hz in Electron unverified on ProMotion | Low / medium | Measure on a Mac. Chromium flags if needed. |

**Spikes** (each settled a design question; the decision records are in `docs/decisions/`):

- **S1** `node:sqlite` and FTS5 in a utility process: open. Used there in practice.
- **S2** Sign-in and bot-check matrix: Google passes by hand on Windows (`docs/decisions/S2-google-signin.md`).
- **S3** macOS default-browser prompt: unverified.
- **S4** `setBackgroundBlur` over a tab view: unverified.
- **S5** Codex browse-mode tool restriction: recipe in place, live-turn criteria open (`docs/decisions/S5-codex-restriction.md`).
- **S6** Trackpad gesture phases per OS: unverified on precision touchpads.
- **S7** Auto picture-in-picture: resolved on Windows (`docs/decisions/S7-auto-pip.md`).
- **S8** Keyboard routing: passed on Windows (`docs/decisions/S8-keyboard-routing.md`); Linux in CI; macOS by hand.
- **S9** Chrome extensions on Electron 45: the vendored library runs the test extensions (`docs/decisions/S9-extensions.md`).
- **S10** Claude Code headless with Chord's tools in-process: pass (`docs/decisions/S10-claude-headless.md`). Also which hosts Chord contacts on its own, and Google-free mode (`docs/decisions/S10-google-free.md`).
- **S11** Ad blocking: rules in chords, the engine in a worker for private windows (`docs/decisions/S11-ad-blocking.md`).
- **S14** Widevine player: Chord Player (`docs/decisions/S14-widevine-player.md`).
- **S17** Passwords (`docs/decisions/S17-passwords.md`).
- **S18** Agents over MCP (`docs/decisions/S18-agent-mcp.md`).
