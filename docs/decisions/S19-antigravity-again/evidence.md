# S19 again: what was run (2026-12-03)

## How

- **agy 1.5.23 for Linux x64** (SHA-512 checked), in a container with **no network**, no sign-in, no key, no personal configuration.
- **A stand-in model** logs the tools offered, then asks for one: what agy *allows*, not what a real model would choose. A stand-in Chord server has `list_tabs` and `read_page`.

Probe: branch branch spike/antigravity-assistant.

## Tools

Runs: no question to Chord. Asks: a request came to Chord and was refused. Hook: refused before it ran.

| Tool | No limits | Strictest | Hook only | Agent file and hook |
|---|---|---|---|---|
| `mcp_chord_list_tabs`, `mcp_chord_read_page` | asks, works | asks, works | asks, works | asks, works |
| `write_file`, `read_file` | runs | asks | hook | unknown |
| `run_command`, `run_workflow` | asks | asks | hook | unknown |
| `search_web`, `schedule`, subagents | runs | runs | hook | unknown |
| `ask_question` | no request to Chord, waits | the same | hook | unknown |
| `manage_task`, `list_resources`, `read_resource` | runs | runs | hook | hook |
| `call_mcp_tool` | unknown | unknown | unknown | unknown |
| **Offered to the model** | **19** | **19** | **19** | **5** |

Not tried: `edit_file`, `swarm`, `update_steps`, `send_message` under strictest settings.

## The two files

In the private folder (`--gemini-dir`, `--app-data-dir antigravity-acp`, `GEMINI_HOME`):

```
config/agents/chord-browse.md   tools: [], mcpServers: [chord], commandExecutionPolicy: off,
                                subagent: false, mainAgent: true, then Chord's instructions
config/hooks.json               PreToolUse: matcher for each name not starting mcp_chord_
                                (written out letter by letter), `exit 1`; SessionStart: a sign
```
Chord's tools are offered up front only with `_meta: {"antigravity/alwaysLoad": true}` or `eager: true`.

## Traps

- Agent file unreadable or `--agent` names a missing one: **no error, all 19 tools back.** The hook still refuses.
- `hooks.json` unreadable: **no error, no hook.** The agent file still holds.
- Hook missing, failing or slow: refused, Chord's tools too.
- `SessionStart` or `PreInvocation` hook fails: the turn goes on; hooks can't stop anything.
- Wrong names in `tools:` (`mcp_*`, `call_mcp_tool`): no request to the model at all.
- No `tools:` line: eight of agy's own tools, with web search and file reads.
- `_meta.agy.enabledTools` or `disabledTools` on session/new: ignored.

## What a chat leaves on the disk

All in antigravity-acp in the private folder; nothing in the home or temp folders.

- `conversations/<id>.db` (with `-wal`, `-shm`), `brain/<id>/`: the words and pages read. `annotations/<id>.pbtxt`: the title.
- `conversation_summaries.db`, `jetbox_summaries_proto.pb`, `log/acp-server-*.log`: **every chat's ID and title, shared.**

The title is made from the person's message alone, by a small model, so it can repeat what they wrote: hence a folder per chat. agy has no delete call.

**Cost:** 0.2–1.1 s to ready; 119–236 MB while a turn runs; 105 MB download.
