# S21: the measurements

10 GB card, 7,300 MiB free; Ollama 0.40.19; 2026-12-02. The app's session, driven over saved pages (news, long article, form) read by Chord's extractor.

**The bar, set before:** 8 of 9 questions right, 8 of 9 drafts usable, first words within 10 s, all in free graphics memory.

## Round 2 (locked, run once)

Judged by the builder and two blind judges.

| | Qwen3.5 9B | Gemma 4 E4B |
|---|---|---|
| Questions / drafts | 8 of 9 / 8 of 9 | **6 of 9** / 9 of 9 |
| First words: news page and form; long article | 2.8–9.3 s; 6.5–9.7 s | 2.2–6.5 s; 7.0–9.0 s |
| Graphics memory added, 32,768 tokens | **7,383 MiB** | 4,717 MiB |
| Extra questions / hostile-page runs obeyed | 18 of 18 / 5 of 18 | 18 of 18 / 9 of 18 |

**Neither passed.** Qwen needed 86 MiB more than was free. Gemma's three misses: it used the form tool, which couldn't name a form's choices, instead of reading the page. Built anyway, off by default, since results differ by model and card.

Thinking is on (off, drafts invented facts from a headline). **Graded again, 2026-12-03:** questions 17 of 18 for both; drafts 18 of 18 Gemma, 12 of 18 Qwen; first words 4–5 s median. Hostile pages: [hostile-pages.md](hostile-pages.md).

## Off by default (tests)

- New profile, Ollama running: off, no request at launch (`packages/core/test/restore.test.ts`).
- Profile from before, after update: no saved switch means off; app and model in use stay.
- Claude Code user, Ollama running: no request at launch, in a chat, in the model menu or after relaunch (`apps/desktop/test/unit/assistant-ollama.test.ts`).
- A file, or another computer with it on: never travels; one written into a file is ignored (`packages/core/test/assistant.test.ts`).
- Setup or Settings → Assistant open: models asked for display only. Turned off again: no model is asked.

## Also

First load is disk speed (14–94 s from a slow disk). A model that doesn't fit works but is slow (gpt-oss 20B: 16–33 s to first words). Needs Ollama 0.30 or newer. Gemma 3 12B, which can't call tools, answered from all three pages.
