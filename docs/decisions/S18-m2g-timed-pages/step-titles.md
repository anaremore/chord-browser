# Step cards that say what the step is (#360): design

Part of #209. **Status: built. The design was Argon-approved with changes (folded in: *Argon's review*, below); the code is in the same tier-A PR (Neon and Opus).**

## The bug

A risky step's card is titled by the risk its words matched (`stepTitle(why, site)`, core's `control-risk.ts`). The words are broad on purpose: a word that might pay asks. The title then says the strongest thing that word could mean:

| The button | Its why (the word) | Today's title |
| --- | --- | --- |
| *View order* | `pay` (`order`) | Place the order on shop.example? |
| *Track my order* | `pay` (`order`) | Place the order on shop.example? |
| *Review order* | `pay` (`order`) | Place the order on shop.example? |
| *Subscribe* | `pay` (`subscribe`) | Place the order on shop.example? |
| A cookie banner's *Accept* | `sign-up` (`accept`) | Create an account on shop.example? |

A user reading *Place the order?* over *View order* either says Don't to a harmless step or learns to allow cards without reading them. Either way the card stops being trusted.

**Second:** after *Don't* on a **Send data** card, the agent hears *The user said no to this step. Don't try it another way; ask the user what to do.* But the click itself went in; only what the page then tried to send was held back. An agent that believes the step didn't happen may do it again: a second action.

## The rule: the gate doesn't change, only the words

**No change to which steps ask, or how.** `classifyStep`, `RISK_WORDS`, every `why`, `stepDanger` (the red Allow) and the order of whys are untouched. Narrowing `order` or `accept` would be a safety change, and it's out of scope here. #212 (risk from context) is where that belongs.

What changes:
1. the step card's **title**, and one **hint line** under its note, for a click whose risk came only from weak words in its own name;
2. the **refusal** the agent hears after *Don't* on a Send data card, when the step's own input had already gone in.

### 1. Titles by how sure the words are

