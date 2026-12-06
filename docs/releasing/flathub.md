# Flatpak and Flathub

Chord's Flatpak builds from source with no network during the build, on `org.electronjs.Electron2.BaseApp` (ARCHITECTURE.md [§15.1](../../ARCHITECTURE.md#151-targets)). The files are in [`flatpak/`](../../flatpak).

**Status:** the from-source build works ([verified](#verified)). Chord is **not on Flathub**, and nothing has been submitted.

✅ = verified against Flathub's docs or a real build. ⚠ = unverified.

## Flathub's rules on AI

Flathub's [requirements](https://docs.flathub.org/docs/for-app-authors/requirements) ✅ forbid AI-generated or AI-assisted manifest content, even if disclosed; forbid AI tools or agents from opening, automating or writing any part of a submission PR (description, commit messages, review replies); and require disclosure of AI-generated code, documentation or packaging.

For Chord:
- **The manifest in `flatpak/` was written with an AI agent**, so it can't be submitted or copied into the one that is. It proves the build and makes test bundles. The maintainer writes the Flathub manifest by hand; facts learned from it are research.
- **`generated-sources.json`** comes from `flatpak-node-generator`, a Flathub tool. ⚠ Confirm with the reviewers that it counts as tool output.
- **The `.desktop` and metainfo files** are part of the app, and Chord's code is largely AI-written, so both need disclosure. Reviewers may reject a submission for how much is AI-generated.
- **A person** opens the PR, writes its description and answers every review comment.

## The app ID

The ID is in every file name and is hard to change later. Rules ✅: 3–5 components; `[A-Za-z0-9_]` only, with `-` in the last component only; it must match the metainfo `<id>`. GitHub IDs are `io.github.<user>.<repo>`, with the repository name as is.

| | **A. `io.github.anaremore.chord-browser`** (the files use this) | **B. `com.chordbrowser.Chord`** |
|---|---|---|
| Verification | Sign in to Flathub with the GitHub account that owns the repository ✅ | A token at `https://chordbrowser.com/.well-known/org.flathub.VerifiedApps.txt`, or a DNS TXT record at `_flathub.chordbrowser.com` ✅ |
| Matches other platforms | No. Everything else uses `com.chordbrowser.Chord` (§15.0): `.desktop`, Wayland app ID, Windows AppUserModelID, macOS bundle ID | Yes |
| If the repo moves to an organization | ID no longer matches its repository | Unaffected |
| Needs first | Nothing | An HTTPS page on `chordbrowser.com` (on 2026-10-23 it had no website or address records) |

**Recommendation: B, if `chordbrowser.com` is yours**: it matches every platform and survives a move to an organization. **Otherwise A**, which works today.

To switch to B: rename the three `io.github.anaremore.chord-browser.*` files to `com.chordbrowser.Chord.*`; replace the ID inside them (the manifest; the `.desktop` file's `Icon=` and `StartupWMClass=`; the metainfo's `<id>`, `<launchable>` and `<developer id="com.chordbrowser">`); and update `in-container.sh`, this doc, the README and the runbook. Chord's code doesn't change: the build takes the desktop file name from `FLATPAK_ID`.

## What's in `flatpak/`

| File | What it is |
|---|---|
| `io.github.anaremore.chord-browser.yml` | The manifest (not for submission) |
| `io.github.anaremore.chord-browser.metainfo.xml` | AppStream metadata: description, license, links, branding colors, releases |
| `io.github.anaremore.chord-browser.desktop` | The launcher, with the MIME types that let desktops offer Chord as default browser |
| `build.sh` | Builds in a throwaway Fedora container (Docker or Podman); `--test` also lints and runs the packaged smoke test |
| `in-container.sh` | The container half of `build.sh` |

`build.sh` writes `generated-sources.json` beside the manifest. It isn't committed; it changes whenever `pnpm-lock.yaml` does.

## How the build works

- **Runtime:** `org.freedesktop.Platform` 26.08 (the newest on Flathub). **Base:** `org.electronjs.Electron2.BaseApp` 26.08 (zypak, libsecret, Electron's libraries ✅). **SDK extension:** `org.freedesktop.Sdk.Extension.node24` (Chord needs Node 24 for `node:sqlite`).
- **Offline:** [`flatpak-node-generator`](https://github.com/flatpak/flatpak-builder-tools/tree/master/node) (pinned `3d6ff66`) lists every tarball in `pnpm-lock.yaml` and Electron's Linux zips for x64 and arm64; the build fills a pnpm 10 store from it ✅. `--no-playwright-browsers` skips the browsers `@playwright/test` would pull in. pnpm is the npm tarball matching `packageManager` (10.33.0).
- **Build:** `pnpm install --offline --frozen-lockfile`, `electron-vite build`, then `electron-builder --linux dir` with `electronDist` pointing at the offline Electron and `extraMetadata.desktopName` set to `$FLATPAK_ID.desktop` (the Wayland app ID and X11 class, which desktops match windows by). Fuses as in the other builds (§14.1).
- **Launcher** (`/app/bin/chord`): `zypak-wrapper /app/chord/chord`. zypak runs Chromium's sandboxed processes in Flatpak's sub-sandbox; Chord's own sandbox stays on (§14.1). `TMPDIR` is `$XDG_RUNTIME_DIR/app/$FLATPAK_ID`, so a second launch hands its link to the running Chord.
- **Licenses:** `LICENSE` and `LICENSES/` go to `/app/share/licenses/`. The metainfo says `GPL-3.0-only`, for the GPL-3.0-only extensions library (§16, D1).

**Permissions** (minimal, with portals wherever one exists ✅):

| Permission | Why |
|---|---|
| `--share=network`, `--share=ipc` | A browser; IPC for X11 shared memory |
| `--socket=wayland`, `--socket=fallback-x11`, `--socket=pulseaudio` | Wayland where available, else X11; sound and microphones for sites you allow |
| `--device=all` | GPU, cameras, WebAuthn keys (`/dev/hidraw*`); Flathub's Chromium does the same ✅ |
| `--filesystem=xdg-download` | Downloads; other files use the file-chooser portal |
| `--filesystem=~/.config/google-chrome:ro`, `~/.config/microsoft-edge:ro`, `~/.config/BraveSoftware:ro`, `~/.mozilla/firefox:ro`, `~/.config/mozilla:ro` | Import from other browsers (ARCHITECTURE.md §9), read-only; Chord copies the databases to its own temp folder |
| `--talk-name=org.freedesktop.Notifications`, `org.freedesktop.FileManager1`, `org.freedesktop.ScreenSaver` | Web notifications; "Show in folder"; keeping the screen awake during video |
| `--talk-name=org.freedesktop.secrets`, `org.kde.kwalletd5`, `org.kde.kwalletd6` | Cookie encryption keeps its key in the desktop keyring (§14.1) |
| `--own-name=org.mpris.MediaPlayer2.chromium.*` | Media keys and now-playing controls |

Screen sharing and file pickers use portals and need no permission.

## Build it yourself

On Linux, with Docker or Podman:

```sh
flatpak/build.sh           # → apps/desktop/release/flatpak/Chord-<version>-linux-<arch>.flatpak
flatpak/build.sh --test    # also desktop-file-validate, appstreamcli, Flathub's linter, and test:packaged
flatpak install --user apps/desktop/release/flatpak/Chord-*.flatpak
flatpak run io.github.anaremore.chord-browser
```

The named volume `chord-flatpak-cache` (about 5 GB with `--test`) keeps downloads between runs.

Without a container, with `flatpak` and `flatpak-builder`:

```sh
pipx install "git+https://github.com/flatpak/flatpak-builder-tools.git@3d6ff6697785b52ae34db8078e0ad5188a710b1f#subdirectory=node"
flatpak-node-generator pnpm pnpm-lock.yaml --no-playwright-browsers -o flatpak/generated-sources.json
cd flatpak
flatpak-builder --user --install-deps-from=flathub --force-clean --install build-dir io.github.anaremore.chord-browser.yml
flatpak run io.github.anaremore.chord-browser
```

## Verified

`flatpak/build.sh --test` on 2026-10-23: WSL2 Ubuntu 22.04 with Docker, a Fedora 44 container, flatpak 1.18.4, x86_64 only.

- **No network during the build** ✅: the offline store filled 566 packages; 90 MB bundle, 297 MB installed.
- **Inside the app** ✅: `desktopName` is `io.github.anaremore.chord-browser.desktop`; fuses read back as §14.1 lists. The sandbox has no `xdg-settings`, so Settings sends you to the system settings.
- **Validators** ✅: `desktop-file-validate`, `appstreamcli validate` and `flatpak-builder-lint manifest` pass. `flatpak-builder-lint repo` flags two errors, both for missing screenshots, which the submission must add.
- **It runs** ✅: the packaged smoke test passed under Xvfb (X11) and headless Weston (Wayland), including a launch link and a second launch handing off.

**Not verified:** aarch64, and a real desktop session (dock icon matching, default-apps list, keyring, notifications, portals, GPU). Check those on the Linux VM with the bundle.

## How the Flatpak differs

- **Default browser:** an app in Flatpak can't see or change the system default. With `FLATPAK_ID` set, Settings has no *Make default* button; it says to choose Chord in the system settings, and first run skips that step (`apps/desktop/src/main/default-browser.ts`). The MIME types list Chord there: *Settings → Apps → Default Apps* (GNOME) or *System Settings → Default Applications* (KDE).
- **Password managers' desktop apps** can't reach Chord's extensions: native messaging needs host programs the sandbox can't run. The extensions work.
- **Updates come from Flathub.** The notify-only check still asks GitHub, so it can announce a version hours before Flathub builds it.
- **Profile:** `~/.var/app/io.github.anaremore.chord-browser/config/Chord`.

## Submitting to Flathub

All by hand, by the maintainer ([AI rules](#flathubs-rules-on-ai)). Guide: [submission](https://docs.flathub.org/docs/for-app-authors/submission).

**Before:**
1. **Decide the app ID** ([above](#the-app-id)). For B, publish the `chordbrowser.com` page first.
2. **Screenshots:** two or three in `<screenshots>`, with captions, at stable URLs (committed files linked at a release tag). The window only, default settings, no shadows ([guidelines](https://docs.flathub.org/docs/for-app-authors/metainfo-guidelines/quality-guidelines)).
3. **A release tag** whose metainfo lists that version in `<releases>`.
4. **Write the manifest yourself**, `<app-id>.yml`, as `type: git` with `url: https://github.com/anaremore/chord-browser.git`, `tag` and `commit`. Add `x-checker-data` (`type: git`, `tag-pattern: ^v([\d.]+)$`) so the checker opens update PRs.
5. **Generate the sources** from the tag's lockfile:
   ```sh
   git -C chord-browser checkout vX.Y.Z
   flatpak-node-generator pnpm chord-browser/pnpm-lock.yaml --no-playwright-browsers -o generated-sources.json
   ```
6. **Build and lint** with Flathub's tools ✅:
   ```sh
   flatpak install -y flathub org.flatpak.Builder
   flatpak run --command=flathub-build org.flatpak.Builder --install <app-id>.yml
   flatpak run <app-id>
   flatpak run --command=flatpak-builder-lint org.flatpak.Builder manifest <app-id>.yml
   flatpak run --command=flatpak-builder-lint org.flatpak.Builder repo repo
   ```
   Fix each error, or get a reviewer's exception with a reason. Expect questions on `--device=all`, the keyring and the MPRIS names.

**Submit** ✅:
1. Fork [flathub/flathub](https://github.com/flathub/flathub) with **"Copy the master branch only" unticked**.
2. `git clone --branch=new-pr git@github.com:<you>/flathub.git && cd flathub && git checkout -b add-chord new-pr`
3. Add only `<app-id>.yml` and `generated-sources.json`. Commit and push.
4. Open the PR **against `new-pr`**, titled `Add <app-id>`. Write the AI disclosure yourself: which parts of Chord and its packaging were AI-generated, and roughly how much.
5. Answer the review yourself. When it's done, comment `bot, build` for a test build.
6. After the merge, accept the invitation to `flathub/<app-id>` within a week (2FA required). The app publishes 1–2 hours later.
7. **Verify** in Flathub's developer portal (*Your app → Verification*): GitHub login (A), or domain token or DNS record (B).
8. Add the Flathub install line to the README; mark it live in ARCHITECTURE.md §15.1 and ROADMAP.md Phase 3.

## Each release

Once on Flathub, every release (security releases within the [72 hours](patch-runbook.md#8-publish)) also needs:
1. In `flathub/<app-id>`: update the git source's `tag` and `commit` (or merge the checker's PR).
2. If `pnpm-lock.yaml` changed, regenerate `generated-sources.json` from the new tag.
3. Open the PR, wait for its test build, and merge. Flathub publishes 1–2 hours later ✅.

The `<release>` line in the metainfo is added in Chord's repository before tagging ([runbook §5](patch-runbook.md#5-tag-the-release)).
