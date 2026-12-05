# An extension stuck as it loads, got going without a press (#413, part of #836)

#887 gets a stuck extension going when you press its button and its popup doesn't come (`extensions/stuck.ts`,
`ExtensionHost.freeIfStuck`; ARCHITECTURE.md §12). But an extension can be stuck before anyone presses anything. Its icon
never comes, so you see the puzzle piece, and nothing it does in the background runs. This is #836's plan, step 4, at load,
and it's what #413's missing icon is.

*Round 3, after Fable's verify of 074ad263; its spike and nits per Fable's round 3 (db086326), whose design passed. This is the **smaller first step** the planner offered: only a timer after a load, and
#887's look from it, with #887's rules as they are (once until Chord quits, shared with the press; no queue; no new meaning for
`wasEnded`). Fable's round-2 S1 and S2 asked what per-load counting and a queue would do to the press path; with neither, the press
path is untouched. Per-load counting is left for later, if it's ever met.*

**Base** (N5): rebased onto `main` once #879 is in, never a PR into the train. It uses #879's `came()`, `host.quitting` and the press
path's turn, and the spike below runs on that code.

## What was measured

- **The missing icon** (spike/413-icon): 12 launches with a new profile each, three runs on each machine.
  - Linux 12 of 12, macOS x64 36 of 36, macOS arm64 35 of 36 with the icon.
  - The one without: the badge there, its worker not running, an empty page of it silent for 4 s, its process idle, and
    `startWorkerForScope` refused. That's #887's three signs, and #836's lock.
- **Hits in CI:** main's run 47484426977 (macOS arm64) and 0.18.1's full run (macOS x64), both on a new profile's first load.
- **With Playwright attached** (`zz-pw.spec.ts`, Linux): 8 of 8 stuck and freed, the popup after about 8 s, its worker answering. The old
  *Playwright keeps it stuck* line was about #887's first version, and it's corrected with this.

## What it does

**From `came()`**, for each load that comes in (Chord's own, or the extension's own `runtime.reload()`):

