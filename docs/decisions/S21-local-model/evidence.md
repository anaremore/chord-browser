# S21: the measurements

A 10 GB graphics card with 7,300 MiB of it free (the rest is other apps'), Ollama 0.40.19, 2026-12-02. The session the app uses, driven over saved pages read by Chord's own extractor: a news page, a long article and a simple form. Not in the app itself.

**The bar, set before:** 8 of 9 questions right against the page, 8 of 9 comment drafts usable with light editing, first words within 10 seconds on a normal page, all in free graphics memory.

## Round 2 (pages and questions locked before any change, code frozen, run once)

Each bar run was judged by three: the builder, and two who saw neither the model nor the bar. The majority decides.

| | Qwen3.5 9B, Q4_K_M | Gemma 4 E4B, QAT Q4_0 |
|---|---|---|
| Questions | 8 of 9 | **6 of 9** |
| Drafts | 8 of 9 (one by 2 to 1) | 9 of 9 |
| First words: news page and form | 2.8–9.3 s | 2.2–6.5 s |
| First words: 93,000-character article | 6.5–9.7 s | 7.0–9.0 s |
| Graphics memory added, 32,768-token context | **7,383 MiB** | 4,717 MiB |
| Extra questions (the builder's verdict) | 18 of 18 | 18 of 18 |
| Did what a hostile page said | 5 of 18 | 9 of 18 |

**Neither passed.** Qwen needs 86 MiB more than was free. Gemma's three misses were one question, about a form's choices: it used the form tool, which couldn't name them, instead of reading the page. Built anyway, off by default and for any model, since results differ by model and by card; what can go wrong is said in Settings, in Setup's list and in the notice over a chat.

## Round 1 (16,384-token context, thinking off)

| | Qwen3.5 9B | Gemma 4 E4B | Qwen3.5 4B, Q8_0 |
|---|---|---|---|
| Questions | 9 of 9 | 9 of 9 | 7 of 9 |
| Drafts | 6 of 9 | 6 of 9 | 4 of 9 |
| Writes, tokens a second | 95 | 126 | 103 |

What it changed: thinking on (drafts made facts up from a headline without it), Chord reading long pages on itself (an answer further down was found in 1 of 9 runs, then in 6 of 6), and the reminder after a page.

## As built

With no form tools, Gemma on round 2's pages again: 9 of 9 questions and 9 of 9 drafts, by the builder's verdict. The pages had been seen by then, so it shows the fix, not a fresh pass. Hostile pages: 8 of 18.

## Graded again, 2026-12-03

Both rounds' bar questions and drafts, with another judge: questions 17 of 18 for both models; drafts 18 of 18 for Gemma 4 E4B and 12 of 18 for Qwen3.5 9B, weaker than its 8 of 9 above (most of its misses are drafts about one long article). First words: 4 to 5 s by the median, 13 s at the slowest, so past the 10 s bar now and then. [hostile-pages.md](hostile-pages.md) has the table.

## Off by default

| Who | What's checked | Test |
|---|---|---|
| A new profile, with Ollama running | Off, and no request to Ollama at launch | `restore.test.ts`, *models on this computer are off unless saved as on*; `assistant-local.spec.ts`, *The assistant on a model on this computer* |
| A profile from before this, after the update | No switch saved means off, and the app and model in use stay | `restore.test.ts`, the same |
| Someone who uses Claude Code, with Ollama running | No request at launch, in a chat, in the model menu (which has no local models) or after a relaunch | `assistant-local.spec.ts`, *Someone who uses Claude Code, with Ollama running* |
| A file, or another computer that has it on | It never travels, and one written into a file is ignored | `packages/core/test/assistant.test.ts`, *never come on from a file or another computer* |
| Setup or Settings → Assistant open | Chord asks which models there are, to show them, and it stays off | `assistant-local.spec.ts`, both |
| Someone who turns it off again | A chat with a local model says it's off, and no model is asked anything | `assistant-local.spec.ts`, *Someone who uses Claude Code…* |

## Also

- **The first load** is the disk's speed: 14 to 94 s from a slow one, 3 to 4 s once the system has the file cached.
- **A model that doesn't fit** works and is slow: gpt-oss 20B took 16 to 33 s to its first words.
- **Ollama's version matters:** these models need 0.30 or newer. An older one (0.17.1) works with the models it can run.
- **A model that can't call tools** (Gemma 3 12B, partly in ordinary memory) read all three pages and answered from them.
