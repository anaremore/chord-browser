# S18 M2g-2, slice 5: `find`, flat, with the nearest names; only the refs shown acted on (#208)

The plan's items 5 and 6: an agent finds a control on a big page without a full snapshot, and when nothing matches, it's told the nearest names. With it, plan rule 1 in full: only the lines shown enter the agent's table.

## Done when (#208)

- `find` returns at most 20 matches, one flat line each, with the item each is in.
- With no match, it returns the nearest names inside the untrusted envelope; no page string appears in Chord's own sentence.
- A find never commits a baseline for the diff and never rebinds a ref.
- Rows a long run collapses, and an outline cut at its cap, get no refs: only the lines shown enter the agent's table, for `snapshot`, and for `open_tab` and `navigate` with `snapshot: true`.
- Measured on the broad-find journey and the 300-row list; no journey's success drops.
- The assistant gets the same behaviour behind its own flag.

## How

- **A flat find** (core: `snapshotOutline`'s `flat`, `flatFind`), where the scope asks for it (`scope.findFlat`: outside agents with M2's tools; the assistant behind `ASSISTANT_FLAT_FIND_RELEASED`):
  - **A match** is a named element whose own name has the whole query in it (any case, spaces left out too: `signin` finds "Sign in"), or whose own name and its item's have every word of the query. A word with a digit matches only as a whole word (`Cancel 150` never finds order 1500); any other word may sit inside a name (`Canc` finds Cancel).
  - **Ranked:** every word in its own name first, then some, then its item's alone; the page's order within each. Only the lines shown are built.
  - **At most 20** (`FIND_MAX`), each the outline's own line, unindented, with the item it's in (`(in row "Order 150")`): its nearest row, list item, article, dialog, tab panel or region, by its name, else a label from its own contents, clipped to 60 characters, looking at 40 of its nodes at most.
  - Past 20, a line says how many more, and, when the matches have items, to narrow by an item's words.
  - **None:** the nearest names, by words in common with the query's, stop-words left out, at most `FIND_NEAREST` (5), the page's order on ties. Chord's note says so in its own words (`FIND_NEAREST_NOTE`, or `FIND_NONE_NOTE` when nothing is near).
  - Without the page's text (`text: false`), a text run never matches.
- **Never the diff's baseline.** A flat find keeps no outline, builds no whole outline, gives only its own lines' part refs, and is read unpinned. The outline the next diff compares with stays the last whole one; a diff's notes after it say *call snapshot without find*.
- **A find of nothing but spaces** is no find; a no-match find on a read cut short keeps the cut note.
- **Only the refs shown are acted on** (plan rule 1, every scope):
  - refs are numbered by the page's own ids, so none is ever rebound;
  - `ElementRefs` keeps the refs the agent was shown on this page (`showRefs`), **structurally, never read out of the text** (a page's own words could write any ref): each outline line's element and offset (`lineRefs`), those within the range the answer returned (`snapshotRange`, `refsInRange`), a find's lines, and a diff's new and changed lines (`snapshotLinesWithRefs`, `snapshotDiffShown`: never a gone line's);
  - every acting tool, and `batch` before step 1, refuses a ref the agent wasn't shown on this page (`wasShown`; `ELEMENT_REFUSALS.notShown`);
  - another page starts over; `forget()` and the refs' reset clear it.

## Threat checklist

- **Never a ref the model wasn't shown.** A ref is acted on only once a line that names it was shown. *Tests:* control.test (a collapsed row's ref is never acted on until a line shows it: click and batch refuse it; a find shows it; each check fails on revert); core (shown per page; another page starts over; `forget`); control.test (text shown since a find is new in the next diff).
- **Sensitive fields.** Find matches names only (a label, a placeholder), never a value; a password, code or card field has its line and no ref (`snapshotKeys`). *Test:* a flat find of a password field: its line, never a ref, never its value.
- **What it can see, whose tab, and Never sites:** `snapshot`'s rules; `find` filters the same read.
- **Nearest names.** The page's names inside `snapshotResult`'s envelope, clipped as the outline clips them; never in Chord's sentence; at most 5. *Tests:* core (nearest by words in common, stop-words left out, at most 5; none near); control.test (the notes, the names in the content).

## Measured

The token eval (Linux container, X11), fresh main against this branch:

| Journey | Calls | Result tokens | Model input (est.) | Cached (est.) |
|---|---|---|---|---|
| A broad find, main | 3 | 7,254 | 45,416 | 24,628 |
| A broad find, this PR | 4 | 929 | 43,811 (−3.5%) | 17,215 (−30%) |
| A broad find, plain rows, main | 2 | 5,843 | fails (the tree find never says which row is order 150) | |
| A broad find, plain rows, this PR | 4 | 915 | 43,744 | 17,192 |
| A 300-row list, main | 3 | 448 | 31,765 | 15,436 |
| A 300-row list, this PR | 3 | 435 | 31,790 | 15,443 |

- **The broad find** takes one more call: twenty matches of three hundred, then a narrower find by the row's words (`Cancel 150`). It reads less overall: 30% less cached.
- **The 300-row list** finds its row as before.
- **The tool definitions grow 17 tokens** (outside agents: `find`'s words), within the budget.

## Limits

- **Refs counted as shown when Stop lands after a diff was built:** the diff's refs are shown as it's built; Stop drops the answer, not those refs.
- **A flat find's `c` refs go stale after 4 diffs** (`SNAPSHOT_HISTORY`), as its read is unpinned.
- **`c` refs aren't held to *shown*:** they're read-only, and a part's read is never more than the page read (#207).
- **Past `SNAPSHOT_MAX_REFS` (2,000) keyed elements**, a match has no ref (the snapshot's own cap).
