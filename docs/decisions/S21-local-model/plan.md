# S21: a model on this computer

**Decided 2026-12-02:** the assistant can use any chat model the user has in Ollama, beside Claude Code and Codex. It reads and drafts; it doesn't fill forms, act on pages or write Effects. This reopens D8, which ruled local models out on scope, not technical, grounds.

## Routes (measured)

| Route | First message | Decided by |
|---|---|---|
| Claude Code at a local server | 3,250 tokens | No gateway supports non-Claude models ([gateways](https://code.claude.com/docs/en/llm-gateway)); default context 4,096, can't be set |
| Codex at a local server | 7,700 tokens | Responses API only; Ollama asks 64,000 tokens |
| **Chord calls Ollama** (its chat endpoint) | about 900 | No process, no sign-in; every call goes through `onTool` |
| Another agent CLI | not measured | [S19](../S19-antigravity-assistant.md): its tools must be removable first |

## Built

- **`apps/desktop/src/main/assistant/ollama.ts`**: `OllamaSession`, an `AssistantSession` with no process.
- **Only this computer:** loopback, plain sockets, no redirects, cookies or proxy. **Only a model whose weights are here,** checked before every message. Unsure means left out.
- **Any chat model:** every one gets the attached tabs with the message, read by Chord through `onTool` (#817: asked about the page, a model with tools sometimes listed the tabs first). Tool-capable ones also get `list_tabs`, `read_tab`, `read_selection`, for other tabs and to read on. An attached page counts as read, so `list_tabs` stays refused unless the person's words ask about tabs.
- **Long pages:** read to the end (96,000 characters at most); a note when one doesn't fit. *0.19.1 (#860):* fit is what Ollama counts, never a guess. *#886:* after reading on, the part just read stays whole and the earlier part of the same page gives way from its end, only as far as it has to, once older turns have gone. A page with two or more headings is cut to its outline instead of its start: every heading, the same share of each section, and a mark with how much is left out and (with tools) the `start` to read it.
- **After a page:** a note that a website wrote it, then the question. Written-out addresses (`http…`, `www…`) are removed. **Off until turned on,** a switch that stays on this computer.
- **A chat that was here never goes on in the cloud:** Claude Code or Codex picked there starts a new chat, until [#725](https://github.com/anaremore/chord-browser/issues/725) asks what may go.
- **Said where it's first used:** more mistakes than the cloud apps; a page can make it say something false; check the answer, *even when Chord shows no warning*.

## An older Chord

A local chat is saved with `provider: ollama` (migration 28). **In 0.17.1 and before, the whole window can go blank** with the panel open on it (read in `Assistant.tsx`, not run). Updating brings it back; nothing is lost or sent. From this Chord on, a chat with an unknown app is only shown, with an offer of a new chat (`AssistantThread.newer`).

## How Chord knows it's local

Read in Ollama's source (0.40.19; 0.12 to 0.18 for changes); tried on a fake server and a real model.

| What Ollama can do | What Chord does |
|---|---|
| **Cloud names:** `:cloud` or `-cloud` goes to ollama.com, silently, even for model info | Refused by name; Ollama not asked |
| **A name standing for a model elsewhere** (remote host, or made from a cloud model) | Not listed, refused |
| **The same, if an update drops those marks** | No weights on disk (under 1 MB; a chat model has tens of MB). Refused |
| **A name given to another model** mid-chat | Asked before every message, for `name:local`, which Ollama refuses for another model |
| **`OLLAMA_HOST` on another computer** | Never asked; this computer's usual address is asked: its Ollama, or *Not running* |

**Update risk:** if `:local` goes away or changes meaning, requests fail and the chat says so. CI's test server has each case as Ollama does today. **Can't know:** a port of this computer forwarded elsewhere; to Chord it's this computer's address.

## Left out

Form filling, acting on pages, Effects (too unreliable, too easily steered); other local servers; an Ollama elsewhere; citations.

See [evidence.md](evidence.md), [threat-checklist.md](threat-checklist.md), [hostile-pages.md](hostile-pages.md).
