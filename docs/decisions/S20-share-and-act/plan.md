# S20: Share a tab and let an agent act in it (#215)

*Design for #216, 2026-11-30, revised the same day after Fable's design review (B1–B3, should-fixes 1–7, nits; table at
the end). Written against `main` at 5c199d90, where M2 owns `control/` and `agents/`; no code here. The threat
checklist (`threat-checklist.md`) came first and shapes every rule below; the owner's mock is
`mocks/share-and-act-216.html`.*

## The question

S18 M1e lets you share one of your tabs with an outside agent (Claude Code, Codex, Antigravity) **to read**. M2 lets
agents act, but only in their own Agent-chord tabs; a shared tab answers `ACT_REFUSALS.sharedReadOnly`, as the owner
decided on 2026-11-22 (*Share and let it act is for later*). #215 is that later: you can let the agent you share a tab
with click and type in it, and stop it at any moment.

## What "share and let it act" means

- **One tab, one agent, your choice.** It's a share of one tab with one let-in agent, as today, plus a right to act there.
  You give it explicitly for that share (never by default, never remembered past the share), and it ends with the
  share. Read-only sharing stays exactly as it is.
- **Your tab, with your sign-ins.** The tab stays yours: in your chord, with your cookies, your vault, your
  extensions. So it's acted on the way the assistant acts on your tab (M2e), not the way an agent acts in its own
  (M2c/M2d): Chord's hold is a **lease per action**, never the agent tab's hold for the tab's whole life, because the
  page is yours and must keep working while nobody acts.
- **The agent's gates, unchanged.** Every acting tool goes through the one control layer (`control/`), with the same
  cards an agent gets in its own tab: the site card, the risky-step card, the *Send data* card. Nothing an agent
  can't do in its own tab becomes possible here; a few things it can do there are refused here (below).
- **Where you can see it.** It acts only while the tab is showing in its window: on screen, shown alone, no Peek over it,
  with the blue bar and frame over it. Otherwise it waits (a window covered by another, or on another desktop, still
  counts as showing: a stated limit).

## How you turn it on (#217)

Today sharing has no card: *Share with Codex* in the tab's menu (or the command bar) shares at once, read-only, and
choosing it again on a tab already shared with Codex stops sharing (`toggleShare` → `unshare`). That stays. Acting is
a separate, explicit step with a card, because it's a different kind of trust. **This departs from #215 and #217's "on
the share card"**: there is no share card today, and the owner picks the shape (question 1); #217's text is reworded
after that pick.

