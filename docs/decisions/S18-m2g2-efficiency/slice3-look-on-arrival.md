# S18 M2g-2, slice 3a: the page at once (`snapshot: true` on `open_tab` and `navigate`), #204

The plan's item 3, its first win: an agent that opens or goes to a page gets the page's outline in the same answer, so its first look isn't a turn of its own.

## Done when (#204)

- `open_tab` and `navigate` take `snapshot: true` and return the page's outline in the same result, with the same read, caps, envelope and refs as `snapshot`.
- A page that draws itself after it loads gets #154's first look before the outline.
- Refs: the same refs `snapshot` issues (limits moved to #208's *Done when*).
- Journeys: one call fewer on every journey whose first look after `open_tab` or `navigate` is a snapshot (eight of the ten); no success lost. *Reading one section of 50* and *a picture of the view* don't look at an outline.
- Unit tests (a table over page states) and an agents E2E journey.
- The assistant, which has `navigate` and no `open_tab`: `navigate`'s `snapshot: true`, behind its own flag.

## How

- **One read, the same one.** The outline is `snapshot`'s own call (`snapshotTool`), run on the tab once the action has answered, as `wait_for`'s `snapshot` already does. Every rule `snapshot` keeps is kept, because it's the same code: the scope's `readable`, its card, Never sites before the load, after it and after the read, sensitive fields with no ref (`snapshotKeys`), #154's first look, the caps and ranges, and the refs.
- **The answer** is `snapshot`'s envelope, unchanged. The action's own words come under the tool's name. `navigate`'s *call snapshot again* note goes: the outline is there.
- **No outline:** the action still happened, so its result stands, never an error. It says why in `no_outline`, in Chord's own words. A page still loading when the action answered gets no outline. No second wait: `open_tab`'s 30 s is the limit.
- **Without the parameter,** both answer exactly as today.
- **Where it's offered:** outside agents, `open_tab` and `navigate`, in builds with M2's tools. The assistant: `navigate` only, while `ASSISTANT_GO_OUTLINE_RELEASED` is off (development builds only). The scope says it too (`outlineOnGo`), so a list that didn't offer it can't be called with it.

## Threat checklist

The planner's line: the outline returned for a page opened or navigated obeys every read gate `snapshot` does.

- **Never-read sites.** Checked on the page the tab landed on; an outline from a Never site is never returned, and nothing of it is kept. *Tests:* `navigate` with `snapshot: true` whose read comes back from a Never address gives no outline, no ref, and says why. `open_tab` landing on a Never site closes the tab, drops its held notes, and gives the Never refusal (`isError`), as without the parameter.
- **Private windows, and a tab the scope can't read.** The scope's `readable` and `blockedNow` at the read: `snapshot`'s own call, so its tests apply.
- **Sensitive fields.** `snapshotKeys` as `snapshot`: a password, code or card field has its line, with no ref. *Tests:* unit (such a field in the outline from `navigate` and from `open_tab`, no ref); E2E (the `/snap` page's password and code fields after `navigate`; their values never shown).
- **The untrusted envelope.** The outline is `snapshotResult`'s, unchanged. The action's words go under a name of their own, never into `content`. *Tests:* `trust` is `untrusted`, `source` is `web_snapshot`, and the action's words sit under `navigate` or `open_tab`.
- **Refs.** The same refs as `snapshot`. *Tests:* a ref from the outline resolves (unit) and acts (E2E: *Join table* after `open_tab`, *Start a return* after `navigate`).
- **The first look (#154).** Bounded as today (`FIRST_LOOK_MS`). *Test:* `open_tab` with `snapshot: true` of a page that draws its button 600 ms after load gives it (E2E).
- **No page string in Chord's sentence.** `no_outline` is Chord's words alone. *Test:* for a page titled with Chord-like words, `no_outline` is the refusal's sentence alone (unit).
- **No second wait.** *Test:* a page still loading when the action answered gets no outline, and nothing more is read (unit).

## Measured

The token eval, before and after, in the PR. The tool definitions grow by the parameter and its words on both tools, and the definitions budget rises in this PR with that measured reason: a call saved is a whole turn of definitions and context.
