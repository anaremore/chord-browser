# An extension stuck as it loads, got going without a press (#413, part of #836)

#887 gets a stuck extension going when you press its button and its popup doesn't come (`extensions/stuck.ts`,
`ExtensionHost.freeIfStuck`; ARCHITECTURE.md §12). But an extension can be stuck before anyone presses anything. Its icon
never comes, so you see the puzzle piece, and nothing it does in the background runs. This is #836's plan, step 4, at load,
and it's what #413's missing icon is.

*Round 2, after Fable's design review of c2925b8a (1 B, 6 S, 4 N). Each change is marked with its number.*

**Built on #879** (B1): it uses #879's turns, `host.quitting` and `came()`, and lands after it.

## What was measured

- **The missing icon** (spike/413-icon): 12 launches with a new profile each, three runs on each machine, on main after #887 and #892.
  - Linux: 12 of 12 with the icon.
  - macOS x64: 36 of 36.
  - macOS arm64: 35 of 36. In the one without, after 15 s:
    - the badge was there (the fixture's worker sets it before it draws);
    - its worker wasn't running;
    - an empty page of it got no answer in 4 s;
    - its process did no work;
    - `startWorkerForScope` said *Failed to start service worker*.

    That's #887's three signs, and #836's lock in the start script's canvas draw.
- **Hits in CI:** main's run 47484426977 (macOS arm64) and 0.18.1's full run (macOS x64), both on a new profile's first load.
- **With Playwright attached** (S3; `zz-pw.spec.ts`, Linux container, #836's stuck setup, Chord launched by Playwright as
  `extensions.spec.ts` is): **8 of 8** stuck and freed, the popup after 7.7 to 8.1 s, its worker answering. *Playwright keeps it
  stuck* was true of #887's first version only (the new process stuck the same way). ARCHITECTURE.md's line and the stuck spec's
  comment are corrected with this.

## When it looks (S1, N2)

**From `came()`:** a load of the extension's has come in (Chord's own, or its own `chrome.runtime.reload()`, which #879 tells apart in
`whoseCame`). From then, a timer of **6 s**, `unref`'d. If the worker of *that* load hasn't started by then, the look begins.

- **6 s:** the load's own start loop tries at 0, 0.25, 0.75, 1.75, 3.75 and 5.75 s, so a worker that registers late (#528) has had all
  its early tries.
