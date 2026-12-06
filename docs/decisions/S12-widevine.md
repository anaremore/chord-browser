# Spike S12: Widevine through castLabs ECS

*2026-10-24 · D4 (ARCHITECTURE.md §16) · re-run: `node scripts/dev/ecs-lag.mjs`*

**Decided 2026-10-24: A. Stay on stock Electron;** keep the DRM notice and *Open in…*. The path to the streaming services is S14, a separate Widevine player on ECS that opens only them, so ECS's lag stays off the open web.

## The question

Streaming services need Widevine, which stock Electron doesn't include. castLabs' **ECS** is Electron with Widevine. The plan's rule: **whenever ECS is more than 72 hours behind on a critical fix, ship the stock build with DRM off until it catches up.**

## The rule, measured

For the Electron releases of the last six months that named CVEs, the first ECS build of the same major came 37 hours to 34 days later. Four of five fixes would have switched DRM off for three to five weeks each. Electron names CVEs in only some release notes, so the real gap is longer, and ECS builds only 3 to 7 releases per major. Over six months DRM would have been off for about half the time, flipping with each security release. People would learn that the services sometimes work, which is worse than not having them.

## Options

| | Option | Security fixes | DRM |
|---|---|---|---|
| A | **Stay on stock Electron** | same day | never; services open in another browser |
| B | A separate "with Widevine" download on ECS, labeled as trailing | stock same day; Widevine build weeks behind | for those who choose it |
| C | ECS for everyone, with the 72-hour rule | same day, by turning DRM off | off weeks at a time |
| D | ECS for everyone, accepting the lag | weeks behind, for everyone | always |

B is the fallback if many people ask. It doubles the release matrix.

## Licence

The Widevine licence is free, but granted at Google's discretion (it declined an open-source Electron browser in 2019). EVS needs no licence, and its updates are best-effort. A licence would let Chord sign its own builds, at the cost of Chromium compiles per release. Asking is free; the maintainer would apply at Widevine's contact page. S14 doesn't wait on it.

## Re-run

Re-run `scripts/dev/ecs-lag.mjs` every quarter, and before revisiting this decision.
