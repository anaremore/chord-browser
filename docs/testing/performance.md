# Performance

Chord's performance budgets ([ARCHITECTURE.md §1](../../ARCHITECTURE.md#1-scope)) are acceptance criteria. `apps/desktop/test/e2e/perf.spec.ts` measures them on every E2E run. Count checks (one shell render a frame, pages moved at most twice, no late results) fail CI. CI's noisy timings only report; the reference PC (Windows 11, Ryzen 9 5900X, 144 Hz) enforces them. Memory and warm launches are held to [baselines](#baselines).

## Run it

```sh
pnpm --filter @chord/desktop build
pnpm --filter @chord/desktop test:perf                       # report only
CHORD_PERF_ENFORCE=1 pnpm --filter @chord/desktop test:perf  # any miss fails
pnpm test:e2e:linux --cpus 4 perf.spec.ts -g "launch: |memory: "   # the baselines, as the container holds them
```

In PowerShell, set `$env:CHORD_PERF_ENFORCE = '1'` first. A run takes about five minutes.

Before an enforced run:

- **Unlock the screen and leave Chord's window alone.** A locked session paints to a ~55 Hz virtual display, so display-dependent checks (time to a painted frame, a frame's work, gaps between frames) are marked `unlocked run` and `[locked]`.
- **Quiet the machine.** The report records how busy the CPUs were (`cpuBusy`).

## Active suites

- `apps/desktop/test/e2e/perf.spec.ts`: launch, command bar, Today and Pinned sessions (motion on and off), shell frames, page moves, Peek, agent snapshots, memory, warm launches, export and import. CI runs it in its own job per platform (*E2E · perf*, `CHORD_E2E_SHARD=perf`).
- Unit tests with a wall-clock budget are named `*.perf.test.ts` and run in `pnpm test:perf` (`vitest.perf.config.ts`), one file at a time: `apps/desktop/test/unit/agent-peer.perf.test.ts` and `packages/data/test/password-transfer.perf.test.ts`. `pnpm test` leaves them out, because a budget would measure the machine's load. CI's checks job runs the suite on Linux after `pnpm test`.

## Budgets

| Budget | Measured | Held |
|---|---|---|
| Launch < 1.5 s | Main's first line to the sidebar's first commit (`ready`), and to its first painted frame. Fresh profile and 200 restored tabs, three runs; the worst counts. Agents on (`CHORD_AGENTS=1`): same budget. | `ready` always; painted when unlocked |
| Command bar open < 50 ms | Request in main to the overlay's first frame, then to paint. Ten openings. | First frame always; paint when unlocked |
| Pinned rows mounted ≤ 80 | With 5,000 pinned tabs: most of Pinned's rows in the DOM, at launch, after wheel and drags, and after switching back. Pinned is windowed (DESIGN.md §6.7). | Always |
| Keystroke, open tabs and actions | Rows are in the DOM before the keystroke's frame begins (`late` = 0). | Always |
| Keystroke, history and archive ≤ 16 ms | Keystroke to the reply committed, and to its paint. | Commit always; paint when unlocked |
| Shell frames | During each interaction: the longest main-thread task ≤ 16 ms; the worst frame's work ≤ 16 ms (≤ 8 ms on 120 Hz+); the slowest gap between frames ≤ 20 ms. | Task always; frames and gaps when unlocked |
| One shell render a frame | Switching tabs: App commits between one frame's start and the next. At most 1 (`renders`). | Always |
| Pages never move per frame | Collapsing and docking the sidebar, opening and closing the assistant: how often the page's view is moved (`setBounds`, counted in main). At most 2 (out of sight, then into place); 1 with motion off. | Always |
| Peek drag and resize | Over a page repainting a full-size canvas each frame: the page view moves at most once per overlay frame plus once as each gesture ends; the tab underneath, 0 times. Overlay's longest task ≤ 16 ms, worst frame's work ≤ 16 ms, gaps ≤ 20 ms. | Counts always; times when enforced |
| Agent snapshot of a heavy page (*snapshot:* test) | Snapshot's median over a plain walk of the same page, past warm-up: ≤ 0.7. The walk is made once per document and kept. | Always |
| Placing a page's card and Chord's views over it (#797; `test/unit/window-asking.test.ts`: it counts, it doesn't time) | 100 window resizes (two panes asking, find open, a sign-in box over them) and 100 Peek drags with its page asking add and remove no view. Timed by hand in the Linux container (2026-12-03): a resize 0.13–0.14 → 0.16 ms a call at the median; a Peek drag 0.03–0.04 → 0.045–0.05 ms. | No view added or removed, always |
| Memory at idle doesn't grow | Each of Chord's processes with one window and one simple page. Private memory, median of three launches. | Up to 15% or 5 MB more than the runner's baseline, whichever is more |
| Warm launches don't slow down | Seven launches of Chord, each just after a bare Electron launch, 200 tabs restored. Median of Chord's over the median of Electron's. | Up to 25% more than the runner's baseline |
| Main's store, 5,000 pinned tabs and 30,000 imported bookmarks | Activating, pinning, unpinning, closing, moving, renaming, title changes ≤ 8 ms in the reducer and in a mirror applying its patches, each with its first read. Deleting a chord and its Undo ≤ 50 ms. | Twice as long, always; as stated when enforced |
| Reads that once went over every node | A chord switch's count of its tabs, and a tab arriving on a site without an icon: each ≤ 0.5 ms, the worst look too. The index's first read runs in turns of 16 buckets; its longest turn ≤ 4 ms. | Twice as long, always |
| An answer is read in no longer than its length | Every expression an answer is read with, on 100,000 characters of many kinds, and whether a citation is quoted. | ≤ 500 ms each, always |
| A new profile's database | `new ChordDatabase` on a new file, the median of ten. | Median ≤ 250 ms, always |
| A big import's Undo | 10,000 imported pages and 50,000 visits undone, then none left. | ≤ 5 s, always |
| Installing an extension blocks main ≤ 50 ms | A 10 MB package hashed, verified and unpacked in the installer's worker: main's longest stall. | Always |
| Export doesn't hold anything up (*export:* test) | Exports from Settings while the command bar types 35 letters: the keystroke and frame budgets above, main's longest task, each export's time to *Saved*. | Counts always; times when enforced |
| Import doesn't hold anything up (*import:* tests) | The same profile imported and undone repeatedly while the command bar types: the same budgets, and each import's time to done. | Counts always; times when enforced |

Frame work comes from a Chromium trace: the Long Animation Frames API reports only frames over 50 ms, too coarse for 16 ms. A frame's work is its main-thread task time. The longest task doesn't depend on the display, so it's held even on a locked screen.

## Read the report

Each check reads `label value/budget status`. Status is `ok`, `MISS`, `unlocked run`, `120 Hz display` (needs a faster display), `no data` (an enforced run counts it as a miss), or `no baseline` (only reported). The full report, `perf.json`, also records `environment`, `locked`, `cpuBusy` and `detail`. `measured` holds this run's numbers as a baseline; `perf:baseline` reads them from CI's `perf-*` artifacts.

## Baselines

Memory and launch times depend on the machine, and CI's runners of one kind aren't one machine, so these two are held to what the same runner measured before (`apps/desktop/test/e2e/perf-baseline.json`, logic in `apps/desktop/test/e2e/baselines.ts`), plus a margin.

- **Where:** each CI runner has its own baseline, by OS, architecture and, on Linux, display server (`linux-x64-x11`, `win32-arm64`, …). The Linux container's was taken on 4 CPUs, so check with `--cpus 4`. Any other machine, and macOS, only report (`no baseline`).
- **Memory** is each process's private memory as Chromium counts it: on Linux, `RssAnon` plus `VmSwap`; on Windows, `app.getAppMetrics()`. The spec waits 3 s after load and collects garbage first. Each number is the median of three launches.
- **Warm launches** are judged against bare Electron (`apps/desktop/test/fixtures/bare-electron/main.mjs`), launched just before each of Chord's seven.
- **The frame preloads' cost** (`frame preloads:` in perf.spec.ts) is held the same way: what the preloads in subframes add to a news page with 60 frames, each on a site of its own, on − off (its load, a frame's first script, the memory of its processes; their CPU time is reported). Each is the median of 16 passes' own on − off (one load of each, side by side: a runner's loads drift over a run by more than the cost), so the margin is half again, or 15 ms or 5 MB, whichever is more. Its baselines are the highest of at least three runs per runner.
  A second row is the same with an extension whose script uses `chrome.storage` in each frame, so the extensions' preload is there too.
  Most of a preload's cost in a frame is its source, which each frame's process parses whatever of it runs: so the preloads are minified, and written in ASCII, as one character past it makes V8 keep the whole source at two bytes a character (`apps/desktop/electron.vite.config.ts`, `apps/desktop/src/preload/build-ascii.ts`). The extensions' preload is registered only in a profile that has extensions.
