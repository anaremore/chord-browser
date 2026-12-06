# Testing Chord on a Mac

Chord is built and tested mostly on Windows, with macOS covered by CI runners. This guide is for a real Mac: building from source, running the suites, and checking by hand what automation can't see. Read README.md, then skim ARCHITECTURE.md, DESIGN.md and ROADMAP.md.

## House rules

- **No native modal dialogs** (message or confirm boxes). Use in-app UI and undo toasts.
- **Every Electron process you start** installs `uncaughtException` and `unhandledRejection` handlers that exit, so no error box appears.
- **Screenshots of Chord only:** `page.screenshot`, or `screencapture -l <window id>`.
- **Never push to `main`.** Push `mac/<topic>` branches; the maintainer merges them.
- **No personal email addresses** in any file. Commits end with the attribution line the repo's agent instructions give.

## Setup (once)

```sh
xcode-select --install
brew install node@24 gh                 # or Node 24 from nodejs.org; gh is optional
brew link --overwrite --force node@24   # node@24 is keg-only
corepack enable && corepack prepare pnpm@10.33.0 --activate
git clone https://github.com/anaremore/chord-browser.git ~/Projects/chord-browser
cd ~/Projects/chord-browser && pnpm install
```

## Automated checks

Keep the Mac awake and unlocked, and leave it alone: the E2E suites open real Chord windows.

```sh
pnpm typecheck && pnpm lint && pnpm test          # types, lint, unit tests
pnpm --filter @chord/desktop build
pnpm --filter @chord/desktop test:e2e             # dev-build E2E (every spec in test/e2e)
pnpm --filter @chord/desktop package:dir          # an unsigned Chord.app in the release output
pnpm --filter @chord/desktop test:packaged        # the packaged smoke tests
```

Each step must exit 0. Keep the failure details the run writes to its test-results folder. A macOS-only failure gets its root cause fixed on a `mac/fix-<topic>` branch, with a test, not skipped.

From source: `pnpm --filter @chord/desktop dev`. On a packaged app, `--user-data-dir=<folder>` keeps a test profile separate; `--no-first-run` skips onboarding.

## By hand

Use the packaged app: the unsigned `Chord.app` from `package:dir`, or the `chord-mac-arm64` artifact from the latest **Release** run in GitHub Actions (the real install path). Mark each item pass or fail, with a note and a screenshot where it helps.

1. **Install:** drag Chord from the `.dmg` to Applications. On first launch, System Settings → Privacy & Security → **Open Anyway** works. Right icon in the Dock, Finder and ⌘Tab? On macOS 26, not on a gray backdrop?
2. **First run:** onboarding takes under a minute. The mark animates; the name and colors change the sidebar live; pinned sites land in Pinned.
3. **Keyboard** (automation can't test these on macOS): ⌘T, ⌘L, ⌘W, ⌘⇧T, ⌘1–9, ⌘S, ⌘F, ⌘,, ⌘⌥/, ⌘N, ⌘⇧N. Each works with a page focused, and only once. A page that handles ⌘S itself gets it.
4. **Window:** traffic lights placed right; vibrancy behind the sidebar. Settings → Appearance: Window tint at 0%, 50%, 100%; color scheme Light, Dark, System. Sidebar resize, minimal-bar collapse and peek from the left edge work.
5. **Several windows:** ⌘N opens one, and the Window menu lists both. Clicking a tab open in the other moves it. ⌘⇧N opens a dark private window, even in light mode.
6. **Default browser:** Settings → General → **Make default**: does macOS ask to confirm? A link from Mail or Notes opens in Chord.
7. **Sign-ins:** sign into Google in one chord; a second with "Keep sign-ins separate" and another account. Each keeps its own.
8. **Extensions:** install an ad blocker and a password manager. Popups open from the sidebar shelf; the manager signs in; autofill works. Desktop-app pairing, if you have the app.
9. **Picture-in-picture:** play a video with sound and switch tabs: it pops out. "Back to tab" returns you; ✕ pauses and leaves you where you are. Check over a full-screen app and across Spaces.
10. **Updates:** after a newer build over an older, macOS may ask about *Chord Safe Storage*. Always Allow works; tabs stay.
11. **Camera, microphone, location:** allow a site's request (a video-call test page; *show my location* on a map). macOS asks once for each, in Chord's words ("Sites you allow can…"), and the site works after you allow it.
12. **Accessibility** (DESIGN.md §10), VoiceOver on (⌘F5), Full Keyboard Access off:
    - **F6** lands on the on-screen sidebar tab: "Today, tree" or "Pinned, tree", the title, "selected", "1 of 3". ⇧F6 goes back. In the tree: ↑ ↓ read rows; → / ← open and close folders; Space, ↓, Space moves a row and says where.
    - **⌘T:** "New tab, dialog", then the field; ↓ reads each result without leaving the field; Esc goes back. **Chords:** switching (⌘2, or ← → on the switcher) says "Work chord, 3 pinned, 7 today". **A toast** (Clear Today) is read once; ⌘Z undoes it.
    - **Settings:** each switch is read with its description; ↺ is named; radio groups are one Tab stop.
    - **What a page asks** and *Leave this page?*: [page-cards.md](page-cards.md).
    - **Assistant:** a streaming reply isn't read word by word; "The assistant finished answering." is. A card asking to read more is announced; ⌘↵ allows it.
    - **System Settings → Accessibility → Display:** Reduce motion makes chord switches and the command bar appear without moving; Reduce transparency makes the sidebar solid, with no restart; Increase contrast keeps every text readable.

## Reporting

Report in the PR or chat: Mac model, chip, macOS version; each automated step's result; the by-hand pass or fail with notes. Screenshots stay out of git: name them in the chat.
