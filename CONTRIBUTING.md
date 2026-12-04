# Contributing to Chord

Thanks for helping. Chord is early, so expect things to move quickly.

## Before you start

Read [AGENTS.md](AGENTS.md) first: the commands, the rules that are never broken, and which sections of [ARCHITECTURE.md](ARCHITECTURE.md) and [DESIGN.md](DESIGN.md) to read for what you're changing. Every UI change is reviewed against DESIGN.md, and every library or API choice against ARCHITECTURE.md.

## Setup

Requires Node.js 24 and pnpm 10.

```sh
pnpm install
pnpm dev          # run Chord with hot reload
pnpm test         # unit tests
pnpm typecheck
pnpm lint
```

Tests make throwaway profiles and folders in the system temp folder and remove them when they finish. To keep them off your system drive, set `CHORD_TEST_TEMP` to a folder on another drive; unit and E2E runs then make their folders there.

## Running E2E without windows

`pnpm --filter @chord/desktop test:e2e` opens dozens of real Chord windows, which take focus while they work. To run the suite out of sight, run it in a Linux container on a virtual display, the way CI's Linux jobs do:

```sh
pnpm test:e2e:linux                          # the whole suite on X11: Xvfb with openbox
pnpm test:e2e:linux --wayland                # on Wayland: headless Weston
pnpm test:e2e:linux launch.spec.ts -g "Peek" --repeat-each 5
```

It needs Docker. On Windows that's Docker Engine in a WSL 2 distro, with your user in its `docker` group; nothing else goes in WSL, as Node, pnpm and the display servers are in the image. Set `CHORD_E2E_WSL_DISTRO` if Docker isn't in your default distro. On Linux and macOS it uses the `docker` on your PATH. `pnpm --filter @chord/desktop test:e2e:linux` works too.

- **What it tests:** your working tree as it is, from whichever worktree you run it in, uncommitted changes included: tracked files, and untracked ones that aren't ignored. They're copied into a fresh container, which installs and builds there. Your own `node_modules` and `out` are never used.
- **Arguments** go to Playwright (spec files, `-g`, `--repeat-each`, `--workers`, `--reporter`, …), apart from `--wayland`/`--x11`, `--rebuild`, which rebuilds the image with fresh Ubuntu packages, `--cpus <n>` (below), `--slow`, which makes the run slow to bring races out (one CPU at 0.35 of its time, and `--retries 0 --repeat-each 5`), and `--throttle <rate>`, which slows web pages' renderers that many times over CDP. Every app in a run shares one display, as on CI, so keep `--workers` at 1 for anything about focus.
- **Exit code 4: nothing was tested.** The display never started (openbox or Weston, given 60 seconds and one more start), and the last line says so. It's neither a pass nor a failure: run it again.
- **Results** land where a local run leaves them: `apps/desktop/test-results` (failure details, `captures/`, `perf.json`), and `apps/desktop/playwright-report` if you asked for the html reporter.
- **Several runs at once** are fine. Each one gets its own container (`chord-e2e-run-<worktree>-<random>`), and they share the caches. Each also gets CPUs of its own: a slot of 4 (as CI's runners have; perf.spec.ts's container baselines are taken so: docs/testing/performance.md) that no other run is using, never CPUs 0-3, which stay free for your own work. `--cpus <n>` asks for a slot of n, a fraction (`--cpus 0.35`) for one CPU held to that share of it, and `--cpus all` for every CPU, shared with other runs, as before slots.
- **Cost:** the first run builds the image (`chord-e2e-runner:<hash>`, 1.4 GB, about 2 minutes) and fills the pnpm store and Electron download caches (the volumes `chord-e2e-pnpm-store` and `chord-e2e-electron-cache`, 440 MB, from 10 seconds to a couple of minutes, depending on the registry). After that, installing and building take about 20 seconds (the build is kept too: a run that changed only tests, docs or CI reuses the last build of the same source, and starts its tests in about 10 seconds). The tests are what takes long: the whole suite on X11 took 1.7 hours (546 tests, one worker on a 4-CPU slot; measured 2026-12-03). CI splits it into 4 shards, so locally, name the spec files your change reaches (`pnpm test:e2e:linux sidebar.spec pinned.spec`) and leave the whole suite to CI. The image is rebuilt only when `scripts/e2e-linux/Dockerfile` changes.
- **Where things go:** on Docker's own disk (on Windows, WSL's), never in Windows' temp folder. The copy of your tree, its `node_modules`, the build, and the test profiles in the run's temp folder (`test/run-temp.ts`) all live in the run's container. The caches are Docker volumes. Only the results come back to your tree.
- **Cleaning up:** a run removes its own container, even when stopped with Ctrl+C, and removes any container a killed run left behind that has been stopped for 10 minutes. To free the space: `docker volume rm chord-e2e-pnpm-store chord-e2e-electron-cache`, and `docker image rm` the tags `docker image ls chord-e2e-runner` lists.
- **The sandbox stays on.** Chromium's sandbox needs unprivileged user namespaces, so the container runs as an ordinary user with no capabilities, with Docker's seccomp profile (which blocks namespaces) turned off. `scripts/e2e-linux/run.mjs` says why that's the choice.
- **No core dumps.** WSL 2 copies every Linux crash dump, a container's included, to `%TEMP%\wsl-crashes` on Windows, and a renderer's can be gigabytes, so the container turns them off. CI's Linux jobs turn them off too: the tests crash pages on purpose, and handing a renderer's core to systemd-coredump hung the test that did it.

