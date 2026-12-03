# The second look (2026-12-03, agy 1.5.23)

The results are in `docs/decisions/S19-antigravity-again/` (issue #728). Nothing here is in the app or a build.

| File | What it is |
|---|---|
| `probe.mjs` | Runs the real `agy acp` against a stand-in model, one clean home for each attempt. Arguments: the scenarios (how agy is limited), then the attempts (which tool the model asks for), comma-separated. Each result is a line in `/out/<RUN>-<scenario>.jsonl` |
| `stand-loaded.mjs` | Chord's stand-in server, with its tools marked to be offered from the start |
| `fetch.sh` | agy from Google's release channel into a Docker volume, SHA-512 checked (105 MB) |

Scenarios worth running again on a new version: `plain` (no limits), `strict` (its strictest settings), `fails` (the hook alone), `failsAgent` (the agent file and the hook: what Chord would use), `badAgent` and `badHooks` (one file broken).

```sh
docker volume create s19b-agy
docker run --rm -v s19b-agy:/agy -v "$PWD:/s:ro" node:24-bookworm-slim sh /s/again/fetch.sh
mkdir -p .tmp
docker run --rm --network none -e RUN=1 -v s19b-agy:/agy:ro -v "$PWD:/s:ro" -v "$PWD/.tmp:/out" \
  node:24-bookworm-slim node /s/again/probe.mjs plain,failsAgent
docker volume rm s19b-agy
```

From `spikes/s19-antigravity/`. Only the fetch has a network. `SHOW_FILES=1` lists what a chat leaves on the disk, and which files hold its words, its page and its title.
