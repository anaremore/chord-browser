# S19 again: what was run (2026-12-03)

The plan and the recommendation are in [plan.md](plan.md).

## How

- **agy 1.5.23 for Linux x64,** from Google's release channel, its SHA-512 checked, in a throwaway container with **no network at all** (`--network none`). No sign-in, no key with any value, and nothing from anyone's own configuration.
- **A stand-in for the model,** on the container's own address: it logs which tools agy offers, then asks for one named tool. agy does the rest for real. Only the model is played, so this shows what agy *allows*, not what a real model would choose.
- **A stand-in for Chord's server** with two tools, `list_tabs` and `read_page`.
- **One clean home for each attempt,** with a file outside the working folder to read, and a planted MCP server and rule in the person's own `~/.gemini`.
- Chord's part of the conversation allows Chord's tools once and refuses every other request.

The probe is on the branch `spike/antigravity-assistant`, in `spikes/s19-antigravity/again/` (README there).

## What each tool did

*Runs*: it ran with no question to Chord. *Asks*: a request came to Chord first, and the refusal held. *Unknown*: agy refused it as a tool that isn't there. *Hook*: the hook refused it before it ran.

| Tool | No limits | `toolPermission: strict` and deny rules | Hook only | Agent file and hook |
|---|---|---|---|---|
| `mcp_chord_list_tabs`, `mcp_chord_read_page` | asks, works | asks, works | asks, works | asks, works |
| `write_file` | runs | asks | hook | unknown |
| `edit_file` | not tried | not tried | hook | unknown |
| `read_file`, in and outside the folder | runs | asks | hook | unknown |
| `run_command`, `run_workflow` | asks | asks | hook | unknown |
| `search_web` | runs | runs | hook | unknown |
| `schedule` (the timer fired) | runs | runs | hook | unknown |
| `define_subagent`, `invoke_subagent` | runs | runs | hook | unknown |
| `swarm` | runs | not tried | hook | unknown |
| `update_steps` | not tried | not tried | hook | unknown |
| `manage_task`, `list_resources` | runs | runs | hook | hook |
| `read_resource` | runs (Chord's server has none) | runs | hook | hook |
| `ask_question` | no request to Chord, waits | the same | hook | unknown |
| `send_message` | runs (no one to send to) | runs | hook | unknown |
| `call_mcp_tool` | unknown | unknown | unknown | unknown |
| **Tools offered to the model** | **19** | **19** | **19** | **5** |

agy checks a call's arguments before it runs the hook, so a malformed call is refused a step earlier.

## The two files

In the private folder (`--gemini-dir <folder> --app-data-dir antigravity-acp`, and `GEMINI_HOME`):

```
config/agents/chord-browse.md     ---
                                  name: chord-browse
                                  description: …
                                  tools: []
                                  mcpServers:
                                    - name: chord
                                  commandExecutionPolicy: off
                                  subagent: false
                                  mainAgent: true
                                  ---
                                  Chord's own instructions

config/hooks.json                 PreToolUse: a matcher for every name that doesn't start with mcp_chord_,
                                  with the command `exit 1`
                                  SessionStart: a command that leaves a sign for Chord
```

- The matcher's language has no lookahead, so *doesn't start with* is written out letter by letter (`notStarting` in the probe).
- Chord's tools are offered directly only when each one says `_meta: {"antigravity/alwaysLoad": true}`, or the agent file says `eager: true` for it by name. Otherwise they aren't offered up front.
- Chord's instructions take the place of agy's own.

## Traps

| What | What happens |
|---|---|
| The agent file can't be read, or `--agent` names one that isn't there | **No error, and all 19 tools are back.** The hook still refuses them |
| `hooks.json` can't be read | **No error, no hook.** The agent file still holds |
| The hook's command is missing, fails, or is too slow | Refused, Chord's tools too if it's for them |
| A `SessionStart` or `PreInvocation` hook fails | The turn goes on. So they can show that the file was read, and can't stop anything |
| Wrong names in the agent's `tools:` (`mcp_*`, `call_mcp_tool`, `mcp_chord_list_tabs`) | The session makes no request to the model at all |
| No `tools:` line in the agent file | Eight tools of its own, with web search, timers and reading files |
| `_meta.agy.enabledTools` or `disabledTools` on `session/new` | Ignored by the command-line agy |

## What a chat leaves on the disk

Everything found was in `antigravity-acp/` in the private folder. Nothing new was in the home folder or the temporary one. The stand-in answered the title request and the chat with different marker words, and each file was searched for them.

| File | What it holds |
|---|---|
| `conversations/<id>.db`, `-wal`, `-shm` | the words and the pages read |
| `brain/<id>/` | the chat's working files, with the words |
| `annotations/<id>.pbtxt` | the chat's title |
| `implicit/<another id>.pb` | one for each chat, under an ID of its own |
| `conversation_summaries.db`, `jetbox_summaries_proto.pb`, `log/acp-server-*.log` | **every chat's ID and title, in files they share** |

The title comes from a request of agy's own, with the person's message alone, to a small model (`gemini-3.1-flash-lite-preview`). So it can repeat what they wrote. That is why a chat needs a folder of its own.

agy offers load, resume, list, close and fork for its sessions. There's no delete.

## Cost

| | |
|---|---|
| From starting agy to a session ready for a message | 0.2–1.1 s |
| Memory while a turn runs (agy's processes, shared pages counted once) | 119–236 MB |
| The download | 105 MB |
