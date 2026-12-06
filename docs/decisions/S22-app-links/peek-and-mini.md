# S22 slice 5 (2b): Peek and mini windows (#904, part of #712)

The plan's slice 5, as it will be built, for a design review before any code. Today a page in Peek or in a mini window that asks to
open an app gets nothing: `AppLinks` knows only tabs (`nodeFor` is the tab manager's), so the request is refused and nobody is asked.
After this, it's asked about as a tab's page is, with the same card, by the same rules. Another site's frame stays refused there too.

The rules are [plan.md](plan.md)'s (*When it may ask*) and the [checklist](threat-checklist.md)'s, A to E. Nothing in them changes.
What's new is where the card is, which page counts as *in front*, and what happens to an ask when the page moves.

*Round 2, after Neon's review of a58690bf (3 B, 4 S, 1 N): **Peek is #905; mini windows come in a follow-up PR**, as the planner
offered. Neon's B2, B3 and S4, and the mini half of S3 and S1, are all the mini window's card, and they're fixed there (below).*

## Which pages

Peek's page and a mini window's are each a **floating page** with a node id of its own (`TabManager.floatingNodeFor`), kept as the
same id if the page becomes a tab ("Open as tab", "Open in ▾"). So `AppLinks` treats them as it does a tab, by that id:

- `attach` is called for them as their page is made, as it is for a tab's.
  - **Peek's** page has its opener's tab as `by`: it shares that tab's one ask, as a tab a page opened does, until the person clicks
    in Peek. Peek from a pinned tab's ordinary link has no popup to name its maker (`madeBy`), so Peek passes that tab to
    `createFloating` (`floatingBy`), and one click is never two asks (Neon's B1).
  - **A page a floating page made** (a tab opened from Peek, a mini window's own new window) shares its maker's ask too:
    `floatingNodeFor` names the maker as `nodeFor` does a tab (B1).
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

- **Peek:** as a tab's, with the toast in Peek's window (and *Couldn't open*'s, S2). It's kept for Peek's opener's chord's scope (a private window's are its own).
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

## The mini window's follow-up (Neon's round 1)

Built in the follow-up PR, on top of #905:

- **On screen** follows the mini window itself (`MiniWindow.showing`): shown, not minimized, its page still its own, and not in its
  page's full screen (A4). Its `show`, `hide`, `minimize` and `restore`, and the page's full screen, each resync (`shownChanged`), so an
  ask before the window's first showing waits for it, and the 500 ms starts again as it's back (B2). Its `focus` is `refocused` (A3).
- **Its page's question and the card:** the page isn't on screen for the card while one of its own questions is up, so the two never
  show together, and the card's 500 ms starts again once the question's answered. A question coming or going resyncs
  (`placeDialogCard`), so an ask made during an alert comes when it's answered (B3).
- **Main's 500 ms** starts when the card's drawn (`dialog:drawn`, for that card's id), not when it was made (S4).
- **One head for both cards** (`shared/AppLinkHead`): the app's icon, or its letter, and the same words, in the popover's card and the
  mini window's (S3). The icon flip-flop between two cards at once is #902's: it keeps each card's icon and path by the card's id
  (Neon's S4 there).

## Tests

- **Units:**
  - Peek's page shares its opener's ask until a click in it, both ways (Peek first, or the tab first);
  - the tab under Peek isn't on screen, and its card can't be answered there;
  - opened as a tab with its card up: the same card;
  - another site's frame in Peek is refused;
  - a mini window's has one;
  - on screen in each;
  - the card follows Peek opening and closing;
  - a promoted page keeps its card;
  - no *Always* for a mini window.
- **E2E**, on the three systems, with the test's own app: a link in Peek asks over Peek and opens on a yes; one in a mini window asks
  in the mini window, and not in the main window. In a mini window: a page's question first and the card after it's answered, never
  both; minimized and restored; its page's full screen; moved to a chord with its card up; another site's frame refused.

## Not in this

- Another site's frame anywhere (refused by design).
- Popup windows (sign-ins, payments): they have no place for a card, and stay refused.
