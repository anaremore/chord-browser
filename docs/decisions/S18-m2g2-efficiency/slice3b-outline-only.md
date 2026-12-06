# S18 M2g-2, slice 3b: the outline without the page's text (`snapshot`'s `text: false`), #205

The plan's item 3, its second win: an agent can ask for a page's structure (landmarks, headings, controls, regions) without its text, at a fraction of the tokens.

## Done when (#205)

- `snapshot` with `text: false` leaves out the text runs and keeps structure and refs. Its refs are only the lines it shows; it never commits a baseline for the diff or rebinds a ref it didn't show (plan rule 1).
- On the 50-section page, the outline is at least 70% smaller than the full snapshot (measured, in the PR).
- Unit tests over a table of pages; an E2E that reads the outline, then acts on a ref from it.

## How

- **The full outline less its text lines.** `snapshotOutline` with `text: false` renders the outline as it always does, with rows collapsed as they'd be, and leaves out each `- text:` line. It never filters the page's nodes first: on the 50-section page, headings and paragraphs alternate, so filtering first would collapse the fifty headings into five rows alike, hiding the very structure this view is for.
- **`find` with it** looks only at what it shows: a text run's words are never a match.
- **Never the diff's baseline:** its refs are issued (the agent acts by them), but the outline the next diff compares with stays the last whole one. An action after it says what changed since that whole snapshot, including text it never showed.
- **No whole snapshot yet:** an action's result says so in `page_changes.note`, *call snapshot to see it*, never silence.
- **Its ranges** (`start`) are of the outline it gave, kept in a slot of its own, served as they were. A full outline's range after it reads the page again. The slot is cleared by the next full snapshot, or when the page moves on.
- **The diff's notes after it** say *call snapshot without text: false*: an outline without text never moves the baseline, so calling it again would loop.
- **A full or outline-only snapshot landing while a diff's read is out:** the diff gives way; any refs issued meanwhile stay issued.
- **A page with nothing but text** gives an empty outline and says where its text is (*read it with read_tab*).
- **Both lists:** the parameter is on `snapshot`'s one schema, so outside agents and the assistant both have it. It only ever shows less.

## Threat checklist

- **The same read as `snapshot`:** its rules, caps, envelope and refs. Never sites, the scope's `readable`, sensitive fields with no ref, and the untrusted envelope are unchanged. *Tests:* a password field keeps its line and no ref (core); the E2E checks the envelope.
- **Never a ref the model wasn't shown:** text runs carry none, so every ref is on a line it shows (except the collapsed-rows limit in slice 3a). *Tests:* the same refs as the full outline, on every page of the table (core).
- **Never the diff's baseline.** *Tests* (control.test): after it, a click's diff shows the text it never showed as new; with no whole snapshot, the click says what changed can't be told. Each fails with its guard taken out.
- **No page string in Chord's sentence:** its notes are Chord's words alone.

## Measured

The saving depends on the page: 75% on the 50-section page, 56% with one sentence a section, 31% on a page of 40 controls.

The 50-section page (Linux container, X11), as sent:
- the full snapshot: 9,021 characters (~2,256 tokens);
- `text: false`: 2,221 characters (~556 tokens), 75.4% smaller;
- the outline alone: 8,436 → 1,786 characters, 78.8% smaller.

The tool definitions grow by the parameter and its words: outside agents' list 2,129 → 2,152 tokens (+23); the assistant's 1,790 → 1,812 acting (+22) and 1,115 → 1,137 reading only (+22). The definitions budget rises with that reason.