- **A timer of 6 s, `unref`'d,** keeping that load's `loadOver`. The load's own start loop tries at 0, 0.25, 0.75, 1.75, 3.75 and
  5.75 s, so by 6 s a worker that registers late (#528) has had all its early tries. The loop's next try, at 7.75 s, can still start it while the look is going: the look's `came` sees it, and stops.
- **At 6 s:** if that load is over, or its worker has started, or the extension has a page open anywhere (`inUse(id, own, null)`: its own pages and a running worker, before any page of the look is made), nothing.
  Otherwise **the same function the press uses**, with `came` as *its worker is running now*. #887's look then stops early, at its next
  step, if the worker starts meanwhile.
- **Only an extension with a service worker,** as #887's. An older one's background scripts would run twice in the empty page.

Nothing else is new. Everything after that is #887's as it is on #879's train:

- **The three signs.** An empty page of it gets no answer, its process does no work for 3.5 s of Chord's own running time, and
  nothing is there to lose.
- **Once until Chord quits** for each extension, shared with the press (`ended`). If the look at load ended it, a press later gets the
  note if the popup doesn't come; and the other way round.
- **One look at a time for an extension** (`looking`). A press during the look at load joins it, and its popup comes if that frees it.
- **The reload, if one is needed, takes the extension's turn** (N1). Only `loadAgain` does: the look itself never runs in a turn,
  which would then wait for itself. Under #879's turn it does nothing once Chord is quitting (`host.quitting`), and nothing if the
  extension was loaded again meanwhile (`loadedSince`).

So from a load to an icon, at best: 6 s, plus #887's 2 s and 4 s, plus the new process's start: **about 12 s**.

## What's accepted, and why

- **Once until quit:** an extension that gets stuck again at a later load after its one end (an update, an Add, a route change's
  reload, its own `runtime.reload()`, or the look's own reload) gets #887's note on a press. One with no popup gets nothing at all after
  its one end. That's what #887 does today. Per-load counting would change `wasEnded`'s meaning for the press path, which Fable's review
  showed isn't small. It isn't done unless it's met.
- **A debugger paused in the worker's start script** can't be seen: Electron has no way to tell that a worker is being debugged, and an
  outside DevTools client isn't visible. Someone debugging an extension's start at that moment may have its process ended, once. Not
  covered, and the row that claimed it is gone (S3).
- **Looks for several extensions at once** each run by themselves, with no queue (T8): each is an empty page and a few timers, made
  only for a worker that hasn't started in 6 s.
- **A press in the 1 to 2 s while its extension is loaded again** (N7): the popup closes as the extension goes out, as on any reload.
  A second press works. Accepted.
- **When Chord gets no time** (N6): #887's waits give up after five breaks of half a second or more. Then nothing is ended at load,
  and a press later gets its own look.

## How it tells stuck from slow

#887's three signs, unchanged. Its false alarms were measured on presses (0 of 343, at 2 to 20 times too much to do). **At launch it
has to be measured again, before code**, as below. The bar: **no healthy extension's process is ended**, with enough real looks for
that to say something.

## The spike, before code

On #879's code (main once it's in), in CI, one platform at a time, each at 2 and 8 times its processors' load, 12 launches each (half
with a new profile, half with one kept and its tabs restored), with **30 large extensions loaded beside these, each with a worker of its
own** (so the looks can come several at once). Every look logs its three readings (the page's answer, the work in 3.5 s, `inUse`), the
breaks and give-ups of its waits, and when the worker ran.

| Fixture | What it is | Expected, written before the run |
|---|---|---|
| Plain | sets a badge | looked at only if slow; never ended |
| Big | a very large start script | the same |
| **Blocked, short** | its start script waits 8 s (`Atomics.wait`, with a line before and after to show it really waited; if the worker can't, the process is suspended instead: `SIGSTOP` on macOS and Linux, `NtSuspendProcess` on Windows) | looked at every time; **never ended** |
| **Blocked, long** | the same, 30 s | looked at every time. **Expected: ended.** It's idle and silent past the look, which is the honest rule: a worker not running about 12 s after its load, in a silent and idle process, is taken for stuck, once. Documented as the debugger case is |
| **Slow, then draws** | busy 10 s, then #836's canvas draw | looked at, and never ended while it's busy. It may then get stuck as any drawer can |
| **Never starts** | its worker throws as it starts | looked at every time; its process isn't idle-and-silent for long, so not ended |
| **Stuck** | #836's draw after 300 ms | freed at launch: how often |

**Platforms:** macOS arm64, macOS x64 and Windows x64 for all of it, and Linux for the Stuck row, where #836 is likeliest.

**The bars:**
- **No healthy fixture is ended** (all but Blocked-long and Stuck).
- **At least 40 full 4 s looks at healthy workers on each platform,** so that 0 says something.
- **At the end of each launch, every healthy fixture's worker answers,** as in a control run with the timer off.
- **Launch time** to the first window's page loaded, against the control: no more than 10% slower at the median.
- **Stuck:** *stuck n of N, freed m of n*, with n of at least 10 on Linux. If stuck at launch is under 1 in 100 on every platform, the
  step isn't worth its cost now, and it waits.

If a bar isn't met, the plan changes before code.

## What the person sees

- **If the worker starts after the end:** its icon, some seconds late.
- **If it has to be loaded again:** its button leaves the shelf and comes back; pages that load meanwhile wait for its scripts (up to
  3 s; 60 s under the E2E hooks); its blocking rules are off in between. That's what any reload does.
- **If none of it works:** nothing more at load; a press gets #887's note.

No new words.

## The threat checklist's lines

| | What could go wrong | What stops it | Tests |
|---|---|---|---|
| T1 | A healthy, slow extension's process is ended at load | The three signs; the look stops if its worker starts; measured at launch before code with fixtures that are looked at for real | unit, spike |
| T2 | Ended again and again | Once until Chord quits, shared with the press | unit |
| T3 | Another extension's or a page's process is ended | `inUse`: nothing of anyone else's in that process | unit |
| T4 | Ended while Chord quits, or after it's removed | `host.quitting`, `pages.isClosed`, the timer's `loadOver` | unit |
| T5 | Its worker started twice | The load's start loop stops once `ended` is set (#887's round 2) | unit |
| T6 | A page of the extension's shown | The look's pages are views of Chord's own, never added to a window. Playwright still lists them in `app.windows()`, so a test that looks for an extension's pages leaves them out | unit |
| T8 | The looks cost something at launch | Made only for a worker not started in 6 s; each is an empty page and a few timers. The spike reports looks per launch, pages open at once, and launch time against the timer off | spike |
| T7 | A protecting extension's rules are off for a moment at launch (N2) | Only if it was stuck and has to be loaded again. Its static rules and manifest scripts work while it's stuck, so this does take them out for the reload, as any reload does. Pages wait for its scripts meanwhile | E2E: a stuck one with rules |

## Code

- `extensions/host.ts`: in `came()`, the timer and the check at 6 s.
- `extensions/index.ts`: the press path's function, made a method both call (unchanged inside).
- ARCHITECTURE.md §12: this, and the corrected Playwright line.

About 50 lines, and the tests.

## Tests

- **Units:**
  - a load whose worker hasn't started by 6 s is looked at;
  - one that has isn't, nor one whose load is over by then (and the next load gets its own 6 s);
  - `runtime.reload()`'s load counts;
  - no look without a service worker, nor with a page of its own open;
  - the look stops when the worker starts, and no page of its was opened;
  - ended by a press, then a later stuck load gets no look;
  - the timer during a press's look joins it, with no second page;
  - stuck as it's added: freed, and `onInstalled` heard once (the look ends 12 to 14 s after the load, inside the install's 15 s);
  - once until quit, with the press: ended at load, then a press gets the note and nothing is ended;
  - a press during the look at load joins it, and its popup comes;
  - none once Chord is quitting.
- **E2E:**
  - `extension-stuck.spec.ts` gets a row where nothing is pressed: the setup that gets stuck, Playwright attached, its worker answering
    within 30 s of the launch, and Chord's *was stuck* line seen, as the press row does;
  - a stuck one with a static rule: the rule blocks again once it's freed, which guards the reload (T7);
  - `extensions.spec.ts:75`'s icon wait becomes 30 s, with a comment on why it can come late.