- **The entry:** the tab's menu gets *Share with Codex and let it act…* under *Share with Codex* (with several agents
  let in: *Share and let it act ▸*), and the command bar gets *Share this tab and let an agent act in it…*. On a tab
  already shared read-only, the shared bar gets *Let it act…*. Hidden where sharing is hidden (no agent let in, a private
  window, a *Never* site, an agent's own tab, a Chord page), and while `SHARED_ACTING_RELEASED` is off.
- **The card** (the mock's section 1): *Let Codex act in this tab?* It names the tab's site, says what acting means in
  one line (*It can click, type and choose here. Submitting, paying, sending and signing in still ask you every time.*),
  and says how to stop (*Stop in the blue bar, or Ctrl+. / ⌘., stops it; Read only or Stop sharing, while it isn't
  acting, ends its right to act*): the bars it shows while acting and paused have *Stop*, not *Stop sharing* (the mock's
  section 2). Buttons *Cancel* and *Let it act*;
  *Cancel* is the default and Esc. No checkbox inside a share card: the act choice is the whole card, so it's never
  ticked by habit.
- **The card is yours only (should-fix 3):** it's bound to the tab, the agent and the site it was raised for, and its
  *Let it act* applies only if all three still match and the tab is showing then; otherwise it does nothing and the card
  goes. It takes no click or key for `promptInputDelay` after it shows. No tool can raise it: only the menu, the command
  bar and the shared bar do.
- **Where it lives:** `AgentShares`' in-memory `Share` gets `act: boolean` (false for every share made today) and the
  `profileId` it was made in (#546, below). It's never saved, never synced, and gone when the share ends. *Read only* in
  the shared bar sets `act` false and keeps the share (everything in *Revoking* applies to the right to act).
- **What the agent learns, behind the flag:** with `SHARED_ACTING_RELEASED` on, `list_tabs` marks the shared tab
  `may act` (or not), and an acting tool on a read-only share answers *That tab is shared with you to read. Ask the
  user to let you act in it.* With the flag off, both stay as they are today.

## Which gates apply on a shared tab (#218)

In order, at every acting call; the first that refuses answers, and nothing reaches the page.

1. **The share allows it:** the tab is shared with this agent now, with `act` on, in the profile it was shared in
   (`agents/scope.ts`' `mayAct` reads the share map, never a copy). Checked again right before each input event is sent
   (*Revoking*), not only when the call starts.
2. **It's showing:** on screen in its window, shown alone (not a split pane), no Peek over it (the assistant's check,
   `assistant/service.ts:675`), the window not minimized; the agent bar can only show over a tab alone
   (`syncAgentBars`), so acting needs it. Otherwise the call answers *The user isn't looking at that tab. Wait, or ask
   them to show it.*, and the tab is **paused** (gate 8): it doesn't act again until you press *Let Codex continue*.
3. **What's never offered**, as in the agent's own tab and the assistant's: Chord's pages, *Never* sites, private
   windows, password / one-time-code / card fields (no ref, `type` refuses), file inputs, frames of another site, raw
   CDP, script, cookies, the vault, settings. Plus, on a shared tab only: **no `navigate` to another site**. The share is
   keyed to its site (`siteOfUrl`), and leaving the site ends it (`settle()`), so the agent can't walk your signed-in
   tab to a site you never shared. `navigate` and `back` within the site are allowed; one that redirects to another site,
   or from https to http, fails at the lease's own check (M2e-2c's `lease.going`) and the tab stays where it was
   (should-fix 4). A click that leaves the site is the page's own navigation, and ends the share as it does now.
4. **The site card**, as for the agent anywhere: the first action on the site asks (*Deny / Allow for now / Always on this
   site*, the last only for agents you always allow), kept in its `AgentAllowance.actSites`. Sharing the tab doesn't
   skip that card.
5. **The risky-step card**, every time: submit, pay, send, delete, sign out, sign up, sign in (*Show me / Don't / Allow*),
   from `control-risk.ts`, unchanged. Its *Show me* outlines the element and never brings the tab forward. That's a
   change: for an agent's own tab, *Show me* brings it forward today (`service.ts:197`); a shared tab must already be
   showing (gate 2), and pulling yours forward from elsewhere is what gate 2 refuses.
6. **What it types, shown first:** every `type` into a shared tab shows its exact text on a card before it goes in, as
   the assistant's tainted chat does (M2e's `DuetChat.elsewhere`). The card: *Type this into "Message"?*, the whole text
   in a box, *Codex wants to type this here. It isn't sent until you send it, or Codex asks to.*, and *Don't* (the
   default, Esc) and *Type it*. An outside agent
   always carries text from elsewhere (its own tabs, your files, its context), so a shared tab is always "elsewhere".
   One card per `type`; never a blanket allow. (Question 2 offers the owner a middle option.)
7. **The lease around each action** (`control/user-watch.ts`, as for the assistant): the Fetch hold on the shared tab's
   debugger for the action plus `TAIL_MS` (1.5 s), so a send the action causes waits for the *Send data* card
   (*Allow until done*, which ends when acting ends or pauses: should-fix 6, and the re-check's gate 7 nit); and for
   `AFTER_MS` (6 s) the catch for file pickers, passkeys, popups, downloads and the clipboard, which are refused and noted
   to the agent. If the lease can't be armed
   (the debugger taken by DevTools, a detach), the action is refused, never sent without it.
8. **Your hand wins, and the pause lasts (B3).** While `act` is on, any key or click of yours in the tab
   (`control/input.ts`' `usesTheTab` / `clicksTheTab`: not a wheel, not a modifier alone) pauses acting there; the
   agent's own input is told apart (`sendAgentInput` / `isAgentInput`). Your reload, back, forward or typed address is
   taking the tab over: what the lease held fails, cards come down, and it pauses. **Only *Let Codex continue* lifts the
   pause:** never leaving the tab, a reload, or the tab coming back on screen (unlike an agent's own tab, whose pause
   lifts on its own, `agents/chords.ts:350`; a shared tab's must not).
   **A key Chord takes for itself is never your input (NB1).** A reserved shortcut pressed in the page (Stop's
   Ctrl+. / ⌘. above all, which `keyboard.ts` handles as a second listener on the same event) isn't your input for the
   lease or the drain: `usesTheTab` leaves out Chord's reserved keys. Stop's key does what Stop does (*Revoking*); another
   reserved key may pause. The assistant has the same hole on main today (`userUsedTab` → `endUserLease` without an
   owner): #549.

**The pause and Stop (SF-C).**

- **The pause refuses acting tools only; reads go on.** While a shared tab is paused, `read_tab`, `tab_screenshot` and
  the other reads answer as usual, and an acting call answers at once (never held): *The user is using that tab, so
  you're paused there. Wait until they let you continue.* It's the share's own state (`Share.paused`), not
  `ControlAgent.pause` (`gate.ts:205`, `:222`), which holds every call on the tab, reads too, and lifts by itself when
  you leave the tab.
- **Only that tab's own bar lifts it:** its *Let Codex continue*. Settings' `agents.continue` and another tab's bar
  never do.
- **Stop stops the agent everywhere** (`ControlAgent.stop`, `gate.ts:404`: nothing runs until `resume`), as it does
  today. On a shared tab it also sets `act` false (question 5). The shared tab's bar then reads *Codex is stopped* with
  *Let Codex continue* and *Stop sharing* (the mock's section 5). *Let Codex continue* there resumes the agent (as
  Settings' does) and leaves the tab shared to read, so acting again needs *Let it act…*: one button never does both.

**Cards (should-fix 2):** every card for a shared tab (the act card, site, risky step, *Send data*, typed text) shows in
that tab's own window, never the one used last (`site-cards.ts:76`, `:119`), and comes down when the tab stops showing.

**The bar and the frame:** a shared tab's frame has its blue edge for as long as it's shared, as today (M1e), whether
it may act or not; acting changes the bar, not the frame. The bar reads *Shared with Codex: it can read and act in this
tab* (*Read only*, *Stop sharing*) while it may act and isn't acting; while it acts, the action's words and *Stop*, steady
until 45 s of quiet (DESIGN.md's rule, never a flash per action); while paused, with *Let Codex continue* and *Stop*,
one of: *Paused while you use this tab* (your key or click), *Paused: you reloaded this tab* (your reload, back, forward
or typed address), or *Codex waited while this tab wasn't showing* (gate 2). After *Read only*, it's the read-only bar
again (*Shared with Codex: it can read this tab*, *Let it act…*, *Stop sharing*), the frame's edge unchanged.
**Amber is new:** the paused bar is drawn amber so it reads as "waiting for you"; today an agent's paused bar is grey and
its working bar blue (`Agents.module.css:100-123`). Amber is for a shared tab's paused bar only, and is in the mock for
the owner to see.

## Revoking stops acting (#219)

Anything that ends the share, or the right to act, does so **in the same store change**: *Stop sharing*, *Read only*,
Stop (Ctrl+. / ⌘.: it stops every agent, and on a shared tab sets `act` false, so *Let it act…* afterwards is needed to
act again; should-fix 5), the menu or command bar, the tab closing, leaving its site, a *Never* site, the window going
private, **the tab's sign-ins changing** (moved to a chord with its own profile, or its chord's `chord.profile`
changing: the share ends, and the move's toast says so; #546, which closes it for read-only shares too), the agent
disconnecting, or Chord quitting.

- **No step after it:** `mayAct` is checked again immediately before each input event the act pipeline sends (the click's
  mouse down, each key), so a step in flight when you revoke sends nothing more. A `type` is one `insertText`, checked
  right before it.
- **The tail drains, it doesn't open (B1).** Today `release()` sets `lease.ended`, after which `whose()` answers
  `'user'`, so a send the page fires 50 ms after the agent's last click, after you revoke, would go with no card. A revoke
  by *Stop sharing*, *Read only* or Stop (never your own input in the page, which is yours; and Stop's key in the page is
  Stop, not your input: NB1) instead **drains** the lease: `whose()` answers `'none'` (the request fails) until
  `TAIL_MS` after the last input the agent sent; or, if a step was under way or anything was held at the revoke (a held
  request, a *Send data* card up), until `TAIL_MS` after the revoke (SF-A: so *Stop sharing* on a *Send data* card
  protects at least as much as *Don't*). Your own input in the tab ends the drain sooner. The catch (popups, downloads,
  passkeys, pickers, the clipboard) keeps refusing until `AFTER_MS` after the agent's last input, or until your own
  input (SF-B). Then the lease ends. #219's sim revokes at every point of that tail, and presses Stop's key in the page
  during it.
- **What's held, released as cancelled:** the lease's held requests fail (`Fetch.failRequest`, as M2d's teardown), the
  catch ends, and every card up for that agent on that tab comes down unanswered.
- **The page left as you see it:** nothing is undone or reloaded. The bar changes at once; after *Stop sharing* it and
  the frame's edge go.
- **The agent is told:** its call in flight answers *The user stopped sharing that tab* (or *stopped letting you act in
  that tab* for *Read only* and Stop), and later calls answer `NOT_SHARED` or `sharedReadOnly`.

## The assistant and an agent in one tab

The lease has one owner at a time. While the assistant acts in a tab you shared, the shared bar gives way to the
assistant's (`shares.ts:133`, so *Read only* isn't there meanwhile), and the agent's acting calls answer *The assistant
is acting in that tab. Wait.*; while the agent acts, the assistant's message answers that the tab is in use. Stop stops
both.

## Slices

Each one PR, behind the existing `AGENT_ACTIONS_RELEASED` flag plus a new `SHARED_ACTING_RELEASED` (off until #219
merges); #546 (the profile check) lands first, on its own:

1. **#217, the card and the state:** `Share.act` and `Share.profileId`, the menu, command bar and bar entries, the card
   (bound, delayed), *Read only*, `list_tabs`' `may act` behind the flag, unit rows for the card's states and E2E
   sharing with and without it. Acting tools still refuse (the flag is off).
2. **#218, the gates:** `agentScope`'s `mayAct` for a share with `act`; the shared tab acted on through the your-tab
   `ActHost` (the lease) with the agent's cards in the tab's window; gates 2, 3 (cross-site `navigate`), 6 and the
   lasting pause (8); a gate table in unit rows; E2E on X11 and Wayland.
3. **#219, revoking:** the check before each input event, the draining tail (SF-A's revoke-time end, SF-B's catch),
   teardown of the lease and cards, Stop setting `act` false, the agent's answers; a seeded `*.sim.test.ts` revoking at
   every point of a task, its tail included, with a row for Stop's key pressed in the page (never your input: NB1); E2E
   revoking mid-task. Turns the flag on.
4. **Docs:** DESIGN.md §7.17 (sharing and acting), the site's copy, and #217's text after the owner's pick.

## Open questions for the owner

Look and user-visible scope only; the technical design above is decided. They're in the mock, with the recommended
option first.

1. **How you turn it on** (this departs from #215/#217's "on the share card", as there is none today): a separate
   *…and let it act…* entry with its own card (recommended), one share entry that always opens a card with the option, or
   only *Let it act…* on the shared bar.
2. **Typed text:** a card for every `type` (recommended: it protects what you wrote and tells you what it's putting into
   your signed-in app; the cost is a card per field), a card only when it replaces text already in the field, or no card.
   The cost of either of the last two: text from another site can go into your signed-in app with nothing shown first.
3. **When the tab isn't showing:** it waits until you're back and press *Let Codex continue* (recommended). Going on in
   the background would mean no bar and no Stop in view while it acts in your signed-in tab.
4. **The bar's words while it may act:** the paused bar is the one you'll see most (*Paused while you use this tab*);
   while it may act and isn't acting, *Shared with Codex: it can read and act in this tab* (recommended), or *Codex can
   act in this tab* (shorter: the longer one is cut in a narrow window).
5. **What Stop does to a shared tab:** Stop stops the agent everywhere, as today. On the shared tab, it then keeps the
   share read-only (recommended), or it ends the share.
6. **Lapsing:** the right to act lapses after 30 minutes counted from the last action that went through (a refused or
   paused call doesn't count), and needs *Let it act…* again (recommended); or it lasts as long as the share. Lapsed, the
   bar reads *Read only: 30 min idle* (the mock's section 6), and the agent hears *The user's permission to act in that
   tab lapsed. Ask them to let you act again.*
7. **An off switch:** Settings → Agents gets *Let agents act in tabs you share* (on), so it can be turned off for every
   agent (recommended), or no switch.

## Review

| Item (Fable, 2026-11-30) | Where it's answered |
| --- | --- |
| B1: revoking opened the send hold (`whose()` → `'user'` after `release()`) | *Revoking*: the draining tail; threat E7 |
| B2: share and act survive a sign-in change (`moveToChord`, `chord.profile`) | `Share.profileId`, gate 1, *Revoking*; #546 for read-only shares too; threat A6 |
| B3: plan and mock disagreed on resume; the pause had no lifetime | gate 8: only *Let … continue* lifts it; the mock draws it; threat D4 |
| 1: "you can see it" overstated | *What it means*, gate 2 (Peek), a stated limit (covered window, another desktop) |
| 2: cards in the tab's window; *Show me* never pulls the tab | *Cards*; gate 5 |
| 3: the act card bound and delayed, no tool raises it | *How you turn it on* |
| 4: a same-site navigate redirecting off the site, https → http | gate 3 |
| 5: Stop and `act` | *Revoking*; question 5 |
| 6: *Allow until done* ends with acting | gate 7 |
| 7: M2e's stated limits | `threat-checklist.md`, *Stated limits* |
| Nits: gate 8's inputs, `toggleShare`, E2/E3/C2 marked new, the flag over the wording and `may act`, the frame and *Read only* in plan and mock, a docs slice | gate 8, *How you turn it on*, the checklist, *The bar and the frame*, slice 4 |
| Missing threat rows | A6–A7, D4, E7–E9, F7–F9 in the checklist |
| Owner questions | 1–7 above |

| Item (Fable's re-check, 2026-11-30) | Where it's answered |
| --- | --- |
| NB1: Stop's own key is your input, so it ends the drain | gate 8 (reserved keys never your input), the drain, slice 3's sim row; the assistant's hole is #549 |
| SF-A: drain until `TAIL_MS` after the revoke when a step or a hold is under way | *Revoking*: the drain; threat E7 |
| SF-B: the catch after a revoke | *Revoking*: the drain; threat C2 |
| SF-C: the pause and Stop | *The pause and Stop*; the mock's sections 2 and 5 |
| Plan and mock: the paused wordings, amber, the act card's *Stop*, the typed-text card | *The bar and the frame*, *How you turn it on*, gate 6 |
| SF-D: Q2's cost, Q5's Stop everywhere, Q6's clock | questions 2, 5, 6 (plan and mock) |
| Nits: F9, gate 7's pause, Q6/Q7 drawn, *Show me* | threat F9, gate 7, the mock's section 6, gate 5 |
