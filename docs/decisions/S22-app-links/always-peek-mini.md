# *Always* from Peek and mini windows (#931)

*Always* (#899, [always.md](always.md)) works on a tab's card. Peek and mini windows (#904, [peek-and-mini.md](peek-and-mini.md)) ask
with the same card, but:

- **Peek:** its card shows the box, but Peek's page isn't a chord's tab, so `privateScope` gives it `unknown:<node>`. A tick there is
  kept in memory for that one page, never saved, and never forgotten. No saved row is used in Peek.
- **A mini window:** its card has no box, and no row is used there. A mini window has no toasts.

Everything else is [always.md](always.md)'s as it is: when the box is offered, when a row is used, the checks again right before it opens,
and what's kept. This plan only says whose the row is, where the box and the toast go, and what Remove does.

Built after #902, #905 and #911 are merged. The mini window's toast is a new look: **the owner chooses A or B in the mock first**
([always-peek-mini-mock.html](always-peek-mini-mock.html)).

## Whose row it is

A floating page's scope is the one it would have as a tab:

- **Peek:** its opener's (`tabs.floatingBy(node)`), so a private window's tab's Peek is kept in that private window's map. With no
  opener, it's the scope of the chord its window shows.
- **A mini window:** the chord it would go to (its `target`, whose session it loads with). That's never a private window's ("Open in"
  offers none), so it's always the saved rows.
- **Becoming a tab** (Peek's "Open as tab", a mini window's "Open in ▾"): the same node, so from then on it's that chord's.
- **No scope can be told** (the page is closing): no box, and nothing used. `unknown:` is never kept again.

## Where the box goes

- **Peek:** on Peek's card in the popover, as today. No change.
- **A mini window:** on its own card, **under the card's text and above its buttons**, as in the popover (mock, part 1). It's the same
  box, words and rules: off at first, its height kept while it may still come, and the 500 ms of dead buttons again when it shows. At the
  smallest mini window (420 × 320) the card is 344 px wide, and the box's words wrap to two lines. It still fits above the page (seen in the mock, not yet measured in Chord).
  `dialog:appLink` gets the `always` flag, as `appLink:respond` has.

## Where the toast goes

When a row opens the app with no card:

- **Peek:** in the window Peek is in (`peeks.windowOf`, as #905's *Couldn't open* does), in that window's sidebar, beside Peek.
- **A mini window, A (recommended):** a toast at the foot of the mini window, over its page, with *Stop always* and ✕. It goes as a
  main window's does, and its Undo comes in the same place. It's new in mini windows, so it's the mock's question.
- **A mini window, B:** the main window's usual toast, in the window the page would go to. With no main window open, the row isn't used
  and the card comes instead, because *Always* opens nothing unseen.

## Private windows

- Peek from a private window's tab is kept in that window's map, never in Settings, and forgotten as the window closes
  (`forgetScope`), as a tab's is.
- A mini window is never private.

## Remove in Settings

- It takes the site's row back for every page: tabs, Peek and mini windows. Their next link asks again, with the box.
- A card that's showing when Remove is pressed stays as it is.
- Its Undo is in the last window you used, as today.
- A private window's rows were never listed, so Remove doesn't touch them.

## Code

- `browser.ts`: `privateScope` for floating pages (the opener's, or the target chord's); the toast for a mini window's page (A: the mini
  window; B: its target's window, or no row).
- `mini-window.ts` and `renderer/dialog`: the box on the mini card, and (A) a toast there.
- `ipc`: `dialog:appLink`'s `always`.
- `broker.ts`: no box and no row when the scope is unknown.

About 150 lines, more with A, and their tests.

## Tests

- **Units:**
  - the scope: Peek with and without an opener, from a private window's tab, a mini window, then each as a tab;
  - no box with an unknown scope;
  - a mini window's answer keeps the row;
  - (B) no main window, so no row is used.
- **E2E:**
  - Peek: tick the box, then a later click opens the app with the toast in Peek's window;
  - a mini window: the same, with the toast where the owner chose;
  - Remove in Settings, then Peek asks again;
  - a private window's Peek is gone when that window closes.