**Weak words** suggest a risk without saying it. They're listed per why in core, beside `RISK_WORDS` (`WEAK_RISK_WORDS`), and each must be one of that why's own words:
- `pay`, weak: `order`, `book`, `reserve`, `upgrade`, `commande`, `pedido`, `ordine`, `buchen`, `reservieren`, `réserver`, `reservar`, `prenota`, `注文`, `予約`.
- `sign-up`, weak: `accept`, `agree`, `akzeptieren`, `zustimmen`, `accepter`, `aceptar`, `aceitar`, `accetta`, `同意`.
- **New strong `pay` phrases** (Argon's B2), so a weak word inside them never softens: `confirm order`, `submit order`, `order now`, `passer commande`, `passer la commande`. Each already contains `order` or `commande`, so whether a step asks, and its why, doesn't change; the property test pins that.

**Subscribe** is its own title, since a subscription is a payment but not an order. Its words are `subscribe`, `abonnieren`, `abonner`, `suscribirse`, `suscribir`, `assinar` and `abbonati`; they stay `pay` words, so they still ask.

The new `stepTitle(why, site, look?)` and `stepHint(why, look?)`. `look` is `{ tool, name, shows?, submits? }`: the step's tool, the element's name, its visible text when that differs (the card's *It reads*), and whether it submits a form (`risk.submits`). A **soft** look is one where all of these hold:
- it's a **click** (never `type`, `press_key`, `select_option` or `hover`);
- the element **doesn't submit** a form (Argon's B1: a form-submit button gets its why from the form, which the title can't see);
- its **visible text is its name** (Argon's B1: an aria-label "View order" on a button that shows "Pay $500" is never softened). An element that **shows nothing**, such as an icon or a picture of words, is never softened either (#414, Neon's B1: the page's `showsName`);
- its name, cleaned as `quotedName` shows it (one shared `cleanName`: Argon's SF1), is **not empty and at most 60 characters**;
- **every** `RISK_WORDS` match in that name, **across all whys** (Argon's B2: "Delete order", "Agree and submit"), is a weak word of the step's why, or, for `pay`, one of Subscribe's words;
- **every other word only reads** (#414, Opus's S1): a short list per language (*view*, *track*, *my*, *details*, *history*, *all*, *cookies*…, 履歴, 見る, を, の) or a number. *Track my order* and *Accept all cookies* are soft; *Place your order*, *Book now*, *Realizar pedido*, *Jetzt buchen*, 注文する and 同意する keep today's title. A word missing from the list only keeps today's title;
- a link's **address** has no delete or sign-out words (#414, S2: *View order* to `/orders/7/delete`);
- the name has **no quote marks** (#414, S3: *order” on yourbank.com? “* would make the title read as another site);
- the name has **no currency sign** (#414 round 2, S5): *Order $23.45* and *Reserve for €30* are prices, not a reading number.

A soft `pay` look whose matches are all Subscribe's gets the Subscribe title; one whose matches are all weak gets the weak title and hint. A soft `sign-up` look gets the weak title and hint. **Anything else keeps today's title, word for word, and no hint.** The title names what the step does only where Chord's words aren't sure.

The name is matched as `riskWordsWhy` matches it: the same `wordsOf`, the same CJK rule.

**The strings, exact.** `<name>` is the element's name as `quotedName` gives it (with its curly quotes), `<site>` the registrable domain.

| When | Title | Hint line (one, after the note's lines) |
| --- | --- | --- |
| `pay`, a soft look, weak words only | `Click <name> on <site>?` | `This could place an order or pay.` |
| `pay`, a soft look, Subscribe's words only | `Subscribe on <site>?` | none |
| `sign-up`, a soft look | `Click <name> on <site>?` | `This could accept terms or create an account.` |
| everything else | today's (unchanged) | none |

(The hints match *It goes to …*'s shape: the planner's call on Argon's option B.)

The table above, as it becomes:

| The button | New title | Hint |
| --- | --- | --- |
| *View order* | Click “View order” on shop.example? | This could place an order or pay. |
| *Track my order* | Click “Track my order” on shop.example? | This could place an order or pay. |
| *Review order* | Click “Review order” on shop.example? | This could place an order or pay. |
| *Subscribe* | Subscribe on shop.example? | — |
| A cookie banner's *Accept* | Click “Accept” on shop.example? | This could accept terms or create an account. |
| *Place order* (strong) | Place the order on shop.example? (unchanged) | — |
| *Accept and pay* (`pay` strong) | Place the order on shop.example? (unchanged) | — |
| *Confirm order*, *Submit order*, *Valider la commande* (a strong word of another why, or a strong phrase) | unchanged | — |
| *Delete order*, *Upgrade and delete account*, *Agree and submit* (a strong word of another why) | unchanged | — |
| aria-label *View order* showing *Pay $500* | unchanged | — |
| `<button type=submit>Review order</button>` in a form | unchanged | — |

**The card's look doesn't change.** The hint is one more line under the note, after its detail lines (*It goes to …*, *It reads “…”*, *It types*, *Goes with it*), as they are. The agent's card is `Popover.tsx`'s `AgentStepCardView`; the hint goes through `site-cards.ts`' `plain(…).slice(0, 200)` like the card's other words. The assistant's card adds it as its last `lines` entry. The Allow button stays red for `pay`, as `stepDanger` says.

**Where it's built.** In core, `stepTitle` and `stepHint(why, look)`, both pure. The agents service (`askStep`'s `title`, a new `hint`) and the assistant's card (`title`, `lines`) both call them, with the step's tool and the described name. The step already carries these as `card.description`'s parts; they're added to the step's card data as `look`.

### 2. A Send data *Don't* after the step's own input went in

The action's Send data card (and a step card for an address the page then went to, within the same `askHeld`) answered *Don't* after the action's own input had reached the page (`inputWent`). The agent hears a new refusal, never `stepDenied`:

`sendsDenied`: **The step went in, but the user said no to what the page then tried to send, so it wasn’t sent. Call snapshot to see the page, and don’t do the step again; ask the user what to do.**

- **Only in the acting path's `askHeld`** (`tools-act.ts`, the action's own sends), and only once the step's own input went in. For `type` (text, not a value set), that's the text itself (`textWent`), never the field's focus click (Argon's B3b). For the rest it's `inputWent`, set as the key, the choice or the value goes in.
- **Its own slot** (Argon's B3a): the Send data answer is kept apart (`sentRefused`) and applied after the action itself has answered. A failure of the action (a halt, the values check) wins; an action that otherwise succeeded answers `sendsDenied`. Before, the answer could be overwritten to nothing by the action's own later checks.
- **What went in is judged once the action has answered** (`theirNo` in `tools-act.ts`), not when the card was: a card can come before the press (a page that posts on the pointer's move), and a *Don't* there drops the sends but not the click, which then goes in. So the agent hears what's true by the end.
- **A card handed over past the call's deadline** gets the same mapping, and `handed-over.ts` records it as *no*, as before. Its outcome (*the step ran; what it sent didn't go: the user said no*) doesn't change.
- A **step card asked before any input** (the step's own risk) keeps `stepDenied`, which is true there: nothing went in.
- **`navigate` and `back`'s** held sends keep their words. The load itself was the step, and nothing of the page's was clicked.
- **`handed-over.ts`** (a Send data card past the call's deadline) maps `sendsDenied` as it maps `stepDenied` (*no*).
- **The crash path** (`crashAnswer`) keeps it as it keeps `stepDenied`: the user's own no.

## The proof that the gate doesn't change

**A property test in core**, for every word in `RISK_WORDS` (the new strong phrases too), in each shape (Argon's SF3):
- a button by its name, and by its visible text;
- a link by its name, and by its address;
- a submit button by its name, and by its form's action;
- `type` without and with submit, and Enter in a form whose action has the word;
- Enter and Space on a button named by it;
- `select_option` and `hover` on it.

In each, `classifyStep`'s class and why, and `stepDanger`, are the same as before the change. "Before" is a frozen table taken from main and kept with the test, not recomputed.

**A second property:** `stepTitle` and `stepHint` change only for a soft look of a weak or Subscribe word. Every strong word, in every shape, gives today's title and no hint.

**Plus** the existing control-risk tests unchanged, and the E2E step-card journeys (agents-acting, assistant-acting) unchanged except the titles they read for the weak cases.

## Tests (each failing first)

- **Unit (core):**
  - each row of the table above: title, hint, and still asks with the same why;
  - Argon's cases: a submitting button, a visible text that differs, a strong word of another why;
  - an empty name, a 61-character name, and a name padded with combining marks past 60 (`cleanName`): today's title;
  - 注文, 予約, 同意;
  - `type` with submit and `press_key` Enter: today's title;
  - the two property tests.
- **Unit (desktop):**
  - `askHeld`'s *Don't* after the input went in is `sendsDenied`, before it is `stepDenied`;
  - `type`'s Send data *Don't* after only its focus click: `stepDenied`;
  - the action failing after the Send data *Don't*: the action's refusal wins;
  - `handed-over` maps `sendsDenied` to *no*.
- **E2E (`agents-acting.spec.ts`):**
  - a fixture with *View order*, *Subscribe* and a cookie *Accept*: each card's title and hint read as above, and Don't presses nothing;
  - a button whose click sends data, Don't on its Send data card: the answer is `sendsDenied`, and the click happened once (the page's own counter).
- **E2E (`assistant-acting.spec.ts`):** the *View order* card in the chat reads the new title and hint.
- **E2E rows that change:** each *Don't* on a card that came after the step's own input now hears `sendsDenied`. That covers a JS submit, `requestSubmit` on Space, *Like*, a frame's sends, an OPTIONS with a body, a 307 to another site, a script going to a delete address, and a service worker's like. Every *Don't* on a step card asked before the input still hears `stepDenied`.

## Argon's review (2026-11-28): what changed

- **B1:** a soft look excludes a submitting element and a visible text that differs from the name.
- **B2:** every match across all whys must be weak, and there are five new strong `pay` phrases.
- **B3:** `sendsDenied` is kept in its own slot, applied after the action; and `textWent` for `type`.
- **SF1:** one shared `cleanName` for the 60-character check and the quote.
- **SF2:** 注文, 予約, 同意 are weak.
- **SF3:** the property test runs every shape, and there's a second property for the titles.
- **Nits:** the curly apostrophes; the hint goes through `site-cards.ts`, placed after the detail lines.
- **Copy:** the hints are option B (*This could …*).

## Limits

- **Titles from a name only.** A step whose risk came from the form, its address or its fields keeps today's title, even when those words are weak too. They're less often everyday words.
- **The weak list is English and the six languages `RISK_WORDS` covers.** A weak word in another language keeps today's title.
- **A button named only by an icon** (an empty name) keeps today's title.
- **Danger stays by why:** a weak `pay` card's Allow is still red.
- **A hostile one-click purchase named "View order"** (a script on a plain button) still asks, with the hint, a red Allow, and its sends held. Its title is softer; it's #212's (risk from context) to judge by what the page does.
- **"Upgrade" alone, as a link or a button**, gets the soft title: a deliberate trade-off. *Book now* and *Upgrade now* don't (*now* isn't a reading word).
- **A Send data *Don't* doesn't stop the rest of the action** (#414): what the page sends after it is still dropped (`sends.ts`). Aborting the rest of the input could be a follow-up.
- **The action's own failure wins over the user's no**, so the agent may try again; its next card asks again.
- **Rendering can fake `showsName`**: transparent text with a `::after` price, an image with no alt, a custom font. The title is softer then, but the card still asks.
