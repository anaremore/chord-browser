# S22 slice 5 (2b): Peek and mini windows (#904, part of #712)

The plan's slice 5, as it will be built, for a design review before any code. Today a page in Peek or in a mini window that asks to
open an app gets nothing: `AppLinks` knows only tabs (`nodeFor` is the tab manager's), so the request is refused and nobody is asked.
After this, it's asked about as a tab's page is, with the same card, by the same rules. Another site's frame stays refused there too.

The rules are [plan.md](plan.md)'s (*When it may ask*) and the [checklist](threat-checklist.md)'s, A to E. Nothing in them changes.
What's new is where the card is, which page counts as *in front*, and what happens to an ask when the page moves.

## Which pages

Peek's page and a mini window's are each a **floating page** with a node id of its own (`TabManager.floatingNodeFor`), kept as the
same id if the page becomes a tab ("Open as tab", "Open in ▾"). So `AppLinks` treats them as it does a tab, by that id:

- `attach` is called for them as their page is made, as it is for a tab's.
  - **Peek's** page has its opener's tab as `by`: it shares that tab's one ask, as a tab a page opened does, until the person clicks
    in Peek.
  - **A mini window's** page came from another app, which is the person's own doing: it starts with one ask, as a new tab does.
- The person's clicks and keys there count (`pressed`), from the same listener a tab's page has (`watchYourHands`), never an
  agent's or the assistant's.
- `nodeFor` asks the tab manager's floating pages too. A popup's own window (sign-ins), an extension's and Chord's own pages still
  have none, and are refused as now.

## Where the card is

| The page | The card | When it's *on screen* |
|---|---|---|
| A tab's | the window's popover, as now | the window shows that tab, and isn't minimized |
| **Peek's** | the same popover, over Peek: while Peek is open, its page's card is the one shown, and the tab's waits under it (as sign-in boxes do, `popoverState`'s `auth`) | Peek is open in a window that isn't minimized. The tab under it isn't on screen meanwhile |
| **A mini window's** | the mini window's own card, the view over its page that #240's page dialogs use (`page-dialog-card.ts`), with the app-link card's own words and buttons in it | the mini window is shown and not minimized |

- **The card's look is the approved one,** in each. In a mini window it fills the same place a page dialog's card does: centered over
  the page, the page dimmed.
- **The 500 ms** of dead buttons count from when it shows there, and again when it moves (Peek opening over it, the window refocused),
  as now.
- **One card for a page.** A mini window's page dialog and its app-link card never show together: whichever came first, and the other
  waits, as a tab's cards do.

## When the page moves

- **Peek becomes a tab** ("Open as tab"), or a mini window's page goes to a chord ("Open in ▾"): it's the same node and document,
  so a card or an ask goes with it.
- **Peek closes** with the page gone: its card goes, as with any page that's gone.
- **The mini window closes:** the same.

## *Always*

- **Peek:** as a tab's, with the toast in Peek's window. It's kept for Peek's opener's chord's scope (a private window's are its own).
- **A mini window:** never used or offered. It has no toasts to say *Opened Zoom*, and *Always* opens nothing unseen. Its card has
  no box. Once the page goes to a chord, it's that chord's.

## Refused, as before

- Another site's frame, in Peek or a mini window: the same rule as a tab's (`askerOf`).
- An agent's Peek or mini window: there are none, but `agentTab` is asked for floating pages too.
- The assistant acting there: it never acts in Peek or a mini window, so `userTabCatching` can't be on. It's still asked.

## Code

- **`tabs.ts`:** a floating page's own `nodeFor`, and its maker.
- **`browser.ts`:**
  - `attach` and `pressed` for floating pages;
  - `onScreen` with Peek's open page and the shown mini windows;
  - `popoverState` with Peek's card first;
  - the answer from Peek's popover goes to Peek's page.
- **`mini-window.ts`:** the app-link card in its card view; its answer to `AppLinks.respond`.
- **`renderer/dialog`:** the app-link card's body, the same words and buttons as the popover's (shared from one component).
- **`broker.ts`:** `nodeFor` from both; no *Always* for a mini window's page.

About 250 lines and their tests.

## Tests

- **Units:**
  - Peek's page shares its opener's ask until a click in it;
  - a mini window's has one;
  - on screen in each;
  - the card follows Peek opening and closing;
  - a promoted page keeps its card;
  - no *Always* for a mini window.
- **E2E**, on the three systems, with the test's own app: a link in Peek asks over Peek and opens on a yes; one in a mini window asks
  in the mini window, and not in the main window.

## Not in this

- Another site's frame anywhere (refused by design).
- Popup windows (sign-ins, payments): they have no place for a card, and stay refused.