- **That load's only:** the timer keeps `loadOver(id)` from its load. A load that's over (an update, a route change's reload, a removal)
  before 6 s gets no look, and the next load has its own 6 s.
- **Only for an extension with a service worker,** as #887 does. An older one's background scripts would run twice in the empty page
  it looks with.
- **Not one with a page open** (N3): a restored tab on one of the extension's own pages counts as in use (`inUse`), so that extension
  is never looked at. A press on it later gets #887's look, which asks the same.

So from a load to an icon, at best: 6 s, plus #887's 2 s and 4 s of looking, plus the new process's start: **about 12 s** (N1).

## How it tells stuck from slow (S4)

#887's three signs, unchanged, and nothing is ended unless all of them hold:

- An empty page of the extension, which needs nothing from the disk, gets no answer.
- Its process does no work for 3.5 s of Chord's own running time.
- Nothing is there to lose: no page of the extension's anywhere, no worker that runs, no native host, and nothing of anyone
  else's in that process.

**Healthy states that could show all three, and what's done about each:**

| A healthy extension that | Shows | Done |
|---|---|---|
| Is paused in its start script by a debugger (its worker's DevTools) | no answer, no work | **A DevTools window of the extension's worker or pages counts as in use** (`inUse` gets it). Not looked at |
| Waits for something of its own at a cold launch (a sync wait, a slow disk) | no answer; *some* work | The process's work in 3.5 s is above 0.02 s on a disk that's merely slow (to measure, below) |
| Is a renderer the system starves (low priority) while Chord's main isn't | no answer, no work | Can't be told from stuck by these signs. **To measure** before code, below. If it's met, the look waits until the process has had time (its CPU time over the look moves at all) |

**To be measured before code** (a CI spike on macOS arm64 and Windows x64, each 3 × 12 launches): healthy extensions at launch, with
30 others loaded, restored tabs, and the machine at 2 and 8 times its processors' load. Every look at launch is logged, with what each
sign said. **The bar: no look ends a healthy extension's process.** If one does, the plan changes before code.

## How often (S2)

#887 ended a process at most once for each extension until Chord quits. Spent at launch unasked, that would leave a later Add, update
or route change with the note only. So, for both paths, press and load:

- **Once for each load:** one end for each load of the extension's. A new load (an update, Add, a route change's reload, its own
  `runtime.reload()`) has its own.
- **Never for the look's own reload:** the load that the look itself makes, if the worker has to be loaded again, gets no look. It's in
  a new process that an empty page started, as #887's.
- **At most 3 ends for an extension until Chord quits:** an extension that's stuck at every load stops being ended, and a press then
  gets the note. That's the cap on a loop.

The trade-off: an extension that gets stuck again in the same load, after its one end, gets the note on a press. That's #887's
behaviour today, per load instead of per launch.

## One function for both paths (B1)

The press path's `freeIfStuck` callback, and its `loadAgain`, move into **one function in `Extensions`**, used by the popup's press
and by the look at load. Everything #879's press path has applies to both:

- it runs in the extension's turn (`turns.run`): an install, an update or a load under way goes first;
- it does nothing once Chord is quitting (`host.quitting`);
- if the extension was loaded again meanwhile (`loadedSince`), that load is in a new process already, so nothing is loaded again.

## What the person sees (S5)

- **If the worker starts after the end:** nothing but its icon, some seconds late.
- **If it has to be loaded again** (its first registration went with the old process):
  - its button leaves the shelf and comes back;
  - pages that load meanwhile wait for its scripts (up to 3 s; 60 s under the E2E hooks);
  - its blocking rules are off in between.

  That's what any reload does (a route change's, an update's), and this happens only to an extension that was stuck already, so it
  did none of that anyway.
- **If none of it works:** nothing more at load. A press gets #887's note.

No new words.

## Quitting, reloading, removing

- **Quitting:** `host.quitting` and `ExtensionPages.close`. Nothing is opened, ended, started or loaded after.
- **The load is over** (removed, updated, loaded again): the timer does nothing, and a look under way ends at its next step.
- **A private window's session** has no extensions.

## The threat checklist's lines

| | What could go wrong | What stops it | Tests |
|---|---|---|---|
| T1 | A healthy, slow extension's process is ended at load: what it was doing is lost | The three signs. A debugger counts as in use. Measured at launch before code (S4) | unit: each sign holds it back; spike |
| T2 | Ended again and again | Once for each load, never for the look's own reload, at most 3 until quit | unit |
| T3 | Another extension's or a page's process is ended | Never anything of anyone else's in that process (`inUse`) | unit |
| T4 | Ended while Chord quits, or after it's removed | `host.quitting`, `pages.isClosed`, `loadOver` | unit |
| T5 | Its worker started twice: a start try in flight as the process ends | The load's loop stops once `ended` is set for that load (#887's round 2), and a try in flight then finds no worker to start | unit |
| T6 | A page of the extension's opened where it can be seen | The look's pages are views of Chord's own, never added to a window | unit: the view has no window |
| T7 | A protecting extension (a blocker, a password manager) is out for a moment at launch | Only one that was stuck, so it protected nothing then. Its rules are off between its unload and load, as at any reload, and pages wait for its scripts | E2E: the stuck setup with rules |
| T8 | The looks cost something at launch | **One look at a time** for each profile's session, in turn. Each is an empty page and a few timers, and none is made for a worker that started | unit: a second waits |

## Code

- `extensions/host.ts`: in `came()`, the 6 s timer (`unref`), the load's `loadOver` kept with it. If that load's worker hasn't
  started, ask the profile's one free function. The per-load count and the cap replace `ended`'s once-per-launch.
- `extensions/index.ts`: the one function, from the popup's callback, with its turn, `quitting` and `loadedSince`. One look at a time for
  each profile.
- `extensions/stuck.ts`: `inUse` gets the DevTools of the extension's worker and pages.
- ARCHITECTURE.md §12: this, and the corrected Playwright line (N4).

About 120 lines, and the tests.

## Tests (S6)

- **Units:**
  - a load whose worker doesn't start in 6 s is looked at; one that starts isn't;
  - a load that's over before 6 s gets no look, and the next load's 6 s is its own;
  - `runtime.reload()`'s load is looked at too;
  - a press during the look at load joins it, and its popup comes;
  - a look at load that meets an update's turn waits for it (a stuck op in `extensions-queue.sim.test.ts`);
  - stuck as it's being added: freed, and `onInstalled` is heard once, within `finishInstall`'s 15 s;
  - a start try in flight as the process ends doesn't start the worker twice (T5);
  - the look's view is never added to a window (T6);
  - once for each load, never for the look's own reload, at most 3;
  - a debugger open on the worker holds it back;
  - one look at a time;
  - none once Chord is quitting.
- **E2E:**
  - `extension-stuck.spec.ts` gets a row where nothing is pressed: the setup that gets stuck, and its worker answering within 30 s of
    the launch, with Playwright attached;
  - `extensions.spec.ts:75`'s icon wait becomes 30 s, with a comment on why it can come late. macOS arm64 is shown in the merge tier's
    rows and in the spike's repeat runs.
