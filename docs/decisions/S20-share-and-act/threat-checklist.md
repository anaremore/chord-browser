# S20: threat checklist (before the design)

*#216, 2026-11-30, revised the same day after Fable's design review (its new rows: A6–A7, D4, E7–E9, F7–F9) and its
re-check (E7, C2, D4, F9). Every way letting an outside agent act in a tab you shared could go wrong, and the answer in
`plan.md`. Each answer says where it comes from: **carries over** (M2c, M2d or M2e, unchanged), **new in S20**, or
**stated limit** (not closed, and said so). It reads M2d's defenses for agent tabs and M2e's for your tabs; the
difference that matters is that a shared tab is **yours** (your sign-ins, vault, extensions, half-written state) and the
one acting is an **outside** agent (its context holds whatever it read anywhere).*

| # | Threat | Answer | Source |
| --- | --- | --- | --- |
| **A** | **Acting without your say-so** | | |
| A1 | It acts in a tab you shared only to read | `mayAct` reads the live share's `act`, false for every share unless you chose *…and let it act* on its card; read-only shares answer `sharedReadOnly` | new in S20 |
| A2 | The choice outlives what you meant | `act` lives in the in-memory share only: never saved or synced, gone with the share, never offered again by default | new in S20 |
| A3 | It acts in another of your tabs | Refs name the shared tab (`s1…`); every other tab of yours stays `NOT_YOURS`; one share, one tab | carries over (M1e refs) |
| A4 | It walks your signed-in tab to a site you never shared | `navigate` to another site is refused on a shared tab; a page's own navigation off the site ends the share (`settle()`) | new in S20 (refusal); carries over (share keyed to its site) |
| A5 | It acts on a site you haven't let it act on | The site card on its first action there, per agent (`AgentAllowance.actSites`); sharing doesn't skip it | carries over (M2c gate) |
| A6 | The tab moves to other sign-ins (another chord's profile, `chord.profile`) and the agent acts as that account | The share keeps the profile it was made in; `settle()` ends it when that changes, and the move's toast says so (#546, read-only shares too) | new in S20 |
| A7 | A page or a tool raises the act card, or a stale one is answered | Only the menu, the command bar and the shared bar raise it; it's bound to tab, agent and site, applies only if all match and the tab is showing, and takes no input for `promptInputDelay` | new in S20 |
| **B** | **Unasked sends** | | |
| B1 | A click it makes sends data you didn't approve | The per-action lease's Fetch hold (action plus 1.5 s): a send waits for the *Send data* card | carries over (M2e lease, M2d card) |
| B2 | Text from elsewhere (another site's page, its own tabs, its context) typed into your signed-in app, then sent by the app without a click | Every `type` on a shared tab shows its exact text on a card first; a shared tab is always "elsewhere" | new in S20 (M2e's tainted-chat rule, always on) |
| B3 | The page sends later, after the lease, from what it typed | The typed-text card (B2) is the gate; what the page itself sends later without trusted input it could always send | stated limit (as M2e's) |
| B4 | The hold can't be armed (DevTools has the debugger, a detach) | The action is refused, never sent without the hold | carries over (M2e) |
| **C** | **Risky steps without a card** | | |
| C1 | Submit, pay, send, delete, sign out, sign up, sign in done without asking | The risky-step card every time, from `control-risk.ts`, unchanged | carries over (M2d) |
| C2 | A popup, file picker, passkey, download or clipboard the action set off | Caught for 6 s after each action and refused, noted to the agent; after a revoke too, until `AFTER_MS` after its last input or your own (SF-B) | new in S20 for agents (M2e's catch, the assistant's until now) |
| C3 | Your vault, passwords or card fields | No ref for password, one-time-code or card fields; `type` refuses them; the vault never fills for an agent | carries over |
| **D** | **Your other tabs and your state** | | |
| D1 | It reads another tab of yours and carries it here | It reads only its own tabs and tabs you share; what it carries is caught by B2 | carries over (M1e), B2 |
| D2 | It wipes what you wrote in the shared tab | `type` replaces only after the text card (B2) names the field; a plain field's own undo brings yours back | carries over (M2e A3) |
| D3 | It acts where you can't see | Only while the tab is showing in its window: on screen, alone, no Peek over it (the bar needs it); otherwise the call waits, and it's paused | new in S20 |
| D4 | It acts again after you took the tab, without your say | Any key or click of yours pauses it while `act` is on; only *Let … continue* on that tab's own bar lifts the pause (not leaving the tab, a reload, coming back on screen, Settings' `agents.continue` or another tab's bar; unlike an agent tab's, `agents/chords.ts:350`); paused, acting calls are refused and reads go on | new in S20 |
| **E** | **Races** | | |
| E1 | You revoke while a step is in flight | `mayAct` checked again right before each input event; held requests fail as cancelled; cards come down | new in S20 (#219) |
| E2 | You type or click while it acts | Your key or click (`usesTheTab` / `clicksTheTab`) pauses it; its own input is told apart (`isAgentInput`) | new in S20 (in your tab; M2c's rule in an agent's) |
| E3 | You reload or navigate while it acts | Taking the tab over: held requests fail, cards come down, acting paused until *Let … continue* | new in S20 (in your tab; M2d's G4 in an agent's) |
| E4 | A card answered after the page changed | Late answers match tab, page, ref and action; a stale one applies to nothing | carries over (M2c) |
| E5 | The share ends between a card's *Allow* and the step | Gate 1 runs again before the step's input (E1) | new in S20 |
| E6 | Two agents on one tab | One share per tab: sharing with another agent replaces the first (`share()` ends the other), which ends its right to act (E1) | carries over (M1e) |
| E7 | You revoke, and the page sends just after the agent's last click (inside the tail): it goes with no card, as the ended lease answers `'user'` | A revoke by *Stop sharing*, *Read only* or Stop drains the lease: `whose()` answers `'none'` until `TAIL_MS` after the agent's last input, or after the revoke when a step or a hold was under way then (SF-A), or until your own input; Stop's key in the page is never your input (NB1, #549 for the assistant); then it ends | new in S20 (Fable's B1, re-check) |
| E8 | The assistant and an agent act in one tab | One owner of the lease at a time: the other's acting answers that the tab is in use; the assistant's bar takes the place of the shared one (`shares.ts:133`); Stop stops both | new in S20 |
| E9 | A card for a shared tab shows in another window, or stays when the tab stops showing | Cards show in the tab's own window (`site-cards.ts`) and come down when it stops showing; *Show me* never pulls the tab forward | new in S20 |
| **F** | **Fail-open paths** | | |
| F1 | The share's state and the scope disagree (a copy kept by the scope) | `mayAct` reads the share map itself at every check, never a copy | new in S20 |
| F2 | The release flag is off but a share has `act` | Acting tools refuse while `SHARED_ACTING_RELEASED` is off, whatever the share says | new in S20 |
| F3 | The bar can't show (a split, a minimized window) | No acting: gate 2 refuses | new in S20 |
| F4 | A card can't show (no window for the tab) | No card, no step: the gate's wait ends as *Don't* | carries over (M2c) |
| F5 | The agent disconnects mid-step | The share ends (`agentGone`), so E1's teardown runs | carries over (M1e), E1 |
| F6 | Chord quits or crashes mid-step | Shares are in memory: none survive; the lease dies with the process; nothing is resumed | carries over |
| F7 | The right to act outlives what it was given for: a long-lived connection, *Allow until done* | *Allow until done* ends when acting ends; a live connection opened before is a stated limit; question 6 offers a lapse after quiet | new in S20 |
| F8 | A tab slept and made again keeps `act` | The share is keyed to the tab, not its page: a slept tab's share stays, and its `act` with it, but it's paused (D4) when it comes back, so it acts only after *Let … continue* | new in S20 |
| F9 | A same-site `navigate` or `back` that redirects to another site, or to http | Fails at the lease's own check (`lease.going`); the tab stays | new in S20 (M2e-2c asks on a leave; a shared tab refuses it) |

## Stated limits

- **B3**: an app that sends what's in its fields later, on its own, without a click (an autosave), sends what the agent
  typed after the text card's *Allow*. The card is the gate.
- **Showing isn't seeing**: a window covered by another, or on another desktop, still counts as showing.
- **M2e's, carried over** (in your tab, as for the assistant):
  - a live connection the page opened before (a WebSocket, a stream) isn't held;
  - a shared worker, and `fetchLater` or keepalive sends that go after the tail;
  - the frame typing race (a frame's own key handlers can see text before Chord's check of that frame);
  - a debugger that detaches mid-lease releases the requests it paused.
- **New**: an agent's click landing just before a key of yours moves the focus can send your key to where it clicked.
- **The page itself**: a shared tab's page runs as it always did; what it can do without the agent, it still can.
- **Extensions** in your chord see the agent's clicks as clicks, as they see yours.
