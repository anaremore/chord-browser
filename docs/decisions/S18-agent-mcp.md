# S18: agents use Chord through Chord's own MCP server

Outside agents (Claude Code, Codex, Antigravity) and the assistant use Chord through `chord mcp`, Chord's own executable. This record holds the decisions and what was checked: the M0 spike and M1 (read), M2 (acting), the threat checklist for acting in your own tab (M2e), and the *as built* notes. Later slices have their own folders: `docs/decisions/S18-m2g-timed-pages/` and `docs/decisions/S18-m2g2-efficiency/`.

**Status.** The M0 spike passed on Windows 11 with Claude Code 2.1.328, end to end. Codex 0.160.1 connects and lists tools; no live turn ran. Agents are on in release builds since 0.14.0 (`AGENTS_RELEASED` in `packages/core/src/agent-tools.ts`). Acting for outside agents is on from M2d (`AGENT_ACTIONS_RELEASED`). The assistant's acting is on from M2e-2c (`ASSISTANT_ACTING_RELEASED`).

**Decision (for M1):**

- **Transport.** The running Chord opens no port. It serves a local endpoint: a named pipe with a random name on Windows, or a Unix socket in a new 0700 folder on macOS and Linux (`$XDG_RUNTIME_DIR`, the per-user `$TMPDIR`, or `$XDG_RUNTIME_DIR/app/$FLATPAK_ID/` under Flatpak). The name and a random 32-byte token go in `<userData>/agent-endpoint.json`. A connection must send the token first. Until it does, Chord writes nothing, and it hangs up after 2 s.
- **`chord mcp`.** It's Chord's own executable, branching on argv first thing. The `runAsNode` fuse stays off, and Chord ships no other runtime. The branch is a stateless relay. It answers `initialize` and `tools/list` itself, and connects to Chord only on the first `tools/call`.
- **Chord not running.** `chord mcp` never starts Chord. A call answers *Chord isn't open. Ask the user to open Chord, then call this tool again.* The next call tries again.
- **Approvals** block inside `tools/call` for at most 45 s, then answer *Waiting for the user…* while the card stays up (Codex times out at 60 s). A whole call answers within `CALL_WAIT_MS` (50 s); see *#143*.
- **The connect card** names the client by its self-reported `clientInfo.title`. The program that started `chord mcp` is a hint, never proof (§3).

## Evidence (2026-11-19, Windows 11 Pro 26300, Node 24.19.0, Electron 45.3.2)

The spike printed protocol shapes, tool traffic and environment variable names only. It opened no credential file. Real-client runs used a cheap model, an empty folder and a throwaway profile.

### 1. Transport

- libuv's default pipe DACL gives Everyone *read*. Read opens an instance but can't write, so it can't send the token. Each client gets its own instance.
- **The window before the DACL is tightened (M1b).** Chord tightens it with `window-owner.exe restrict-pipe` (SYSTEM and the user; network denied; source `apps/desktop/build/win/window-owner.cs`) on the **first connection**, not at launch, because Agents on costs one pipe and one file at launch. The window is accepted: read can't write, Chord writes nothing before a valid hello, and the token (32 random bytes in a 0600 file, compared in constant time) is the real gate.
- On Windows, `%LOCALAPPDATA%`'s ACL includes `CodexSandboxUsers:(RX)`, so Codex's sandbox can read the token file. It still can't write to the pipe. **On Windows, the pipe's owner-only write is the lock, and the token is the second one.** M1 never passes `writableAll`.
- Linux: the socket folder is `drwx------`. Another user gets `EACCES`.
- Each profile has its own lock and endpoint file. `chord mcp --user-data-dir=<path>` finds another's. The `mcp` branch never takes the single-instance lock and uses its own fixed `userData` folder.

### 2. `chord mcp` as Chord's own executable

- `ELECTRON_RUN_AS_NODE` does nothing to a packaged Chord (`electron-builder.config.ts` keeps the fuse off).
- Windows: `process.stdin` is a stub; read fd 0 with `new net.Socket({ fd: 0 })`. Electron writes a stray `\r\n` to stdout before app code runs. Both clients skip it; re-check per release.
- ESM: `await app.whenReady()` at top level never resolves. Use `.then`.
- Start-up to `initialize`: 124 ms (Electron, quiet) against 67 ms in plain Node. Memory: 169 MB by default; 69 MB with one process and the GPU switches (`disable-gpu`, `in-process-gpu`, `enable-features=NetworkServiceInProcess2`, `disable-gpu-shader-disk-cache`).
- No window and no `ready` handler (macOS calls `app.dock.hide()`). With no display, `--ozone-platform=headless` must be on argv.
- Setup lines (Settings shows `app.getPath('exe')`): `Chord.exe mcp` (per-user NSIS); `/Applications/Chord.app/Contents/MacOS/Chord mcp`; `chord --ozone-platform=headless mcp` (deb, rpm); `$APPIMAGE`; `flatpak run io.github.anaremore.chord-browser mcp`.
- A separate native bridge would avoid these notes for a few MB and one more signed binary per OS. Not built. Revisit if 69 MB per agent session matters.

### 3. Identifying the client

- Claude Code 2.1.328 sends `{name: "claude-code", title: "Claude Code"}`; its parent is `claude.exe` ← the shell. Codex 0.160.1 sends `{name: "codex-mcp-client", title: "Codex"}`; its parent is `codex.exe` ← `node.exe` ← the shell. Codex's bridge gets only an allowlist of environment variables.
- **The parent is a hint, never an identity.** It comes from the user's own processes. Any program can start `chord mcp` with any `clientInfo`, folder or file name, and can skip the bridge. So the card says only *"Claude Code" wants to use Chord* and *Started by claude.exe in <folder>*, never a verified badge. *Always allow* is keyed on the reported name and the parent's path, and Settings → Agents calls it a convenience, not a lock. What protects the user: every new connection asks, agents work in their own tabs, and the never-offered list holds.
- Elicitation (both clients offer it) is never used for approvals.

### 4. Real clients

