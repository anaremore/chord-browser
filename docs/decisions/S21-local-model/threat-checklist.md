# S21: threat checklist

A small model is easier for a page to steer than Claude Code's or Codex's, so nothing here relies on it refusing.

| What could go wrong | What stops it | Test |
|---|---|---|
| A page's text leaves the computer | Loopback addresses only, whatever `OLLAMA_HOST` says; no redirects followed | `assistant-ollama.test.ts`, *OLLAMA_HOST …*, *only on this computer* |
| A model called local runs in Ollama's cloud, or on another computer | Never listed, never called *Local*, and refused before anything is sent: by its name, by Ollama's marks, or with no weights on the disk. If it isn't certain, it's left out | *… not listed, and a chat that has it sends nothing, not even its name*; *… from a saved chat: refused by its name*; `assistant-local.spec.ts` |
| A local name is given to a model elsewhere in the middle of a chat | Asked before every message, and each request asks for `name:local`, which Ollama refuses for it; a reply that still names another computer is stopped, and the chat says the message has left this one | *a name given to a remote model in the middle of a chat*; *Ollama … is asked for …*; *a reply that says it came from elsewhere*; `assistant-local.spec.ts` |
| Someone who never turned it on has it on, or Chord contacts their Ollama | Off by default and after an update (`localModels`), never from a file or another computer; asked what it has only while Setup or Settings → Assistant is open | `restore.test.ts`, *models on this computer are off unless saved as on*; `assistant.test.ts`, *models on this computer*; `assistant-local.spec.ts`, *Someone who uses Claude Code, with Ollama running* |
| A chat that stayed here goes on with Claude Code or Codex, and its turns, or the tabs it was let read, go along | A cloud app picked in it starts a new chat, with nothing of the old one; no cloud session is ever made for a chat with a local part, whatever its record says | `assistant-local-chat.test.ts`: the menu, Settings, a retry, an edit saved or sent late, the queue, a restart, *Make it with Codex*; `assistant-local.spec.ts`, with every byte the fake Claude got |
| A message goes to one app and the chat is saved as another's, if a model is picked as it's sent; a *Local* chat is then answered from afar | A session is made for the app the chat has then, looked at again after each wait and just before the message goes; another app's session is never used again, and what one that was let go of still says or asks is dropped | `assistant-local-chat.test.ts`, *a local model picked at any moment…* (24 moments), *the same, with Claude Code still being looked for…*, *what a session Chord has let go of…* |
| An image in a local chat's box goes with another chat's queued message | The box's images and tabs are the chat's own, and a queued message's images go into the queue with it | *a message box's images and tabs are its chat's own*, four tests |
| What's selected in a page gets past the rules for a page's text | The same for both: addresses taken out, the check for text meant for an AI, the question last | *what's selected in a page* |
| An answer without an end, or a line or list without one | 60,000 characters of an answer, 1 MB of a line, 16 MB of any other reply; main gets a turn every 8 ms | *a reply that never ends…*, *one line without an end…* |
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
