# M2d's follow-ups (#115): design and threat checklist

Follow-ups from the S18 M2d security pass (#112), under its stop rule: none blocks M2d. **Status:** designed after Argon's review (2026-11-26).

## 1. Favicons in agent tabs

**Today:** `TabManager.loadFavicon` (`apps/desktop/src/main/tabs.ts`) fetches the icon with the tab's session, cookies included. It's outside the Fetch hold and never asks `isNeverReadable`. The page picks the address, so it can send the agent session's cookies to any address, and ping a Never site.

**Design (Argon's B1):** in an agent's tab, use only the first candidate that is `data:` or the page's own origin. Fetch it with `session.fetch(url, { credentials: 'omit', redirect: 'error' })`: no cookies; a redirect fails to the default icon. Check Never before the fetch and after. Your own tabs are unchanged. (Spike: the default fetch and `include` sent the cookies; `omit` sent none.)

**SF2:** an icon that comes back after the page closed, or went to a Never site, keeps nothing.

## 2. `giveBackFocus` can hand the focus to a hidden page

**Today:** after an action, focus goes back to `before.page` with no check that it's still shown. If you switched tabs, a hidden page can take your typing unseen.

**Design (Argon's B2):** `focusToGiveBack` also takes whether `before.page` is still shown in its window, and the window's shown page:

| `before.page` | `now.page` | Focus goes to |
| --- | --- | --- |
| still shown | nothing, or the agent's tab | `before.page` |
| no longer shown | the agent's tab, or nothing | the window's shown page |
| any | a page of yours | left there |

"Shown" means the window's visible panes (`AppWindow`), never `contentView.children`, which holds parked views too. A page of yours closed during the action is never "still shown" (B1).

## 3. `window.print()` in an agent tab (PR 2)

**Today:** the page's `window.print()`, in any frame, opens the native dialog for a tab you can't see, and blocks its renderer.

**Spike:** a debugger script that defines a non-configurable `window.print` and wraps `Document.prototype.execCommand` (refusing `print` in any case) in every new document, `about:blank` frames included, kept the renderer answering in every case tried. Without the wrapper, `execCommand('print')` opens the dialog. `execCommand('copy')` still works.

**Design (Argon's B3):** the stub goes in `PAGE_LACKS` (`agent-scripts.ts`), before a page's scripts. Intrinsics are captured at install. Both functions are non-writable and non-configurable. `execCommand` coerces its first argument to a string once, refuses `print` in any case, and passes that same string on, so a `toString` can't slip past. Reports go through the preload's `page:agentHeld` (with `senderFrame`) by a rate-limited `CustomEvent`, not `Runtime.addBinding`, which `deep.ts`'s `Runtime.disable` drops.

**What PR 2 found:** another site's frame printing blocks its own renderer without the stub. With it, the renderer answers, and the agent hears the origin tried to print.

## 4. E2E: a keepalive POST held by a card, then the tab closed

**Result:** it passes. With the Send data card up for a `keepalive` POST to another site, closing the tab (the agent's `close_tab` or your ×) sent nothing in 2 s; the card went; the click answered *The user said no to this step*. This is a regression test. If something ever arrives, `sends.ts` fails the request (`Fetch.failRequest`) on close, before detaching.

**Teardown order (SF1):** `TabManager.destroy` fails what the hold holds (`failHeld`) before closing the page, while the debugger is attached. A crash fails what's held; a detach can't fail anything (Chromium resumes what it paused), so the cards come down and a late answer counts for nothing. **Invariant (#322):** Chord never calls `debugger.detach()` while `holding(contents)`; `invariants.test.ts` enforces it.

## 5. Reloading a crashed agent tab

**Today:** a reload you start loads the page before the hold is re-armed, so what it sends while loading goes out unheld.

**What PR 2 found (Electron 45.5):** this doesn't happen. The hold's debugger session and its new-document scripts survive the crash and carry over to the reloaded page. The agent's `navigate` on the crashed tab is refused before anything loads. Two E2Es guard both paths.

**Parts 2 and 3 (the planner's call):**
1. Every load goes through `TabManager`: reload, back, forward, the address bar, menus, *Try again*, and the agent's own `navigate` and `back`. A guard test lists the direct calls. Part 2 is #333's.
2. Your *Try again* or reload is a take-over (`takeOver`, `'user'`): the agent is paused. Once the new document commits, `AgentChords.whose()` gives the old page's requests `'none'`, so they're dropped.
3. The agent's refusal says the user is using the tab (`ACT_REFUSALS.crashed`), never that a DevTools window may be busy.

## Threat checklist

| # | Threat | Answer | Test |
| --- | --- | --- | --- |
| M1 | The favicon makes Chord send cookies to an address the page picks, or a redirect does | Agent tabs: first `data:` or own-origin icon; no credentials; no redirects; Never checked before and after | Unit: no fetch for another origin's or a Never icon; `credentials: 'omit'`, `redirect: 'error'`. E2E: a `localhost` icon, or an own-origin icon redirecting to it, never reached |
| M2 | Your typing goes to a hidden page after an action | Back only to a page still shown; else the shown page, never the agent's tab | Unit: `focusToGiveBack`'s table, each row |
| M3 | A print dialog opens for an agent's hidden tab | The stub in every new document, non-configurable; the command coerced once; reported through the preload | E2E (`agents-m2d.spec`): `print()` direct, after `delete`, in script-made, `srcdoc` and other-process frames; `execCommand('print')` in any case; a changing `toString`. The renderer answers; the agent hears it; `execCommand('copy')` works |
| M4 | A held send resumes when its tab closes or its debugger lets go | Failed before the page closes; on detach or crash, the cards answer no | E2E: a card in an action and one between actions, each closed by the agent and by you: nothing arrives. Unit: `destroy` fails held first; detach; crash; quit |
| M5 | A crashed agent tab's reload loads before it's held | Not built on Electron 45.5: the session survives the crash. Actions on a crashed tab are refused as stopped (`crashed`, or `crashedAfter` once input went in); every load goes through `TabManager` (#333) | E2E: after a crash, your Reload finds the hold's script in place, and the agent hears you're using the tab. Unit: a crash before the press says nothing was done; after the click or typed text, the step may have gone in |
