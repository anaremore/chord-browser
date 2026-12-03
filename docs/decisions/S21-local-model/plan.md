# S21: a model on this computer

**Decided 2026-12-02:** the assistant can use any chat model the user has in Ollama, beside Claude Code and Codex. It reads and drafts; it doesn't fill forms, act on pages or write Effects. This reopens D8, which had ruled local models out as a matter of scope, not for a technical reason.

## The question

Can the assistant answer about the page you're on, and draft a comment, with nothing leaving the computer, on an ordinary graphics card?

## The routes

Measured on Claude Code 2.1.332 and codex-cli 0.160.1, through Chord's own adapters against a server that logs what it's sent. Tokens are by Qwen's tokenizer.

| Route | First message, before any page | What decided it |
|---|---|---|
| Claude Code pointed at a local server | 3,250 tokens | Anthropic *"doesn't support routing Claude Code to non-Claude models through any gateway"* ([gateways](https://code.claude.com/docs/en/llm-gateway)). Ollama's Anthropic endpoint can't be told the context size, and its default under 24 GB of graphics memory is 4,096 tokens |
| Codex pointed at a local server | 7,700 tokens, mostly for coding | The Responses API only; Ollama's guide asks for 64,000 tokens of context; one tool of its own besides Chord's |
| **Chord calls Ollama** (`/api/chat`) | about 900 for what's built | No process, no second agent's prompt, no sign-in. Chord runs the tool loop, so every call goes through `onTool`: the chat's scope, cards and refusals, unchanged |
| Another agent CLI | not measured | [S19](../S19-antigravity-assistant.md): a CLI's own tools have to be removable first |

## What's built

- **`main/assistant/ollama.ts`**: `OllamaSession`, an `AssistantSession` with no process. Its history is in memory; a chat that goes on later gets its earlier turns as any provider's new session does (§11.2).
- **Only this computer.** Requests go to a loopback address, over plain sockets with no redirects, cookies or proxy. `OLLAMA_HOST` is followed when it's loopback. A model Ollama would pass on to its cloud isn't listed, is refused before anything is sent, and a reply that says it came from one is stopped.
- **Any chat model.** One that calls tools gets `list_tabs`, `read_tab` and `read_selection`. One that can't gets the attached tabs from Chord, read with the same tool calls. Models that only embed aren't listed.
- **Long pages.** Chord reads on to the end itself (up to 96,000 characters) and gives less when it doesn't fit (a 32,768-token context): small models said a page didn't have what was further down it.
- **What's said after a page:** that a website wrote it, and the user's question again. Addresses written out in the page (`http…`, `www…`) are taken out, so a page can't get its link into a draft.
- **Off until it's turned on,** with a switch of its own that's off for everyone and stays on this computer. While it's off, Chord contacts Ollama only to show what it has while Setup or Settings → Assistant is open.
- **What can go wrong is said where it's turned on and where it's first used,** in the same words: more mistakes than Claude Code or Codex, a page can get it to say something false, and to check, *even when Chord shows no warning*.
- **Loading is said:** *Loading qwen3.5:9b (6.6 GB) · 12s. The first answer takes longer.* while Ollama puts the model in memory, only when Ollama says it isn't there.
- **In plain words:** not running, model gone, out of memory, too long, a malformed tool call, thinking without answering, stopped mid-answer.

## What's left out

Form filling, acting on pages and Effects (a small model isn't reliable enough, and a page steers it too easily); other local servers; an Ollama on another computer; citations.

See [evidence.md](evidence.md) for the runs, [threat-checklist.md](threat-checklist.md) for what a page can still do, and [hostile-pages.md](hostile-pages.md) for what's next about it.
