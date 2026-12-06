# S18 M2g-1: fast enough for timed pages (plan)

Part of S18 (`docs/decisions/S18-agent-mcp.md`). The threat checklist is `docs/decisions/S18-m2g-timed-pages/threat-checklist.md`.

**Status:** slices (a) and (b) built; the diff after an action, `batch`, `find` and collapsed rows built. Targeting by role and name dropped. Screenshots by exception dropped.

## Why

On a live table with a shot clock, the agent was folded: a move took several seconds. Chord's share is about 0.2 s; the rest is the agent's own turns.

## Acceptance: as effective, for as few tokens

- **The gate is effectiveness:** every journey succeeds as often as before. The score is result tokens (deterministic, so CI budgets them), calls and wall time.
- **Journeys** (`agents.spec`'s token eval): a bot hand, a timed table, a 20-field form, a self-drawing page, a 300-row list, a picture. **Model input** = calls × (tool definitions + 8,000 tokens) + every result re-read on later turns; no caching assumed.

| Journey | Calls | Result tokens | Model input (est.) |
|---|---|---|---|
| Bot hand | 6 → 6 | 498 → 859 | 60,106 → 64,632 (+8%) |
| Timed table | 8 → 6 | 781 → 612 | 81,220 → 63,907 (−21%) |
| 20-field form | 22 → 3 | 1,606 → 974 | 236,381 → 32,538 (−86%) |
| Self-drawing page | 3 → 3 | 202 → 232 | 29,570 → 31,415 (+6%) |
| 300-row list | 3 → 4 | 10,290 → 510 | 49,746 → 42,635 (−14%) |
| Picture of the view | 2 → 2 | 1,108 → 1,109 | 20,602 → 21,814 (+6%) |

Every journey still succeeds. The bot hand is 8% worse on a scripted hand that never looks again. The +6% journeys carry the larger tool list (+605 tokens a call).
## What was tried

- **Diff after an action** (default for click, type, press, select and hover): kept on, with no parameter, since a parameter costs schema tokens on every call.
- **`wait_for`:** built. The timed table went from 8 calls a move to 2.
- **`batch`:** up to 20 element steps in one call, each keeping every check, card, send hold and guard. It stops at the first refusal and names the step. The form went 22 → 3 calls.
- **Collapsed rows and `find`:** past 8 alike rows, show 5 and say how many more. The 300-row list went 10,290 → 510 tokens.
- **By role and name:** dropped. Stable refs and re-finding cover it; it cost about 170 tokens of schema on every call; it was the largest spoofing surface (Neon's B-1, B-2).
- **Screenshots by exception:** dropped (no journey paid off). **Tool list:** about 2,300 tokens a request, the largest fixed cost; trimming needs a model-in-the-loop eval (the owner's call).

## Refs and diffs

- **Refs stay.** Each element keeps its page id (a WeakMap per agent) while its role, name and named items hold; a replaced element gets a new ref.
- **The diff:** new (`+`), changed (`~`) and gone (`-`) lines, untrusted. Past 60 lines it says to call `snapshot`. Never across page ids or origins.
- **Too big to show** (over `DIFF_MAX_LINES`): not taken as seen. Refs are previewed (`ElementRefs.preview`) and nothing is issued unless its lines are returned. A shown diff moves only the baseline (`rebase`).
- **What the agent saw stays good:** the tab keeps the agent's last snapshot (pinned) and the last 4 a diff took. A ref from those finds its element, and a replaced one is found again under #117. A ref from before the agent's next snapshot, or before a navigation, is stale.
- **Cost (Windows x64):** a diff over 16,003 nodes 20.5 → 16.3 ms; a 20,000-element snapshot 4.5 → 2.0 ms. At 20,000 nodes the page side costs 50–120 ms, a limit for M2g-2.
- **Limits:** two step cards for one step each get a card (one Allow runs one action). `find` doesn't show a container's children. A diff too big to show can push a shown diff out of the page's history; its ref is refused as stale.

## Waits and settle

- After each action: a navigation may start within 150 ms (`NAVIGATION_START_MS`); quiet is 100 ms, at most 500 ms (`ACT_SETTLE_MS`). **Done:** the quiet wait runs alongside the navigation wait, 100 ms off every action.
- **Open:** end the settle at a quiet frame (a table that redraws never goes quiet: 650 ms an action); end `HIT_WAIT_MS` (250 ms) on the move being seen.
- **Progress beats (done):** name only this call's card; a token of 256 characters or fewer, or a finite number, else no beats.

## `wait_for` (built)

- **Tool:** waits for text, or a role and exact name, to show (or with `gone`, to stop showing), for at most 30 s (default 10 s). Answers `met` and `waited_ms`; with `snapshot: true`, also the outline and refs. Outside agents only.
- **Look:** the snapshot's rules (`waitScript`): shown only, open shadow roots, never typed-in fields, at most `SNAPSHOT_SCAN` nodes. Looks again as the page changes, at most once each `max(150 ms, 4 × last look)`. A cut look never proves something gone.
- **Ends:** 1 s chunks (`WAIT_CHUNK_MS`). Stop, cancel, the user taking the tab, the tab closing, or a page change ends it. One wait per agent at a time. `notifications/cancelled` reaches it (a fix: `connection.ts`'s cancel never reached `runControlTool`).
- **Same document or not (S3):** another document ends it (`navigated: true`); a same-document `pushState` doesn't, and the result gives the whole outline, with refs from before stale. Its own and shared tabs only; the bar says *is waiting on this page*.

## Client waits (#143)

- **Clients:** Codex times out a call after 60 s (`tool_timeout_sec`); Antigravity after 3 minutes; Claude Code has no total limit and moves a call past 2 minutes to a background task.
- **Chord:** a whole call answers within `CALL_WAIT_MS` (50 s); a card waits `CONTROL_WAIT_MS` (45 s), then answers *Waiting for the user to allow this in Chord…*. Send data cards wait `scope.sendWaitMs` (45 s), never the call's budget.
- **Repro:** Claude Code 2.1.331 headless completed calls answering at 70 s and 130 s. The owner's *MCP task … failed* is not reproduced; it needs the owner's version and transcript. **Open:** a risky first action on a new site chains two cards (90 s), past Codex's 60 s.

## Step-card titles (#360)

**The bug.** A risky step's title is the strongest thing its matched word could mean. *View order*, *Track my order* and *Review order* all titled *Place the order?*; a cookie banner's *Accept* titled *Create an account?* A user who says Don't to harmless steps, or allows unread, stops trusting the card.

**The rule: the gate doesn't change, only the words.** `classifyStep`, `RISK_WORDS`, every `why`, `stepDanger` and the order of whys are untouched. Narrowing `order` or `accept` would be a safety change (#212's job).

- **Weak words** (`WEAK_RISK_WORDS`, each one of its why's words). `pay`: `order`, `book`, `reserve`, `upgrade`, `commande`, `pedido`, `ordine`, `buchen`, `reservieren`, `réserver`, `reservar`, `prenota`, `注文`, `予約`. `sign-up`: `accept`, `agree`, `akzeptieren`, `zustimmen`, `accepter`, `aceptar`, `aceitar`, `accetta`, `同意`.
- **Strong `pay` phrases** (so a weak word inside never softens): `confirm order`, `submit order`, `order now`, `passer commande`, `passer la commande`.
- **Subscribe** has its own title. Its words (`subscribe`, `abonnieren`, `abonner`, `suscribirse`, `suscribir`, `assinar`, `abbonati`) stay `pay` and still ask.
- **Soft look:** a click (not type, press, select or hover) that doesn't submit a form; whose visible text is its name and shows something; whose name (one shared `cleanName`) is 1–60 characters with no quote marks or currency signs; whose every `RISK_WORDS` match is a weak word of its why (or a Subscribe word for `pay`); whose other words only read (a short per-language list: *view*, *track*, *my*, *details*, *all*, *cookies*, 履歴, 見る, を, の, or a number); and whose link address has no delete or sign-out word.
- **Titles** (`<name>` is the name with curly quotes; `<site>` the registrable domain):

| When | Title | Hint (after the detail lines) |
|---|---|---|
| `pay`, soft, weak words | `Click <name> on <site>?` | `This could place an order or pay.` |
| `pay`, soft, Subscribe's words | `Subscribe on <site>?` | none |
| `sign-up`, soft | `Click <name> on <site>?` | `This could accept terms or create an account.` |
| anything else | today's, unchanged | none |

  The hint goes through `site-cards.ts`'s `plain(…).slice(0, 200)`. The Allow stays red for `pay`. Built in core as `stepTitle(why, site, look?)` and `stepHint(why, look?)`.
- **Send data *Don't* after the step's own input went in:** the agent hears `sendsDenied`, not `stepDenied`: *The step went in, but the user said no to what the page then tried to send, so it wasn't sent. Call snapshot to see the page, and don't do the step again; ask the user what to do.* Only in `askHeld`, only once the input went in (for `type`, the text, never the focus click). It's applied after the action answers, and an action failure wins. It's judged once the action has answered, since a page can take a *Don't* before the press. A step card asked before any input keeps `stepDenied`.
- **Proof:** a property test over every `RISK_WORDS` word in each shape keeps the class, why and `stepDanger` of a frozen table from main; titles and hints change only for a soft look of a weak or Subscribe word.
- **Limits:** risk from the form, its address or fields keeps today's title; the weak list covers English and the six `RISK_WORDS` languages; an icon-only button keeps today's title; a weak `pay` Allow is still red; a hostile one-click purchase named *View order* still asks; a bare *Upgrade* gets the soft title.

## Rows: a stale ref never acts on another row (#268, #211)

**The bug.** An old ref acted on a different row, unrefused: ids by position (A removed, B takes its id); a lone row replaced by another; a row's text patched in place; a patched node reached again by a later snapshot.

- **Row identity.** A ref's identity is its role, name, items, place, shape and **row**: what the unnamed items above it say (nearest first, at most 3, within 64 ancestors). An inner item that says nothing, or what every row says ("Details"), never hides the row. The nearest item reads everything it holds. Items above it never read into nested rows (`li`, `tr`, `role=row`, `role=listitem`), so a row going never changes the others' keys.
- **What an item says** (`rowLabel`): its first heading that says something, then its text, pictures' `alt` and links' `aria-label`. Never a control's words, typed text, a ticker's (`role=timer`, `aria-live`, `<progress>`, `<meter>`), or hidden content. Bounded at 100 counted nodes and 240 characters (past 60, a short hash); read from tags and attributes only.
- **Checks:**
  - at every step, a row now saying something else is refused (*rowChanged*: *the row it's in says something else now, so it may be another row's. If it's refused the same way again, the row keeps changing: tell the user.*);
  - after input went in: *it may or may not have worked; call snapshot and check* (`INPUT_REDRAWN`), never "nothing was done";
  - the refind takes a candidate only in the same row, and only in a row that says something else;
  - a row whose nearest item says nothing but its control is never found again once redrawn (*rowEmpty*): one extra snapshot, then act from it;
  - a later snapshot gives a node patched into another row a new ref, and the step's check refuses the old one;
  - a late Allow is for the row it was asked in (`stepShape` includes the row).
- **Twins and look-alikes (#211):** rows that say the same are twins, marked, and refused as *ambiguous* when redrawn. One or more look-alikes still on the page gives *ambiguous*; none gives *changed*. After input went in, a look-alike gives `INPUT_REDRAWN`; a key whose element is redrawn after its keydown gives `KEY_REDRAWN`, never said done.
- **Words (Chord's own):** with the flat `find`: *The page redrew that element, and it has a look-alike (the same name, in the same place), so which one you meant can't be told and nothing was done. Call snapshot (with find: the words of its row) and use the ref of the one you mean. If it's refused the same way again, the page keeps redrawing them: tell the user instead of trying again.* Without `find` (the assistant), the last sentence reads *Call snapshot and use the ref of the one you mean.*
- **Threat rules:** never a guess between look-alikes (one match acts; two or more are refused, nothing pressed); a decoy beside a button only stops the agent; what's typed is never a row's words.
- **Limits:** a row whose own words tick (a countdown, a live price) is refused when they change; digit masking was rejected (it would let *Order 12* pass for *Order 13*). A row whose nearest item says nothing but its control needs one extra snapshot after a redraw. A count in a section's words refuses each row once when it changes (`aria-live` avoids it). A link's `aria-label` replaces its text. A row's details in a nested list or table beside its control aren't read. Until an inner level has words, the item above reads sibling rows too. A difference past the 100th node or 240th character isn't seen. A node replaced every frame is refused as changed.

## Slices and checks

(a) #143 and the B1 retry (built). (b) `wait_for` with `snapshot: true` (built). (c) by role and name (dropped). (d) the waits after each action and the snapshot with a result (the diff and the snapshot are built; the settle's open ends are not). Each PR about 1.5k lines or less.

Before the next slice: interactive Claude Code and Codex repro; per-phase latency on the redraw fixtures; `wait_for`'s CPU cost; a move budget against a 15 s turn clock.
