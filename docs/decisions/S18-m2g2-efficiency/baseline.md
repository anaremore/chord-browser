# S18 M2g-2, slice 1: the honest baseline (2026-11-25)

Measurement only, no product code. It's the BEFORE every later M2g-2 slice is measured against, taken on main at #145's merge (`6fc459e`) with the plan's new journeys.

## How it's measured

agents.spec's *token eval* plays each journey through the relay, as an agent would with this build's tools. Every journey looks first. Each result is counted at about 4 characters a token. Two estimates of what the model reads:
- **Model input (est.):** each tool call is a model turn that sends the tool definitions, a fixed 8,000 tokens of system prompt and history, and every result so far.
- **Cached (est.):** the same with full-prefix prompt caching: each turn's prompt is the turn before's, read at 0.1×, plus what's new, written at 1.25×.

## Outside agents (Linux container, X11; Wayland gives the same counts)

| Journey | Success | Tool calls | Result tokens | Tool definitions | Model input (est.) | Cached (est.) | Wall (s) |
|---|---|---|---|---|---|---|---|
| Bot game, one hand | yes | 6 | 859 | 2,330 | 64,632 | 19,331 | 4.3 |
| Timed table, two turns | yes | 6 | 612 | 2,330 | 63,907 | 18,974 | 4.9 |
| A 20-field form | yes | 3 | 974 | 2,330 | 32,538 | 16,253 | 4.1 |
| A page that draws itself | yes | 3 | 232 | 2,330 | 31,415 | 15,288 | 0.9 |
| A 300-row list | yes | 4 | 486 | 2,330 | 42,611 | 16,700 | 0.3 |
| **Reading one section of 50** | yes | 3 | 14,615 | 2,330 | 55,850 | 34,272 | 0.1 |
| **An action's effect, seen in the diff** | yes | 6 | 847 | 2,330 | 65,164 | 19,370 | 3.4 |
| **An action's effect, seen by a snapshot (no diff)** | yes | 8 | 1,303 | 2,330 | 88,669 | 22,245 | 3.4 |
| **A broad find (300 orders, each with Cancel)** | yes | 4 | 7,303 | 2,330 | 56,265 | 25,904 | 0.3 |
| A picture of the view | yes | 2 | 1,109 | 2,330 | 21,814 | 15,336 | 0.1 |

The new journeys are in bold.

- **Reading one section of 50:** a 50-section article with the answer in section 37, past `read_tab`'s first range (40,000 characters). Two reads, 14,615 result tokens.
- **An action's effect:** a click opens a confirm dialog. With the diff: 6 calls. With no diff: 8 calls. **The diff saves 2 calls and reads 26% less (65,164 against 88,669), or 13% less with caching.**
- **A broad find:** `find` "Cancel" returns all 300 matches with their rows: 7,303 result tokens.

## The assistant (main's baseline)

| Journey | Tool calls | Result tokens | Tool definitions | Model input (est.) |
|---|---|---|---|---|
| A look and a click on the table (cards already allowed for the chat) | 2 | 167 | 1,894 | 20,056 |

The assistant's list (acting on) is 1,894 tokens, against outside agents' 2,330: it has no `open_tab`, `close_tab`, `batch` or `wait_for`, and has `search_history`, `search_archive` and `propose_fill`.

## What it changes

- The eval's cached column, an option to count a result as a build with no diff would have sent it, and the new journeys and their fixtures.
- The fake Claude's `Act:` turn records its tool list's size and each result's whole size.
- No product code.
