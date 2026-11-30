# S20: threat checklist (before the design)

*#216, 2026-11-30. Every way letting an outside agent act in a tab you shared could go wrong, and the answer in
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
| **B** | **Unasked sends** | | |
| B1 | A click it makes sends data you didn't approve | The per-action lease's Fetch hold (action plus 1.5 s): a send waits for the *Send data* card | carries over (M2e lease, M2d card) |
| B2 | Text from elsewhere (another site's page, its own tabs, its context) typed into your signed-in app, then sent by the app without a click | Every `type` on a shared tab shows its exact text on a card first; a shared tab is always "elsewhere" | new in S20 (M2e's tainted-chat rule, always on) |
| B3 | The page sends later, after the lease, from what it typed | The typed-text card (B2) is the gate; what the page itself sends later without trusted input it could always send | stated limit (as M2e's) |
| B4 | The hold can't be armed (DevTools has the debugger, a detach) | The action is refused, never sent without the hold | carries over (M2e) |
| **C** | **Risky steps without a card** | | |
| C1 | Submit, pay, send, delete, sign out, sign up, sign in done without asking | The risky-step card every time, from `control-risk.ts`, unchanged | carries over (M2d) |
| C2 | A popup, file picker, passkey, download or clipboard the action set off | Caught for 6 s after each action and refused, noted to the agent | carries over (M2e catch) |
| C3 | Your vault, passwords or card fields | No ref for password, one-time-code or card fields; `type` refuses them; the vault never fills for an agent | carries over |
| **D** | **Your other tabs and your state** | | |
| D1 | It reads another tab of yours and carries it here | It reads only its own tabs and tabs you share; what it carries is caught by B2 | carries over (M1e), B2 |
| D2 | It wipes what you wrote in the shared tab | `type` replaces only after the text card (B2) names the field; a plain field's own undo brings yours back | carries over (M2e A3) |
| D3 | It acts where you can't see | Only while the tab is on screen and alone (the bar needs it); off screen the call waits and the bar says *Paused* when it's back | new in S20 |
| **E** | **Races** | | |
| E1 | You revoke while a step is in flight | `mayAct` checked again right before each input event; held requests fail as cancelled; cards come down | new in S20 (#219) |
| E2 | You type or click while it acts | Your input pauses it; its own input is told apart (`isAgentInput`) | carries over (M2c/M2e) |
| E3 | You reload or navigate while it acts | Taking the tab over: held requests fail, cards come down, acting paused until *Let … continue* | carries over (M2d G4) |
| E4 | A card answered after the page changed | Late answers match tab, page, ref and action; a stale one applies to nothing | carries over (M2c) |
| E5 | The share ends between a card's *Allow* and the step | Gate 1 runs again before the step's input (E1) | new in S20 |
| E6 | Two agents on one tab | One share per tab: sharing with another agent replaces the first, which ends its right to act (E1) | carries over (M1e) |
| **F** | **Fail-open paths** | | |
| F1 | The share's state and the scope disagree (a copy kept by the scope) | `mayAct` reads the share map itself at every check, never a copy | new in S20 |
| F2 | The release flag is off but a share has `act` | Acting tools refuse while `SHARED_ACTING_RELEASED` is off, whatever the share says | new in S20 |
| F3 | The bar can't show (a split, a minimized window) | No acting: gate 2 refuses | new in S20 |
| F4 | A card can't show (no window for the tab) | No card, no step: the gate's wait ends as *Don't* | carries over (M2c) |
| F5 | The agent disconnects mid-step | The share ends (`agentGone`), so E1's teardown runs | carries over (M1e), E1 |
| F6 | Chord quits or crashes mid-step | Shares are in memory: none survive; the lease dies with the process; nothing is resumed | carries over |

## Stated limits

- **B3**: an app that sends what's in its fields later, on its own, without a click (an autosave), sends what the agent
  typed after the text card's *Allow*. The card is the gate.
- **The page itself**: a shared tab's page runs as it always did; what it can do without the agent, it still can.
- **Extensions** in your chord see the agent's clicks as clicks, as they see yours.
