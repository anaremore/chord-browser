# An extension stuck as it loads: not got going without a press (#413)

**Decision (2026-12-06): not done.** #887 gets a stuck extension going when you press its button and its popup doesn't come
(`extensions/stuck.ts`, `ExtensionHost.freeIfStuck`; ARCHITECTURE.md §12). This was to do the same with no press: 6 s after each load,
if the extension's worker hadn't started, #887's look, and its process ended if stuck. Measured first, it ends healthy extensions on
macOS, and what it frees mostly gets stuck again. #887's press path is unchanged. The stuck worker itself is Chromium's, tracked in #836.

## What was measured

The look as it would be (a timer in `came()`, #887's function from it) on `spike/413-at-load`, never merged: `zz-413.spec.ts` starts
Chord by itself, with 37 extensions (seven fixtures, and 30 large ones beside them, with workers of their own or not), 12 launches for
each setting, half with a kept profile. A script in Chord's main notes when each worker first ran, what was ended, and at the end whether
each worker runs or can be started. In CI on macOS arm64; Linux in the container.

| Setting (macOS arm64) | Look | What came of it |
|---|---|---|
| No extra load | on | *Blocked short*, a healthy worker that waits 8 s as it starts, **ended in 4 of 24 launches**, all with a kept profile |
| No extra load | on | *Stuck* freed in 10 of 12 launches, and **still dead at the end of 9 of the 12** |
| No extra load | off | *Stuck* dead at the end of 12 of 24 launches: #836 at launch is common there |
| 2 times the load (3 processors) | on | **6 or 7 of the 7 fixtures ended in 11 of 12 launches**, *Plain* and *Big* among them |
| 2 times the load | off | Nothing had loaded within 45 s in 10 of 12 launches |

On Linux (the container, 2 times the load, one run) it mostly worked as planned: *Blocked long* was never ended (its page answers) and
*Stuck* was freed sometimes. One *Slow, then draws* end was counted there, in a launch whose log line was cut, so it couldn't be read. Windows and
macOS x64 weren't run, as the bar had already failed.

*Blocked* waits in a synchronous `importScripts()` from a local server that answers late (a service worker can't `Atomics.wait`; an
unpacked extension's CSP may name localhost). The wait was checked to be real, with the worker not running and its process idle.

## Why the signs can't tell

#887's three signs are: an empty page of the extension's gets no answer, its process does no work for 3.5 s, and nothing of it is open.
On a press they had no false alarm in 343. At launch they don't hold:

- **Waiting looks stuck.** A worker blocked as it starts left its process idle, and the empty page was refused, on macOS: the same three
  readings as a stuck one.
- **Starved looks stuck.** On a computer with more to do than it can, every extension process is idle and silent, as Chromium gives them
  no time. `whileRunning` only sees Chord's own main thread, which kept getting its time, so the look never gave up.
- **Freed doesn't stay freed.** The new process after the reload gets stuck the same way, so ending one at load rarely gives an icon.

## What a later try would need

- A sign that tells a starved or waiting process from a stuck one: how much work the computer's other processes get, or Chromium's own
  state for the worker's start (not exposed by Electron today).
- A reason to think a freed one stays freed, such as a fix for #836 upstream.
- The same spike, with the same bars, on macOS arm64 first: no healthy fixture ended, at least 40 full looks at healthy workers, every
  healthy worker running at the end, and launch time within 10% of the look off.
