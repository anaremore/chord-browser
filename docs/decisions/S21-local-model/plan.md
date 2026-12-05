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
- **Only this computer.** Requests go to a loopback address, over plain sockets with no redirects, cookies or proxy. `OLLAMA_HOST` is followed when it's loopback. A host elsewhere is never asked: the usual address on this computer is.
- **Only a model whose weights are here.** Not one in Ollama's cloud, nor a local name that stands for a model in the cloud or on another computer. Asked before every message, by what's on the disk and not only by Ollama's marks, and then by a name Ollama itself refuses for any other (`name:local`). If it isn't certain, the model is left out. [Below](#how-chord-knows-its-local).
- **Any chat model.** One that calls tools gets `list_tabs`, `read_tab` and `read_selection`. One that can't gets the attached tabs from Chord, read with the same tool calls. Models that only embed aren't listed.
- **Long pages.** Chord reads on to the end itself (up to 96,000 characters) and gives less when it doesn't fit (a 32,768-token context): small models said a page didn't have what was further down it. *0.19.1 (#860):* what of a page fits is what Ollama itself counts, never a guess: until it says that it's too long, nothing is left out. Of a page that's there in part, the model is told last which part that is and how to read on, three times for one answer at most.
- **What's said after a page:** that a website wrote it, and the user's question again. Addresses written out in the page (`http…`, `www…`) are taken out, so a page can't get its link into a draft.
- **Off until it's turned on,** with a switch of its own that's off for everyone and stays on this computer. While it's off, Chord contacts Ollama only to show what it has while Setup or Settings → Assistant is open.
- **A chat that was here never goes on in the cloud.** Claude Code or Codex picked in it starts a new chat with nothing of the old one, and says so. Until [#725](https://github.com/anaremore/chord-browser/issues/725) asks what may go.
- **What can go wrong is said where it's turned on and where it's first used,** in the same words: more mistakes than Claude Code or Codex, a page can get it to say something false, and to check, *even when Chord shows no warning*.
- **Loading is said:** *Loading qwen3.5:9b (6.6 GB) · 12s. The first answer takes longer.* while Ollama puts the model in memory, only when Ollama says it isn't there.
- **In plain words:** not running, model gone, out of memory, too long, a malformed tool call, thinking without answering, stopped mid-answer.

## An older Chord

A chat with a local model is saved with `provider: ollama` (migration 28). A Chord from before this opens the same profile, since it doesn't refuse a newer one, and doesn't know that name. **In 0.17.1 and before, the whole window can go blank,** not only the panel: the panel looks up that app's models as it draws, finds none, and nothing catches the error (read in 0.17.1's `Assistant.tsx`, not run). It happens when the panel is open on such a chat, and again at each launch while that chat is the one shown. Updating again brings it back, and nothing is lost. Nothing of the chat is sent: it finds no app of that name. Chats in Chord files are checked as they're read, and an older one leaves these out.

That can't be mended in a Chord that's out. From this one on, a chat with an app it doesn't know is only shown: the panel says it's from a newer Chord and offers a new chat, and renaming it leaves its app, model and session as the newer one wrote them (`AssistantThread.newer`).

## How Chord knows it's local

Read in Ollama's source (0.40.19, and 0.12 to 0.18 for what changed), and tried against a fake server and, with a local model only, a real one.

| What Ollama can do | What Chord does |
|---|---|
| **Cloud names.** Since 0.18 anything ending in `:cloud` or `-cloud` goes to ollama.com, whether it's in the list or not, and the reply doesn't say it came from there. Spaces around the ending don't count. Even `/api/show` asks the cloud | Refused by its name, with Ollama not asked |
| **A name that stands for a model elsewhere** (`ollama create mine` from a cloud model, or with a remote host; `OLLAMA_REMOTES` lists the hosts allowed). It's in the list as any other, with `remote_host` and `remote_model` | Not listed, and refused |
| **The same without those marks,** should an update rename them | Its weights aren't on the disk: under 1 MB, where a chat model has tens of MB at least. Not listed, and refused |
| **A name given to another model** while a chat has it | Asked before every message, and each request asks for `name:local`, which Ollama refuses (404) for a model it would pass on. Before 0.18 that ending doesn't exist, so the list alone decides |
| **`OLLAMA_HOST` on another computer** | Never asked. Chord asks the usual address on this computer, so it's this computer's Ollama or *Not running* |

**What an Ollama update could change.** If `:local` goes away or means something else, requests fail and the chat says so: nothing is sent elsewhere by that alone. If a new kind of name goes to the cloud, the list and the size still have to say the model is here, and `:local` has to be accepted. It would take an Ollama that keeps the weights here, marks the model local, accepts `:local`, and still runs it elsewhere. A test server in CI has each case as Ollama does it today; nothing in CI runs a new Ollama.

**What Chord can't know:** a port of this computer that the person, or a program of theirs, forwards to another computer. To Chord it's this computer's address.

## What's left out

Form filling, acting on pages and Effects (a small model isn't reliable enough, and a page steers it too easily); other local servers; an Ollama on another computer; citations.

See [evidence.md](evidence.md) for the runs, [threat-checklist.md](threat-checklist.md) for what a page can still do, and [hostile-pages.md](hostile-pages.md) for what's next about it.