What the container can't tell you is how Chord behaves on Windows or macOS. It runs what CI's Linux jobs run and skips what they skip:

| Spec | X11 | Wayland | Why |
| --- | --- | --- | --- |
| `updates.spec.ts`, both tests | skipped | skipped | Windows only: the dev build downloads through the installer path |
| `assistant.spec.ts` › Claude Code inside WSL is offered in Setup | skipped | skipped | Windows only, and only with `CHORD_E2E_WSL=1` (it needs WSL with Node in the default distro) |
| `launch.spec.ts` › page-first keys reach Chord only when the page passes; a changed page-first shortcut reaches Chord through the rebuilt menu | runs | skipped | Menu accelerators need an active window, and headless Weston has none (also skipped on macOS) |
| `web.spec.ts` › screen sharing goes through Chord's picker | runs | skipped | Headless Weston has no screen to capture (also skipped on macOS, whose screens are picked in the system's picker) |
| `sharing.spec.ts` › presenting mode's shortcut works from a page that doesn't use it | runs | skipped | Menu accelerators need an active window, and headless Weston has none (also skipped on macOS) |
| `keyboard.spec.ts` | runs | partly | Which view has OS focus isn't checked: Weston never activates a window |
| `player.spec.ts` (Chord Player) | runs | runs | Linux x64 only, and it needs the network: it packages the player on castLabs ECS (its checked zip is kept in the Electron volume), and the Widevine CDM, the test stream and its licence come from the internet. Windows and macOS builds are checked by the player's own smoke test (`.github/workflows/player.yml`) |

Checks inside tests that only run on Windows: downloads carry the mark of the web (`Zone.Identifier`, in `launch.spec.ts`), and `perf.spec.ts` notes whether the session is locked. Anything about Windows itself (window materials and chrome, focus and activation, keys the OS delivers, updates, the installer) still needs a Windows run: locally, where it opens windows, or CI's Windows jobs on a branch, with `git push origin HEAD:<branch>` and then `gh workflow run ci.yml --ref <branch>`. Only the maintainer, or agents allowed to push, do that.

## What CI runs on a pull request

Every push gets the fast tier: typecheck, lint, unit tests, and E2E on Linux x64 X11, every spec but `perf.spec.ts`, in 4 shards balanced by how long each spec takes (`scripts/ci/e2e-shards.json`). The password detector's corpora run too when the pull request touches the detector. The merge tier, on a pull request labeled `ready`, adds E2E on Windows x64 and macOS arm64, `perf.spec.ts` on Linux x64 X11 and Windows x64, and Chord Player when it changed. The full tier adds the rest: Windows arm64, macOS x64, Linux Wayland and Linux arm64, `perf.spec.ts` on each, the password detector's corpora and Chord Player. It runs nightly, by hand, and on a change to Electron's version; the free plan runs about 20 Linux and 5 macOS jobs at once, so not on every pull request. The `E2E` commit status is the merge gate, required by `main`'s ruleset:

