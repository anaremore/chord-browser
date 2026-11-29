# Step cards that say what the step is (#360): design

Part of #209. **Status: design, for Argon. Code follows in one tier-A PR (Neon and Opus).**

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
- `pay`, weak: `order`, `book`, `reserve`, `upgrade`, `commande`, `pedido`, `ordine`, `buchen`, `reservieren`, `réserver`, `reservar`, `prenota`.
- `sign-up`, weak: `accept`, `agree`, `akzeptieren`, `zustimmen`, `accepter`, `aceptar`, `aceitar`, `accetta`.

**Subscribe** is its own title, since a subscription is a payment but not an order. Its words are `subscribe`, `abonnieren`, `abonner`, `suscribirse`, `suscribir`, `assinar` and `abbonati`; they stay `pay` words, so they still ask.

The new `stepTitle(why, site, look?)`, where `look` is `{ tool, name }`, the step's tool and the element's name as the card describes it:
- **A click whose name matches only weak words of its why** (at least one, all weak, none strong) gets the weak title and a hint line.
- **A click whose name's `pay` words are only Subscribe's** gets the Subscribe title.
- **Anything else** keeps today's title, word for word: a strong word in the name; a why from the form, its address or a key; `type` with submit; `press_key`. The title names what the step does only where Chord's words aren't sure.
- **The name is matched as `riskWordsWhy` matches it**: the same `wordsOf`, the same CJK rule. A name that's empty or longer than 60 characters keeps today's title. The card quotes the name through `quotedName` (clipped as it is today).

**The strings, exact.** `<name>` is the element's name as `quotedName` gives it (with its curly quotes), `<site>` the registrable domain.

| When | Title | Hint line (one, after the note's lines) |
| --- | --- | --- |
| `pay`, weak words only, a click | `Click <name> on <site>?` | `Its words suggest it may place an order or pay.` |
| `pay`, Subscribe's words only, a click | `Subscribe on <site>?` | none |
| `sign-up`, weak words only, a click | `Click <name> on <site>?` | `Its words suggest it may accept terms or create an account.` |
| everything else | today's (unchanged) | none |

The table above, as it becomes:

| The button | New title | Hint |
| --- | --- | --- |
| *View order* | Click “View order” on shop.example? | Its words suggest it may place an order or pay. |
| *Track my order* | Click “Track my order” on shop.example? | Its words suggest it may place an order or pay. |
| *Review order* | Click “Review order” on shop.example? | Its words suggest it may place an order or pay. |
| *Subscribe* | Subscribe on shop.example? | — |
| A cookie banner's *Accept* | Click “Accept” on shop.example? | Its words suggest it may accept terms or create an account. |
| *Place order* (strong) | Place the order on shop.example? (unchanged) | — |
| *Accept and pay* (`pay` is first in the why order; `pay` strong) | Place the order on shop.example? (unchanged) | — |

**The card's look doesn't change.** The hint is one more line under the note, as *It goes to …* and *It reads “…”* are (the agent's card: `Popover.tsx`'s `AgentStepCardView`; the assistant's: its `lines`). The Allow button stays red for `pay`, as `stepDanger` says.

**Where it's built.** In core, `stepTitle` and `stepHint(why, look)`, both pure. The agents service (`askStep`'s `title`, a new `hint`) and the assistant's card (`title`, `lines`) both call them, with the step's tool and the described name. The step already carries these as `card.description`'s parts; they're added to the step's card data as `look`.

### 2. A Send data *Don't* after the step's own input went in

The action's Send data card (and a step card for an address the page then went to, within the same `askHeld`) answered *Don't* after the action's own input had reached the page (`inputWent`). The agent hears a new refusal, never `stepDenied`:

`sendsDenied`: **The step went in, but the user said no to what the page then tried to send, so it wasn't sent. Call snapshot to see the page, and don't do the step again; ask the user what to do.**

- **Only in the acting path's `askHeld`** (`tools-act.ts`, the action's own sends), and only once `inputWent`.
- A **step card asked before any input** (the step's own risk) keeps `stepDenied`, which is true there: nothing went in.
- **`navigate` and `back`'s** held sends keep their words. The load itself was the step, and nothing of the page's was clicked.
- **`handed-over.ts`** (a Send data card past the call's deadline) maps `sendsDenied` as it maps `stepDenied` (*no*).
- **The crash path** (`crashAnswer`) keeps it as it keeps `stepDenied`: the user's own no.

## The proof that the gate doesn't change

**A property test in core:** for every word in `RISK_WORDS`, and for each tool's risky shapes (a button named by the word; a link named by it; a form's submit named by it; `type` with submit; Enter in a form), `classifyStep`'s class and why, and `stepDanger`, are the same as before the change. "Before" is a frozen copy of today's answers, taken from main and kept as the test's own table, not recomputed.

**Plus** the existing control-risk tests unchanged, and the E2E step-card journeys (agents-acting, assistant-acting) unchanged except the titles they read for the weak cases.

## Tests (each failing first)

- **Unit (core):**
  - each row of the table above: title, hint, and still asks with the same why;
  - a strong-word button unchanged;
  - a weak word plus a strong word unchanged;
  - an empty name and a 61-character name: today's title;
  - `type` with submit and `press_key` Enter: today's title;
  - the property test.
- **Unit (desktop):**
  - `askHeld`'s *Don't* after the input went in is `sendsDenied`, before it is `stepDenied`;
  - `handed-over` maps `sendsDenied` to *no*.
- **E2E (`agents-acting.spec.ts`):**
  - a fixture with *View order*, *Subscribe* and a cookie *Accept*: each card's title and hint read as above, and Don't presses nothing;
  - a button whose click sends data, Don't on its Send data card: the answer is `sendsDenied`, and the click happened once (the page's own counter).
- **E2E (`assistant-acting.spec.ts`):** the *View order* card in the chat reads the new title and hint.

## Limits

- **Titles from a name only.** A step whose risk came from the form, its address or its fields keeps today's title, even when those words are weak too. They're less often everyday words.
- **The weak list is English and the six languages `RISK_WORDS` covers.** A weak word in another language keeps today's title.
- **A button named only by an icon** (an empty name) keeps today's title.
- **Danger stays by why:** a weak `pay` card's Allow is still red.
