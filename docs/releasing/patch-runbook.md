# The 72-hour patch runbook

**Goal:** when Electron ships Chromium or Electron security fixes, a Chord release with them is on every channel **within 72 hours**. Design: [ARCHITECTURE.md §14.3](../../ARCHITECTURE.md#143-the-72-hour-chromium-security-process).

**Status:** detection, the Renovate PR, CI, automerge, release builds, smoke tests, Windows signing, signed manifests and download links are automated. Tagging, approving `release`, checking and publishing the draft are by hand. In-app updates are live ([update key](#update-signing-key)). Apt and dnf ([linux-repos.md](linux-repos.md)) are built but off until `CLOUDSMITH_API_KEY` exists. macOS signing waits on an Apple account ([signing.md](signing.md)). Flathub and staged rollout are not built ([flathub.md](flathub.md)).

✅ = verified against docs or real data. ⚠ = unverified.

---

## The clock

- **T+1 h:** the signal opens a P0 issue and Renovate's PR is up. On-call triages.
- **T+8 h:** [bump](#3-bump-electron) merged, [every suite green](#4-the-suites-that-must-pass).
- **T+12 h:** [tagged](#5-tag-the-release); the [release workflow](#6-the-release-workflow) has built a draft.
- **T+24 h:** [smoke-tested](#7-smoke-test-the-artifacts) and [published](#8-publish); apt and dnf follow.
- **T+48 h:** Flathub update merged and built ([flathub.md](flathub.md#each-release)).
- **T+72 h:** every channel has it; P0 issue closed.

A known bug beats a known exploit: if one platform can't be fixed in time, see [§10](#10-when-a-platform-build-fails).

---

## 1. The signal: `electron-watch.yml`

[`electron-watch.yml`](../../.github/workflows/electron-watch.yml) runs hourly at :17 (logic: `scripts/ci/electron-watch.mjs`). It compares `releases.electronjs.org/releases.json` with the `electron` version in `apps/desktop/package.json`. For each newer stable release **on our major**, it scans the GitHub notes for any of: a CVE id or `GHSA-…`; a `Security:` line; a line starting `Backported` ✅; or `Updated Chromium to …` ✅ (Electron's notes don't say "security" consistently).

On a hit it opens **one issue per version**, "P0: Electron X has security fixes", labeled `security` + `p0`, assigned to `SECURITY_ONCALL` (or the owner). The issue states the deadline (72 h after the oldest unpatched security release). It also ticks the Renovate dashboard's "run again" box (⚠ not a documented Mend API). Thirty days before our major's end of life it opens an issue to move to the next major.

**Rehearse** (read-only): `node scripts/ci/electron-watch.mjs`, or `--current 44.9.0` for the issue it would open for an older 44.x. Or *Actions → Electron security watch → Run workflow* with **dry run** ticked.

## 2. Triage

By T+1 h, the on-call person:
- [ ] **Not security?** (e.g. "Backported fix for AVX related crashes"): close as *not planned* with a one-line reason, and stop.
- [ ] Looks up the Chromium version on the [Chrome Releases blog](https://chromereleases.googleblog.com/search/label/Stable%20updates). If any fix is **"exploited in the wild"**, works through the rest now, whatever the hour.
- [ ] Checks Renovate's PR (`Update dependency electron to vX`, branch `renovate/electron`) exists. If not 30 minutes after the issue: tick *"Check this box to trigger a request for Renovate to run again"* on the Dependency Dashboard, press **Run** on [developer.mend.io](https://developer.mend.io/) ✅, or bump by hand.

## 3. Bump Electron

Renovate pins the exact version with no wait for `electron` (§14.2). By hand:

```sh
git switch -c fix/electron-X main
pnpm --filter @chord/desktop add -D --save-exact electron@X
pnpm --filter @chord/desktop list electron        # shows X
git commit -am "fix(deps): update electron to X (security)"
git push -u origin HEAD                           # then open a PR
```

- **Patch and minor** automerge once CI passes (an Electron change gets the full tier with no label; main's ruleset requires `E2E`). If green and still open, merge it yourself (squash).
- **A new major** is a manual PR; read Electron's breaking changes. The same suites must pass.
- **Page dialogs rest on Electron's private parts** (`apps/desktop/src/main/page-dialogs.ts`, #240, no public API). `apps/desktop/test/e2e/page-dialogs.spec.ts` fails when one changes. On a new major, check by hand:
  - [ ] `-run-dialog` and `-cancel-dialogs` are still emitted on the page, each with one Electron listener. If not, a page's question is never answered and the page freezes.
  - [ ] `prompt()` in a top page and its frames, blank ones too, still throws *prompt() is not supported.* (`window_setup.cc`), and a world of Chord's own still has Chromium's, answering before the call returns (`page-dialogs.spec.ts`' *Electron still replaces prompt()*). If Electron stops, remove `apps/desktop/src/preload/page-prompt.ts`; if the words change, change them there. These keep Electron's, which throws, so don't take them for a regression: a blank frame in a site's frame below the top (only the top page watches for them, for memory), one in a document written anew (`document.open()`), one in a shadow root, one at `about:blank#…`, an `<embed>`'s, and a frameset's `<frame>`.
  - [ ] `close` is still emitted on a page before it's destroyed, with its frames there to answer. If not, a page closed while it asks leaves its site's other tabs taking no input.
  - [ ] `webContents._executeJavaScript` (`apps/desktop/src/main/page-world.ts`) still runs a script in a world without waiting for the page to load, and its gesture still counts as a click. If not, page dialogs hang on a page that never stops loading, and a link clicked in Peek or a mini window waits on the page's images, or falls back to the public isolated-world call, which waits for them too (`floating-sandbox.spec.ts`' #636 rows).
  - [ ] A page closed by another process (its opener's `close()`, a frame's `top.close()`) still fires, in each frame, `unload` where the page's policy allows it, else `visibilitychange` on a visible page, after the page's own listeners; and a frame's synchronous IPC there still keeps the page until main answers (`apps/desktop/src/preload/unload-wait.ts`, `apps/desktop/src/main/control/unload-wait.ts`, #633; `assistant.spec.ts`' *send nothing as they go*). `document.featurePolicy.allowsFeature('unload')` picks which: `true` on Electron 45, `false` on Electron 46's websites. If Chromium drops `featurePolicy` or changes that order, nothing waits, and that row fails. The wait is bounded (the stated limits are in `docs/decisions/S18-agent-mcp.md`).
  - [ ] `-before-unload-fired` is still emitted on a page closed with `waitForBeforeUnload`, and prevention still keeps it open (`apps/desktop/src/main/leave-guard.ts`, #144; `apps/desktop/test/e2e/leave-page.spec.ts`). If not, asking a page before it closes would close it.
  - [ ] `close` with `waitForBeforeUnload` still counts as your click (`NotifyUserActivation`). If it stops, the fullscreen refusal in `leave-guard.ts` (`gained`) can go.
  - [ ] `will-prevent-unload` still keeps the page unless prevented, and a retried load goes through.
  - [ ] **Chromium 159:** `PageHandler::DidRunJavaScriptDialog`'s `CHECK(pending_dialog_.is_null(), base::NotFatalUntil::M159)` becomes fatal. Two open questions, or one with a debugger attached (the assistant's, DevTools), trip it; today it only logs. Chord's `alert` after a gone frame (`apps/desktop/src/main/dialog-release.ts`) trips it too. Before taking a Chromium 159 Electron, check whether Chromium changed it; if not, page dialogs with a debugger attached need another way.
  - [ ] `WebContentsImpl::OnDialogClosed` may check the frame it looks up (#738): then `page-dialogs.ts` can answer a gone frame and `dialog-release.ts` can go.
- **Pictures of pages** (`capturePage()`): on Electron 46 a picture keeps the screen's scale, with `getSize()` in DIPs and `toBitmap()`, `resize()` and `toPNG()` in pixels (#220). Chord counts a picture's pixels in one place (`apps/desktop/src/main/pixel-size.ts`, and the player's copy, `apps/player/src/main/pixel-size.ts`). If `toBitmap()`, `resize()` or `toPNG()` changes units on a scaled screen, `sidebar.spec.ts`' *on a scaled screen (125%)* fails (on the page's glide or on the resized PNG's width).
- After the merge, check the Chromium version: the issue names it, and Settings → About shows both versions.

## 4. The suites that must pass

Every one, on the bump's commit. Nightly CI runs the first two on every platform.

| Suite | Command |
|---|---|
| Typecheck · lint · unit tests (Vitest) | `pnpm typecheck && pnpm lint && pnpm test` |
| E2E, dev build (Playwright `_electron`) | `pnpm build && pnpm --filter @chord/desktop test:e2e` |
| Packaged smoke test (Playwright over CDP), in the release workflow | `pnpm --filter @chord/desktop package:dir && pnpm --filter @chord/desktop test:packaged` |
| Flatpak build and smoke test, until on Flathub | `flatpak/build.sh --test` (Docker or Podman) |

The packaged smoke test matters because Electron changes Chromium: it proves the fused binary starts, the asar'd shell loads, and `node:sqlite` in the chord-data utility process saves and restores a profile.

**When CI fails on the bump:**
1. **Re-run the failed jobs once.** E2E can flake.
2. **The update broke something:** fix forward with your own *new* commits on `renovate/electron`; Renovate then leaves the merge to you ✅. Don't amend its commit.
3. **An unrelated test is broken:** fix or skip it, with a linked issue, in a separate PR.
4. **Never** pin Electron back, set `ignoreTests`, or wait for the next Electron release.

## 5. Tag the release

Releases come only from CI, from a `v*` tag (§15.3), which must match `apps/desktop/package.json`. One commit carries everything the tag needs, because the release page links to `RELEASE_NOTES.md` **at the tag**. `pnpm release:prep A.B.C --kind security` makes the first three edits below (`--lists` the fourth); write the notes over its placeholder. `node scripts/release-prep.mjs --check A.B.C` says whether the commit is complete; the release workflow runs it too.

- [ ] Bump the patch `version` in `apps/desktop/package.json`.
- [ ] Add the [release notes](#9-release-notes) entry at the top of `RELEASE_NOTES.md`.
- [ ] Add a `<release>` line in `flatpak/io.github.anaremore.chord-browser.metainfo.xml`. The date appears in two places (the notes heading and `date="…"`); `--check` fails if they differ.
- [ ] Refresh the ad-blocking lists: `pnpm --filter @chord/desktop lists` (ARCHITECTURE.md §9). A security release can skip it.
- [ ] If the release adds or changes a major feature, update chordbrowser.com and its screenshots in this commit ([site/README.md](../../site/README.md#with-each-release)).
- [ ] Commit to `main` (through a PR if protected): `chore(release): vA.B.C`.
- [ ] **Every platform green on that commit.** The last full CI run on it (nightly, `gh workflow run ci.yml --ref main`, or an Electron change's merge group) must have passed every E2E platform and Chord Player, with no open *Nightly full tier failed on main* issue (`gh run list --workflow ci.yml --branch main --commit <sha>`).
  - A runner that couldn't reach github.com (*Could not resolve host*) never ran anything: rerun that job.
  - A known flaky test with an open issue, failing on both tries: say so with the issue's number, rerun with `gh run rerun <id> --failed`, and let a release approver agree. Any other red: no tag.
  - A release-branch patch: `gh workflow run ci.yml --ref release/A.B.x -f platform=all`, by hand.
- [ ] Tag that commit by SHA and push only the tag. This works from any worktree:
  ```sh
  git fetch origin
  git merge-base --is-ancestor <sha> origin/main && echo "on main"   # on a release branch: origin/release/A.B.x
  git show <sha>:apps/desktop/package.json | grep '"version"'         # says A.B.C
  git tag -a vA.B.C -m "Chord A.B.C" <sha>
  git push origin vA.B.C
  ```

After publishing (§8), *Site downloads* points chordbrowser.com at the release. A failed run means the site didn't redeploy.

Never reuse a version number or move a tag. If a tag points at the wrong commit, cut the next patch.

## 6. The release workflow

[`release.yml`](../../.github/workflows/release.yml) starts on the tag. ⚠ If its header says something different, follow the header.

Approve the `release` environment twice: for the builds (they read the signing secrets), then for the draft.

1. Six native builds: Windows x64 and arm64, macOS arm64 and x64, Linux x64 and arm64. Signing runs once its secrets are in `release` ([signing.md](signing.md)). A build that should be signed but isn't stops the release: fix the secret, re-run the failed jobs.
2. Each build is installed or opened as a user would (silent per-user NSIS install, `codesign --verify`, `hdiutil verify`, the `.deb` with its AppArmor profile, the AppImage), its fuses read back, and the packaged smoke test runs. The `.rpm` is smoke-tested after `dnf install` in a Fedora container.
3. It signs the update manifests with the [update signing key](#update-signing-key). Without the key it warns, and that release's copies only say it's out.
4. If every leg passes, it uploads a **draft pre-release** with all files and `SHA256SUMS.txt`.

Watch it: `gh run watch --repo anaremore/chord-browser`, or *Actions → Release*.

## 7. Smoke-test the artifacts

CI has already installed and smoke-tested each file. A person checks what CI can't:

- [ ] Checksums: `gh release download vA.B.C --dir <folder>` outside the repository, then `sha256sum -c SHA256SUMS.txt` (or `shasum -a 256 -c` on a Mac).
- [ ] **Windows PC:** install the `.exe` **over the previous version**. Chord starts, your tabs are there, Settings → About shows Electron X and Chromium Y.
- [ ] **Windows, agents** (the packaged `window-owner.exe`, beside the archive; #264): with Settings → Agents on, connect an agent (`claude mcp add`, as Settings shows). The card says *Started by* that agent's program (never Chord.exe, never *Chord can't tell*), and the log has no *couldn't tighten the agent pipe's access*.
- [ ] **Apple Silicon Mac:** open the `.dmg`, replace the app, start it (*Open Anyway* the first time). Same About check. Allow *Chord Safe Storage* if asked.
- [ ] **Linux VM:** `sudo apt install ./Chord-*-linux-amd64.deb` over the old one; same About check.
- [ ] Browse a few real sites, sign in to one, play a video. Anything wrong goes in the P0 issue.

With no Windows PC or Linux desktop at hand, say which checks weren't done when you ask for the release to be published.

## 8. Publish

- [ ] A maintainer publishes the draft (*Releases → Edit → Publish release*). This is the only step that reaches users.
- [ ] [`linux-repos.yml`](../../.github/workflows/linux-repos.yml) starts on publish. Until `CLOUDSMITH_API_KEY` exists it's skipped, and still green. Once it's on, `apt update && apt list --upgradable` shows the new version in the VM.
- [ ] **Flathub** (once on it): update its repository by hand ([flathub.md](flathub.md#each-release)).
- [ ] Post the release link in the P0 issue.
- [ ] Copies on Windows and the AppImage offer *Restart to update* once the update key exists. Others see the notify-only toast within a day (§14.4).

## 9. Release notes

`RELEASE_NOTES.md` is **append-only**: newest first, entries only added. A mistake in an old entry is corrected by a note in a new entry. A security release adds one entry at the top: name the Electron and Chromium versions, link nothing not yet public, keep to what users need.

## 10. When a platform build fails

The release workflow builds with `fail-fast: false`, but the draft is created only when **every** build passes.

1. **Re-run the failed job.** Smoke tests drive a real app and can flake.
2. **It fails again:** read the `failures-<platform>-<arch>` artifact (test results, `builder-debug.yml`). Fix forward on a branch and tag the **next** patch. Don't move the tag.
3. **One platform can't be fixed in the window:** the maintainer may ship the others, and the notes say which is missing and why. The builds are CI's, each smoke-tested in that run; only the upload is by hand:
   ```sh
   gh run download <run-id> --repo anaremore/chord-browser --pattern 'chord-*' --dir dist
   mkdir files && mv dist/*/* files/ && cd files
   sha256sum -- * > SHA256SUMS.txt
   gh release create vA.B.C * --repo anaremore/chord-browser --verify-tag --draft --prerelease \
     --title "Chord A.B.C (preview)" --notes "…the same notes as release.yml, plus the missing platform…"
   ```
   Open an issue for the missing platform and ship it in the next patch.
4. **Never:** pin Electron back, skip the smoke test in `release.yml`, or upload a build made on a laptop.

## 11. Pulling a bad release

electron-updater and the package repositories have no rollback ✅, so the fix is a **higher version**. Edit the bad GitHub Release to say what's wrong and that a fix is coming; fix or revert on `main`, keeping Electron patched (never a vulnerable version); then bump, tag, build and publish as above.

---

## One-time setup

- [ ] Install the [Mend Renovate app](https://github.com/apps/renovate). `renovate.json` is already on `main` ✅. Merge one Renovate PR soon: until then Mend runs the repo **daily**, not every 4 hours ✅.
- [ ] *Settings → Advanced Security:* turn on **Dependency graph** and **Dependabot alerts** (needed for the vulnerability-alert PRs ✅). Leave *Dependabot security updates* off.
- [ ] Optional: repository variable `SECURITY_ONCALL` (comma-separated logins; default is the owner). Mend's **Community (OSS)** plan adds runner memory and 2 concurrent jobs ✅ ([request](https://github.com/renovatebot/renovate/discussions/new?category=mend-hosted-request)).
- [ ] Optional, for faster merges: a `main` ruleset requiring CI and *Allow auto-merge*, then `platformAutomerge: true` in `renovate.json`. Never without the ruleset, or GitHub may merge before tests finish ✅.
- [ ] apt and dnf: [linux-repos.md](linux-repos.md#switching-it-on). Flathub: [flathub.md](flathub.md#submitting-to-flathub). Code signing: [signing.md](signing.md).

The `security` and `p0` labels are created the first time they're needed.

### Update signing key

Installed copies on Windows and the AppImage install an update only when its manifest is signed with this Ed25519 key (ARCHITECTURE.md §14.4). Make it once, on a machine you trust:

1. **Create the environment** `release` (*Settings → Environments → New environment*): **Required reviewers** with yourself; *Deployment branches and tags* set to **Selected branches and tags** with `v*`. Do this before the next tag: a workflow naming a missing environment creates it unprotected.
2. **Make the key pair:** `node apps/desktop/scripts/update-key.mjs`, from the repository root. It prints a public key, a fingerprint and a private key, and writes nothing to disk.
3. **Store the private key** as an *environment* secret `CHORD_UPDATE_SIGNING_KEY` in `release` (not a repository secret, so only the reviewed release job can read it): the whole key, `-----BEGIN PRIVATE KEY-----` through `-----END PRIVATE KEY-----`.
4. **Keep an offline copy** in your password manager. Losing the key means one manual install for everyone (step 7).
5. **Embed the public key** in `apps/desktop/src/main/update-key.ts`, keeping the PEM's line breaks:
   ```ts
   export const UPDATE_PUBLIC_KEY = `-----BEGIN PUBLIC KEY-----
   MCowBQYDK2VwAyEA…
   -----END PUBLIC KEY-----
   `;
   ```
   Merge it through a normal PR, then clear your terminal's scrollback.
6. **Check the first signed release:** *Sign the update manifests* logs `Signed latest-win-x64.yml (key <fingerprint>)`, and the draft has a `.yml.sig` beside each `latest-win-*.yml` and `latest-linux*.yml`. A missing secret makes the step warn and the release ship notify-only; it doesn't fail.
7. **Copies made before the key was embedded** install the next version by hand once; then they update themselves.

**Rotating:** make a new pair; ship one release embedding the **new** public key but signed with the **old** private key; then replace the secret. If the old key leaks, rotate at once.

### Safe Browsing key

Release builds carry Google's Safe Browsing API key (ARCHITECTURE.md §14.5). Without it a build works, and Settings → Privacy says Safe Browsing isn't in it.

1. **The secret:** `CHORD_SAFE_BROWSING_KEY`, an environment secret in `release`. The *Check the Safe Browsing key* step warns when it's missing; each *Package* step passes it on; nothing else reads it.
2. **Restrict the key** in Google Cloud (*APIs & Services → Credentials → Restrict key → Safe Browsing API*). A desktop app can't be restricted by referrer or IP, and the key is readable in every copy.
3. **Check the first release that has it:** no warning in the step log; Settings → Privacy shows the switch and, after a minute, "entries on this computer, updated just now".
4. **Rotating:** make a new key, replace the secret, release. Revoke the old key only after most copies update: a copy whose key stops working answers every check SAFE (Google's rule for errors).

**By hand, in a development build** (never commit the key or paste it into an issue):

1. In one terminal, `$env:CHORD_SAFE_BROWSING_KEY = '<the key>'` (PowerShell) or `export CHORD_SAFE_BROWSING_KEY='<the key>'` (bash). Make sure `CHORD_SAFE_BROWSING_URL` isn't set.
2. `pnpm dev`. Don't run E2E from this terminal: its build would carry the key too.
3. Settings → Privacy → *Warn before suspected phishing and malware*. Within a minute the row shows the lists' entries.
4. Visit Google's public Safe Browsing test pages (address in Google's Safe Browsing docs): *s/phishing.html* ("This site may be trying to trick you."); *s/malware.html* ("This site may harm your computer."); *s/unwanted.html* ("…may try to install unwanted software."); *s/malware_in_iframe.html* (part of the page comes from a listed site). *s/content.exe* and *s/pua.exe* may or may not be held (ARCHITECTURE.md §14.5); if held, the downloads panel opens on it and *Delete* removes `content.exe.crdownload`.
5. *Details → Visit anyway*, then visit again: no warning until you quit.
6. Turn on Google-free mode: the row says it's off, and nothing goes to `safebrowsing.googleapis.com`.
7. Close the terminal (the key goes with it) and clear its scrollback.

## Known gaps

- **CI has to be green on `main`** for a bump to merge; a red `main` delays every security release.
- ⚠ **Ticking the dashboard checkbox from a workflow** isn't a documented API; without it, Renovate still runs within about 4 hours.
- **GitHub disables scheduled workflows** after 60 days without activity in a public repo ✅. Re-enable the watch if it's disabled.
- **Electron's notes don't name the Chromium bugs** or rate severity, so every backport is P0.
- **Flathub updates are by hand**: its policy forbids AI-generated manifests and AI-automated PRs ([flathub.md](flathub.md#flathubs-rules-on-ai)).
- **Bus factor:** two maintainers with release rights before 1.0 (risk R9).
