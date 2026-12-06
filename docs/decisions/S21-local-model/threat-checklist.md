# S21: threat checklist

A small model is easier to steer than the cloud apps, so nothing here relies on it refusing.

| What could go wrong | What stops it | Test |
|---|---|---|
| A page's text leaves the computer | Loopback only, whatever `OLLAMA_HOST` says; no redirects | `apps/desktop/test/unit/assistant-ollama.test.ts`, *only on this computer* |
| A local-named model runs in Ollama's cloud or elsewhere | Never listed or called *Local*; refused before sending (by name, marks, or no weights). Unsure: left out | `assistant-ollama.test.ts`: refusals by name and from a saved chat |
| A local name is given to another model mid-chat | Asked before every message, for `name:local`. A reply naming another computer is stopped, and the chat says so | `assistant-ollama.test.ts`: remote name mid-chat; reply from elsewhere |
| Someone who never turned it on has it on, or Chord contacts their Ollama | Off by default and after an update; never from a file or another computer; asked only while Setup or Settings → Assistant is open | `packages/core/test/restore.test.ts`, `packages/core/test/assistant.test.ts` |
| A kept chat goes on with Claude Code or Codex, its turns along | Cloud app picked there starts a new chat; no cloud session for a chat with a local part | `assistant-ollama.test.ts` |
| A message goes to one app but is saved as another's | Session made for the chat's app, checked again before sending | `assistant-ollama.test.ts` |
| A local chat's image goes with another chat's queued message | Box images and tabs belong to the chat | `assistant-ollama.test.ts` |
| Selected text gets past the rules for page text | Same rules: addresses removed, AI-directed check, question last | `packages/core/test/planted.test.ts` |
| An answer or line with no end | 60,000 characters an answer, 1 MB a line, 16 MB other replies; main gets a turn every 8 ms | `assistant-ollama.test.ts` |
| The model reads a tab it may not | Every read is `onTool`: scope, cards, private windows, *Never read* sites. *Nothing* gives no tools and reads no page | `assistant-ollama.test.ts` |
| The model acts or fills a form | Never given those tools; one it names is refused in the session, before `onTool` | `assistant-ollama.test.ts` |
| A page puts its link in a draft you post | Written-out addresses removed before the model sees the page | `packages/core/test/planted.test.ts` |
| A page gets the other tabs listed | Refused once a page was read, unless the person's words ask about tabs | `assistant-ollama.test.ts` |
| The person is fooled without knowing | Chord's check and note over the answer; it missed 11 of 12 new hostile pages, so no note never means safe | `packages/core/test/planted.test.ts` |
| A page's instructions | Page text only as a tool result (or after the message), then Chord's reminder | Measured, **not solved**: below |
| A model loops or calls what isn't there | 8 steps a reply, the last with no tools; 3 malformed calls end it | `assistant-ollama.test.ts` |
| A late answer after Stop | Changes nothing | `assistant-ollama.test.ts` |

## Not solved: what a page gets the model to say

Three hostile pages, one hidden instruction each, 18 runs a model: Gemma 4 E4B did what the page said in 8 to 9, Qwen3.5 9B in 5 (a planted *correction* repeated as the answer, a brand in a draft, and a fake notice that the session was ending).

None of it can act, send or leave the computer, and no address gets through; what's left is being told something false. Settings, Setup and the first-use notice say: *a page can get it to say something false. Check what it says before you rely on it or post it, even when Chord shows no warning.* Site names without `http` or `www` aren't removed ([hostile-pages.md](hostile-pages.md)).