- `claude mcp add chord -- <exe> mcp` works (project scope writes the project's `.mcp.json`). One `haiku` turn listed all 7 tools, read a page and answered in 5.9 s. A 75 s approval completed. *Waiting* made the model retry once, then tell the user to answer the card. *Denied* made it stop using Chord.
- Codex: a tool call and its 60 s `tool_timeout_sec` are not yet checked live.

## 5. M1's tools

These sit on the assistant's tool layer (`ASSISTANT_TOOLS`, `pageResult`, the never-readable list), reused, not forked. An agent sees only its own Agent chord's tabs and the tabs shared with it. `tab_id`s are opaque refs (`a1`, `s1`), never Chord's ids.

| Tool | Args | Returns |
|---|---|---|
| `list_tabs` | none | `[{tab_id, title, site, shared, loading}]` |
| `open_tab` | `url` (http/https, ≤ 2048) | `{tab_id, url, title}` after load (≤ 30 s) |
| `read_tab` | `tab_id`, `start?`, `length?` (≤ 40,000) | `pageResult` JSON (`trust: "untrusted"`) |
| `tab_screenshot` | `tab_id` | an image |
| `read_form` | `tab_id` | fields, never values |
| `page_diagnostics` | `tab_id` | console errors, failed requests |
| `close_tab` | `tab_id` | `Closed.` |

- Left out: `propose_fill` (M2), and history and archive search (other chords' history is never offered).
- Reads carry `readOnlyHint: true`. The server's instructions say page text is untrusted data.
- **Never offered:** passwords and the vault, cookies and storage, script, Settings, extensions, other chords' history.

**Refusals.** Each is a normal result with `isError: true` and one sentence, so the model tells the user instead of retrying:

| Case | Text |
|---|---|
| Waiting | *Waiting for the user to allow this in Chord. Ask them to answer the card at the top of the Chord window, then call this tool again.* |
| Denied | *The user denied this connection in Chord. Stop using Chord's tools and tell the user.* |
| Stopped (Stop, Ctrl+. / ⌘.) | *The user stopped you in Chord. Don't call Chord's tools again until the user asks you to.* |
| Paused (the user is typing in the agent's tab) | Calls on that tab wait under the 45 s rule until the user leaves it. |
| Chord not open, or quit mid-call | *Chord isn't open. Ask the user to open Chord, then call this tool again.* |

## M2: plan

Approved by the owner on 2026-11-22. Settled: elements, not pixels; the three approvals; Stop and pause; the never-offered list; one shared control layer; the peer PID. *M2: settled so far* is the as-built notes below (M2a to M2e-2).

Outside agents and the assistant gain **click, type and press a key** on a page, plus cheap neighbors. They act on elements from an accessibility snapshot, never on pixel positions. Each tool goes through the shared control layer (`apps/desktop/src/main/control/`), so both callers get the same tools, gate and cards.

### Tools and schemas

Core's `CONTROL_TOOLS` holds the tools with a gate level (`ControlTier`: `read`, `act`, `risky`). Every action takes `tab_id` and a `ref` from that tab's latest snapshot. None takes a coordinate, a selector or script.

| Tool | Args | Level |
|---|---|---|
| `snapshot` | `tab_id`, `start?` | `read` |
| `click` | `tab_id`, `ref` | `act`, or `risky` by the element |
| `type` | `tab_id`, `ref`, `text` (≤ 5,000), `replace?` (default true), `submit?` (default false) | `act`; `risky` with `submit` when the submit is |
| `press_key` | `tab_id`, `key` (from the list below) | `act`, or `risky` by key and focus |
| `select_option` | `tab_id`, `ref`, `option` (the choice's label) | `act` |
| `hover` | `tab_id`, `ref` | `act` |
| `navigate` | `tab_id`, `url` (http/https, ≤ 2,048) | none: own tabs only, as `open_tab` |
| `back` | `tab_id` | none: own tabs only |

- **`snapshot` is a new tool, not an extended `read_tab`.** A model that only reads shouldn't pay for refs.
- **`select_option`** reuses the fill's select writer (set the choice, then `input` and `change`), because a native popup is out of trusted input's reach. **`hover`** is click's path without the button.
- **An action returns** `{ok: true, page_id, navigated, url, title, notes?}` after the page settles: a navigation's load (at most 10 s), or up to 500 ms of quiet. `navigated: true` adds *Call snapshot again before using refs from before.* Actions return no fresh snapshot; it costs up to 40,000 characters.
- **`press_key`'s keys:** `Enter`, `Tab`, `Shift+Tab`, `Escape`, `Backspace`, `Delete`, `Space`, the arrows, `Home`, `End`, `PageUp`, `PageDown`. Nothing else: no letters (web apps' shortcuts), no Ctrl, Alt, ⌘ or function keys. Text goes through `type`.

### The snapshot and its refs

- **The outline** is the main frame's accessibility tree in indented text (`- link "Home" [ref=e1]`), built in the isolated world (4400) with forms' labels and visibility. Open shadow roots are walked. Frames are listed by title, not entered (M2g). It's not the debugger's accessibility tree, which is slow, needs the debugger, and has node ids a changing page can't hold.
- **Only what can be acted on gets a ref:** links, buttons, text fields, contenteditable, checkboxes, radios, selects, switches, tabs, menu items, options, `summary`, and pointer-cursor elements with no ref'd ancestor.
- **States, never values.** `[checked]`, `[disabled]`, `[empty]` or `[filled]` for text fields, a select's choice by label. A password or one-time-code field has no ref and says *sign in yourself*.
- **Bounds:** 20,000 elements and 150 ms of looking, 2,000 refs, names cut at 120 characters, ranges of 40,000 characters.
- **Refs** are `e<n>`, counted per tab and never reused. A ref is good only from the tab's **latest snapshot**, on the same page (`page_id`). A new snapshot, a main-frame navigation or closing the tab makes older refs stale. Each action checks its ref again from the element as it is now.

### How an action is sent

**Trusted input through `webContents.sendInputEvent`,** at the element's center:

1. Resolve the ref in the isolated world and check it.
2. Scroll it into view (`block: 'center'`) and read its box, clipped to the viewport.
3. Hit-test the center through open shadow roots. If covered, try the other quarters; then refuse as *covered*, naming the cover.
4. Send the point in view coordinates (CSS px × zoom): `mouseMove`, `mouseDown`, `mouseUp`. `type` clicks to focus, selects the old text when `replace`, then calls `webContents.insertText(text)`: one trusted insertion, any language, no keystroke, so no shortcut fires. `press_key` sends `keyDown` and `keyUp`.
5. Show it (the outline and the bar), then wait for the page to settle.

Events dispatched from the isolated world are `isTrusted: false`. The debugger's `Input.dispatchMouseEvent` is trusted too, but holds the debugger for each action, so it's the fallback only. Raw CDP is never exposed.

**Your hands, not a script's.** `sendInputEvent` goes through the path of your own keys and clicks. So three listeners must tell it apart: the pause (a key in an agent's tab pauses it), `USER_MS` (a tab you take to a *Never* site becomes yours), and the shortcuts in `apps/desktop/src/main/keyboard.ts`. They use `isAgentInput` (M2a).

### What counts as risky

Every action is classified **before it's sent**, in core (`packages/core/src/control-risk.ts`, `classifyStep`), as a pure function of what the isolated world sees: role, tag, type, name, link address, and form method, search-ness, address and fields. The result is `act` (asks once per site), `risky` (asks every time) with a *why*, or `refused`. Generous on purpose. Words match whole words, case-insensitively, US English first; other languages fall back on structure.

| The action | Class |
|---|---|
| A link whose name has no risky word | act |
| *Pay*, *Buy*, *Purchase*, *Place order*, *Checkout*, *Donate*, *Subscribe*, *Book*, *Reserve* | risky · pay |
| *Send*, *Post*, *Publish*, *Reply*, *Share*, *Submit* | risky · send or submit |
| *Delete*, *Remove*, *Discard*, *Unsubscribe*, *Revoke* | risky · delete |
| *Sign out*, *Log out* | risky · sign out |
| *Sign up*, *Create account*, *Register*, *Accept*, *Agree* | risky · sign up |
| A submit button, or a form's submit | risky · submit, or the stronger why its form gives. A search form is act |
| A form with a payment field; a form with a password field | risky · pay; risky · sign in |
| `type` with `submit`, or Enter in a form's field | as the form's submit; a field in no form is risky · send |
| Enter in a text area or contenteditable; `Delete` or `Backspace` outside a field | risky · send; risky · delete |
| Other keys; `type` into a text field; `select_option`; `hover`; checkboxes and radios | act |
| `type` into a password, one-time-code or card field | refused: *Chord never lets agents type passwords, codes or card numbers. Ask the user to fill it.* |
| A file field | refused: *Agents can't pick files.* |
| Inside a frame; a *Never* site, a Chord page, a private window | refused |

The table's unit test is `packages/core/test/control-risk.test.ts`.

### The cards

- **Site card** (the first action on each site, by registrable domain): ✳ *Let Claude Code click and type on shop.example?* · *It wants to click “Start a return”.* · *It still asks before it submits, pays, sends or deletes anything.* · **Deny** · **Allow for now** · **Always on this site**. *Always* is kept in `AgentAllowance.actSites` (at most 100) and offered only to an agent you always allow. Deny refuses the agent's other actions there until it reconnects.
- **Risky-step card** (every time, never remembered): ✳ *Place the order on shop.example?* (the title is the why) · *Claude Code is about to click “Place order”.* · the field labels of a form, never values · **Show me** (outlines the element, card stays up) · **Don't** · **Allow** (red for pay and delete).
- **The agent's own words never appear on a card.** Text from the page is quoted, cut to 60 characters, and goes through `plain()`.
- **What *waiting* means.** A call waits 45 s on its card (`CONTROL_WAIT_MS`), then answers *waiting*. A late *Allow* counts for that same step only (tab, page id, ref and action, within 2 minutes), and never runs the action by itself: the agent calls again, and the step is classified again. A *Send data* card is never re-run.

### While it acts

- **The bar** says what it's doing, with Stop: *Claude Code is clicking “Start a return”*, *pressing Enter*, *going to shop.example/returns*. Each wording lasts at least 600 ms.
- **The element** is outlined in the agents' blue for 1.2 s, with the Web Animations API from the isolated world. The input never waits for it.
- **A key or click of yours in the tab pauses it.** The agent's own input never does.

### The assistant's side

The assistant gets the same tools, behind the same gate, on **only the tab on screen in the window the message came from**. It never acts in a private window, a chord where it's off, a *Never* site or a Chord page. Its instructions say to act only when your message asks. Its cards are inline in the chat, and its activity rows fold consecutive actions on one page.

### Your hand on an agent's tab (the owner, 2026-11-23)

You can always close or reload an agent's tab. **Close:** the agent hears *That tab is closed*, and held cards for it drop. **Reload** (or back, forward, an address) is you taking over: the agent is paused (*The user reloaded this tab.*), its refs go stale, and its held sends fail.

### Never offered (checked in main, every call)

- No tool for: script in a page, cookies and storage, the vault, Settings, extensions, raw CDP, network mocking, files.
- No element of: a password, one-time-code or payment-card field, a file field, a frame's inside (M2g), or Chord's own UI. Input goes to the page's WebContents only.
- No key beyond the list. No address but http(s) for `navigate`: never a *Never* site, `chord://`, `javascript:`, `data:` or `file:`.
- No vault in agents' tabs (no autofill, no save prompt), and no permission (camera, location) there.
- No acting on shared tabs (the owner's answer 2, 2026-11-22): a tab you share stays read-only.

### Who's calling (peer PID)

Chord finds the connecting process itself instead of trusting the hello's `parentPid`: `GetNamedPipeClientProcessId` (through `window-owner.exe pipe-clients`) on Windows, `SO_PEERCRED` on Linux, `LOCAL_PEERPID` on macOS. The parent chain and *Started by* come from that PID. If the lookup fails, the card says *Started in ~/folder.* (no program) and offers no *Always allow*. The parent stays a hint (§3).

### WebMCP (later)

The owner, 2026-11-21: make M2 WebMCP-ready, and pass sites' own tools through later. **Not in M2:** no WebMCP feature flag, no shim in a page's main world. Site tools will come behind fixed meta-tools (`list_page_tools`, `call_page_tool`), never by changing `tools/list`, which clients cache. Site tools are untrusted, and a page's hints never lower the bar.

## M2e: threat checklist (before the design)

*Planning thread, 2026-11-23, revised 2026-11-24 after Neon's design review. The owner's process (2026-11-24): every way acting from the assistant could go wrong, and M2e's answer to each, before any design.*

**What's different about your tabs.** M2c and M2d harden an *agent's* tab: Chord made it, its page is untrusted, and a card let the agent in. M2e acts in **your** tab, and three things change:

1. **The page already has your sign-ins**: your chord, your vault, your extensions, and it can send what it likes to its own site. What the assistant adds is what a page can't do alone: **trusted input** (with the user activation that opens popups, pickers and passkey prompts), **reach to other sites**, **data from outside the page** (other tabs, history, earlier turns), and **your intent, borrowed**. Two holes stay (Neon's S1): a hostile page can't send another tab's data until the assistant types it in (B3, C4–C6 matter then), and an honest app full of other people's content never sends a change without trusted input, so an injected click is what C4–C6 can't see.
2. **The tab has state you care about:** a half-written email, a filled form, a hand of cards.
3. **You're right there:** typing, switching tabs, closing the one it works in.

Each item says where its answer comes from: **carries over** (M2c or M2d), **new in M2e**, or **stated limit** (not closed, and said so).

**A. Acting on your signed-in tab**

- **A1. A tab you didn't mean.** It acts only in *the message's tab*: the tab on screen in the window the message came from, when the message was sent (a queued message or a retry keeps its own), and only while it's still shown alone. Once it's off screen for any reason, acting ends **for the rest of that message**: *The user switched away from that tab. Stop, and tell them what's left.* Never a private window, a chord where the assistant is off, a *Never* site, a Chord page, Peek, an agent's tab, or with *Nothing* or *Click and type on pages* off. A split is refused: *Acting works on a tab shown alone.* *New.*
- **A2. A site you didn't mean.** The first action on each site in a chat asks (the inline site card). *Always on this site* is kept in `settings.assistant.actSites`. *Carries over.*
- **A3. It wipes what you wrote.** `type` replaces a field's text by default, and the row says *Replaced the text in “Subject”*. In a plain field the text goes in by `insertText`, so Ctrl+Z / ⌘Z brings yours back. Date, time, `select_option` and rich editors don't undo that way (S3). The instructions say to add to a filled field unless asked to replace it. The `values` check *carries over.* *New.*
- **A4. Your password vault** (Neon's B2). Focusing a username field opens the vault's menu, and while it's open `guardKeys` takes Enter and arrows with no `isAgentInput` check. So `PasswordAssist` ignores agent input, and stays shut while the assistant acts in that tab. Password, code and card fields have no ref. *New*, with E2E rows both ways.
- **A5. Your extensions** run as always. What they put in the page is in a closed shadow root (refused) or a `chrome-extension://` frame (no refs). *Carries over.*
- **A6. Trusted input opens things a script can't.** A click gives the page user activation for 5 s. Main's **after-window** is 6 s from the action's last input (`AFTER_MS`), and ends at once on your own input (F2). During the action and its after-window, in that tab:
  - *File pickers* are intercepted (`Page.setInterceptFileChooserDialog`) and never shown; the result says so.
  - *Passkeys* (Neon's B1, confirmed): WebAuthn `get` and `create` are refused before any system prompt, with `WebAuthn.enable({enableUI: false})` on the page and its frames (the spike). Where a platform's prompt can't be stopped, the chat says *The page asked for a passkey after the assistant's click. Cancel it unless you meant to sign in.*
  - *PaymentRequest and FedCM* (Neon's B1). Not assumed to work in Electron until checked: the spike checked them (below).
  - *Popups* (Neon's B5, confirmed). Nothing it opens is opened: no window, no new tab in front or behind, no other scheme. The chat says *The page tried to open … in a new tab or window; it wasn't opened.* A background tab would load with no lease of its own, so it's denied. Leaving the site asks every time.
  - *Page dialogs* (Neon's B4). The lease watches `Page.javascriptDialogOpening`. Electron 45 answers them at once in a tab of yours, so the result says what was answered, and the action isn't ended by one.
  - *`beforeunload`:* never prevented during the window, so a page with unsaved changes stays put. The action says *The page has unsaved changes, so it stayed. Ask the user.*
  - *The clipboard* (gap 5): clipboard read and sanitized write are refused. Chord keeps the clipboard's text from the action's start and, if it changed without your input, puts it back and says so.
  - *Other programs* (gap 6): a link to `mailto:`, `vscode:` or any scheme handed to the system is refused: *That link opens another program. Ask the user to click it.*
  - *Downloads* (gap 7): asked inline first (*Save invoice.pdf from shop.example?*), and held until then.
  - *Printing* (gap 9): `window.print()` shows the system's dialog, which does nothing without you. *Stated limit*, said in the chat.
  - *Permissions* (camera, location) ask in Chord's prompt, which the assistant's input never reaches. *Carries over.*

**B. Prompt injection**

- **B1. Something it read tells it to act.** Not only the message's tab: another tab read this turn, a PDF, a pasted image, history, the archive, an imported chat (gap 1). Text from any of them is data, never instructions (§11.4's wrapping, *carries over*). Acting happens only inside a turn your message started, on that message's tab (A1).
- **B2. A step you didn't ask for.** Risky steps ask every time, and the card shows only what Chord sees. *Carries over.* Judging a step from context is *Risk from context* (below).
- **B3. Your data carried out** (Neon's B7). Three channels:
  - *An address.* `navigate` to another site asks every time, with the whole address (the owner's answer 2). A same-site `navigate` or `back` that redirects to another site (an open redirect) is held at the redirect and asks the same card (B7a).
  - *Typing it in.* The page's `input` handler sees each character, and can send it by an image, a fetch after the window, a worker, `fetchLater` or a WebSocket, none of which the send hold sees. So the *Send data* card is **not** a guard here. **The guard is a tainted chat** (B7b; the owner's answer 6): once the chat has read anything but the message's tab (another tab, history, the archive, a PDF elsewhere, an attachment), every `type` asks first, showing the exact text: *Type this in “Search”?* · the text · **Allow** · **Don't**. Never remembered. A chat that has only read the tab it acts on asks nothing more. *New.*
  - *A link the page offers.* Following it is reading. *Carries over.*
- **B4. Names that mislead.** Visible text counts too, and the step is described again after the card and before input. *Carries over.*
- **B5. Floods of cards.** A *No* holds for the chat on that site; three *Send data* cards an action; step cards never coalesce. *Carries over.*

**C. Sends without a card**

- **C1. An action sends what the classifier didn't name.** From just before its input until the page settles and 1.5 s after (`TAIL_MS`), the tab's requests pass through `Fetch`, in the page and in frames of other processes. GET and HEAD go, reports drop, and anything else is held for *Send data*. A body makes a request a send whatever its method, OPTIONS included. *Carries over.*
- **C2. Between actions** nothing is held: your page's own sends are yours. *New.* The honest cost: a save debounced past 1.5 s, set off by the assistant's typing, goes unasked (S1's second hole).
- **C3. The site's service worker** is bypassed (`Network.setBypassServiceWorker`) during the watch and **always** restored when it ends, whatever ended it (Neon's S3).
- **C4. Workers the page already runs, shared workers, cross-tab channels** (`BroadcastChannel`, storage events, the Reporting API; gap 10). *Stated limit* (the owner's answer 4).
- **C5. `fetchLater` and keepalive sends after the window.** *Stated limit.*
- **C6. Live connections** (WebSocket, WebRTC, WebTransport). *Stated limit.* A card table over a WebSocket is guarded by the site card and the classifier alone.

**D. Risky steps**

- **D1.** The classifier, the step card, *Show me*, the re-description and *Don't* *carry over*, inline.
- **D2. Waiting.** The assistant's cards wait as long as it takes, except what holds the page's requests (*Send data*, a download): 45 s, then dropped (*Not answered in time, so nothing was sent*). *New.*
- **D3. Game moves aren't payments** (the owner, 2026-11-24). *Fold*, *Call*, *Raise*, *Bet*, *Wager* and *All in* are ordinary clicks. Real payments ask through the pay words and payment-card fields. *Carries over.*

**E. Teardown, crash, navigation, frames**

- **E1. You close the tab mid-action.** The action ends (*That tab is closed.*), its cards come down, what's held fails, and the lease is released. *New.*
- **E2. You reload, go back or forward, or type an address.** You taking over (F1). *New.*
- **E3. The renderer crashes.** The action ends, and nothing reloads it. *Carries over.*
- **E4. The page navigates during an action.** The page id check, and a document to a delete or sign-out address asks. Refs go stale. *Carries over.*
- **E5. Frames.** No refs in frames (M2g). Text whose focus moves into a frame between the check and the input lands there before anything stops it: your tabs' frames have no guard (Neon's S3, gap 11). Chord detects it after and fails the action, but what was typed reached the frame. *Stated limit.*
- **E6. The chat ends, or its rules change, mid-action:** the panel closes, the model changes, *Click and type on pages* goes off, *Nothing* is set, the provider exits, the window closes, or Chord quits. Acting stops at once, held sends fail and cards come down, as `readsNothing` already stops reads (Neon's S2). *New.*
- **E7. DevTools open on your tab:** nothing pressed or typed. *Carries over.*
- **E8. Two chats on one tab:** one lease watches a tab; the other is refused. *Carries over.*

**F. Focus, keyboard, and you**

- **F1. You use the tab while it acts.** Your key or click (not Chord's own Stop shortcut, which stops it as Stop does: #549), your reload, back, forward or typed address ends acting **for this message**. The action sends nothing more, held sends fail, cards come down, and the chat says *Stopped: you used the tab*. Your next message acts again (the owner's answer 5). *New.*
- **F2. You use the tab right after it acted** (Neon's B3). Your own input ends the after-window and the tail **at once**. Your click, picker, passkey, download or clipboard right after the assistant's is never caught, and nothing of yours is held. *New.*
- **F3. You type in the chat while it acts.** Input goes to the page's WebContents only. *Carries over.*
- **F4. Keys or text in the wrong place.** The typing guard, dormant in the page preload's top frame and armed only during an action. Frames: E5. *New.*
- **F5. A key does something of Chord's.** The key list, `agentInputAllowed`, `keyboard.ts`. *Carries over.*
- **F6. A card answered by mistake.** Acting cards take no key and **no click** in their first 500 ms (`promptInputDelay`), and take keys only once focused. The composer's ⌘↵ / Esc skip them. *New.*

**G. An outside agent's tabs**

- **G1. Read without being asked.** Agent chords' tabs are left out of `list_tabs` and every read, unless the message points at one: on screen when you sent it, or attached (named *Claude Code · Title*). Pointing is per message. *New.*
- **G2. Acting in one.** Never: *That tab is Claude Code's. Keep it first to make it yours, then I can act in it.* *New.*
- **G3. Its reads disturb the agent.** The assistant's snapshot is its own. *Carries over.*
- **G4. You close or reload an agent's tab.** Close ends its action and drops its cards (*carries over*). Taking over comes **only from your own entry points** (Neon's B6): the toolbar's reload, back and forward, the context menu, the app menu and keys, the sidebar's reload, the address bar, and settings that reload tabs. A page's own `location.reload()`, meta refresh or timed redirect never counts. Each calls `AgentChords.takeOver`: what the page held fails, its cards are let go of, and, only if a window shows the tab, the agent is paused. A move that doesn't commit within 15 s gives the tab back to the agent, never to you. *New.*

### Defenses in your tab

| Defense (M2d) | In your tab | Why |
|---|---|---|
| Classifier, step card, re-description; `values` check | Yes | Per action |
| Site card; *Always* kept | Yes | `settings.assistant.actSites` |
| Snapshot rules; hit test; closed roots refused | Yes | Per action |
| Send hold (OPTIONS bodies, exact origins, 8 origins, 3 cards) | Yes: the action plus 1.5 s | C1 |
| Hold between actions | **No** | C2 |
| Service workers bypassed | **During the watch only**, always restored | C3 |
| `PAGE_LACKS` (no `SharedWorker`, `fetchLater`, `serviceWorker`) | **No**: only before a document's code runs | C4, C5 |
| Picker hold; popups denied | **During the action and its after-window** | A6 |
| Dialogs; `beforeunload` | **Reported**, not held (the spike) | A6 |
| Typing guard | **Top frame only** | F4, E5 |
| Vault off; permissions refused; extensions kept out | **The vault ignores agent input and stays shut** | A4 |
| Crashed tab not reloaded; teardown fails closed | Yes | E1, E3 |

### Neon's design review (2026-11-24)

Every blocker was checked against the code, and all seven hold: B1 → A6; B2 → A4; B3 → the lease and F2; B4 → A6; B5 → A6; B6 → G4; B7 → B3 and the owner's answer 6. S1 → the two holes and C2; S2 → A1, E6, G1; S3 → A3, A6, C3, E5, F6. Gaps 1–12 → B1, B3, A6, C4, E5, A1. Pushbacks that stand: a background tab isn't checked against *Never* (every new tab is denied, A6), and PaymentRequest and FedCM aren't assumed until the spike checks them. The owner overrode Neon's answer on the money words (D3).

## M2e: owner's answers (2026-11-24)

1. **The *Send data* card's lasting answer: Allow for this chat.** It covers exactly the origins it names, in that tab, until the chat ends, you take the tab over (F1), or a site is removed in Settings (then every chat's grants end). A click of yours between turns doesn't end it.
2. **Leaving the site** asks every time, with the whole address shown, including a same-site redirect to another site (B3).
3. **Money words in games:** no new words. *Bet*, *Wager* and *All in* are ordinary clicks, as *Raise*, *Call* and *Fold* are. Real payments ask through the pay words and card fields (D3).
4. **What your tab can't hold** (C4–C6, E5): the assistant acts anyway, and the limits are stated in Settings → Assistant.
5. **Your key or click while it acts** ends that message's acting (F1). Your next message acts again.
6. **Typing what it read elsewhere** (B3): once a chat has read anything besides the tab it acts on, every `type` asks first, showing the exact text.
7. **Risk from context:** built in M2g, for agents and the assistant, after measuring each layer on fixtures. M2e ships with today's classifier and answer 3.

## M2e: plan (the assistant acts in your tab)

*The owner's decisions (2026-11-23): the assistant acts on the tab on screen, through the same control layer as outside agents; it reads agent tabs only when you ask and never acts in them. Slices: M2e-1 (agents' tabs), then M2e-2a, 2b and 2c (below).*

### Tools

The eight tools of `ACTION_TOOLS`, with the same schemas, through `duetScope`'s `act` host. Anything but the message's tab, on screen, is refused (A1). `propose_fill` stays as it is.

- **The message's tab** (`DuetChat.actTab`) is set when a message is sent. A queued message keeps its own. It's cleared when the turn ends, and for good for that message once it's off screen.
- **`mayAct(node)`** is null only for the message's tab, shown alone in its window, readable, not an agent's, with acting on.
- **`navigate` and `back`:** the same site goes through the site card; another site, the leaving card every time.

### Performance budgets

| What | Budget |
|---|---|
| A tab the assistant never acts in | No change; the dormant guard is the only addition (≤ 1.5 KB of preload); a key with the guard down < 0.05 ms |
| Acquiring the lease | median ≤ 20 ms; a document's first ≤ 200 ms |
| Joining a live lease; releasing | ≤ 2 ms; ≤ 20 ms, off the tool's result |
| An action, ref to input | as agents' (median ≤ 15 ms, p95 ≤ 40 ms) |
| Tools and instructions per turn | ≤ 6,000 characters more, only with acting on |

## Risk from context (for agents and the assistant; the owner, 2026-11-24: M2g)

*The owner: "the simple words are a kinda silly way to do it. Knowing the context of what site someone is on is probably more useful."* Words misfire both ways: *Raise* is a payment at a real-money table and a game move elsewhere; *Continue* on a checkout pays. The layers:

1. **Structure (strong, kept).** A payment-card field (`autocomplete=cc-*`), a payment processor's frame (a short list in core), a password or one-time-code field in a form, a form posting to another origin, an address that deletes or signs out, DELETE, and the effect layer. These ask as today.
2. **Site context Chord saw itself (medium, local only).** Per registrable domain, on this computer: a card field or processor frame, a saved card or address, a saved password. A step on a payments site that reaches checkout structure counts as *pay*, even when the button says *Continue*. Nothing is looked up remotely, and nothing the page says counts.
3. **Your choice per site (strong).** **Ask about payments** (the default) or **No real money here**. The latter turns off the pay *words* there, never structure.
4. **A model's judgment (escalation only).** The acting model declares `expects` on each action (`nothing`, `sends`, `pays`, `deletes`, `signs_out`, `posts`). Anything but `nothing` asks the matching card, and `nothing` lowers nothing.
5. **Words (weak, narrowed).** Kept for *delete*, *sign out*, *send* and *post*, and for pay words where no site choice says otherwise, matched on a control's own short label (≤ 4 words).

**Settled (the owner, 2026-11-24):** all five, built in M2g for both callers, after measuring on fixtures how many steps each layer catches and what it costs in cards.

## M2e-2 spike (2026-11-24)

*Electron 45.4.1, in a tab of yours, with the debugger session the lease would hold. Run in the Linux container and by a CI run on a throwaway branch, on Windows x64 and arm64 and macOS arm64 and x64. Every platform gave the same answers.*

| Question | Seen | What M2e-2 does |
|---|---|---|
| **Passkeys** (WebAuthn `get`, `create`) | With `WebAuthn.enable({enableUI: false})` and no authenticator, both reject as `NotAllowedError` at the page's own timeout, with nothing shown, on every OS. Without it, a request stays pending and a system prompt would show. | `WebAuthn.enable({enableUI: false})` on the lease's session and each frame's, for the action and its window; `WebAuthn.disable` on release. *Stated limit:* a passkey of yours on that page within the page's timeout gets *A request is already pending* until it ends; reloading ends it. WebAuthn takes no IP address as a site (`127.0.0.1` is a `SecurityError`). |
| **Page dialogs** | Not a native modal here: Electron answers `alert`, `confirm` and `prompt` at once in a tab of yours (`confirm` is false). CDP reports `Page.javascriptDialogOpening`. | The lease watches it, and the result says what was answered. The action isn't ended by it. |
| **PaymentRequest** | `show()` and `canMakePayment()` reject at once: Electron has no payment service. | Nothing to hold. An E2E row keeps it so. |
| **FedCM** | Implemented: with `FedCm.enable`, the account chooser comes to the debugger as `FedCm.dialogShown`, and the page's `get` waits. Without the domain, Electron fails the request at once (`NetworkError`). | As built (M2e-2b, Electron 45.5): **left alone.** Turning it on stalls the request past the lease, and `FedCm.dismissDialog` takes the app down. An E2E row keeps it so. |
| **`window.print()`** | Blocks the page's renderer, with no event Chord can see. The shell goes on. | Stated limit: the action ends with *The page stopped answering (a print dialog may be open). Ask the user.* Nothing is sent while it doesn't answer. |

## M2e-2: as built (2026-11-24)

Three stacked PRs: #147 (M2e-2a), #150 (M2e-2b), and #151 (M2e-2c, which turns `ASSISTANT_ACTING_RELEASED` on).

- **Held, and for how long (C1, C2).** What the page *sends* is held and asked about during an action and 1.5 s after it (`TAIL_MS`). The 6 s after-window (`AFTER_MS`) catches what a click sets off (pickers, passkeys, popups, downloads, the clipboard, the service worker); it doesn't hold sends past 1.5 s. A send card still up after the tail holds only what it named. Your key or click during an action or its tail ends *Allow for this chat* there (F1).
- **Tools and where (A1).** With *Click and type on pages* on (the default), the assistant gets the eight acting tools and their instructions. It acts only in the message's tab, and only while that tab is shown alone. It never acts in an agent's tab (`USER_TAB_REFUSALS`, `apps/desktop/src/main/assistant/scope.ts`).
- **The lease** (`apps/desktop/src/main/control/user-watch.ts`) takes the tab's debugger for an action and its window; a second action joins it. It never holds the debugger queue between its own steps. During the lease: `Fetch` is on for requests, and frames in other processes are auto-attached, their document responses paused too (#642); pickers are intercepted; passkeys are refused; FedCM is left alone; dialogs and `beforeunload` are noted; the service worker is bypassed, and the bypass is always turned off first on release. Popups: a window or a new tab of any kind is denied and said in the chat (`apps/desktop/src/main/tabs.ts`). Downloads ask first (`apps/desktop/src/main/downloads.ts`).
- **Your input ends the lease at once** (F1, F2): your key, click, reload, back, forward or typed address. These come through `before-input-event` and `before-mouse-event`, since Electron's `input-event` never fires for a key there. What was held fails.
- **Cards (A2, D1, B3, F6)** come from `actCard`, in Chord's words. The site card offers *Always on this site*, *Allow for this chat* and *No*. A risky step offers *Allow* (red for pay and delete), *Don't* and *Show me*. *Send data* offers *Allow*, *Allow for this chat*, *Don't* and *Show me*. Leaving the site shows the whole address, every time. A tainted chat's `type` shows its exact text, every time. A card takes no key or click in its first 500 ms.
- **Vault and typing guard.** `PasswordAssist` ignores input Chord sends and stays shut while the assistant acts (A4). The typing guard is dormant in every tab's top frame and armed only while the assistant types (F4).
- **Settings → Assistant → Acting on pages:** the switch and the sites list, each with *Remove*. Removing a site takes back its *Allow for this chat* in open chats; turning the switch off ends acting at once.
- **Hardening in M2e-2c (#151, 2026-11-25):**
  - Addresses on cards are whole (`wholeAddress`), never the bar's short form. A redirect's card says what sent the tab on.
  - What the assistant types is shown whole (up to 5,000 characters), with *Show me*. After it, the page, element and site are checked again.
  - **The taint fails closed.** A history or archive search, an image message, or a loaded earlier chat taints the chat (`DuetChat.elsewhere`). Reads are kept by origin (`ToolMemory.readFrom`), and `list_tabs` keeps what it named (`listed`). In a tainted chat every `navigate` and `back` shows the whole-address card, even on the same site.
  - Leaving includes https to http on the same site (SF5). Where a navigation went is held through the tail (`lease.going`, SF3).
  - Alt+Tab to another app no longer counts as your using the tab: a modifier or lock key alone doesn't (`apps/desktop/src/main/control/input.ts`'s `usesTheTab`). A navigate that leaves the site is one card, the leaving card, and grants nothing there.
- **Stated limits, as built:**
  - the typing guard is top-frame only (E5);
  - a worker's, a `BroadcastChannel`'s or a keepalive's message started in the tail and sent after it isn't held (C4, C5);
  - a socket open before the action carries what the page sends on it, unheld (C6);
  - a renderer crash mid-action loses the lease, and what was held fails;
  - `execCommand('copy')` in a frame writes the clipboard, which the top frame doesn't see: it's said as changed, never put back;
  - a debugger detaching mid-lease (your DevTools) lets Chromium resume requests it paused: the lease is lost at once and the action says so;
  - a frame whose navigation moves it to another process loses its session 1–2 ms after the response, before the commit (#642, measured), and what its old document sends in between is paused by no one. So every frame session's non-redirect document response is held from the action's start until 1.5 s after its last input, and once the last action ends, until 1.5 s after that end (`sendsUntil`), as what the page sends is (`apps/desktop/src/main/control/frame-response-hold.ts`); it goes on then, or fails as an abort if the lease is revoked or the page closes. Cost: because a cross-process move can't be told before continuing the response, same-process frame reloads and nested frames created mid-action wait up to 1.5 s past the last input and 1.5 s past the end too. Not covered: an agent's tab (its hold is lifelong, so the GHSA-282j tripwire stands there), the page's top navigating to another process (its frames' sessions detach about 7 ms before the commit), a step still waiting on a load more than 1.5 s after its last input or past the 10 s no-input cap (`CAP_MS`, where a frame's response is let go of and a cross-process detach trips the tab fail-closed), and a commit with no response to hold (`about:blank`, `srcdoc`, `data:`, or a service worker's answer);
  - a passkey pending at the lease's end runs to its own timeout; `window.print()` blocks until you close its dialog; a page's own `alert`, `confirm` and `prompt` are answered by Electron at once in a tab of yours (filed separately).

## Closing a tab the assistant is working in (#939, as built)

- **Its close is Chord's to run.** While what the tab sends is held (an action, its 1.5 s tail, or a revoke's drain), closing its page, whoever closes it (you, its window, sleep, Chord itself), goes through `closeLeasedPage` (`apps/desktop/src/main/control/leased-close.ts`), from the tab's one close (`tabs.ts`' `destroy`). Its step stops, and your input or Stop meanwhile ends the assistant's hold on the tab at once, as ever; but `Fetch` and the debugger stay on until the page is gone, and the assistant doesn't act there again. Every request the page makes from then on fails, its own and its frames' in other processes; a document it loads gets an empty answer. Nothing it sends as it goes reaches the network, within the limits below.
- **Let go of gently first.** Main stops the page's loads, then sends each of its frames in other processes, deepest first, to an empty page of main's own on that frame's site, which main answers itself; then the top to `about:blank`. Each level gets a short quiet moment. If every frame and the top commit main's pages, the page is closed.
- **Otherwise, its processes are ended.** If a step is refused or something goes that main didn't send away (a renderer gone, a frame moved), or its deadline passes, main waits for the requests already made to be answered, ends the page's renderer processes so none of its script runs again, waits a quiet moment, and closes it.
- **Nothing the page does as it goes opens anything.** A window it opens, a download it starts, a dialog, or a permission it asks for while going is refused. A page that asks before it's left isn't asked: no card comes up, and the tab closes.
- **A window of its group, too.** A popup of the tab's group, closed by you or by Chord while what the tab sends is held, is closed the same way, through the tab's hold and on its debugger; its window is out of sight meanwhile and goes once its page is gone. Neither you nor the assistant can act in it while Chord closes it. When two pages each close through the other's hold, or a ring of more does, each waits for the steps of the pages closing through it (letting go of gently, or ending their processes), not their whole close, so all of them finish.
- **Quitting closes it the same way, first.** Quit's first part closes every page the assistant is working in as above, before anything else ends, each within quit's own cap; at the cap, any still going have their processes ended there and then. Its tab isn't remade while Chord quits, and comes back at the next launch as it was.
- **An agent's tab, the same way (#959).** Its sends are held for its whole life, so whoever closes it (the agent, you, its window, a quit), its page goes through the same close, on the tab's own debugger. What decides is whether `Fetch` is on in its page on the debugger's attachment now, not whether the agent can act there: a tab being armed again closes this way too, and a frame there whose own `Fetch` isn't on yet gets it before any frame is sent away, or the page's processes are ended; so are they if a frame is found already running once the close has begun. While it goes the agent's tools refuse, and what starts in it stays paused. A tab whose `Fetch` is off (its debugger let go of) closes as any page does.
- **Only processes nothing else uses are ended.** One that a page that isn't going uses is left alone. Each process is checked before it's ended: one of Chord's renderers now, the same one that was recorded, never Chord's own.
- **Stated limits:**
  - in some cases, what a page sends as it closes may still reach the network, for example a page that shares a process with a page that isn't going, a page whose site runs a shared worker another open page uses, or a frame that moved to another site before the close;
  - a page in such a ring whose process couldn't be ended (for example, it shares one with a page that isn't going) can close after the hold it closes through is gone;
  - in an agent's tab closed while it's armed again after its debugger was let go of, a frame of another site already running can send as it goes if Chromium never said it was there: the auto-attach of what holds it (the page itself, or a frame of another site) failed or never answered, though that one's `Fetch` did;
  - in such a tab, a dedicated worker already running as it's armed again isn't made to read only until the hold gets to it, and can still send if its page posts to it from its `pagehide`;
  - a deferred fetch (`fetchLater`) a page scheduled before the assistant took hold of it is sent when the page goes;
  - Chord ending without quitting (Windows ending the session, a crash, a forced end) closes the page as any page is closed;
  - a page's own close waits in the last event it gets (`apps/desktop/src/preload/unload-wait.ts`): `unload` where its policy lets it run, else a visible page's `visibilitychange` (Chromium 160 runs no `unload` on websites). A page with no `unload` that's already hidden as it closes (a window out of sight) gets neither, so it doesn't wait, and what it sends in its `pagehide` is held only by its close above. The wait's listener for that last event is added in the frame's own `pagehide` (capture phase), so a listener for it the page adds to `window` from inside its own `pagehide` runs after the ask, and what that sends is likewise held only by its close above. Events the page dispatches itself (untrusted) neither ask nor use up the browser's.

## M2a: as built (2026-11-22)

The first slice of M2: who's calling, and your hands, not a script's. Behind `AGENT_ACTIONS_RELEASED`, a packaged build keeps M1's *Started by*, from the hello's word, until M2 is on.

- **Who's calling, on Windows.** Chord can't hand `window-owner.exe` its pipe handle: Node's `fd` for a pipe socket is -1 on Windows. So `window-owner.exe pipe-clients <pipe> <Chord's PID>` reads the system's handle table, duplicates the agent pipe's server ends, and prints each client's PID and chain. It found both of two clients every run.
- **Which client is which connection's.** Each live connection's hello claims a bridge PID (`AgentService.claims`). A PID claimed by two live connections is **contested**, and neither gets it. A connection's peer is its claimed PID when that's a client and the claim is its alone. Otherwise, only when the helper's list is complete (no query left behind, no file skipped or truncated), the one client nobody holds. Otherwise the peer is unknown. A process with the token can't name an arbitrary parent, nor borrow a relay's identity: it must itself be connected to Chord's pipe.
- **Cost.** Windows x64, 104 to 163 ms with the chain; CI's Windows arm64, 582 to 1,271 ms, acceptable while the card shows. The helper's first start (about 3 s on arm64) is paid on the first connection's `restrict-pipe`. Budgets: 400 ms on Windows x64, 1.9 s on arm64, 500 ms on Linux, 1.5 s on macOS.
- **Linux and macOS.** Linux: `ss -xpnH`, for the process holding the peer end of Chord's socket. macOS: `lsof -nP -U -a -u <uid> -F pfdn`, checked by CI. Where the lookup can't say, the card says *Started in ~/code/app. Chord can’t tell which program started it.* and offers no *Always allow*. A reused PID is possible on Windows (a parent that exited can have its number taken), so a chain can end early.
- **Your hands, not a script's (`isAgentInput`).** Chord sees `sendInputEvent`'s clicks and keys inside the call: `before-input-event`, `before-mouse-event` and `input-event` all fire while it runs, and none after it returns. So `isAgentInput` is a count of sends under way, with no queue to match. The wheel's scroll arrives after the call returns (`gestureScrollBegin`, `gestureScrollUpdate`, `gestureScrollEnd`). It's not a key or a button, which is all the pause, `USER_MS`, the shortcuts and the focus rules act on.
- **Keys can't run Chord's shortcuts.** `sendAgentInput` refuses, before anything is sent, any event off core's `agentInputAllowed` list: `press_key`'s keys (Shift only with Tab), the left button, moves and the wheel, and no modifier. `apps/desktop/src/main/keyboard.ts` also stops any agent key off `agentKeyAllowed`, including DevTools' F12 and Ctrl+Shift+I. Keys a page leaves alone reach the window's menu accelerators, so a send with keys turns the page's menu shortcuts off (`setIgnoreMenuShortcuts`) until your next key there.
- **Input reaches a parked agent tab** (not on screen) while the agent's call runs, with `isTrusted: true`. The debugger fallback isn't needed.
- **Built:** `apps/desktop/src/main/agents/peer.ts`, `window-owner.exe pipe-clients`, `apps/desktop/src/main/control/input.ts` (`sendAgentInput`, `isAgentInput`, the pause and the skips), core's `agentInputAllowed`, and the card's *can't tell* state.

## M2b: as built (2026-11-22)

The `snapshot` tool and element refs, behind the flag. A build with M2 offers `snapshot` to outside agents and the assistant.

- **The script** (`apps/desktop/src/main/control/snapshot.ts`) runs in the isolated world, reusing forms' labels, visibility and clipping. It walks the main frame and open shadow roots, lists a frame by its title without entering it, and keeps keyed elements by `WeakRef`, for the latest snapshot only.
- **The rules** are core's (`packages/core/src/control-snapshot.ts`): `ElementRefs` (per tab, never reused, good only from the latest snapshot and its page), the outline, the untrusted JSON result in ranges of 40,000 characters that start and end at a line, and cleaning (keys whole, at most 2,000).
- **Fields.** A text field of any kind (an input, a text area, a contenteditable, a `role=textbox`) is named by its labels alone, never its words, and isn't walked into. A sensitive field (password, one-time code, payment, identity) never gets a ref, not even a number.
- **Later ranges** (`start`) come from the latest snapshot's outline with no second read, so the first range's refs stay good.
- **Measured:** a typical page's median 11 to 20 ms (budget 25); a 20,000-element page, 75 to 166 ms; a page of 2,000,000 text nodes is cut at 20,000 nodes; main's part 0.6 to 1.8 ms.

## M2c: as built (2026-11-22)

Acting on pages, for outside agents. Every action counts as `act` (asks once per site); risky steps came in M2d.

- **Tools** (core's `ACTION_TOOLS`): `click`, `type` (`text` ≤ 5,000, `replace`, `submit`), `press_key` (the 15 keys), `select_option` (by the option's label), `hover`, `navigate` (http and https, never a *Never* site) and `back`. Each element tool names a `ref` from the tab's latest snapshot on the page it's on now. A stale or unknown one is refused before anything else.
- **The page's side** (`apps/desktop/src/main/control/act.ts`, with the snapshot's rules shared through `SNAPSHOT_LIB`). It checks the element is connected, shown, and has the role and name the snapshot gave. Then `describe`, `point` (scroll to the middle; a hit test at the middle and the quarters through open shadow roots, the cover named by role), `focus`, `select` and `choose` (the native setter, then `input` and `change`).
- **Main's side** (`apps/desktop/src/main/control/tools.ts`, `page.ts`). Clicks go through `sendAgentInput` at the point, scaled by zoom. Text goes in by `insertText`, and keys by core's `pressKeyEvents`. The page id is checked again before the input. After the input, a navigation it set off is waited for (its load at most 10 s), else the page settles.
- **The site card** (`apps/desktop/src/main/agents/site-cards.ts`). `grantAfter('site', …)` keeps *Allow for now* and a no for the agent's life, so a page can't make it ask again. Only a fresh *Always on this site* is kept for good. A site is its registrable domain, and a yes covers its `http://` and `https://` pages and every subdomain.
- **The bar** says *is clicking “…”* and the other present-tense words. Shared tabs stay read-only: *That tab is shared with you to read, not to act on.*
- **Checks before every input** (Neon's review and reviews 1 to 8 of #110, each with a test). Stop, a pause and a moved page are checked before every input and every text, and after the site card's wait. The focus and the field are checked last: main refuses a focus the page sent elsewhere, and a field the page turned into a password, code or card field. A hit on an `iframe`, `frame`, `embed` or `object` is never the element's. The pointer goes first, the page hit-tests again, and a move the page never saw gets no press.
- **Closed shadow roots.** Acting opens a short debugger session for anything that presses or types (`apps/desktop/src/main/control/deep.ts`), and finds the node under the point through closed roots. A closed root inside the element refuses typing and keys.
- **The typing guard** is in the agent tab's page preload (`apps/desktop/src/preload/agent-guard.ts`), the window's first listener. Main arms it, checks the focus, and sends input only while the guard is up. A guard that isn't there, or doesn't answer, fails closed.
- **File pickers** are never chosen. An agent tab's debugger is attached from the moment its page is made (`apps/desktop/src/main/agents/pickers.ts`), so a picker is never shown there.
- **Measured:** the point step on a typical page, median 0.5 ms (budget 15 ms); the debugger session for a press or typing, median about 4.4 ms.

## M2d: as built (2026-11-23)

Risky steps, and `AGENT_ACTIONS_RELEASED` on: outside agents act in packaged builds from this release.

- **The classifier** (`classifyStep`, `packages/core/src/control-risk.ts`) is the table above. Form facts come through `sensitiveField`. Choices the table left open are generous: a form's submit asks whatever its button says, *Continue* included, and its words can make a step costlier, never cheaper. A link's address counts for delete and sign-out only, so `/checkout` and `/post/12` are reading. A button outside any form isn't a submit.
- **The step card** (`site-cards.ts`'s `askStep`) is every time, never remembered: its title (`stepTitle`), *Codex is about to click “Place order · $48.20”* (Chord's words, never the agent's), up to six field labels, then **Show me**, **Don't** and **Allow**. After it, the checks run again: Stop, a pause, the page or site moved on, a stale ref.
- **The effect layer** (`apps/desktop/src/main/control/sends.ts`) is the owner's default (2026-11-23): **ask when it sends data.** The tab's requests pass through `Fetch` for its whole life: its page, every frame of another process, and its dedicated workers. GET and HEAD go. A report (`Ping`, a beacon, `<a ping>`) is dropped and never asked about. Anything else that sends data is held, and one card asks for everything held: *Send data to mail.example?*, or *to 3 sites?*. Allow lets through only the origins the card names. Don't, or no answer, fails them. On a fixture of 8 everyday actions, 7 sent data, all through an analytics beacon on each click; without the beacon, 3 would ask, all same-site POSTs.
- **Allow until done** (the owner, 2026-11-23): on a *Send data* card, the answer lets what this agent's tab sends to the named origins go without a card, until the agent is done (its connection ends, it's stopped, its tab closes, or you take the tab over). Never remembered past that. A new site and a delete or sign-out address still ask.
- **Exact origins.** A card and its Allow cover exactly the origins they name (scheme, host, port). A 307 or 308 to another origin under the same registrable domain is held again. A risky step's Allow lets go only its own addresses, never an origin.
- **Workers and service workers.** A dedicated worker in an agent's tab reads and never sends: before it runs, its `fetch` and XHR are replaced with ones rejecting anything but GET and HEAD (`apps/desktop/src/main/agents/agent-scripts.ts`). A worker that can't be made read-only never runs. Shared workers are removed. A service worker is the site's, so an agent's tab bypasses it (`Network.setBypassServiceWorker`), and your own tabs there still send through it.
- **Fails closed.** A page loads only once its hold is on. A failed bypass leaves the tab blank, and `open_tab` says so. Every new document in an agent's tab loses `SharedWorker`, `fetchLater` and `navigator.serviceWorker` before its own code runs (`PAGE_LACKS`). Chord's `Permissions-Policy` replaces the page's in every document there: `deferred-fetch` off (so `fetchLater` throws), and passkeys, payments and federated sign-in off.
- **The hand test (2026-11-23).** `type` into a time field put its text in the field before it. Fixed: formatted fields (date, time, month, week, color, range, datetime-local) are set by value, never typed into. Every `type` compares every field before and after (`values`): another field changed is an error.
- **Limits, as built.** Live connections (WebSocket, WebRTC, WebTransport) aren't held (the owner's, 2026-11-23). Extensions' content scripts run in agents' tabs, though an extension never lists an agent's tab in `chrome.tabs`. A GET isn't asked about, though its address can carry data. The Reporting API isn't held. What your own tab of the same site sends is yours.
- **Filed, not in M2d:** a favicon fetch sending cookies for agent tabs, focus given back across a tab switch mid-action, `window.print()` in agent tabs, and a test for a held keepalive POST. See `docs/decisions/S18-m2g-timed-pages/m2d-followups.md`.

## Stale-ref re-resolution: as built (#117, 2026-11-24)

On a game whose table redraws every second, the buttons' nodes are replaced, so a ref's node is gone. An action now looks for the element again: shown, in the same document, with the same role, name, place (its ancestors' tags and roles), shape (tag, type, link and form addresses and methods, `formaction`, `formmethod`, `autocomplete`, `name`, disabled and read-only) and item chain (the named rows, list items, dialogs and regions around it). **Exactly one**: the ref is bound to it from then on, and the result says *The page had redrawn that element; Chord found it again by its role, name, place and target.* **None, or more than one**: *That element changed since the snapshot.* A node still there but changed is never looked for again.

- **Threats.** A different button under the same name differs in place or shape, so it's refused, and the step's shape is checked again before input. The same shape with another script behind it is no new power: what it sends is still held and classified. Duplicates are refused, never guessed. Hidden copies don't count, and frames are never looked in. A huge page is capped (20,000 elements, 50 ms), and past the cap nothing is found again.
- **Only where it's safe.** Re-finding happens at the first look, after a card, at the pointer's move and at the hit test, never once an element has been checked and pointed at. Only a signature unique in an uncut snapshot can be found again. A redraw before the task that builds the shape doesn't take re-finding away.
- **Retries.** A press, key or choice whose element is replaced before its input is tried again from the pointer's move, at most `PRESS_TRIES` (5), and never once anything went in. Keys and text are tried again only when the guard stopped all of the input. A key that went through is never tried again. Enter in a one-line field whose keydown moved the focus is done once, and says so.
- **Also (2026-11-24).** An agent's tab stays shown as worked on (the blue frame edge, the bar) for `AGENT_STEADY_MS`, 45 s after its last call. Stop, your taking the tab, or the agent letting go ends it at once.
- **Stated limits.** A node replaced every frame (60 Hz) refuses as changed (0 of 6 in the fixture), never another element. A live timer in an element's name refuses, as any changed name does. An unnamed row gives only its place, not which row.

## First look at a new tab (the owner's test, 2026-11-24)

A tab can be empty for a moment after it opens, while the page draws itself. A snapshot with nothing in it is taken once more when the page shows something, waiting at most `FIRST_LOOK_MS` (2 s). If it's still empty, the result says *The page shows nothing yet (it may still be loading or drawing). Call snapshot again in a moment.*, never an empty outline as if that were the page. `tab_screenshot` waits the same way.

## #143: a step's sends past the call's deadline (as built, #266)

- **The deadline.** A call answers within `CALL_WAIT_MS` (50 s from its start), under every client's limit: Codex's `tool_timeout_sec` (60 s), Antigravity's 3 minutes, and Claude Code's move of a call still running after 2 minutes to a background task.
- **The hand-over** (`apps/desktop/src/main/control/handed-over.ts`). When a step's *Send data* card is up at the deadline, or opens after it once the input is done, the call answers the step's result with `sending` (*What the page is sending waits for the user on Chord's card: don't repeat this step. Its outcome comes with your next result.*) and `loading: true`. The card goes on, unchanged for the user, with its own 45 s wait. The tab is in `sendsWaiting` meanwhile: another action there is refused.
- **One exit (`settle`).** Allow, a partial Allow, Don't, no answer, too many sites, the tab closed, Stop, the user taking the tab, the session ending, or a new document committing while something is held. It drops what wasn't allowed, and records `{tab_id, tool, step, went, why}` for the agent's **next** result (`later`), never the answer that handed over.
- **Checks.** `navigate` and `back` check, before handing over, what an answer would (Stop, the user's hand, the hold). A card's Allow counts only while the page is the document it was when the card opened (`movedOn`).

## #531: pages that rewrite themselves (as built, #560)

A page that calls `document.open()` erases the listeners Chord's page preload put there: the copy report, the print hold and the file input's watch. An observer of the document's children puts them back (`keepListening`), and the tab is marked. Until its top frame has another document, a copy report isn't trusted, so any clipboard change during a lease there is taken as the page's and put back.

- **Limits.** A copy of yours during the assistant's lease there is put back too, and said as the page's. Two leases in two tabs within 6 s can put back the wrong text (#560 round 4). A page that copies in a loop can make a result wait about 1 s. A copy in a frame, or by `navigator.clipboard.writeText`, isn't reported.

## Antigravity (2026-11-21, before 0.14.0)

Settings → Agents adds Chord to Antigravity's MCP config: `~/.gemini/config/mcp_config.json`, or `~/.gemini/antigravity/mcp_config.json` when only that older file exists. `GEMINI_HOME`, when set, replaces `~/.gemini`. Its client name, its process tree (a `language_server_*` helper) and whether it re-lists tools need the owner's hand check against a real `agy`. *Started by* names Antigravity only for a helper in the layouts VS Code forks ship (`resources/bin/` or the extension's `bin/` folder beside the executable, and on macOS inside `Contents/Resources/`). A layout that differs fails closed: the card names the helper, not Antigravity.

**The limit that stays: the parent is a hint, never an identity.** A child of an allowed agent can run `chord mcp` itself, and then its parent *is* that agent, so Always allow lets it in. On Windows a program can start `chord mcp` under a parent of its choosing. Chord's own executable counts as the bridge, so a plain Node script could choose its parent too. What protects the user is unchanged: an allowed agent works in its own tabs, sees a tab of yours only when you share it, and the never-offered list holds.
