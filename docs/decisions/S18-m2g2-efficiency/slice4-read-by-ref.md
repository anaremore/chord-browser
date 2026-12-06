# S18 M2g-2, slice 4: one part of a page by its ref (`read_tab` with `ref`, read-only container refs), #207

The plan's item 4: an agent reads one section of a long page by naming it, instead of reading the whole page in ranges.

## Done when (#207)

- The snapshot gives read-only container refs (`c12`, never `e12`) for regions, articles, sections, landmarks and tables, in their own table, never rebinding an element ref.
- `read_tab(ref)` reads that container's shown text by the same visibility rules as `extract.ts` (tested both ways), capped, with `start` for more.
- Every acting tool refuses a `c` ref, by its pattern and again at run time.
- It never reads fields' values, editing hosts, ARIA textboxes (`textbox`, `searchbox`, `combobox`, whatever the tag) or frames' insides.
- It re-verifies the element before reading (role and name as the snapshot gave them, same document, same `page_id`, scope and Never-site checks before and after). A change means refused as stale.
- The 50-section journey costs at least 50% less than reading in ranges, measured.

## How

- **Sections are regions.** A named `<section>` has the role `region`, decided on the name it computes: an empty `aria-label`, or an `aria-labelledby` that names nothing, makes none (round 1 of #260).
- **Container refs.** Where the scope reads parts (outside agents: `scope.boxes`), the snapshot gives each region, article, main, navigation, complementary, banner, contentinfo, search, form and table a `c` ref, numbered from the element's own page id, above every ref the tab had before. Refs are **from the agent's latest snapshot only**. Core keeps them in their own table (`issueBoxes`, `resolveBox`): an `e` ref never resolves as a part, nor a `c` ref as an element. The assistant gets none.
- **`read_tab` with `ref`** (agents' schema: `^c[1-9][0-9]{0,8}$`):
  - resolves the ref on the page the tab is on now: another page's is stale, one never given is unknown;
  - finds the part again and checks it as an action checks its element: still in this document (never one adopted into a frame), shown, its role and name as the outline gave them. Anything else is stale;
  - **never more than the page read gives** (round 1 of #260): every ancestor, out through shadow hosts, must be one the walk would enter. Shown, not a skipped tag, not an ARIA text field, not `inert`; an editor is refused as one;
  - reads its text by the page read's own walk, strict: never an editing host's contents, nor an ARIA text field's, on top of fields' values and frames, which neither ever reads;
  - refuses a page that's all editor (designMode, an editable body: #145's B-3), and a part that is one;
  - under `read_tab`'s rules: its card, the scope's `readable`, Never sites before and after the read, Settings' Nothing (`blockedNow`), Stop, and a page that went to another document as it was read (stale);
  - answers as `read_tab` does (untrusted, capped, ranges with `start` and `length`), with `part`: its ref, role and name.
- **Read-only.** Every acting tool refuses a `c` ref at run time, before anything is described, pointed at or pressed; `batch` refuses it before step 1. Their schemas' `^e…` ref pattern already refuses it.
- **The shared walk** (`TEXT_LIB`): one walk for the page read and a part's, so a part's read is never more than the page's. The strict (part) walk leaves out more, never less: `inert` subtrees, editing hosts and ARIA text fields. The page read keeps `inert` text as it always has (a modal's backdrop inerts the article a summary is asked of). A part that is a shadow host reads its shadow root.

## Rule 1, for parts

A part's ref enters the table only with a line that shows it: the outline's lines, and a `find`'s later ranges' whole outline. A collapsed run's parts never do. A part's ref the agent wasn't shown could only read what the page read gives it, and it's never acted on.

## Threat checklist

- **Container refs are read-only.** *Tests:* control.test (each of click, type, press_key, select_option, hover and `batch`, given a `c` ref: refused in their words, nothing described or pressed); agents.spec (`click` with a part's ref: refused, the page's button never pressed).
- **Sensitive content:** never a field's value, an editing host's contents, or an ARIA textbox's, whatever its tag. A page whose body is editable, or in `designMode`, is refused (#145's B-3). *Tests:* agents.spec (a section holding each, and a frame: none of their text in the part's read; `designMode` on: refused in Chord's words).
- **Hidden text:** the same visibility rules as `extract.ts`; `inert` too for a part, never for the page read. *Test:* agents.spec, parity both ways.
- **Frames:** never a frame's inside, same-origin or not. *Test:* agents.spec (a `srcdoc` frame's words are absent).
- **Re-verified before reading.** *Tests:* agents.spec (the section renamed after the snapshot: stale); control.test (a ref never given; the part changed; the page gone to another document; the site made Never since; a read from a Never address; Settings' Nothing as it was read).
- **What it returns:** untrusted page content, capped, with ranges, with the element's role and name. *Tests:* control.test (the envelope, `part`, a range); agents.spec.
- **No page string in Chord's sentence:** refusals are Chord's words alone (`PART_REFUSALS`), never the part's name.

## Measured

The token eval's *reading one section of 50* (Linux container, X11): the outline as the tab opens, the section found by its words (`find`, no text), then the section by its ref: 3 calls, against 4 reading in ranges.

The tool definitions grow 30 tokens (outside agents: the `ref` and its words); the definitions budget rises with that reason.

#205's 75% was measured on the page as it was then. With its sections now regions, the fifty sections collapse as rows alike, so its full outline is smaller to begin with.
