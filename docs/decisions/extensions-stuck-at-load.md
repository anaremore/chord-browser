# An extension stuck as it loads, got going without a press (#413, part of #836)

#887 gets a stuck extension going when you press its button and its popup doesn't come (`extensions/stuck.ts`,
`ExtensionHost.freeIfStuck`; ARCHITECTURE.md §12). But an extension can be stuck before anyone presses anything. Its icon
never comes, so you see the puzzle piece, and nothing it does in the background runs. This is #836's plan, step 4, at load,
and it's what #413's missing icon is.

## What was measured

- **Spike/413-icon:** 12 launches with a new profile each, three runs on each machine, on main's code after #887 and #892.
  - Linux: 12 of 12 with the icon.
  - macOS x64: 36 of 36.
  - macOS arm64: 35 of 36.
- **The one without, after 15 s:**
  - the badge was there (the fixture's worker sets it before it draws);
  - its worker wasn't running;
  - an empty page of it got no answer in 4 s;
  - its process did no work (0.001 s in 1.5 s);
  - `startWorkerForScope` said *Failed to start service worker*.

  That's #887's three signs, and #836's lock in the start script's canvas draw.
- **Hits in CI:** main's run 47484426977 (macOS arm64) and 0.18.1's full run (macOS x64), both on a new profile's first load.

## When it looks

**Once a load's worker hasn't started in 5 s.** Right after `loadExtension`, `host.load` starts the extension's worker
(`startWorker`, which keeps trying for up to 15 s). If that hasn't started it within 5 s, Chord runs #887's look, `endIfStuck`,
for that extension, with nobody waiting on a page.

- **5 s, not the loop's 15:** a healthy worker on a busy Mac started in at most 1.5 s (#528's measurements: its first tries fail
  until its registration completes). A stuck one never does. Waiting the whole 15 s would leave the puzzle piece 20 s or more.
- **Only for an extension with a service worker,** as #887 does. An older one's background scripts would run twice in the empty
  page it looks with.
- **Each load,** at launch, adding, an update and loading again: each is a first load in a new process, where #836 meets it.

## How it tells stuck from slow

The same as #887 (`endIfStuck`), with nothing changed. Before it ends a process, all of these hold:

- An empty page of the extension, which needs nothing from the disk, gets no answer.
- The process does no work for 3.5 s of Chord's own running time.
- Nothing is there to lose: no page of the extension's anywhere, no worker that runs, no native host, and nothing of anyone
  else's in that process.

The waits count only time Chord ran, so a computer that slept or was starved starts them again. **0 of 343** looks at a healthy
extension under 2 to 20 times too much to do ended one (#836's measurements).

## Once only

- **Once for each extension until Chord quits**, shared with #887's press: `ExtensionHost.ended`. If the look at load ended it,
  a press later doesn't end it again, and if a press did, a later load doesn't. A process heard to end late, or never, still
  counts as that one time (#887's round 3).
- **One look at a time** for an extension (`looking`). A press while the look at load is going joins it, and the popup comes if
  that frees it.

## After it's ended

As #887's: an empty page of the extension starts its new process, with the service worker left out, and then its worker is
started, waited for up to 15 s. Only if that's refused is the extension loaded again, with the session's pages waiting for its
scripts. Its icon and badge are then the worker's to set again, as at any start.

## What the person sees

- **Nothing, if it works:** the icon comes some seconds later than it would have.
- **If it doesn't:** nothing more at load. Pressing its button then gets #887's note (*… isn’t answering. Quit Chord and open it
  again to use it.*), as the one time is used up.

No new words, and nothing on screen that isn't there now.

## Quitting, reloading, removing

- **Quitting:** its pages close as Chord quits (`ExtensionPages.close`), and nothing is opened, ended or started after.
  #879's `host.quitting`, once it's in main, is asked as well.
- **The load is over** (removed, updated, loaded again): the look ends at its next step (`loadOver`), and the next load has a
  look of its own.
- **A private window's session** has no extensions, so there's nothing to look at.

## The threat checklist's lines

| | What could go wrong | What stops it | Tests |
|---|---|---|---|
| T1 | A healthy, slow extension's process is ended at load: what it was doing is lost | The three signs, as #887's, and the waits count only Chord's own running time. Measured 0 of 343 | unit: each sign holds it back |
| T2 | Its process is ended twice, at load and on a press, or at each load | `ended`, once for each extension until Chord quits, shared | unit |
| T3 | Another extension's or a page's process is ended | Never anything of anyone else's in that process (#887's `inUse`) | unit |
| T4 | Ended while Chord quits, or after it's removed | `pages.isClosed`, `loadOver` and, once in main, `host.quitting` | unit |
| T5 | Its worker started twice, by the load's loop and after the end | The load's loop stops once `ended` is set (#887's round 2) | unit |
| T6 | A page of the extension's opened where it can be seen | The look's pages are views of Chord's own, never shown | — |

## Code

- `extensions/host.ts`: in `load`, a timer for 5 s against the worker's start. If it hasn't started, `freeIfStuck(id, () =>
  workerRunning, loadAgain)`. Its `loadAgain` comes from `Extensions`, as the popup's does.
- `extensions/index.ts`: that `loadAgain` for loads, with the scripts' hold and `sync`, as #887's.

About 60 lines, and the tests.

## Tests

- **Units:**
  - a load whose worker doesn't start in 5 s is looked at, and one that starts isn't;
  - it's ended once, at load or on a press, never both;
  - the look ends with its load or as Chord quits;
  - no look for one without a service worker.
- **E2E:**
  - `extension-stuck.spec.ts` gets a row where nothing is pressed: the setup that gets stuck, and the worker answering a page
    within 30 s of the launch;
  - `extensions.spec.ts:75`'s icon wait becomes 30 s, with a comment that it can come late.