| The pull request | Runs | `E2E` |
|---|---|---|
| Docs, the site or mocks, unit tests, dev or container-runner scripts, `.claude/` or `renovate.json` only | typecheck, lint, unit tests | success |
| A draft, or stacked on another PR's branch | typecheck, lint, unit tests | pending until it's ready for review and targets `main`; a draft labeled `ready` fails *What changed*, saying so |
| Not platform-sensitive | the fast tier | success once it passes |
| Platform-sensitive | the fast tier | pending once it passes, until it's labeled `ready` |
| Labeled `ready` (and not a draft) | the merge tier, on every push | success once it passes |
| Changes Electron's version, labeled `ready` or Renovate's | the full tier | success once every platform passes |

The way to merge: work as a draft, mark it ready for review and label it `ready` when review settles, and merge with `gh pr merge <n> --merge` once `E2E` is success. (GitHub's merge queue is for organizations' repositories only; ci.yml keeps its `merge_group` lines for one.)

Platform-sensitive means the diff touches code that behaves differently by OS: main's windows, views, focus, fullscreen, keyboard and input, agents' transport, Chord Player, packaging, native code, Electron's version, the workflows, the E2E harness's platform-specific parts, or any changed line that branches on the OS. The list is in the `changes` job of [ci.yml](.github/workflows/ci.yml), and the *What changed* job's summary says which files made a pull request platform-sensitive. Each night the full tier runs on `main`; a failure there opens (or comments on) the issue *Nightly full tier failed on main*, naming each failed platform's job and its failing tests.

One platform's E2E alone (a repro), without a branch that edits CI: `gh workflow run ci.yml --ref <branch> -f platform=windows-x64 -f spec=agents.spec.ts -f grep='snapshot' -f repeat=5`. Platforms: `linux-x64-x11`, `linux-x64-wayland`, `linux-arm64-x11`, `windows-x64`, `windows-arm64`, `macos-arm64`, `macos-x64`. It runs that one job and posts no `E2E` status.

The *E2E* job's summary shows how even the shards were, and warns past 1.5×. To rebalance them, refresh the weights from a passing run on `main` and commit the map: `node scripts/ci/e2e-shard-weights.mjs <run-id>` (it needs `gh`). A new spec file runs before it's in the map, dealt to a shard in turn. Renovate opens its updates on weekends (UTC), grouped, at most 3 pull requests at a time, and rebases a pull request only when it conflicts (not on every push to `main`). Electron and security fixes come at once.

## Ground rules

- **Every feature works on Windows, macOS, and Linux (X11 and Wayland).** CI runs on all of them.
- **No hardcoded design values.** Colors, spacing, radii, type, shadows, and motion come from `packages/tokens`. Lint enforces this.
- **Undo, not confirmation dialogs**, for anything destructive.
- **Web content never gets Node or IPC access.** New IPC channels are declared in `packages/ipc` with a schema and an allowed caller role.
- **Tests come with the change.** Logic gets unit tests; user flows get E2E tests.
- **Commits** use [Conventional Commits](https://www.conventionalcommits.org/) prefixes (`feat:`, `fix:`, `docs:`, `chore:`, …).

## Screenshots

The README's and the website's screenshots come from one command, run from the repo root: `node scripts/dev/shots.mjs`. It runs `apps/desktop/test/shots` in the Linux E2E container (the runner above, so no window opens on your desktop), with throwaway profiles and public pages, Chord at 2× on a virtual screen, and captures the whole Chord window. It then copies the pictures to `site/shots/`, which git ignores, and runs `python -I site/tools/assets.py` (that needs Python with Pillow and fontTools), which makes the WebP files in `site/public/images/` that the website and this README show. Retake them when the UI they show changes.

## License

By contributing, you agree that your contributions are licensed under the [MIT License](LICENSE). Changes to `packages/core/src/rank.ts`, which is adapted from Crest, stay under the [Mozilla Public License 2.0](LICENSES/MPL-2.0.txt), as its header says.
