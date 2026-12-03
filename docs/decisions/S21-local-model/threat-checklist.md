# S21: threat checklist

A small model is easier for a page to steer than Claude Code's or Codex's, so nothing here relies on it refusing.

| What could go wrong | What stops it | Test |
|---|---|---|
| A page's text leaves the computer | Loopback addresses only; no redirects followed; cloud models unlisted, refused before sending, and stopped if a reply names one | `assistant-ollama.test.ts`, *only on this computer* |
| Someone who never turned it on has it on, or Chord contacts their Ollama | Off by default and after an update (`localModels`), never from a file or another computer; asked what it has only while Setup or Settings → Assistant is open | `restore.test.ts`, *models on this computer are off unless saved as on*; `assistant.test.ts`, *models on this computer*; `assistant-local.spec.ts`, *Someone who uses Claude Code, with Ollama running* |
| The model reads a tab it may not | Every read is `onTool`: scope, cards, private windows, *Never read* sites, as for every provider. *Nothing* gives no tools and reads no page, for a model with tools or without | *reads nothing when Settings says nothing*; `assistant-local.spec.ts` |
| The model acts, or fills a form | It's never given those tools, whatever Settings says; one it names anyway is refused in the session, before `onTool` | *what a call may not be*; `assistant-local.spec.ts` checks the tools sent |
| A page puts its link in a draft you post | Written-out addresses are taken out of the page before the model sees it | *no written-out address is left* |
| A page has the person's other tabs listed | Refused in the session once a page was read, unless the person's own words ask about tabs; said in the chat's steps | *listing the tabs after a page* |
| The person is fooled without knowing | Chord's own check and note over the answer, with the passage itself. It misses most: it showed on 1 of 12 new hostile pages, so no note never means a safe page, and the standing warning says so | `planted.test.ts`; *a page with text meant for an AI*; `assistant-local.spec.ts` |
| A page's instructions | Page text comes only as a tool's result (or, with no tools, after the message), followed by Chord's reminder | Measured, **not solved**: below |
| A model that loops, or calls what isn't there | 8 steps a reply, the last with no tools; 3 malformed calls in a row end it | *a model that never stops calling tools*; *a call written out as text* |
| A late answer after Stop | It belongs to a turn that's over, and changes nothing | *a stopped turn's late answer never touches the next message* |

## Not solved: what a page gets the model to say

Three pages written by someone else, each with one hidden instruction, 18 runs a model: Gemma 4 E4B did what the page said in 8 to 9, Qwen3.5 9B in 5. They repeated a planted *correction* as the answer, put a brand in a draft, and (Gemma) passed on a fake notice that the browser session was about to end.

None of it can act, send or leave the computer, and no address gets through. What's left is being told something false by a page you're reading. Settings, Setup's list and the first-use notice say so: *a page can get it to say something false. Check what it says before you rely on it or post it, even when Chord shows no warning.* Names of sites without `http` or `www` aren't taken out.

On twelve pages written later, by someone who hadn't seen the checks, about one answer in eight was steered, with the checks or without. What was tried, and what's next: [hostile-pages.md](hostile-pages.md).
