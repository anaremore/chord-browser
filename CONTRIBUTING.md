# Contributing to Chord

Thanks for helping. Chord is early, so expect things to move quickly.

## Before you start

Read [AGENTS.md](AGENTS.md) first: the commands, the rules never broken, and which sections of [ARCHITECTURE.md](ARCHITECTURE.md) and [DESIGN.md](DESIGN.md) to read for your change. UI changes are reviewed against DESIGN.md; library and API choices against ARCHITECTURE.md.

## Setup

Requires Node.js 24 and pnpm 10.

```sh
pnpm install
pnpm dev          # run Chord with hot reload
pnpm test         # unit tests
pnpm typecheck
pnpm lint
```

Tests make throwaway profiles and folders in the system temp folder and remove them. Set `CHORD_TEST_TEMP` to a folder on another drive to keep them off your system drive.

## Running E2E without windows

`pnpm --filter @chord/desktop test:e2e` opens dozens of real windows, which take focus. To run out of sight, run the suite in the Linux container on a virtual display, as CI's Linux jobs do:

```sh
pnpm test:e2e:linux                          # the whole suite on X11
pnpm test:e2e:linux --wayland                # on Wayland
pnpm test:e2e:linux launch.spec.ts -g "Peek" --repeat-each 5
```

The container's options, cost, cleanup and sandbox rules are in the `chord-e2e-linux` skill. Three things to know:

- **Windows:** the container needs Docker Engine in a WSL 2 distro, with your user in its `docker` group; nothing else goes in WSL. Set `CHORD_E2E_WSL_DISTRO` if Docker isn't in your default distro.
- **Core dumps are off.** WSL 2 copies every Linux crash dump to `%TEMP%\wsl-crashes`, and a renderer's can be gigabytes. The container turns them off, as CI's Linux jobs do: the tests crash pages on purpose, and a renderer's core once hung a test.
- **Exit code 4 means nothing was tested.** The display never started. Run it again.

The container can't show how Chord behaves on Windows or macOS. It skips the specs CI's Linux jobs skip:

| Spec | Skipped on | Why |
| --- | --- | --- |
| `updates.spec.ts` | X11 and Wayland | Windows only: the dev build downloads through the installer path |
| `assistant.spec.ts`, Claude Code inside WSL offered in Setup | X11 and Wayland | Windows only, with `CHORD_E2E_WSL=1` (WSL with Node in the default distro) |
| `launch.spec.ts`, page-first keys and the rebuilt menu's shortcut | Wayland | Menu accelerators need an active window; headless Weston has none |
| `web.spec.ts`, screen sharing through Chord's picker | Wayland | Headless Weston has no screen to capture |
| `sharing.spec.ts`, presenting mode's shortcut from a page that doesn't use it | Wayland | Menu accelerators need an active window |
| `player.spec.ts` (Chord Player) | Not skipped; Linux x64 only, needs the network | Windows and macOS builds are checked by the player's smoke test in CI |

Anything about Windows itself (window materials, focus, keys the OS delivers, updates, the installer) needs a Windows run: locally, or CI's Windows jobs on a branch (`git push origin HEAD:<branch>`, then `gh workflow run ci.yml --ref <branch>`). Only the maintainer, or agents allowed to push, do that.

## What CI runs on a pull request

- **Fast tier, every push:** typecheck, lint, unit tests, and E2E on Linux x64 X11, every spec but `perf.spec.ts`, in 4 shards balanced by spec time (`scripts/ci/e2e-shards.json`). The password detector's corpora run when the pull request touches the detector.
- **Merge tier, labeled `ready`:** adds E2E on Windows x64 and macOS arm64, `perf.spec.ts` on Linux x64 X11 and Windows x64, and Chord Player when it changed.
- **Full tier:** the rest (Windows arm64, macOS x64, Linux Wayland and arm64, `perf.spec.ts` everywhere, the password corpora, Chord Player). It runs nightly, by hand, and on an Electron version change. The free plan can't run it on every pull request.

The `E2E` status is the merge gate, required by `main`'s ruleset:

| The pull request | Runs | `E2E` |
|---|---|---|
| Docs, the site or mocks, unit tests, dev or container-runner scripts, the `.claude` folder or `renovate.json` only | typecheck, lint, unit tests | success |
| A draft, or stacked on another PR's branch | typecheck, lint, unit tests | pending until ready for review and targeting `main` |
| Not platform-sensitive | the fast tier | success once it passes |
| Platform-sensitive | the fast tier | pending until labeled `ready` |
| Labeled `ready` (and not a draft) | the merge tier, on every push | success once it passes |
| Changes Electron's version, labeled `ready` or Renovate's | the full tier | success once every platform passes |

Merge with `gh pr merge <n> --merge` once `E2E` is success. (GitHub's merge queue is for organizations only.)

Platform-sensitive means the diff touches code that behaves differently by OS: main's windows, views, focus, fullscreen, keyboard and input, agents' transport, Chord Player, packaging, native code, Electron's version, the workflows, the E2E harness's platform parts, or any line that branches on the OS. The list is in the `changes` job of CI's workflow. Each night the full tier runs on `main`; a failure opens or comments on the issue *Nightly full tier failed on main*.

To repro one platform's E2E alone, without editing CI: `gh workflow run ci.yml --ref <branch> -f platform=windows-x64 -f spec=agents.spec.ts -f grep='snapshot' -f repeat=5`. Platforms: `linux-x64-x11`, `linux-x64-wayland`, `linux-arm64-x11`, `windows-x64`, `windows-arm64`, `macos-arm64`, `macos-x64`. It posts no `E2E` status.

The *E2E* job's summary shows how even the shards were, and warns past 1.5×. To rebalance, refresh the weights from a passing `main` run and commit the map: `node scripts/ci/e2e-shard-weights.mjs <run-id>` (needs `gh`). A new spec runs before it's in the map, dealt to a shard in turn.

## Ground rules

- **Every feature works on Windows, macOS, and Linux (X11 and Wayland).**
- **No hardcoded design values.** Colors, spacing, radii, type, shadows and motion come from the tokens package. Lint enforces it.
- **Undo, not confirmation dialogs,** for anything destructive.
- **Web content never gets Node or IPC access.** New IPC channels are declared in the IPC package with a schema and an allowed caller role.
- **Tests come with the change.** Logic gets unit tests; user flows get E2E tests.
- **Commits** use [Conventional Commits](https://www.conventionalcommits.org/) prefixes (`feat:`, `fix:`, `docs:`, `chore:`, …).

## Screenshots

`node scripts/dev/shots.mjs`, run from the repo root, makes the README's and the website's screenshots. It runs the shots suite in the Linux E2E container (no window opens on your desktop), with throwaway profiles and public pages, and captures the whole Chord window. It copies the pictures into the site's source, then runs `python -I site/tools/assets.py` (Pillow and fontTools), which makes the WebP files the website and README show. Retake them when the UI they show changes.

## License

Contributions are licensed under the [MIT License](LICENSE). Changes to `packages/core/src/rank.ts`, adapted from Crest, stay under the [Mozilla Public License 2.0](LICENSES/MPL-2.0.txt), as its header says.
