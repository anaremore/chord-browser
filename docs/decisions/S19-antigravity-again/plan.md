# S19 again: Antigravity as an app for the assistant (2026-12-03, agy 1.5.23)

Issue [#728](https://github.com/anaremore/chord-browser/issues/728). The first look, on agy 1.5.14, ended in *no-go for now*: [S19](../S19-antigravity-assistant.md). This is the same question on the current version. What was run, and what each test did, is in [evidence.md](evidence.md). Nothing here is built.

## Recommendation: go, with four conditions

Both reasons for the no-go are gone. Google's terms now allow what Chord would do with a person's ordinary sign-in, and `agy acp` can now be held to Chord's own tools before anything runs. The go depends on these:

1. **One turn with a real sign-in, by hand, with the owner's yes.** Everything below ran against a stand-in model with no sign-in. Whether a sign-in kept by the system works with a private folder of Chord's, and a new one for each chat, is the thing most likely to change the answer.
2. **The gate proved on Windows and macOS.** It was tested on Linux only. It needs no sign-in, so CI can do it, with the stand-in model.
3. **Two limits, always both, checked at the start of every session** (below). Each one fails open when its own file is wrong, and says nothing.
4. **The data-use text in Setup is plain.** With a personal account, Google's people may read what's sent unless the person turns that off in their account.

If condition 1 or 2 fails, the answer goes back to *not yet*, and Antigravity stays what it is today: an outside agent that uses Chord (S18).

## 1. Do its terms let Chord use the person's normal sign-in?

**Yes, through ACP.** The pages were read on 2026-12-03 and show no date. From the [terms](https://antigravity.google/terms), section 6:

> However, running the unmodified Antigravity harness through its supported interfaces—such as wrapping it with a third-party user interface (e.g., via agent client protocol), calling it as a tool or subagent from another harness, using the Antigravity CLI in headless mode, or configuring it through supported customization and extension mechanisms (such as custom agents, MCP servers, skills, rules, hooks, plugins, or supported prompt extensions)—is permitted.

Not allowed, from the same section:

> (a) using entitlements or credentials (such as OAuth tokens) provided by the Antigravity service directly within third-party software, tools, or services outside the official Antigravity runtime; (b) modifying or bypassing the Antigravity runtime, or repurposing the Antigravity harness to act as a raw model proxy for an external agent loop or inference backend; or (c) sharing, pooling, or reselling individual entitlements across multiple users.

| What Chord would do | Against the terms |
|---|---|
| Start the person's own, unchanged `agy acp` and show its replies | The example they give |
| Let it use the sign-in it already has | `agy acp` *"reuses the cached credentials"* ([ACP](https://antigravity.google/docs/cli/acp)). Chord never sees a token, so (a) doesn't apply |
| Give it Chord's tools over MCP, an agent file of Chord's and a hook | *Custom agents*, *MCP servers* and *hooks* are named as supported |
| Refuse its own tools | The agent file's `tools:` and a `PreToolUse` hook are its documented ways to do that. That isn't *bypassing the runtime*, as far as the text goes |
| Keep the loop in agy: it decides, calls tools and answers | So it isn't a *raw model proxy* |
| Give it a private settings folder | `--gemini-dir` is a flag of its own. The terms say nothing about it |

This is a reading of the text, not a promise from Google. The same section says that breaking it *"may result in suspension of your Antigravity access with an appeal path"*, with *"no impact on your broader Google account"*. When S19 read these pages on 2026-11-21 they forbade this, so they can change again: Chord should keep a way to switch the app off in an update.

**Two more things the pages say:**

- **What Google does with it** (terms): *"Google employees and contractors may access, view, review and use Interactions. Please don't submit confidential information … If you don't want your Interactions used in this way, navigate to settings to change your preference."* The [setting](https://antigravity.google/docs/settings) is *Enable Telemetry*. It's kept with the account, so Chord can't set it for the person, and `--disable-telemetry` shouldn't be taken for it. It's always off for business accounts. Pages read in a chat are part of what's sent, so Setup has to say this before the first message.
- **Models** ([ACP in other editors](https://antigravity.google/docs/ide/extensions/acp)): Gemini models are there in every client. Others' models are only for a short list of named editors. Chord gets Gemini and must never give another client's name.

## 2. What Chord can and can't stop

**agy's own tools as they come:** 17 of them, plus Chord's. Without asking, it wrote a file in its folder, read files in and outside it, searched the web, started a timer and started a subagent. Its strictest settings make files and commands ask first. Web search, timers and subagents still don't.

**Two limits, neither of which S19 had:**

1. **An agent file of Chord's** (`agy acp --agent`), with `tools: []` and Chord's server as its only one. The model is offered Chord's tools and three leftovers (`list_resources`, `read_resource`, `manage_task`). A call to anything else is refused as an unknown tool.
2. **A `PreToolUse` hook** that refuses every tool whose name doesn't start with `mcp_chord_`. It runs before the tool does. A hook that fails, is missing or takes too long also refuses, so the hook is only `exit 1` behind a matcher: no script, no helper process.

With the agent file alone, only the three leftovers ran, and they did no harm. With the hook alone, only Chord's tools ran.

| | No limits | Strictest settings | Both limits |
|---|---|---|---|
| Chord's tools | ask Chord | ask Chord | ask Chord |
| Write or change a file | **runs** | asks | can't |
| Read a file, in its folder or outside | **runs** | asks | can't |
| Run a command or a workflow | asks | asks | can't |
| Search the web | **runs** | **runs** | can't |
| Set a timer that starts a turn later | **runs** | **runs** | can't |
| Start a subagent | **runs** | **runs** | can't |
| Commands typed in a message (`/browser`, `/goal`, `/schedule`) | agy's own meaning | not tried | plain text |
| The person's own Antigravity servers and rules | not read: private folder | not read | not read |

That is S19's line (*nothing leaves the computer, starts later or spends the person's plan unless they asked for it or said yes*), and it holds. Each of Chord's tool calls still arrives as a question to Chord first, so tab permissions, the typing guard and the check on each value before a form is filled stay where they are: in Chord.

**Both limits fail open, silently, when their own file is wrong.** An agent file agy can't read, or an agent name it doesn't know, brings all of its tools back with no error. So does a hooks file it can't read. So:

- both are always on, and one wrong file still leaves the other;
- the hooks file also has a `SessionStart` hook, which runs before the first request to the model. Chord waits for its sign, and with no sign it ends the session and says so;
- a tool call that isn't Chord's, if one is ever seen, ends the process;
- only tested versions of agy are used, as with the other apps. It went from 1.5.14 to 1.5.23 in 12 days, and what its settings mean changed in between. A nightly job would run the probe on the newest version.

**What Chord can't stop:**

- What agy sends to Google: the messages, the pages read in the chat, its own instructions and its telemetry. The person's message also goes to a small model by itself, for a title.
- Two ports that agy opens on this computer's own address, for itself (seen in S19, not looked at again).
- agy updating itself, as far as we know. The probe set a variable against it, with no network, so it shows nothing.
- **Its copy of the chat on the disk.** All of it was in Chord's private folder, and nothing was found outside. ACP has no call to delete one, and deleting files by the chat's ID isn't enough: **each chat's title, which agy makes from the person's message, is also in three files that all chats in that folder share** ([evidence](evidence.md#what-a-chat-leaves-on-the-disk)). So each chat needs a private folder of its own, and deleting the chat deletes that folder, with #735's list for what can't be deleted yet. A folder is about 3 MB.

## 3. What it takes, next to Claude Code and Codex

| | Claude Code | Codex | Antigravity |
|---|---|---|---|
| How Chord talks to it | stream-json | app-server | ACP, a new adapter |
| Its own tools | off with a flag | contained by its sandbox | off with two files and a check at each start |
| Chord's tools | inside Chord's own process | inside Chord's own process | **a helper process for each chat:** agy takes a stdio server or a port, and Chord opens no ports |
| Memory for a live chat | the app's own | the app's own | agy about 120–240 MB (Linux), plus the helper, about 70 MB on Windows (S18) |
| Ready to take a message | | | 0.2–1.1 s (container) |
| Deleting a chat's copy | a file by exact name | its own call | the chat's own folder |
| Sign-in | the app's own | the app's own | the app's own, if condition 1 holds |
| Models and thinking levels | known names | known names | agy lists them itself |
| Pictures | yes | yes | not tried |

**The work,** most of it in the second row:

1. **The gate and the probe (tests only):** the private folder for each chat, the two files, the start check, and the probe as a CI job on the three systems. This is condition 2, and if it fails nothing else is built.
2. **Chord's tools for one chat:** `chord mcp --assistant`, with a one-use token for that chat, going to the assistant's own rules and not the outside agents' gate. This is the security-sensitive part, so a threat checklist and a review come before code.
3. **The app itself:** the ACP adapter, finding agy on each system, signing in, Stop, resume, the context meter, models and thinking, deleting copies, and errors.
4. **Setup, Settings and the model menu.** A mock first: the data-use text, what Antigravity can't do here, and the sign-in step.

The database's list of apps is a fixed check, so another app needs a change there. [#725](https://github.com/anaremore/chord-browser/issues/725)'s plan touches the same table, so whichever is second should find the check already gone.

My guess is that it's about as much as the local model was, and the helper process is the part with no precedent in the assistant. Keep it behind #725 and #727.

## What isn't known

| | How to find out | Needs |
|---|---|---|
| Does a sign-in kept by the system work with a new private folder for each chat? Whose account is it, when there are two? | One hand test on a desktop | the owner's yes |
| Does a real model keep to Chord's tools and do useful work with them? | The same test, two or three questions about a page | the same |
| Does the hook work on Windows (which shell runs `exit 1`?) and on macOS? | The probe in CI | nothing |
| Linux with no keyring: the sign-in is then a file in the private folder, so would a person sign in for every chat? | The hand test, or a container with a test account | later |
| How long does agy wait on a tool while Chord's card is up? | The probe, with a slow answer | nothing |
| Can it be kept from updating itself while a chat is open? | Its settings, then the probe | nothing |

## Questions for the owner

1. **Go on these conditions?** Recommended: yes, after #725's first slice and #727.
2. **The hand test with a real sign-in:** it's one short chat about a public page, in a private folder, on the owner's own account, and it uses a little of their plan. May we, and on which computer?
3. **Is Google's data-use rule acceptable in Chord, said plainly in Setup?** Recommended: yes, and no switch of ours in front of it, because the person's own account setting is what decides.