- **An extension page's own frames** (`own frames:` in perf.spec.ts) is held the same way: an extension's page with 5 frames of its own pages in its markup, from opening it to the load it hears (its load waits for those frames; each goes through a blank page first), the median of ten. Its margin, and how its baselines are taken, are the same.
- **A failure** says what grew, from what to what, past which limit, and how to take a new baseline. History lives in git.

**Take a new baseline** when a change means to grow a number, and commit `perf-baseline.json` with it:

```sh
pnpm --filter @chord/desktop perf:baseline               # the container: Linux x64, X11 then Wayland, on 4 CPUs
pnpm --filter @chord/desktop perf:baseline --run <id>    # CI's runners, from a CI run's perf-* artifacts (needs gh)
```

Start a CI run on a branch with `gh workflow run ci.yml --ref <branch>`, then take its numbers with `--run`. `perf:baseline <perf.json or folder>…` takes reports you have. A run that failed because a number grew still counts.

## Instrumentation

These cost a clock read or a frame callback, so they're always on.

- **Main:** `apps/desktop/src/main/perf.ts` stamps launch milestones from main's first line. Tests read them through `chordTestHooks.launch()` (`CHORD_E2E_HOOKS=1`).
- **Renderers:** User Timing entries show in DevTools' Performance panel: marks `chord:shell-ready`, `chord:shell-painted`, `chord:shell-render`; measures `chord:command-bar-open`, `chord:keystroke`, `chord:keystroke-history`.
- **Development builds:** `CHORD_PERF_TABS=200` and `CHORD_PERF_VISITS=2000` give a new profile sleeping Today tabs and history to measure against.

To profile a miss with readable names, build without minifying (`CHORD_NO_MINIFY=1 pnpm --filter @chord/desktop build`). `CHORD_PERF_PROFILE=1` also samples the shell's CPU during each interaction and adds the 15 top self-time functions (`detail.shellSelfTime`). Sampling slows the shell, so use it to find a cost, not to judge a budget. In the container: `CHORD_NO_MINIFY=1 CHORD_PERF_PROFILE=1 pnpm test:e2e:linux perf.spec.ts -g "200 Today tabs, motion on"`.
