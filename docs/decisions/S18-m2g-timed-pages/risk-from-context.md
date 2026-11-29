# Risk from context (#212): design

Part of #209 and S18's *Risk from context* (`docs/decisions/S18-agent-mcp.md`, settled by the owner on 2026-11-24). **Status: design, for Argon's review, then the owner's mock (`mocks/risk-context-212.html`). No UI code before the owner picks.**

## The problem

A step asks as a payment because a word appears in its label. Words misfire both ways:
- **Too often:** a card game's *Buy chips*, *Buy in* and *Withdraw* ask *Place the order?* on every hand, so the owner learns to allow without reading.
- **Too rarely:** a checkout's *Continue* (a JS button, not the form's submit) that pays doesn't ask as a payment. A card field outside the button's form, or a payment processor's card frame, isn't seen at all.

The owner, 2026-11-24: *"Knowing the context of what site someone is on is probably more useful."*

## What changes (three parts, one gate)

### 1. Structure asks as a payment, always

What the page can't hide without breaking its own payment. Each makes a step ask as `pay` (the red Allow), **even on a site marked *No real money here***:

| Structure | Today | After |
| --- | --- | --- |
| A payment field in the form the step submits (`autocomplete=cc-*`, `transaction-amount`, or a card/bank field by name: `sensitiveField`) | asks `pay` | the same |
| A **payment field anywhere in the document** (filled or not) and the step is a click on a **button** (not a link, not a field) | asks only if its words say so | asks `pay` |
| A **payment processor's frame** on the page (a short list in core, by origin: the card frames of Stripe, Braintree, Adyen, PayPal, Square, Checkout.com, Klarna, Google Pay) and the step is a click on a button | not seen | asks `pay` |

- **Buttons only.** A link on a checkout page is still reading (*Back to cart*); a field is typed into, not submitted. Enter in a field submits its form, which `formSubmit` already judges.
- **The processor list** is data in `control-risk.ts`, origins only. It's checked against the origins of the page's frames, which `act.ts` reads from its frame elements as it describes the step (the step is classified before the debugger session opens). The snapshot alone isn't enough: it shows another site's frame only as *contents not accessible* (`frames.md`). A page can't make this *safer* by faking it: hiding the processor's frame means it can't take the payment. No network lookup, nothing sent.
- **The cost:** on a checkout page, every button asks (*Apply coupon*, *Edit address*). That's honest: those pages are where money moves. It's measured before it's built (*Measured first*, below).

### 2. Pay words only on the control's own short label

The pay words are matched only on the control's **own label**: its name, and its visible text, each **at most 4 words** (`wordsOf`, the same rule as today). In a longer label they don't count.
- *Place order · $48.20* (4 words) still asks. *Show all in folder* and *All in one* never match (*all in* isn't a pay word since D3, but a long label like *Read about our subscription plans* matches today).
- **A submit's form action address keeps counting** (`/checkout/pay`, `/subscribe`). An address isn't long text, and it says where the submit goes whatever its button says. It's switched off with the words on a *No real money here* site (part 3).
- **Only the pay words change.** *delete*, *sign out*, *send*, *post* and *sign up* keep matching as today, addresses included.
- **The table of changes is frozen first:** as #360 did, every `RISK_WORDS` word in every step shape, before and after, with every row that changes listed in the PR for review (a long label that stops asking, nothing else).

### 3. Your choice per site: *No real money here*

On the site card and in Settings: *Real money on this site?* **Ask about payments** (the default) · **No real money here** (a card game, a demo shop).

- *No real money here* turns off the pay **words** and the form address there, never structure (part 1): a card field or a processor's frame still asks, with a line saying why (*There's a card field on this page, so Chord asks even here*).
- **Per registrable domain**, on this computer only, listed in Settings with Remove. Nothing the page says about itself counts.
- **Proposed, for the owner (the mock's questions):**
  - **One choice per site for every caller** (agents and the assistant), since it's a fact about the site, not a permission given to one of them. *Or* per caller, kept with *Always on this site* as S18 first wrote it.
  - **Where it's offered first:** on the site card (S18's line), or on a pay-words step card when that's the only reason it asked, or only in Settings.
  - **How long it lasts:** until removed, independent of *Always on this site*; *or* removed with it.
- **A step that asks because of words, on a site still at *Ask about payments***, is unchanged: the step card, its title from #360, its hint, the red Allow.

## What isn't in this slice

- **Site context Chord observed** (S18's layer 2: remembering that a site took payments, a saved card used there). It's local state with its own privacy questions, and the structure checks catch the page that has the card field now. A follow-up, if the measurement says it's needed.
- **The model's `expects`** (layer 4, escalation only). It changes the tools' schema for every agent, so it's its own slice with its own review. The issue's *not in scope: model hints beyond escalation-only* reads as escalation-only being allowed later, not required here.

## Measured first

Before code that changes the gate (S18: *measure how many steps each layer catches and how many cards it costs*), on fixtures only:
- **A card table** (*Raise*, *Call*, *Fold*, *All in*, *Buy chips*, *Buy in*, *Withdraw*, *Cash out*).
- **A shop:** a checkout with the card field in the form; one with it outside, behind a JS *Continue*; one with a processor-like frame from another origin; a cart page (*Apply coupon*, *Remove item*); an order history (*View order*, *Track my order*).
- **Long labels:** *Read about our subscription plans*, *Show all in folder*, *Learn how ordering works*.

For each step: asks or not, its why, its title, and the red Allow, **today, with each part alone, and with all three**. The table goes in the PR. A part that costs cards without catching anything is dropped, as the send hold's measurement dropped the GET rule in M2d.

**The processor frame in E2E:** a real processor's origin can't be served by a fixture. The list gains the fixture's origin only through a `CHORD_E2E_PAYMENT_ORIGINS` setting, read only when `!app.isPackaged` (as `CHORD_E2E_AD_BLOCKING_*` are), and a unit row pins the real list.

## Tests (each failing first)

- **Unit (core), table-driven:**
  - each structure row above, on an *Ask about payments* site and on a *No real money here* site (asks `pay` on both);
  - the pay words on labels of 1 to 4 words (asks) and 5 or more (doesn't), each language;
  - a form address with a pay word: asks; on a *No real money here* site: `submit` (a form still asks), not `pay`;
  - *No real money here* never changes `delete`, `sign-out`, `send`, `sign-up`;
  - the frozen table: every changed row is one this note names.
- **Unit (desktop):** the site choice reaches the classifier for both callers; it's per registrable domain; removing it in Settings asks again at once.
- **E2E:** the card-game site on *No real money here*: *Buy chips* is an ordinary click, while the same table's card-field *Deposit* still asks. A page with a card field outside the form: its JS *Continue* asks as a payment, with the red Allow.

## Limits

- **A payment with no structure and a long label** (a script on a 5-word button that pays) asks only through its sends (the *Send data* card), not as a payment.
- **A processor not on the list** is seen only by its card field, if the page has one in its own document.
- ***No real money here* is the owner's word for a site.** A site that later takes real money is still caught by structure; its words aren't.
- **A card field in a frame of another site** that isn't a listed processor isn't seen (frames of other sites have no refs: `frames.md`).
