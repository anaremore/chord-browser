# Chord: Roadmap

Items name their GitHub issue or pull request (#NNN); releases are [milestones](https://github.com/anaremore/chord-browser/milestones).

Last updated 2026-11-25 · Latest release: **0.14.1** (2026-11-24, security) · See also [README.md](README.md), [RELEASE_NOTES.md](RELEASE_NOTES.md), [ARCHITECTURE.md](ARCHITECTURE.md), [DESIGN.md](DESIGN.md), [docs/decisions/](docs/decisions/README.md)

Chord is a calm, fast, private desktop browser for Windows, macOS, and Linux (X11 and Wayland). Each milestone is framed as what changes for the person using it.

---

## Done

Release details are in [RELEASE_NOTES.md](RELEASE_NOTES.md).

- **0.1.0 to 0.10.0: the browsing shell.** Pinned tabs, folders, per-chord Favorites and archiving; color-themed chords with optional sign-ins and proxies; command bar; split view; Peek, mini windows, link routes; Chrome extensions; ad and tracker blocking ([S11](docs/decisions/S11-ad-blocking.md)); Safe Browsing and Google-free mode ([S10](docs/decisions/S10-google-free.md)); reader view, screenshots, media controls, auto picture-in-picture ([S7](docs/decisions/S7-auto-pip.md)); screen sharing; signed Windows builds and in-app updates.
- **0.2.0: import** of bookmarks, history and open tabs from Chrome, Edge, Brave, Firefox and Safari.
- **0.3.0 to 0.4.0: Effects and assistant form filling.** Your own CSS per site behind a Dry/Wet toggle; the assistant fills a form after you review each field ([ARCHITECTURE.md §9](ARCHITECTURE.md#9-browser-engine-services), [§11](ARCHITECTURE.md#11-the-assistant-panel)).
- **0.5.0 to 0.6.0: export and encrypted sync.** One plain or passphrase-encrypted file ([data-format](docs/data-format.md)); end-to-end encrypted sync through a folder you already sync ([S15](docs/decisions/S15-your-data.md)).
- **0.7.0 to 0.8.0: Chord Player** for DRM streaming services, in the tab on Windows and in its own window elsewhere, so Chord stays on stock Electron ([S12](docs/decisions/S12-widevine.md), [S14](docs/decisions/S14-widevine-player.md)).
- **0.11.0 to 0.13.0: passwords.** Passphrase-locked vault, fill menus, save cards, HTTP sign-in prompts, CSV and encrypted-file import and export, and generation ([S17](docs/decisions/S17-passwords.md)).
- **0.14.0: outside agents read pages.** Claude Code, Codex and Antigravity read pages in their own sidebar tabs, or a tab you share, over Chord's local MCP endpoint ([S18](docs/decisions/S18-agent-mcp.md)).
- **0.14.1: Electron 45.4.1 security update,** on the 72-hour patch clock.
- **0.15.0: agents and the assistant act in your tab.** Click, type, choose and navigate from page snapshots, with per-site approval, risky-step and *Send data* cards; plus `wait_for`, changes since the last look, and `batch` ([S18](docs/decisions/S18-agent-mcp.md)).
- **Faster checks and tiered CI.** Oxlint, TypeScript 7, sharded E2E, on-demand Knip, tiered CI, and `AGENTS.md` with invariant tests.

---

## Now

- **Acting docs and the 0.15.0 release (S18 M2f).** Refresh [ARCHITECTURE.md](ARCHITECTURE.md), [DESIGN.md](DESIGN.md), this roadmap, the release notes and [chordbrowser.com](site/public/index.html) for page acting; regenerate the README and site screenshots in the Linux container first. (0.15.0 milestone, #191)

---

## Next

- **Long acting tasks that read as they go.** The latest one or two updates stay in view, earlier ones fold into *Earlier in this task (N)*, and the final answer is always whole. (#194, 0.15.1)
- **Acting polish and context-based risk checks (S18 M2g).** Hold up on real pages (same-site iframes, late controls, duplicate labels, #115), and replace word lists with context: page structure, payment context seen on this computer, a per-site *No real money here* choice, and model hints that only escalate ([S18](docs/decisions/S18-agent-mcp.md#risk-from-context-for-agents-and-the-assistant-the-owner-2026-11-24-in-m2g)). (#209, 0.16.0)
- **Fewer steps and tokens per task (S18 M2g-2).** Find an element or read text without a full snapshot, results stable so models can cache them, a smaller tool list, and refusals that say what to do next. (#202, 0.16.0)

---

## Later

**Engine, security, and distribution**

- **Electron 46 upgrade (expected 2027-01-05).** The first major Electron upgrade, on the 8-week cadence and the 72-hour security clock ([patch-runbook.md](docs/releasing/patch-runbook.md)). (#220, 0.18.0)
- **macOS signing, notarization, and in-app updates,** plus Touch ID for passkeys and passwords, once an Apple Developer account is set up ([signing.md](docs/releasing/signing.md)). (#225)
- **Linux package channels.** Flathub, and signed apt and dnf repositories ([flathub.md](docs/releasing/flathub.md), [linux-repos.md](docs/releasing/linux-repos.md)). (#224)

**Agents and the assistant**

- **Share a tab and let an agent act in it.** Opt-in acting on a tab you share, extending today's read-only sharing ([S18](docs/decisions/S18-agent-mcp.md#owners-answers-2026-11-22)). (#215, 0.17.0)
- **WebMCP pass-through.** Sites' own page tools (`document.modelContext`) through Chord's approval gate, once Chromium ships WebMCP on by default ([S18](docs/decisions/S18-agent-mcp.md#webmcp-later)). (#222)
- **Optional extension-free profile for agents.** An opt-in dedicated profile for agent tabs ([S18](docs/decisions/S18-agent-mcp.md#m2d-as-built-2026-11-23)). (#223)
- **Antigravity as a built-in assistant app (a decision to make).** Its terms allow it, and `agy acp` can be held to Chord's own tools; a real sign-in and the gate on Windows and macOS are unproven. It stays an outside agent ([S19 again](docs/decisions/S19-antigravity-again/plan.md), #728).
- **Local models in the assistant: harder to trick.** Any Ollama chat model can answer about the page you're on, with nothing leaving your computer. Next is checking an answer's facts against the page ([S21](docs/decisions/S21-local-model/hostile-pages.md)).

**Browsing and passwords**

- **Passwords follow-ups and optional sync.** Form-detection, subframe and generator edge cases (#39, #41, #60, #66, #68, #71), and opt-in encrypted password sync ([S17](docs/decisions/S17-passwords.md#15-build-plan)).
- **User scripts (Tampermonkey) and upstream engine gaps.** Enable `chrome.userScripts` upstream, or build Tampermonkey's subset in Chord if upstream stalls ([S16](docs/decisions/S16-user-scripts.md), electron/electron#55337); back/forward cache support (electron/electron#55333).
- **Everyday additions.** Full-text search of pages you've read, page translation, floating multi-video players, compact density, faster signed site-rule and UI updates, and the manual checks left: real-cloud sync ([sync.md](docs/testing/sync.md)), macOS hardware ([macos.md](docs/testing/macos.md)), and screen readers. (#227)

**Tooling and maintenance**

- **Code quality and dependency hygiene.** Oxfmt at 1.0, type-aware Oxlint, a Knip unused-code cleanup (#214), splitting the agents' biggest files (#213), Renovate's update PRs, and open bug, test and CI follow-ups (#27, #44, #64, #80, #85, #87).

---

## Not planned

- **A Chord account, telemetry, or a Chord sync server.** Your data stays on your computer or syncs encrypted through a folder you control ([ARCHITECTURE.md §1](ARCHITECTURE.md#1-scope)).
- **Arc import.** Import covers Chrome, Edge, Brave, Firefox and Safari ([ARCHITECTURE.md §9](ARCHITECTURE.md#9-browser-engine-services)).
- **Bring-your-own API keys in the assistant.** It uses the Claude Code or Codex app you already run, or a model on your computer ([ARCHITECTURE.md §16 D8](ARCHITECTURE.md#16-decisions)).
- **Automatic tab organizing by the assistant.** It acts in your tab when you ask; it doesn't rearrange your sidebar ([ARCHITECTURE.md §16 D8](ARCHITECTURE.md#16-decisions)).
