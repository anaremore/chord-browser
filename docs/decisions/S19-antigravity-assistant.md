# S19: Antigravity as the assistant's third app (spike)

**Looked at again on 2026-12-03, with agy 1.5.23 and new terms:** [S19 again](S19-antigravity-again/plan.md). Both reasons below have changed.

**Result: no-go for now, look again later (owner, 2026-11-22).** `agy acp` 1.5.14 can be driven from Chord and handed Chord's tools, and its file and command tools can be held behind Chord's answers. But it can't be made browse-only: its web search, timers and subagents run without asking whatever the settings, and nothing removes them. The assistant's promise (it chats and reads what you let it, ARCHITECTURE.md §11) wouldn't hold. Antigravity keeps using Chord the way it already can, as an outside agent (S18, Settings → Agents → *Add to Antigravity*).

Nothing ships from this. The prototype is on the branch `spike/antigravity-assistant` (draft #101, closed), outside the app and every build.

**Policy (owner, 2026-11-21):** API key or Enterprise sign-in only, never a personal Google sign-in, as Antigravity's FAQ requires for third-party tools.

**How it was tested (2026-11-22):** the real agy 1.5.14 (Linux x64, SHA-512 checked) in a throwaway container, with a private home and planted global settings that were ignored. No real model turn ran (the test key had no credits), so a stand-in server answered as Gemini with scripted tool calls.

## The five risks

| # | Risk | Verdict | Evidence |
|---|---|---|---|
| 1 | **Browse-only lockdown** (the top risk) | **Confirmed, partly mitigated.** No flag turns off agy's built-in tools; it declares 18 to the model, including file, command, search, timer and subagent tools. With a private home, its global settings, hooks and rules were ignored. A `strict` permission setting makes writes, edits, reads and commands ask, and Chord's *Deny* stopped each. | Nothing wrote a file, ran a command or read outside its folder once contained. But `search_web`, `schedule`, subagents and `ask_question` ran without asking whatever the settings. A tripwire can only stop them after they start: a web search completed after the cancel. |
| 2 | **Approvals** | **Confirmed workable.** Each Chord tool arrives as a permission request with `allow` (once, never *always*) and `deny` options; everything else is denied. Lazy tool loading is refuted: every tool's schema is declared to the model directly. | Chord's own gate still shows its cards. How long agy waits on a tool call while a card is up is not checked. |
| 3 | **The bridge** | **Confirmed, needs a variant of `chord mcp`.** The only transport is stdio, so each session starts an MCP subprocess. The API key reaches that subprocess's environment, so Chord's relay must never log its environment. The existing `chord mcp` serves Agents, not the assistant's chat scope. | An agy process alone was 211 MB resident after a new session on Linux, plus the relay. Claude Code and Codex serve Chord's tools in-process. |
| 4 | **Two-provider assumptions** | **Confirmed.** A third provider touches core's provider types and instructions, data (a table check that allows only two providers, rebuilt by a migration), IPC enums, main's detection, launch, service and deletion paths (which treat every non-Claude provider as Codex), and the renderer's model menu and settings. | Antigravity has no delete call, so Chord would delete its session files by exact id inside its private home. |
| 5 | **Detection and auth** | **Partly confirmed, one unknown.** Each sign-in method needs a key that Chord would have to handle, which conflicts with the rule that Chord never reads or stores credentials (ARCHITECTURE.md §11.1). Without an `authenticate` call, a new session refuses even with the key in the environment. | **Unknown: the keyring.** agy may keep one Google sign-in for every profile, so a private home wouldn't separate an Enterprise sign-in from a personal one. **Check by hand** on a desktop with a personal login cached. |

**So:** with a private home, `strict` permissions, no file or terminal tools offered, every non-Chord permission request rejected, and a tripwire, nothing in the spike wrote a file, ran a command or read outside its folder. What can't be stopped: a web search the model decides on, a timer that starts a turn nobody sent, and subagents that spend the user's quota. Claude Code gets `--tools ""`; Codex's read-only sandbox contains `apply_patch`. Antigravity's search goes to Google, outside every *Never* site and scope rule Chord keeps, and Chord can't refuse it first. That's the no-go.

## When to look again

Either of these would change the answer:

- `agy acp` gains a tool allowlist (a flag, a working setting, or a `session/new` field), so that search, scheduling, subagents and workflows aren't declared at all.
- Or a setting makes those ask, so Chord's *Deny* comes first, and a web search can't start without the answer.

Also check the keyring question by hand before any sign-in method is offered.
