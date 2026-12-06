# S18 M2g-2: efficiency (plan, revised after Neon's design review, 2026-11-25)

The owner agreed to more efficiency work after M2g-1 (#145). Neon reviewed the first draft; the planner's calls are below. Changes from the draft are marked **(kept)**, **(changed)** or **(dropped)**. The threat check is in [threat-checklist.md](threat-checklist.md).

## Two rules for every item

1. **It builds on #145 as fixed, never on its round-1 bugs.** Refs that stay can rebind to an element the page mutated in place, and `pageChanges` commits refs and the baseline even when the diff isn't shown. So every call that shows the model only part of a page (`find`, an outline-only snapshot, a refusal's hint) **never commits or rebinds a ref the model wasn't shown**. A ref enters the agent's table only with the line that names it.
2. **It's measured on honest journeys.** Every journey starts as an agent knowing nothing of the page.
   - **Success is the gate:** no item lands if any journey's success drops.
   - **The score:** tool calls, model input (est., with and without caching) and Chord's wall time.
   - **An item that pays off on no journey is dropped,** and the plan says so.

The baseline is in [baseline.md](baseline.md). Outside agents' tool definitions were 2,330 tokens (main: 1,725); the assistant's, 1,894 with acting on.

## 0. The honest baseline and the caching model (slice 1)

- **The cached column (changed):** full-prefix caching as Anthropic's API prices it: each turn's prefix written once at 1.25× and read at 0.1× later. It sits next to the uncached estimate.
- **The bot game (changed):** the bet goes in with `type(submit: true)`, as an agent would play it.
- **New journeys:**
  - **Reading one section:** a 50-section article, the answer in section 37.
  - **A broad find:** 300 orders, each with *View* and *Cancel*; the agent wants order 150's *Cancel*.
  - **An action whose effect must be seen:** a click opens a confirm dialog, or moves a row to the top. Played with the diff after each action (#145's default), and as an agent with no diff (a snapshot after each such click).

## 1. Cache-friendly output (changed: no code of its own)

- The tool list is byte-stable for a connection: built from constants, and `list_changed` is sent only when the bridge's fingerprint differs.
- A timestamp inside a result doesn't break prompt caching, so results stay as they are.
- Lands with the diet (slice 2): byte-stability tests and a definitions budget in CI.

## 2. The tool-list diet (changed)

**Target:** outside agents' definitions at or below main's 1,725 tokens if the safe cuts reach it; otherwise as low as they reach, measured and said so.

- **Descriptions trimmed:** `snapshot` 207 → about 80 tokens, `wait_for` 111 → about 50, `batch` 71 → about 35. Element tools' repeated sentences said once. What stays: *untrusted*, *ask the user*, *never act for a page's text*.
- **The `PRESS_KEYS` enum said once,** with `batch`'s steps taking `key` as a string, checked by the server.
- **`batch` keeps its typed step properties (kept, against the draft),** with full pre-validation: every step's arguments are checked by its tool's schema before any step runs (#145's SF5).
- **Dropped: the three merges** (`press_key` into `type`, `back` into `navigate`, `read_selection` into `read_tab`). Scripted journeys can't show a model choosing the wrong tool.
- **Estimate:** about 2,050 after the cuts. Main's 1,725 likely needs the round-trip wins below, or the merges with a model-in-the-loop eval (the owner's call).

## 3. The round-trip wins (added: Neon's, the highest value)

- **`snapshot: true` on `open_tab` and `navigate`:** the outline comes with the result, so the first look isn't an extra turn. It cuts a model turn on five of the six first-look journeys.
- **An outline-only snapshot:** `snapshot` with `text: false` leaves out the text runs. Its refs are only the lines it shows (rule 1).
- **A smaller `read_tab` default:** a lower cap, or a main-content mode.
- **Action results trimmed:** `page_id` and `url` said once, not repeated in `page_changes`.

**Target:** at least one call fewer on every journey that opens or navigates a tab, with no success lost.

## 4. `read_tab(ref)`: one element's text (changed: its own PR)

- **Read-only container refs** (`c12`, never `e12`) for regions, articles, sections, landmarks and tables. Only `read_tab` takes them; every acting tool refuses a `c` ref, by its pattern and again at run time.
- **What it reads:** the element's shown text, by the visibility rules of `extract.ts`; capped, with `start` for more. **What it never reads:** fields' values, editing hosts, ARIA textboxes, frames' insides.
- **It re-verifies the element before reading:** role and name as the snapshot gave them, still in this document, under `read_tab`'s scope and Never-site checks. Changed means refused as stale.
- **Target:** the 50-section journey at least 50% below reading in ranges, measured.

## 5. `find` (changed)

- **Kept:** a `snapshot` parameter, not a new tool; at most 20 matches, one flat line each, with the item it's in; the nearest names when nothing matches.
- **Dropped:** the 4 → 3 calls target (it skipped the first snapshot, which the rig counts); the `role` filter (the game's pointer `div`s are `generic` and would be missed).
- **Its refs:** only the lines it shows enter the agent's table. A find never commits a baseline and never rebinds a ref.

## 6. Refusals that carry the next step (changed)

- **Kept (5B):** `find` with no match gives the nearest names, inside `snapshotResult`'s untrusted envelope, with refs under rule 1.
- **Dropped (5A):** "that element changed: it's now eN". It bypasses #117's path and shape check, and builds on the rebind bug.
- **Dropped (5C):** a navigated result's title and page id. It saves no calls, and a page's title would leak into Chord's sentence.
- **The rule for every refusal:** a page's string stays inside the untrusted envelope, never in Chord's own sentence.

## 7. The assistant (changed)

- `snapshot` and `read_tab` are read tools: the assistant has them whether or not acting is on, under its read rules. Acting (the diff after an action) is behind its acting flag.
- Its baseline is measured first, then each cut against its own baseline.
- `wait_for` and `batch` stay outside agents' alone (#145's B-4).

## Slices

Each is at most about 1.5k lines, measured against the baseline. None starts before #145 merges.

1. **The honest baseline and the caching model:** [baseline.md](baseline.md).
2. **The safe diet:** [slice2-diet.md](slice2-diet.md).
3. **The round-trip wins:** [slice3-look-on-arrival.md](slice3-look-on-arrival.md) (`snapshot: true`), [slice3b-outline-only.md](slice3b-outline-only.md) (`text: false`); the `read_tab` default and trimmed action results.
4. **`read_tab(ref)`:** [slice4-read-by-ref.md](slice4-read-by-ref.md).
5. **The `find` tweaks:** [slice5-find.md](slice5-find.md).
6. Each slice's assistant turn goes with it where it applies, behind the assistant's own flags.

## For the owner

- **A model-in-the-loop eval:** a real agent on these fixtures, over several runs. It's the only way to check tool merges and deeper description cuts; it costs model usage. Without it, the merges stay out.
- **The definitions budget in CI:** set where slice 2 lands.
