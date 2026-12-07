# Chord: Roadmap

Items name their GitHub issue or pull request (#NNN); releases are [milestones](https://github.com/anaremore/chord-browser/milestones).

Last updated 2026-12-06 · Latest release: **0.19.1** (2026-12-06, preview) · See also [README.md](README.md), [RELEASE_NOTES.md](RELEASE_NOTES.md), [ARCHITECTURE.md](ARCHITECTURE.md), [DESIGN.md](DESIGN.md), [docs/decisions/](docs/decisions/README.md)

Chord is a calm, fast, private desktop browser for Windows, macOS, and Linux (X11 and Wayland). Each milestone is framed as what changes for the person using it.

---

## Done

Release details are in [RELEASE_NOTES.md](RELEASE_NOTES.md).

- **0.1.0 to 0.10.0: the browsing shell.** Pinned tabs, folders, per-chord Favorites and archiving; color-themed chords with optional sign-ins and proxies; command bar; split view; Peek, mini windows, link routes; Chrome extensions; ad and tracker blocking ([S11](docs/decisions/S11-ad-blocking.md)); Safe Browsing and Google-free mode ([S10](docs/decisions/S10-google-free.md)); reader view, screenshots, media controls, auto picture-in-picture ([S7](docs/decisions/S7-auto-pip.md)); screen sharing; signed Windows builds and in-app updates.
- **0.2.0 to 0.6.0: import, Effects, form filling, export and sync.** Import from Chrome, Edge, Brave, Firefox and Safari; per-site CSS behind Dry/Wet; assistant form review ([ARCHITECTURE.md §9](ARCHITECTURE.md#9-browser-engine-services), [§11](ARCHITECTURE.md#11-the-assistant-panel)); plain or passphrase-encrypted export ([data-format](docs/data-format.md)) and end-to-end encrypted folder sync ([S15](docs/decisions/S15-your-data.md)).
- **0.7.0 to 0.8.0: Chord Player** for DRM streaming services, in the tab on Windows and in its own window elsewhere, keeping Chord on stock Electron ([S12](docs/decisions/S12-widevine.md), [S14](docs/decisions/S14-widevine-player.md)).
- **0.11.0 to 0.13.0: passwords.** Passphrase-locked vault, fill menus, save cards, HTTP sign-in prompts, CSV and encrypted-file transfer, and generation ([S17](docs/decisions/S17-passwords.md)).
- **0.14.0 to 0.17.1: outside agents and page acting.** MCP endpoint for Claude Code, Codex and Antigravity, plus acting in your tab or an agent's own tabs with per-site approval, risky-step and *Send data* holds, same-site frame acting, fail-closed proxies, sandboxed-popup inheritance, and extension permission boundaries ([S18](docs/decisions/S18-agent-mcp.md)).
- **0.18.0 to 0.19.1: page cards, app links, local models, and dictation.** Chord's own cards for page dialogs (`alert`/`confirm`/`prompt`, frames included) and unsaved-changes leave prompts (#144, #240, #797); links that open desktop apps across tabs, Peek and mini windows with *Always* (#712, #899, #904, [S22](docs/decisions/S22-app-links/plan.md)); local Ollama chat models ([S21](docs/decisions/S21-local-model/plan.md)); on-device speech dictation in English live and 25 languages on stop ([S21](docs/decisions/S21-dictation/plan.md)); extension install and update permission cards (#591), agent-tab isolation from extension scripts and frames (#920, #922), and persistent update prompts (#893).

---

## Now (0.19.2)

- **Extension frame and sandbox hardening.** Keep an extension's own documents in frames out of shared windows (#941), preserve sandboxing when an extension's sandboxed frame opens a window (#946), and enforce `web_accessible_resources` on extension frames inside web pages (#947).
- **App-link, assistant, and window polish.** *Always* for app links from Peek and mini windows (#931), holding lease sends when a page closes elsewhere (#633), keeping queued messages behind a failed assistant reply (#786), assistant setup detection state (#881), Google sign-in compatibility (#915), and `leave-page` / Windows Settings focus fixes (#912, #935).

---

## Next (0.20.0)

- **Extensions ask for optional permissions and sites while in use (S24).** Grant and revoke optional permissions and host access at runtime while keeping open extension pages running ([S24](docs/decisions/S24-extension-permissions/plan.md), #732, #744).
- **Local-to-cloud chat provenance in the assistant (S23).** Record what each chat read and where it ran, with explicit choices before moving a local chat out to a cloud app ([S23](docs/decisions/S23-local-or-cloud/plan.md), #785).
- **Share a tab and let an agent act in it (S20).** Opt-in acting on a tab you share, extending read-only tab sharing ([S18](docs/decisions/S18-agent-mcp.md), #215, #216).

---

## Later

**Engine, security, and distribution**

- **Electron 46 upgrade (expected 2027-01-05).** First major Electron upgrade on the 8-week cadence and 72-hour security clock ([patch-runbook.md](docs/releasing/patch-runbook.md), #220).
- **macOS signing, notarization, and in-app updates,** plus Touch ID for passkeys and passwords, once an Apple Developer account is set up ([signing.md](docs/releasing/signing.md), #225).
- **Linux package channels.** Flathub, and signed apt and dnf repositories ([flathub.md](docs/releasing/flathub.md), [linux-repos.md](docs/releasing/linux-repos.md), #224).

**Agents and the assistant**

- **Local models: harder to trick.** Fact-checking answers against the page ([S21](docs/decisions/S21-local-model/hostile-pages.md)) and full-page context across long pages (#817, #886).
- **Antigravity as a built-in assistant app (a decision to make).** `agy acp` held to Chord's own tools once real sign-in and gating on Windows and macOS are proven ([S19 again](docs/decisions/S19-antigravity-again/plan.md), #728).
- **WebMCP pass-through and dedicated agent profile.** Sites' `document.modelContext` tools behind Chord's approval gate (#222), and an opt-in extension-free profile for agent tabs (#223).

**Browsing and passwords**

- **Passwords follow-ups and optional sync.** Subframe, detection and generator edge cases (#39, #41, #60, #66, #68, #71), and opt-in encrypted password sync ([S17](docs/decisions/S17-passwords.md#15-build-plan)).
- **User scripts and upstream engine gaps.** `chrome.userScripts` ([S16](docs/decisions/S16-user-scripts.md), electron/electron#55337), top-frame-only preload registration (#926), keeping Chromium's `prompt()` (#934), and back/forward cache (electron/electron#55333).
- **Everyday additions.** Full-text search of read pages, translation, multi-video floating players, compact density, dictation pause-splitting and undo (#757, #864), and manual cloud-sync / macOS / screen-reader passes ([sync.md](docs/testing/sync.md), [macos.md](docs/testing/macos.md), #227).

---

## Not planned

- **A Chord account, telemetry, or a Chord sync server.** Your data stays on your computer or syncs encrypted through a folder you control ([ARCHITECTURE.md §1](ARCHITECTURE.md#1-scope)).
- **Arc import.** Import covers Chrome, Edge, Brave, Firefox and Safari ([ARCHITECTURE.md §9](ARCHITECTURE.md#9-browser-engine-services)).
- **Bring-your-own API keys in the assistant.** It uses the Claude Code or Codex app you already run, or a model on your computer ([ARCHITECTURE.md §16 D8](ARCHITECTURE.md#16-decisions)).
- **Automatic tab organizing by the assistant.** It acts in your tab when you ask; it doesn't rearrange your sidebar ([ARCHITECTURE.md §16 D8](ARCHITECTURE.md#16-decisions)).
