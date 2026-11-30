# S20: Share a tab and let an agent act in it (#215)

*Design for #216, 2026-11-30. Written against `main` at 5c199d90, where M2 owns `control/` and `agents/`; no code here. The
threat checklist (`threat-checklist.md`) came first and shapes every rule below; the owner's mock is
`mocks/share-and-act-216.html`. Fable reviews the design before #217–#219 start.*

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
- **You can see it.** It acts only while the tab is on screen, shown alone, with the blue bar and frame steady over it.
  Off screen, it waits.

## How you turn it on (#217)

Today sharing has no card: *Share with Codex* in the tab's menu (or the command bar) shares at once, read-only. That
stays. Acting is a separate, explicit step with a card, because it's a different kind of trust:

- **The entry:** the tab's menu gets *Share with Codex and let it act…* under *Share with Codex* (with several agents
  let in: *Share and let it act ▸*), and the command bar gets *Share this tab and let an agent act in it…*. On a tab
  already shared read-only, the shared bar gets *Let it act…*. Hidden where sharing is hidden (no agent let in, a private
  window, a *Never* site, an agent's own tab, a Chord page), and while the release flag is off.
- **The card** (the mock's section 1): *Let Codex act in this tab?* It names the tab's site, says what acting means in
  one line (*It can click, type and choose here. Submitting, paying, sending and signing in still ask you every time.*),
  and says how to stop (*Stop sharing in the blue bar ends it, or Ctrl+. / ⌘.*). Buttons *Cancel* and *Let it act*;
  *Cancel* is the default and Esc. No checkbox inside a share card: the act choice is the whole card, so it's never
  ticked by habit.
- **Where it lives:** `AgentShares`' in-memory `Share` gets `act: boolean` (false for every share made today). It's never
  saved, never synced, and gone when the share ends. Turning acting off without ending the share: the bar's
  *Read only* (the share stays, `act` goes false, and everything below for revoking applies to the right to act). Sharing
  the tab again, read-only, also turns acting off: `share()` writes a fresh share, and `act` starts false.
- **What the agent learns:** `list_tabs` marks the shared tab `may act` (or not), and a call to an acting tool on a
  read-only share still answers `ACT_REFUSALS.sharedReadOnly`, worded *That tab is shared with you to read. Ask the
  user to let you act in it.*

## Which gates apply on a shared tab (#218)

In order, at every acting call; the first that refuses answers, and nothing reaches the page.

1. **The share allows it:** the tab is shared with this agent now, with `act` on (`agents/scope.ts`' `mayAct` reads the
   share, not a copy). Re-checked right before each input event is sent (below, *Revoking*), not only when the call
   starts.
2. **You can see it:** the tab is on screen in a window, shown alone (not a split pane), the window not minimized; the
   agent bar can only show over a tab alone (`syncAgentBars`), so acting needs it. Off screen, the call answers *The user
   isn't looking at that tab. Wait, or ask them to show it.* and the bar shows *Paused: this tab isn't on screen* when it
   comes back. Not a refusal of the share: acting resumes when it's on screen again and the agent calls again.
3. **What's never offered**, as in the agent's own tab and the assistant's: Chord's pages, *Never* sites, private
   windows, password / one-time-code / card fields (no ref, `type` refuses), file inputs, frames of another site, raw
   CDP, script, cookies, the vault, settings. Plus, on a shared tab only: **no `navigate` to another site**. The share
   is keyed to its site (`siteOfUrl`), and leaving the site ends the share (today's `settle()`), so the agent can't walk
   your signed-in tab to a site you never shared. `navigate` and `back` within the site are allowed; a click that leaves
   the site is the page's own navigation, and ends the share as it does now.
4. **The site card**, as for the agent anywhere: the first action on the site asks (*Deny / Allow for now / Always on this
   site*, the last only for agents you always allow), kept in its `AgentAllowance.actSites`. Sharing the tab doesn't
   skip that card.
5. **The risky-step card**, every time: submit, pay, send, delete, sign out, sign up, sign in (*Show me / Don't / Allow*),
   from `control-risk.ts`, unchanged.
6. **What it types, shown first:** every `type` into a shared tab shows its exact text on a card before it goes in
   (*Type "…" into "Subject"?*), as the assistant's tainted chat does (M2e's `DuetChat.elsewhere`). An outside agent
   always carries text from elsewhere (its own tabs, your files, its context), so a shared tab is always "elsewhere".
   One card per `type`; never a blanket allow.
7. **The lease around each action** (`control/user-watch.ts`, as for the assistant): the Fetch hold on the shared tab's
   debugger for the action plus `TAIL_MS` (1.5 s), so a send the action causes waits for the *Send data* card
   (*Allow until done* for agents); and for `AFTER_MS` (6 s) the catch for file pickers, passkeys, popups, downloads
   and the clipboard, which are refused and noted to the agent. If the lease can't be armed (the debugger taken by
   DevTools, a detach), the action is refused, never sent without it.
8. **Your hand wins.** Your key, click or wheel in the tab pauses the agent (the bar: *Paused while you use this tab*,
   *Let Codex continue*), as in its own tab; the agent's own input is told apart by `control/input.ts`
   (`sendAgentInput` / `isAgentInput`). Your reload, back, forward or typed address counts as taking the tab over: what
   the lease held fails, cards come down, and acting is paused until you press *Let Codex continue*.

The blue frame and bar follow DESIGN.md's rules unchanged: on from the first acting call, steady (no flash per
action), until 45 s of quiet, Stop, *Read only*, the share ending, or you taking the tab. While the tab may act but
nothing is acting, the shared bar reads *Shared with Codex: it can read and act in this tab*, with *Read only* and
*Stop sharing*.

## Revoking the share stops acting (#219)

Anything that ends the share, or *Read only*, ends the right to act **in the same store change**:
*Stop sharing*, *Read only*, the menu or command bar, Stop (Ctrl+. / ⌘.), the tab closing, leaving its site, a *Never*
site, the window going private, the agent disconnecting, or Chord quitting.

- **No step after it:** `mayAct` is checked again immediately before each input event the act pipeline sends (the click's
  mouse down, each key), so a step in flight when you revoke sends nothing more. A `type` is one `insertText`, checked
  right before it.
- **What's held, released as cancelled:** the lease's held requests fail (`Fetch.failRequest`, as M2d's teardown), the
  catch ends, the lease ends (`endUserLease`), and every card up for that agent on that tab comes down unanswered.
- **The page left as you see it:** nothing is undone or reloaded. The bar and frame go at once.
- **The agent is told:** its call in flight answers *The user stopped sharing that tab* (or *stopped letting you act in
  that tab* for *Read only*), and later calls answer `NOT_SHARED` or `sharedReadOnly`.

## Slices

Each one PR, behind the existing `AGENT_ACTIONS_RELEASED` flag plus a new `SHARED_ACTING_RELEASED` (off until #219
merges):

1. **#217, the card and the state:** `Share.act`, the menu, command bar and bar entries, the card, *Read only*,
   `list_tabs`' `may act`, unit rows for the card's states and E2E sharing with and without it. Acting tools still
   refuse (the flag is off).
2. **#218, the gates:** `agentScope`'s `mayAct` for a share with `act`; the shared tab acted on through the your-tab
   `ActHost` (the lease) with the agent's cards; gates 2, 3 (cross-site `navigate`), 6; a gate table in unit rows; E2E
   on X11 and Wayland.
3. **#219, revoking:** the check before each input event, teardown of the lease and cards, the agent's answers; a
   seeded `*.sim.test.ts` revoking at every point of a task; E2E revoking mid-task. Turns the flag on.

## Open questions for the owner

Only look and user-visible scope; the technical design above is decided. They're in the mock, with the recommended
option first.

1. **How you turn it on:** a separate *…and let it act…* entry with its own card (recommended), the same share entry
   with a checkbox on a new share card, or only *Let it act…* on the shared bar.
2. **Typed text:** a card showing every `type`'s text first (recommended), or the text shown only in the bar as it types.
3. **Off screen:** acting waits while the tab is off screen (recommended), or it goes on in the background with the
   sidebar row's dot.
4. **The bar's words** while it may act and isn't acting: *Shared with Codex: it can read and act in this tab*
   (recommended), or *Codex can act in this tab*. The longer one is cut in a narrow window (the mock's section 2 shows it).
