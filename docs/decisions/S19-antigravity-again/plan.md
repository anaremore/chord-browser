# S19 again: Antigravity as an app for the assistant (2026-12-03, agy 1.5.23)

Issue [#728](https://github.com/anaremore/chord-browser/issues/728). The first look, on agy 1.5.14, was *no-go for now* ([S19](../S19-antigravity-assistant.md)). Runs: [evidence.md](evidence.md). Nothing is built.

## Recommendation: go, with four conditions

Both no-go reasons are gone: the terms allow the person's ordinary sign-in through ACP, and `agy acp` can be held to Chord's tools. The go depends on:

1. **One turn with a real sign-in, by hand, with the owner's yes.** Everything below used a stand-in model with no sign-in.
2. **The gate proved on Windows and macOS** (Linux only so far); no sign-in needed, so CI can do it.
3. **Two limits, always both, checked at each session start.** Each fails open, silently, if its file is wrong.
4. **The data-use text in Setup is plain.**

If condition 1 or 2 fails, the answer is *not yet*: Antigravity stays an outside agent that uses Chord (S18).

## 1. The terms

**Yes, through ACP,** as far as the text goes (read 2026-12-03). Section 6 allows the unmodified harness through supported interfaces and customization. It forbids using the service's credentials outside the runtime, modifying or bypassing the runtime, using the harness as a raw model proxy, and pooling entitlements. Chord never sees a token.

Breaking them *"may result in suspension of your Antigravity access"*. The terms can change, so Chord keeps a way to switch the app off in an update.

- **Google's use:** Google people may review interactions unless the person changes *Enable Telemetry*, which Chord can't set (always off for business accounts). Setup says so before the first message.
- **Models:** Gemini in every client; others only for named editors. Chord gets Gemini and never gives another client's name.

## 2. What Chord can and can't stop

Unasked, agy offers 19 tools: files, web search, timers, subagents. Two limits, neither of which S19 had:

1. **An agent file** (`agy acp --agent`) with `tools: []` and Chord's server as its only one. Anything else is refused as unknown.
2. **A `PreToolUse` hook** that refuses every tool whose name doesn't start with `mcp_chord_`, before it runs. Failing, missing or slow also refuses. It's `exit 1` behind a matcher: no script, no helper process.

| | No limits | Strictest | Both limits |
|---|---|---|---|
| Chord's tools | ask Chord | ask Chord | ask Chord |
| Write or read a file | **runs** | asks | can't |
| Run a command or workflow | asks | asks | can't |
| Web search, timer, subagent | **runs** | **runs** | can't |
| Commands typed in a message | agy's meaning | not tried | plain text |

That is S19's line (*nothing leaves the computer, starts later or spends the person's plan unless they asked or said yes*), and it holds: every Chord tool call still reaches Chord first.

**Both limits fail open when their file is wrong,** so both are always on. A `SessionStart` hook runs before the first model request; with no sign from it, Chord ends the session. A tool call that isn't Chord's ends the process. Only tested agy versions are used (1.5.14 to 1.5.23 in 12 days); a nightly job would probe the newest.

**What Chord can't stop:** what agy sends to Google; two ports agy opens here; agy updating itself; and **its copy of the chat on disk.** ACP has no delete, and **each chat's title sits in files all chats share** ([evidence](evidence.md#what-a-chat-leaves-on-the-disk)), so each chat gets a private folder.

## 3. What it takes

Antigravity needs a new ACP adapter, its tools switched off by two files, and **a helper process per chat** for Chord's tools (Chord opens no ports).

The work, in order: (1) the gate and the probe as tests, with a private folder per chat, the two files, the start check, and the probe in CI on three systems (condition 2; if it fails, nothing else is built); (2) Chord's tools for one chat, `chord mcp --assistant`, under the assistant's own rules, after a threat checklist and review; (3) the ACP adapter and app; (4) Setup, Settings and the model menu, mocked first. Keep the helper process behind [#725](https://github.com/anaremore/chord-browser/issues/725) and #727.

## Not known

Open: a system-kept sign-in per chat; a real model's use of Chord's tools; the hook on Windows and macOS; Linux with no keyring; agy's wait on a tool; updates mid-chat. Each is a hand test or a CI probe.

## Questions for the owner

1. **Go on these conditions?** Recommended: yes, after #725's first slice and #727.
2. **The hand test with a real sign-in:** one short chat about a public page, on the owner's account. May we, and on which computer?
3. **Is Google's data-use rule acceptable, said plainly in Setup?** Recommended: yes; the person's own account setting decides.
