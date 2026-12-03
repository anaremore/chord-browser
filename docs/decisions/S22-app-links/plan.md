# S22: links that open an app

*2026-12-03 · [#712](https://github.com/anaremore/chord-browser/issues/712), 0.18.0 · a plan: nothing is built.*

**The question.** A link to another program (`zoommtg:`, `mailto:`, `slack:`) does nothing in Chord. How does Chord open it,
and never let a page open something the person didn't choose?

**In short.** Chord says no to Electron's request at once, always, and keeps its own record of what was asked. Its card asks
the person. If they choose *Open Zoom*, Chord opens the address itself. The look is the owner's, approved 2026-12-03.

What Electron gives is in [evidence.md](evidence.md). What could go wrong is in [threat-checklist.md](threat-checklist.md).

## The decision

- **Refused first, opened by Chord.** An answer kept for later still opens the link after its page has gone (measured). So
  the request is refused as it comes, and Chord opens the link after the click, only if the page that asked is still there.
  The page sees the same thing whatever happens.
- **Who asked is Chord's own finding.** Electron names the wrong site after a redirect. Chord follows each navigation's
  redirects and names the site that sent the person to the link.
- **A gesture is Chord's own finding too.** `popup-cap.ts` already hears the person's clicks and keys in a page and its
  frames, and never the assistant's. App links use the same.
- **The list of links never opened is Chord's,** in one file, with a reason for each.

## What the person sees

| | The card |
| --- | --- |
| An app has it | *Open Zoom?* with its icon, *zoom.us wants to open this app.*, the *Always* box (off), *Not now*, *Open Zoom* |
| No app has it | *No app opens this link*, with the site and the kind of link, and *OK* |
| On *Always* | none: it opens |
| Never opened, or too long | none: nothing happens, as today |

- The name shows at once. The icon comes when the system has it, and until then it's the app's first letter, as in the mock.
- *Always* is kept for one site (its origin), one kind of link and one app. Settings lists it with that site's permissions,
  and takes it back, with Undo.

## When it may ask

- **With a click or key** in that page in the last 5 s (Chromium's own measure): one ask for each.
- **Without one:** once, then not again in that tab until the person's next click or key there. A reload or a redirect
  doesn't give another: only the person does. So a join page works, and a page that reloads itself gets one card.
- **A frame from another site:** only with a click or key.
- **One card for a tab.** A newer request replaces none: it's dropped while a card is up.
- **Only the tab on screen** shows it. In the background it waits, and goes if the page does.

## Slices

1. **The rules,** no effects: which links, the address made safe, who asked (from the navigation events), the ask's limits.
   Table-driven units. About 400 lines.
2. **The card and the opening:** the broker, the popover card, *No app opens this link*, tabs and split panes, Peek and mini
   windows. `window.open` and `target="_blank"` (today `openFrom` refuses any address that isn't the web's before the request
   comes). E2E with a scheme of the test's own, on the three systems. About 700 lines.
3. **Always:** the record (a table of its own, a migration), Settings, private windows. About 400 lines.

Each is tier B. Slice 2 needs both reviewers, as it's what a page can reach.

## Not in this

- Chord as the app for `mailto:` or other kinds, and sites registering themselves (the issue says so).
- Pages that aren't on the web (`file:`, `data:`, an extension's own): refused, as today.
- Popup windows (Electron's own, for sign-ins): refused, as their permissions are today. They have no place for a card.

## For the owner

- **Mail links:** Chrome opens `mailto:` on a click without asking. The issue asks for it as for any app, with *Always* for
  each site. I'd follow the issue, and see whether it's a nuisance in use.
