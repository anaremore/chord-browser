# S17: Passwords, built in

*Decided 2026-11-15 · replaces D12 (ARCHITECTURE.md §16) and re-rates risk R2 (ARCHITECTURE.md §17). Phases 1, 2 and 3A–3D are built; the *as built* sections say what shipped. Not built: phase 4, sync (phase 5), passkeys and one-time codes. ⚠ marks a claim that was not checked.*

## Decisions

Decided 2026-11-15 by the maintainer:

1. **D12 is reversed: option B.** Chord builds its own password manager, with its own detector (§3–§4). Extensions stay supported.
2. **A vault passphrase on every OS, from phase 1.** The vault key is wrapped by a passphrase you choose (§7), so protection is the same on Windows, macOS and Linux. *Show*, *Copy* and *Export* ask for it. No Windows Hello module is needed.
3. **One vault for every chord,** with the chord's own recent accounts listed first (§7).
4. **Fill only on your choice,** never on load (§5).
5. **Passwords sync only by choice:** their own switch inside sync, off by default, in phase 5.
6. **Chord's export file carries passwords only when it's encrypted** with a passphrase. A plain export leaves them out and says so.
7. **One-time codes (TOTP) are not stored** in phases 1–5. Any later decision is its own.
8. **Private windows fill and never save.**
9. **Off by default in a chord with a password-manager extension,** with one switch to turn it on there (§11).
10. **The corpus reaches CI as a hash-checked download,** pinned and cached, never in the repository (§13, §14).
11. **Proxy passwords are still never saved** (DESIGN.md §9).

Decided 2026-11-17 by the maintainer (phase 2):

12. **Two halves, built at once:** import and export on one branch, the generator with the sign-up and change-password forms on another. They meet only in Settings → Passwords and `apps/desktop/src/main/passwords/service.ts`.
13. **The generator's default:** 20 characters from letters and digits without look-alikes, at least one of each class, with `-` as the only symbol. A site's own rules come first (§6).
14. **Passwords go in Chord's encrypted file** (decision 6 made concrete): a `login` record, in the encrypted `.chorddata` only. Sync still never carries them.
15. **The file's passphrase is its own.** An encrypted export asks for its own passphrase, with *Suggest one*. Chord never offers the vault's passphrase for the file. Exporting passwords asks for the vault's passphrase, as *Show* does.
16. **The interface follows the maintainer's mocks:** the import preview is a switch, *Take the file's where they differ* (off by default), and the result has Undo, with no confirm dialog. Export is two radio rows, *Chord file, encrypted* and *CSV*, and the CSV row warns *Anyone with the file can read your passwords.*
17. **Phase 2 ships as one release, 0.12.0.**

## 2. Options

Option B was chosen: Chord's own detector, a port of Chromium's form parser with vocabulary from Firefox and DuckDuckGo. Adopting DuckDuckGo's autofill whole would write into the page. The other alternatives (Firefox's modules, a trained model package, reading another manager's vault) still need the hard part, detection and fill. Option A, extensions only, leaves private windows with no password manager.

## 3. What to borrow, and from where

Chord's detector is a port, not a dependency.

- **Chromium** (BSD-3): the form parser is transliterated to `packages/core/src/password-parser.ts`, from a pinned commit named in its header. Its ported unit cases are a Vitest table; the 95 that need server or model predictions are left out, each with its reason. Its username word lists and regexes are data in `packages/core/src/password-vocabulary.ts`.
- **DuckDuckGo's autofill** (Apache-2.0): its matching vocabulary is copied where Chromium's is thin, with the notice. Its `test-forms` corpus is the real-site test suite. It is fetched for tests and never vendored (§13).
- **Firefox** (MPL-2.0): ideas only, restated in Chord's code: username-only forms, the email preference, at most five password fields. Its test tables aren't ported yet.
- **Apple's password-manager-resources** (MIT): the per-site password rules and site lists, vendored at a pinned commit in `packages/core/vendor/apple-password-manager-resources`. Its rules parser is transliterated in `packages/core/src/password-rules-parser.ts`.
- **Public Suffix List**, through `tldts` (MIT): registrable domains, with private suffixes on.

## 4. Detection

**Two parts.** The agent (`apps/desktop/src/passwords/agent/`) runs in the page's renderer, in isolated world **4440**. It turns elements into field records, calls the classifier, keeps each field by `WeakRef`, and fills. It is the only code that touches the DOM, and it adds nothing to the page: no icon, attribute, class or style. The classifier (`packages/core/src/password-forms.ts`) is pure functions over field records, unit-tested in Node.

A field record holds its type, id, name, `autocomplete`, label, placeholder, `maxLength`, read-only, focusable and visible state, whether you typed in it, whether Chord filled it, and its value. Values stay in the page, except as §6 says.

**Two modes:** filling (which field is which, before you type) and saving (what you just submitted).

1. **Keep text-like inputs.** When saving, drop empty ones and values that are one repeated symbol.
2. **Rank by reach:** typed in, then focusable, then neither. Use only the best rank present.
3. **`autocomplete`,** its last token after a trailing `webauthn` is dropped: `username`, `current-password`, `new-password`, `one-time-code`, `cc-*`. Ignored if it gives more than one username, one current password, or two new ones.
4. **Site recipes** for four identity providers' sign-in pages (phase 3D). Empty elsewhere.
5. **Base heuristics.**
   - Password candidates are `type=password` fields, minus read-only ones you didn't type in, minus fields whose id or name reads as a card code, a national id or a one-time code, and minus one-character fields (split PIN boxes).
   - One password: current. Two: equal and non-empty is new and confirm; otherwise current and new. Three: second equals third is current, new, confirm; first equals second is new and confirm; all equal is current.
   - Username: the nearest text field before the first password, preferring one whose value is a saved username, then a focusable one. When saving, never an empty value or one or two digits.
6. **Vocabulary.** The username word lists and the DuckDuckGo-derived regexes break ties and veto: `search`, `code`, `captcha`, newsletters.
7. **Throw the stage away.** After each stage, if one field has two roles, that stage's result is discarded.

Then Chord adds what Chromium gets from a server and Firefox gets locally:

- **Kind of form:** sign-in, sign-up, change, reset (a new password, no username), or unknown. It comes from the password roles, `autocomplete` and the form's words: submit buttons first, then other buttons, then the nearest heading.
- **Username-only form** (a two-step sign-in's first step): exactly one username-type field, no password, and the field or form reads as sign-in. Never a search or code field.
- **Fields outside a `<form>`** count as one form. `autocomplete=current-password` is trusted over the page's words; `new-password` isn't, since sign-in forms carry it. One-time and card codes are never filled or saved. A PIN typed as `type=password` is a password only where it's the form's only one. An email after the passwords is passed over for a username before them.

**Did it work?** Chord holds what you typed, waits for a submit signal, then decides.

- **A submit signal** is the form's `submit` event, Enter in one of its fields, or a click or key on a button in its scope. A `type=button` whose words say sign in, sign up, Next or Continue counts, and so does the form's only button. A form that vanishes with no signal (a closed dialog) is not a sign-in.
- **It worked** if, after a signal, either the frame navigated, the response status is under 400, and the new page doesn't show a sign-in form with the same password field; or, with no navigation, the password field is gone or hidden within 10 s. The agent watches only that window, with a `MutationObserver`.
- **A redrawn form** (a framework re-rendering after a wrong password) counts as still there when its field has the held field's id and name, or its words, or it sits in the submitted `<form>`. *Gone* needs 1.5 s of quiet with no busy marker. A busy marker still shown at the 10 s deadline means still.
- **An error vetoes success.** A response of 400 or more to the page's origin after a submit means no sign-in. A later 2xx doesn't lift it. A new submit starts afresh.
- **A navigation counts only after a submit signal.** A link clicked after typing is not a sign-in. A navigation that never commits decides nothing.
- **Formless submits:** a `div` or `span` that shows it can be pressed (a `tabindex`, an `onclick` or the pointer cursor), says four words or fewer with no question, and fits the form. Next or Continue fits anywhere; sign in fits any form but a sign-up; sign up fits a sign-up. Never a heading, label, link, toggle, help link, single sign-on or passkey option, or an element holding a field.

## 5. Matching and fill policy

**Sites.** Each saved sign-in has an origin (scheme, host, port) and a site: its registrable domain by the Public Suffix List, with private suffixes on. Two hosts under one hosting domain are different sites. An IP address, `localhost` or a single-label host is its own site, with its port.

| The page | The saved sign-in | What Chord does |
|---|---|---|
| `https`, main frame | Same origin | Listed first. Enter or a click fills |
| `https`, main frame | Same site, another host | Listed below, with its host shown |
| `https` | Saved on `http`, same host | Listed. Saving moves it to `https` |
| `http` | Saved on `https` | Never offered |
| `http` | Saved on `http`, same origin | Listed, with *This page isn't secure* |
| Any | Something else | Only through *Other passwords…*, which asks: *Fill it on example.com?* |
| A frame | Matches the frame's own origin | Same origin only. The menu names whose form it is |
| Sandboxed frame, `about:blank`, `srcdoc`, `data:`, `blob:` | — | Never |
| Chord's pages, extension pages, reader view, PDF viewer | — | The agent never runs |

**Never on load.** Chromium fills on load in some cases, and a script can read a filled field the moment it's filled. Filling on your choice costs a click or a key. It removes that leak, and makes a wrong detection harmless.

**Main decides.** The agent asks. Main reads `event.senderFrame.origin` and the tab's address, works out the matches, and releases a password only for an account you picked, to that frame, while its origin is still the one the menu was shown for. Main checks this itself too. A compromised renderer can ask only for its own site's passwords.

**At fill,** the agent checks that its fields are still connected and as they were, that the password field is `type=password`, that both are visible (on screen, a few pixels, not transparent), and that the document hasn't navigated. Otherwise nothing is written, and the menu says the form changed.

## 6. Saving, updating, generating

- **Candidate.** At a submit signal, the agent sends main the username and password with their roles. Main holds them in memory for that frame, never on disk, for at most 5 minutes (`HOLD_MS`). Values go page → main only. They're never logged, and leave memory once the card is answered, closed or gone.
- **Compare with the vault.** Nothing saved for that username on this site gives the save card. The same username with another password gives the update card. Identical gives nothing, and *last used* moves.
- **The late window.** A sign-in with no navigation waits 10 s (`LATE_ERROR_MS`) for a late error. Save or Update pressed before then waits, with its card saying *Saving…*. A late error cancels it, and the toast says the site didn't accept the password. A navigation's sign-in is judged on the new page. If that page never settles, a cap (`LATE_NAV_CAP_MS`) ends it unjudged. A save that comes due while the tab is still judging is canceled, with the toast *Chord couldn't tell whether that worked, so it didn't save.* A lost save is better than a wrong one.
- **Change-password forms** have no username. The account is the saved one on this site whose password equals the form's current field. If none or several match, the card asks which.
- **Generating.** Offered on a new-password field: `autocomplete=new-password`, or a sign-up or change form's new field. The default is 20 characters from letters and digits, with a lower-case letter, a capital, a digit and `-`. The site's rules come first: the field's `passwordrules`, then Apple's rules for the site, then `minlength` and `maxlength`. Every password is checked against its rules, and rules that can't be met give no row. Made in main with `crypto.randomInt`.
- **Presave.** A generated password is saved as soon as it's filled, before any submit, as *Not confirmed*. It takes its username at its form's submit. The confirmation field gets it too.

## 7. Storage, keys, unlocking

**Electron.** Use `safeStorage`'s async API (`encryptStringAsync`, `decryptStringAsync`); its sync methods are removed in 46. Backends: the Keychain on macOS, DPAPI on Windows (which doesn't stop other apps running as you), and on Linux the Secret portal, libsecret or KWallet. `basic_text` gives no protection.

**The vault passphrase (decision 2).** The OS-kept key was the earlier recommendation and is superseded. Per-item native entries and a master password were rejected.

- You choose the passphrase with the first password. Its card says plainly that Chord can't get it back.
- The vault key `K` is 32 random bytes, wrapped under scrypt of the passphrase with S15's parameters. The wrapped key lives in `meta`. Changing the passphrase rewraps `K`; no row is resealed.
- *Remember on this computer* (off by default) keeps a second copy of `K`, wrapped by `safeStorage`, so the vault opens with your OS session. Its wording says other programs running as you could then read it. It isn't offered on Linux with `basic_text`.
- A forgotten passphrase loses the vault. *Start over* deletes the rows, and is refused while the vault is open.

**Format.**

- HKDF-SHA256 from `K` gives `K_item` and `K_index`, with the labels `chord passwords v1 item` and `chord passwords v1 index`. The never list's names are sealed under their own key, `chord passwords v1 never`.
- Each sign-in is one sealed blob: AES-256-GCM, a random 96-bit nonce, and as associated data its id and format version, so a blob moved to another row won't open. Inside is JSON: origin, username, password, HTTP realm if any, note, when the password last changed, and the password before it.
- Its site is a tag: HMAC-SHA256 under `K_index` of the registrable domain, cut to 16 bytes. Lookup needs no decryption. Usernames are inside the blob.

**Where the key lives.** chord-data keeps the wrapped key in `meta`. Main unwraps it when first needed and hands it to chord-data, which holds it for the session and does all sealing, opening and tagging. Main sees a password only on its way to a frame, the clipboard or *Show*, and caches none.

**Honest limits.** JavaScript strings can't be wiped, and `decryptStringAsync` returns the key as a string. Hygiene means the key is a `Buffer` in one process, with no plaintext cache and nothing in logs or error messages. Secrets are not erased from memory.

**Locking.**

- The vault locks after launch, and after *Lock after* unused (default 30 minutes; *Never* allowed), counted from the last use. *Lock now* is in Settings and the menu. *Lock after* stays on each computer and is never synced or exported.
- *Keep unlocked on this computer* lets idling drop the key from memory; the OS's copy reopens the vault on next use. *Lock now* holds until the passphrase is typed, across a relaunch too (`held` in `meta`, which isn't authenticated).
- *Show*, *Copy* and *Export* ask for the passphrase if it was last typed more than 5 minutes ago, or not this launch.
- A copied password leaves the clipboard after 60 s if it's unchanged, and at quit. Main keeps its hash, not the password.
- **Old copies of the key** are wiped with `secure_delete` when the passphrase changes, *Keep unlocked* changes, or *Start over* runs, and migration backups lose their vault row. **Honest limit:** what SQLite or the OS freed earlier can still hold an old wrap, which opens only with the old passphrase.

**One vault, every chord.** A chord has its own cookies, not its own identity. Chord records which chord last used each sign-in, on this computer only (`login_use`), and lists those first.

**Private windows** fill, and nothing about the visit is kept, not even *last used*. They never offer to save.

**Clipboard history** (Windows' and the equivalents elsewhere) can keep a copied password after Chord clears it. Electron can't mark copies to be excluded beside text, so a native helper is needed. Until then, Settings' *Copy* is best avoided with clipboard history on.

## 8. Architecture

**The sentinel** (`apps/desktop/src/preload/passwords.ts`) is registered only while passwords are on, with `session.registerPreloadScript` and `unregisterPreloadScript`. Both take effect from the next navigation and need no restart. It does nothing until a password field appears (checked at parse and load), focus or typing lands in a sign-in-like field, or main says the site has saved sign-ins. It adds two capturing listeners and no `MutationObserver`. On a page with no sign-in field, the cost is one `querySelector` after load.

**Waking.** The preload fetches the agent's script from main once and runs it in world 4440, which page scripts and the assistant's world 4400 can't see. That keeps the assistant's promise by construction.

**Frames.** Tabs set `nodeIntegrationInSubFrames` (#922), and the preload acts in the top frame only (and in an agent's tab's frames). The top frame's agent reaches into the same-origin frames it may use (phase 3C). Another site's frame is out of reach.

**IPC.** Page channels carry form ids, field roles, rectangles and submit signals, never values, except the candidate's values to main. Popover and Settings channels carry usernames, hosts and ids. A password crosses to a window only for a fill, for *Show* or *Copy* after the passphrase check, or for the save card's eye (`passwords:saveCardReveal`, to that card's window alone). Every handler checks its sender and validates with zod schemas and size limits (a username at most 500 characters, a password 1,000). Page channels are refused from Chord's own pages, extension pages and frames outside a tab.

**Rate limits.** The agent sends `forms`, focus and blur at most once per animation frame. Main allows each page 20 messages a second (a burst of 10), in two buckets: focus and blur, and sign-in messages, so focus traffic can't crowd out a candidate.

**Performance.** With no vault or the feature off, there's no sentinel. A sign-in page pays one script compile, one scan bounded to 2,000 controls and 250 ms, and one small message per focus. Sealing and SQLite are chord-data's. `apps/desktop/test/e2e/perf.spec.ts` holds the sentinel's size (4 KB) and its memory and load.

**Schema.** Migration 24 in `packages/data/src/migrations.ts` creates `login` (`site_tag`, `sealed` and timestamps), `login_use` (per chord, never synced) and `login_never` (site tag and sealed name). It writes the vault's meta under `passwords.*`. Migrations after 24 are in that file, which is the source of truth. Export, import and sync name their record types and leave `login` out, except Chord's encrypted file (§10).

**Stated gaps.** Closed shadow roots can't be reached by any script in the page or in world 4440. Other sites' frames aren't supported: the sentinel doesn't act in them (M0 §5). Windows and Linux have no OS prompt Chord can use for *Show*.

## 9. The interface

The menu under a field, the save and update cards, the generator's row, the unlock card, the HTTP sign-in box and Settings → Passwords are drawn in DESIGN.md §8.9. The maintainer designs them. The rules the code follows:

- The menu opens once per focus on a sign-in field, and only when there's something to offer.
- ↓ ↑ Enter and Escape are the menu's, and never reach the page.
- The save card never takes focus, and goes after a minute unused.
- ↻ generates by Ctrl+Shift+K (⇧⌘K), taken only while the menu is open.
- A locked vault offers *Unlock passwords* and nothing else.

## 10. Sync, import, export, passkeys, HTTP sign-in

**Import** is CSV only. A Chord file goes through Your data. The import-file utility process reads the file and sends the sign-ins straight to chord-data over a port, never through main. chord-data stages them in memory, under an id main made, until they're imported, undone or let go (after 10 minutes). Only chord-data compares and writes (`packages/data/src/password-transfer.ts`).

- Columns are found by name, compared without case, spaces, `_` or `-`: the headers of Chrome and Edge, Firefox, Safari, and two other managers, plus common names such as `website`, `login` and `email`. A file without an address or a password column is refused, and says which.
- A preview comes before anything is written: new, the same, and different. A sign-in matches when its origin, username and realm match exactly, never by its site. It's different when the password or note differs, and the preview says which. Settings shows no password.
- Rows left out are listed with their row number and why: no address, an app's, not a web page's, no password, too long (refused, never cut), or not a sign-in. One-time-code secrets are never kept, and are counted.
- Several addresses in one field are read as pieces, and the first that works is used. The same file again imports nothing.
- Chord reads only the file you chose. It never reads another browser's password store.

**Passwords go in and out only in an encrypted file** (decision 6). A plain export never carries them, and says how many were left out; the import reads a `login` record only from an encrypted file. Exporting passwords refuses a file passphrase that matches the vault's, and goes ahead only if that check can be made. The export stops if the vault locks part way.

**Export** writes Chrome's CSV shape (`name,url,username,password,note`) after the passphrase check. A CSV's values are never changed: there's no spreadsheet-formula escaping, which would change a password. A sign-in box's realm goes out as its address, so a CSV brought back makes it a form's. Chord's own file keeps the realm.

**Sync** (phase 5, not built) has its own switch, *Sync passwords too*, off by default and shown only once sync is on. It uses the folder's end-to-end encryption, refuses a weak passphrase for a folder that carries passwords, and compacts before the first password is synced. The vault key isn't synced. Records are re-sealed under each computer's own key.

**Passkeys** stay with the OS and with security keys. Electron doesn't let an app be a WebAuthn authenticator.

**HTTP sign-in** (`AuthCard`, the browser's box for HTTP Basic and Digest). Saved sign-ins for the request's exact origin and realm fill the box but never answer it. Sign in sends only the chosen account and username, which main checks against the box's list and window. A box from another site's page isn't filled. Clicks and Enter wait 500 ms. *Remember* saves only the navigation's own 2xx commit. A proxy's password is never saved (decision 11).

**One-time codes** are not planned (decision 7).

## 11. Living with extensions, and with the assistant

- **A known password manager's extension in a chord's profile turns Chord's off there:** no menu and no card. The list of store ids is in code. Settings says which chords are affected, and lets you turn Chord's on there anyway.
- **A chord's switch is a gate, not the detector's reach.** The detector works per profile, so a chord switched off by hand that shares a profile with one that's on still gets the sentinel. Nothing shows there, because every menu, fill and card checks the chord's own switch first.
- **The assistant** can't see the agent's world (4440), and no assistant tool reaches the passwords code. `read_form` already leaves password fields out and never reads values. Settings is a Chord page the assistant can't read. A field Chord filled looks to `read_tab` and `tab_screenshot` exactly like one you typed: dots. The sensitive-field words should be one table in core (`packages/core/src/assistant-forms.ts`), so they can't drift.
- **Effects never see form values** (D13).

## 12. Security

**What it defends against.**

| Threat | Defence |
|---|---|
| A page's scripts reading a password you didn't mean to give it | Nothing fills without your choice in Chord's own view; only `type=password`, visible fields; the fill is checked against the form as it was shown |
| A look-alike site (`paypa1.com`) | No match, so no menu. *Other passwords…* names both sites and asks |
| A hostile frame inside a real site | Matches are for the frame's own origin and the menu says whose form it is (phase 4); before that, other sites' frames get nothing |
| A real site's frame inside a hostile page | Same rule, same wording: the tab's site is named when it differs |
| A page drawing a fake menu, or over the real one | The menu is a separate view above the page; the page can't draw over it, read it or click it. A fake one can't fill anything |
| A page focusing fields by script to make menus appear | A menu fills nothing. It opens at most once per focus and not for a field that isn't visible |
| A compromised renderer asking for other sites' passwords | Main matches on the origin Chromium reports for the sender's frame, and sends values only to that frame |
| A compromised renderer flooding candidates | One per frame, size-limited, memory only, a card only for the tab on screen |
| Markup or scripts in a username or site name | The popover and Settings render text, never markup; lengths are capped |
| Someone with a copy of chord.db (a backup, a synced folder) | Sealed rows and tagged sites; useless without the OS-kept key or the passphrase |
| Someone at your unlocked computer | *Show*, *Copy* and *Export* ask first where the OS lets Chord ask; elsewhere, only a vault passphrase helps. Fill itself doesn't ask, as in Chrome |
| The assistant, or a prompt injected through a page | §11 |
| A hostile CSV | Parsed in a utility process, size and row limits, every address parsed and checked, nothing loaded or opened |

**What it doesn't.**
- **Programs running as you.** With the OS-kept key they can ask the OS for it on Windows and Linux, as infostealers do with Chrome ⚠. The vault passphrase narrows this to the time the vault is unlocked. Settings should say this in plain words rather than imply more.
- **A compromised main process, or a debugger attached to Chord.**
- **A site's own XSS while you sign in:** it reads what you fill, as it would read what you type.
- **Phishing you confirm:** *Other passwords…* with its warning is still your click.

**For ARCHITECTURE.md §14:** the agent is a new, always-present code path next to every page; the page channels are new IPC from web content; and Chord becomes worth attacking in a way it wasn't. SECURITY.md should say how to report password bugs, and the 72-hour process (§14.3) should cover them.

## 13. Tests

The maintainer asked for tests that catch real breakage. There are five layers. Layers 1 to 3 run in CI on every push.

**1. The classifier, in Node** (`packages/core/test/password-parser.test.ts`, `packages/core/test/password-forms.test.ts`). Chromium's unit cases, ported as tables, plus Chord's own table of kinds and vetoes. Property tests over random forms: the classifier never throws, never gives one field two roles, and is stable when unrelated fields are reordered. Firefox's inline-HTML tables need a DOM, and aren't ported.

**2. The corpus, in real Chromium** (`apps/desktop/test/forms`, configured by `apps/desktop/playwright.forms.config.ts`). It uses Playwright's bundled Chromium, not Electron, and runs in seconds.

- DuckDuckGo's `test-forms`, pinned to a commit and checked by hash. Each file is loaded into a page, the agent's scan runs, and its roles are compared with the file's `data-manual-scoring` labels, mapped to Chord's roles. *username OR emailAddress* counts as either.
- **Not vendored.** The files are other sites' markup. A hash-checked, cached download keeps them out of Chord's tree and releases, while CI stays offline after checkout.
- **A baseline file** (`apps/desktop/test/forms/baseline.json`) lists every field Chord gets wrong today. A form that was right and is now wrong fails CI, and one newly right fails until the baseline is updated, so the number only ratchets up. At the last measure, 393 of 458 files were wholly right.
- Chord's own fixtures run here too, and must all pass.
- **test-the-web** (GPL-3.0): its sign-in pages are walked step by step through the real agent, against Chord's own expectations and a fake account. It is fetched at test time into the git-ignored cache, never vendored, and has its own ratcheting baseline.
- **Submit signals:** every clickable element of the corpus is run through the click rule and scored against the `data-manual-submit` labels (`apps/desktop/test/forms/submit-baseline.json`).

**3. Journeys, in Chord** (`apps/desktop/test/e2e`, with fixtures under `apps/desktop/test/forms/fixtures`). Each fixture is a page Chord wrote, one pattern each. Patterns: plain and formless forms; `autocomplete` right, wrong and absent; React-style controlled inputs; forms re-rendered or replaced under an open menu; username first, or password on a new page; email and username together; sign-up, change and reset forms; one-time-code steps and split boxes; a CVC `type=password`; a show-password toggle; hidden duplicates, honeypots and closing dialogs; a failed sign-in that re-shows the form; open shadow roots; same-origin, other-site and sandboxed frames; `http://`, subdomains, look-alike domains and private suffixes.

Each journey asserts end to end: you type, submit and save; the page reloads; the menu lists the account; a choice fills it; the page's script saw the events, and the server received the right username and password. The negatives: no menu on the look-alike, nothing sent to another site's frame, nothing written when the form changed.

Also covered: forged payloads refused; private windows fill and never save; a known manager's extension shows nothing; no password in the assistant's reads or in `chord.db`'s bytes; relaunch reopens the vault, and a missing OS key says so and loses nothing; axe on the menu, the cards and Settings → Passwords.

Playwright's key presses never reach `before-input-event`. So E2E presses the menu's keys with `sendInputEvent` through a test hook, and the key routing is unit-tested.

**4. Data** (`packages/data/test`). The migration; seal and open; a blob moved to another row fails; a wrong key fails closed; tags. CSV parsing is tested against samples: quoted commas, newlines in notes, a byte-order mark, 50,000 rows. The 5,000-row import is held to 100 ms for chord-data's longest task (`CHORD_PASSWORD_PERF=1`).

**5. By hand**, per release that touches this, on each OS. Run it against the large sign-in pages, identity providers' hosted pages, a bank and a router's `http` page. The menu appears, it fills, the site accepts it, and saving is offered once, after a sign-in that worked. Add the keyring cases and Touch ID. `scripts/dev/signin-sweep/README.md` describes the read-only sweep.

**Weekly canary** (not blocking). It loads the public sign-in pages of a fixed list and reports where the detector's answer changed since last week. No accounts, no typing. A real change becomes a fixture.

## 14. Corpus and license notes

- **Upstream test tables** are source under their licenses. Chromium's (BSD-3) is ported, with its notice in `LICENSES/BSD-3-Clause-Chromium.txt`. Firefox's (MPL-2.0) isn't ported.
- **DuckDuckGo's vocabulary** (Apache-2.0) is copied with its notice. Its corpus snapshots are not vendored, because they are other sites' markup (§13).
- **Apple's lists** (MIT) are vendored with `LICENSES/MIT-Apple-password-manager-resources.txt`.
- **The Public Suffix List** data is MPL-2.0, and `tldts` is MIT. Both are listed in `LICENSES/THIRD-PARTY-NOTICES.md`.
- **test-the-web** is GPL-3.0. It is tested against and never vendored. Nothing from its repository is in the tree.
- **Other password managers' code** (GPL-3.0 and others) was read for ideas only. Academic password datasets without a license are read, never copied.

## 17. Risks and sources

- **Wrong detections** erode trust. The corpus ratchet and fill-on-choice limit the damage: a miss is a missing menu, not a leak.
- **Wrong saves** are limited by the submit signal, the reappeared-form check, the vetoes, and an editable username.
- **Cross-site leaks** are limited by main matching on Chromium's origin, and by sending values to one frame. Each phase gets a security review.
- **Form heuristics are never finished.** The canary and the baseline turn reports into fixtures.

**Sources:** Chromium's form parser (BSD-3); DuckDuckGo's autofill (Apache-2.0); Apple's password-manager resources (MIT); Firefox (MPL-2.0, for ideas); Electron 45; `tldts`; the Public Suffix List.

## M0 findings (2026-11-15)

*The spike ran on 2026-11-15 on Electron 45.2.3, with the page sandboxed, context-isolated, and its preloads registered on the session, as Chord's tabs are. Its code isn't in the tree. Times were compared only within one run.*

**Answers.** Option B holds. The card, the keys and the sentinel work as §4–§8 describe.

1. **The sentinel and world 4440.** A sandboxed preload registered with `registerPreloadScript` wakes the agent through `contextBridge.exposeInIsolatedWorld(4440, …)`. The page can't see the agent, and a strict page's CSP doesn't apply to it. Main gets each message with `event.senderFrame.origin`. Turning the feature off needs no restart. The fallback, with the agent compiled into the preload, costs about 1.9 ms per page, so it isn't used.
2. **Frames.** From the top frame, `contentDocument` is reachable for same-origin and `srcdoc` frames. It's `null` for another site's frame and for a sandboxed frame without `allow-same-origin`. The preload doesn't run in frames, so the sentinel looks into same-origin frames itself, and the agent does for frames added later.
3. **The card and keys.** The card stayed under its field to the pixel at 80%, 100% and 150% zoom, after scroll, resize and split view. With the card open, ↓ ↓ ↑ Enter went to `before-input-event`, and the page's `keydown` saw none of them. **A click on the card takes focus from the page.** Main hears the press in `before-mouse-event`, lets the row get the click, and focuses the page again on mouse up. The field still sees one `focusout` and one `focusin`, which a validate-on-blur site reacts to.
4. **The bake-off.** On DuckDuckGo's 563 forms, files wholly right (of the 457 with credential fields): the bare port 297 (65.0%), with the additions 369 (80.7%), DuckDuckGo's own 380 (83.2%). Username detection matches DuckDuckGo's. The current-or-new variant lags, mostly on sign-up forms. Option B is confirmed, and C's matching code isn't needed. The labels are DuckDuckGo's own, so treat the numbers with caution.
5. **`nodeIntegrationInSubFrames`.** With 61 frames and preloads acting in every frame: first load +17% (+257 ms), renderer memory +6% (+71 MB), renderer CPU +25%. With each preload returning at once where it isn't meant, `prompt()` mended in frames (only the top page watching for blank frames), and main asked once per frame whether its page is an agent's tab's (#922; measured on CI as the median of 16 passes' own on − off, three runs each on Linux x64 and Windows x64, #937): load −4 to +82 ms, a frame's first script +23 to +150 ms, memory +7 to +32 MB; renderer CPU +3 to 9% (#923's runs). **On in every tab** since #922. Phase 4 (the sentinel in other sites' frames) still waits for its own route.
6. **The preload.** The sentinel runs in 0.1 ms, within memory noise. Waking the agent costs 4–6 ms and +0.35 MB on a sign-in page.
7. **`PerformanceObserver` in the isolated world** sees what the page's own observer sees, `responseStatus` included, once a body is read. It's a hint for §4's success check, never the only signal.

**Plan adjustments.**

1. Register the sentinel only while passwords are on.
2. Ship the port with the additions. Take DuckDuckGo's vocabulary for the password variant, and for odd `type=password` fields such as security answers, tax ids and PINs.
3. Score *username OR emailAddress* as either.
4. Clicks on a row go through main, as in finding 3.
5. E2E presses the menu's keys with `sendInputEvent`, through a test hook.
6. Other sites' frames are out of the plan until Electron offers a per-frame route. *Copy* from Settings is the answer for them.
7. For phase 3's same-origin frames, the sentinel looks into them, and the agent follows frames added later.

Still by hand: keys and focus with a real keyboard and pointer on macOS and Windows, at 150% zoom and in split view, and on a Wayland desktop.

## Phase 1: the vault, as built (2026-11-15)

- **Storage** follows §8's schema. `login_use` is keyed by chord (`chord_id`), not by profile. `login_never` seals each site's name, so Settings can list *Sites Chord never saves for*.
- **The passphrase** is chosen with the first password: Settings' *Add a password…*, the save card (its step is `apps/desktop/src/renderer/shared/PassphraseStep.tsx`), or Settings' *Choose…*.
- **Locking** is as §7, with *Lock now* in Settings. *Keep unlocked* isn't offered on Linux without a keyring. The lock's clock starts whatever opened the vault. A lock always hides a password Settings is showing. Changing a sign-in's address in Settings needs the passphrase typed in the last 5 minutes, since the address decides where it fills.
- **Extension rule** (§11): `PASSWORD_MANAGER_EXTENSIONS` is in code. `settings.passwords.onChords` holds a chord's switch turned on despite a manager. `settings.passwords.offChords` holds one turned off by hand where none is, and it wins.
- **The API** (`apps/desktop/src/main/passwords/service.ts`) is `accountsFor(origin, chordId)`, `passwordFor`, `candidateFor`, `saveCandidate`, `never` and `askUnlock`. Each takes the frame's origin as Chromium reports it, and the tab's chord. Private windows fill and never save or record use. A proxy's sign-in is refused. A *Never* site gets no card. A chord id main doesn't know gets nothing.
- **The detector's switch** is `settings.passwords.enabled` and the chord lists. `setEnabled(on, profileIds)` is called only when the profiles change.
- **Matching** (§5) is `packages/core/src/password-sites.ts`. `tldts` is a subpath, so no renderer bundles the list.
- **Left out:** import and export (phase 2) and sync (phase 5). The tables aren't record types, so sync and exports carry no passwords.

## Phase 1: the detector (built 2026-11-15)

- **Classifier:** `packages/core/src/password-parser.ts` (Chromium's port, server and model predictions left out), `packages/core/src/password-forms.ts` (§4's additions) and `packages/core/src/password-vocabulary.ts`.
- **Sentinel and agent:** the sentinel is §8's. The agent scans the main frame (`<form>` and formless), reports candidates and the focused field's box, and adds nothing to the page.
- **Saving detection** (`apps/desktop/src/main/passwords/detector.ts` and `apps/desktop/src/main/passwords/saving.ts`): submit and navigation, the reappeared-form check, a form going with no navigation, and the `PerformanceObserver` as a hint only.
- **Main-side API:** `createPasswordDetector()`, with `setEnabled(on, profileIds?)`, `attachSession`, `attachPage`, and the events `focus`, `blur`, `submitted`, `signedIn` and `failed`. Phase 1 is the main frame only. Private windows never get `signedIn` or `failed`.
- **Channels** added to §8: `forms` (each credential form's fields by type, id and name, for the reappeared-form check) and `hint` (the status from the `PerformanceObserver`).
- **How it differs from the plan:**
  - A navigation counts only after a submit signal, and an error vetoes success for the rest of the window.
  - The reappeared-form check matches fields by type and by id or name. A held field with neither is matched by type alone, cautiously.
  - A script's 200 with an error in its body, followed by a link clicked within the 10 s watch, reads as a sign-in. Nothing the agent sees tells the two apart.
  - A page can clobber document properties. The agent reads through prototypes, and the sentinel can only be kept asleep by such a page.
- **Measured:** 393 of 458 corpus files wholly right at the last measure. The agent is 28 KB minified.

## Phase 1: the menu, fill and the save cards (built 2026-11-16)

- **The menu** (`apps/desktop/src/main/passwords/assist.ts`) opens on focus, once per field, placed from the agent's box and the page's zoom. It's a small view of its own, anchored to the field, and made the first time a sign-in field takes focus in a window. It holds usernames and hosts only. Rows: *Other passwords…* (to Settings), *Unlock passwords* while locked, and *This page isn't secure* on `http`. It follows its field through scroll, zoom and resize, and waits out of sight.
- **Keys** go through `before-input-event`, only while the menu is open. They're routed by `apps/desktop/src/main/passwords/menu-keys.ts` and taken until the keys it took are over.
- **Clicks:** main hears the press in `before-mouse-event` and lets the row get the click. For a second after the press, main lets the field's blur go by without closing the menu, then focuses the page again once the press is over.
- **Fill** (`passwords:fill`) goes only to the frame, origin and document the menu was shown for, checked in main. The agent checks again (§5), then writes with the native setter, `input` and `change`, and outlines the fields. The result, `filled`, says when nothing was written, and a toast says so.
- **Cards:** `signedIn` → `candidateFor` → the card → `saveCandidate`, or `never`. The save card's eye fetches the password from main when pressed. The card hides after a minute unused, but not while focus is in it. The key in the address brings a closed card back while the candidate lasts: until `HOLD_MS` after typing, or until Save, Never, passwords turned off on the chord, leaving the site, a navigation of your own, a failed sign-in, or the tab closing.
- **A locked vault** at a sign-in still gets the card. Save asks to unlock first.
- **Sign-up and change forms** get no menu and no card here. Phase 2 added them.

## HTTP sign-in (built 2026-11-16)

- **Fill.** The box asks the vault for sign-ins saved for the request's origin and realm, from the request main answers. The popover gets usernames only, best first. The box opens with the first username, a mask, and Sign in focused; a chooser picks another. The vault gives the password only on Sign in. A box waits up to 400 ms for the vault.
- **A subframe navigating to another origin** than its page's box says so (*Asked by [host], inside [other page].*) and isn't filled. Signing in then takes a click.
- **Clicks and Enter wait** 500 ms (`durations.promptInputDelay`). Cancel and Escape always work. **Locked:** an *Unlock passwords* row, and unlocking fills the box.
- **Remember** is off for a site with nothing saved, and on when the box was filled. The typed password stays in main (`apps/desktop/src/main/http-auth.ts`), never logged, until the server answers. Only the navigation asking for the box, through its own redirects, committing that address with a 2xx, saves it. Another navigation in the frame, another status (a 401, a router's 403), a failed request, Cancel, or 5 minutes drops it.
- **An update says so**, with Undo once, for as long as the toast could last, and only while the password is still the one the update wrote.
- **Storage:** the sealed blob's `realm`. A form is never offered to a box, and a box never to a form. The box's match is exact. A proxy's box never asks the vault, and never saves.
- **Known limits:** a box answered for a page script's request, not a navigation, offers no *Remember*. A server that answers a wrong password with a 2xx page reads as accepted.

## The sign-in sweep (2026-11-16)

The sweep tool and how to run it are in `scripts/dev/signin-sweep/README.md`. Its results stay outside the repo.

## Phase 2: import and export (built 2026-11-17)

- **Limits:** 64 MB of CSV; 50,000 rows (the rest counted); 64 KB a field; 200 columns; 1,000 listed rows; 10,000 listed conflicts; 64 M characters of sign-ins held from one file.
- **Conflicts** are chosen by their place in the file. Settings sends whichever list is shorter. Past 10,000 that differ, the switch decides.
- **Undo** lasts for the session, from the card and the window's toast. What came in goes, and what was replaced comes back as it was, sealed, with no key needed. One you changed since stays as you left it. An Undo that fails part way is kept by main too, and pressing Undo again takes back the rest.
- **The vault must be open or made.** With none, the preview shows everything as new, and *Import* asks for the first passphrase. Locked, the file is read but not compared until it's unlocked.
- **Exporting passwords** opens the port only after the passphrase check, and only while the vault stays open. The export process closes any port it's given, unless the file is encrypted and asked for passwords.
- **Importing a Chord file** stages its `login` records the same way, and brings them in last. A `login` record leaves out the password before the last change, which chords used it, and the never list.
- **Security review rules:** an unfinished import keeps its Undo, and each batch is checked whole in chord-data.

## Phase 2: the generator, sign-up and change (built 2026-11-17)

- **Generator:** `packages/core/src/password-generator.ts`, run in main by `apps/desktop/src/main/passwords/generator.ts`. The default (decision 13) is about 105 bits, counted per place as a lower bound. Run limits aren't subtracted yet (#60).
- **Rules precedence:** `passwordrules`, then Apple's rules for the site, then `minlength` and `maxlength`. A source that says nothing passes to the next. Every password made is checked against its rules, and rules that can't be met give no row.
- **A floor under "strong":** rules that hold a password under about 40 bits still get the strongest one they allow, labeled in words (*Only 4 digits, as this site asks*). Look-alikes (`0 O o 1 l I |`) are left out unless the rules leave no other choice.
- **The menu row:** on a new-password field of any form but a first step, *Use a strong password* comes first, in mono, with the site's rules in words under it where they shaped it, and ↻ at the row's end (Ctrl+Shift+K, ⇧⌘K). The row takes no Enter or click for 500 ms after it opens.
- **Presave:** a generated password is saved as it's filled, as *Not confirmed*. The tab offers the same one again for 10 minutes (`PRESAVE_MS`), after a reload or a second step. ↻ in the same form changes it, and a rejected submit (`failed`) counts as none.
- **Confirmation:** the entry takes its username at its form's submit. A sign-in that works confirms it (*Your new password for example.com is saved.*). A *Not confirmed* entry stays in the vault and Settings for good, and the menu shows it for a day (`UNCONFIRMED_IN_MENU_MS`).
- **Sign-up:** the save card, titled for the new account.
- **Change and reset:** the agent's candidate at submit carries the current password beside the new one. The account is the saved one whose password is the current field (`matchCurrent`). The form's username only chooses among several. One match gives the update card, applied only on **Update**. None or several gives *Which account on example.com did you change?* with a chooser, and *Save as new* keeps it as another sign-in. None saved gives the save card. Filling a change form puts the account's password in the current field only.
- **Change password on the site:** Apple's page for the site where its list has one, else `/.well-known/change-password`. Only over https. Main works out the address from the sign-in Settings showed, never from the renderer.
- **Security review rules:** 20,000 characters at most per generation, and rules that can't be met are remembered for the document. The presave is offered again only while the vault is open. The frame is checked before a password is saved. **Private windows** get no generator.

## Phase 3A: two-step saving and formless submits (built 2026-11-18)

- **A first step's username** (the `step` channel, once per submit): a form the classifier reads as username-only sends its username at a submit signal. At your Enter or click it's taken as it is. At a form's `submit` alone, only a typed or filled one counts. Never one or two digits, never at a blur, never for a search, a newsletter, or a sign-up's email.
- **Main keeps it** for the tab and site, in memory, for 5 minutes (`FIRST_STEP_MS`), one per site. It's used at most once: the next sign-in on its site takes it away, worked or failed.
- **A password step with no username** (a new document, or a re-render that drops the field) takes the first step's username, for the save card and for a presave. The password step's menu lists that account first.
- **Formless submits** are §4's rule. **Measured:** over every clickable element in the corpus (34,258), 279 of the 410 labeled submits are found, and 363 are false (1.06%). The corpus stays at 393 of 458 files.

## Phase 3A-2: did a sign-in with no navigation work? (built 2026-11-19)

- **The agent's watch** holds the password fields the submit classified, by `WeakRef`, with their descriptions and never their values. A redrawn field counts as the form still there (§4). *Gone* waits for quiet: 1.5 s with no DOM change, no request answered, and no busy marker (`aria-busy="true"`, `role=progressbar`). A spinner, then the form back with *Wrong password*, is still. At the 10 s deadline, a busy marker still shown is still. After *gone* there, the page's errors are read for 3 s.
- **Hints:** only requests started at or after the submit count. Errors have a cap of 10, so a page's polls can't use up the hints before a 401.
- **Main's tracker** keeps a sign-in as `lately` for 10 s (`LATE_ERROR_MS`). A 400 or more then makes it `failed`. A navigation in the window is judged as a submit's is: an error or the sign-in form again is `failed`; a new page without it is `lateJudged`. A navigation you start yourself forgets it.
- **Until it's judged, nothing held commits.** The tab counts as judging until the outcome. At `LATE_NAV_CAP_MS` after the window, a timer ends it as unjudged, and the sign-in's card goes. A held confirmation is canceled. A new submit on the tab ends the old sign-in's judgment first, as `failed` with `superseded`, quietly.
- **The late window in the cards:** Save, Update or *Save as new* pressed before `lateUntil` waits (*Saving…*, with *Waiting a moment for example.com to confirm the sign-in.*), and × cancels it. A late error cancels it, with *The site didn't accept that password, so Chord didn't save it.* A generated password is confirmed only after the window closes with no error. A late error leaves it *Not confirmed*, and its card says *example.com didn't take your new password.*
- **Private windows** never get `signedIn`, so nothing waits there.
- **What Chord can't see:** a request whose body the page never reads, a request to another origin, or a WebSocket message. There, a sign-in with no navigation is decided by the form alone.

## Phase 3B: open shadow roots (built 2026-11-18)

- **The scan walks open roots** (`deepControls`), in tree order, with roots inside roots too. It's bounded to 2,000 controls, 250 ms and 1,000 roots. `createTreeWalker`, `shadowRoot` and `tagName` are read through the prototypes, since a page can clobber them.
- **A field in a root with no `<form>`** belongs to the form its host is in.
- **Events through roots.** Focus, typing, Enter and clicks are read from `composedPath()[0]`. `submit`, which doesn't cross roots, is listened for in each root that holds a form. The focused element is followed through each root's `activeElement`. Fill writes into the field in its root, with the native setter, then `input` (composed) and `change`.
- **Opacity waiver:** a design system's empty, unfocused text field may fade under its resting label while plainly visible. Opacity is waived only when the field is in an open root that holds no other field, is empty and 4 px or more each way, and its root's host is shown. Anything else gets nothing.
- **Which button submits stays main's.** In a `<form>`, a root's field counts as the form's, so its buttons submit it. For a formless field, the button's scope is main's, so a formless field inside a component isn't submitted by a click on a button. That gap is deferred to #66.
- **A click inside a root** that no known form answers scans the page afresh once, unless a scan has just run.
- **The sentinel adds no deep look at load.** It wakes on focus or typing in a root, read through `composedPath()`, and looks at the focused element's root chain at parse and load. A page whose only password is in a root, never focused, stays asleep.
- **Closed roots** are out of reach of any script, the agent's too. A fixture checks that nothing is taken from one.
- **A click inside a root** that no known form answers scans the page afresh once.

## Phase 3C: same-origin frames (built 2026-11-19)

- **Which frames.** The top frame's agent reaches `<iframe>` and `<frame>` elements in its document and its open roots: 3 levels deep at most, and 20 used at once. One look goes through 100 frame elements at most. A frame is used only while all of these hold:
  - Its watcher heard its current document load, and never saw a `sandbox` attribute on it, since the flags last until its next navigation. The sentinel's attribute-only `MutationObserver` sees every `sandbox` change. A frame inside an open shadow root is never used, since nothing watches attributes there.
  - Its document is reachable, and its window's origin is the top's and not opaque. The agent probes the frame by setting `document.domain` to `''`, and accepts only Chromium's exact clean refusal message. Any other answer refuses the frame.
  - Its address is http(s), never `about:blank`, `srcdoc`, `data:` or `blob:`, and a real navigation made it as it is now: its window has a navigation timing entry for that address.
  - Its `documentElement` is the one it had when first used. Another one means it was rewritten, and it's refused for good.
  - Every frame above it holds the same.
- **Checked at every use:** each event, the focus box and each fill. A frame that navigated, was sandboxed, went to another site or left the page gets no focus and no fill.
- **Released** when its frame goes. Its listeners, forms and slot go with it, and a blur goes to main if it had focus.
- **Main is unchanged.** Every message comes from the top frame, whose origin main checks. A frame's agent touches only a document of that same origin.
- **One bridge** (`apps/desktop/src/passwords/agent/frames.ts`): one counter for form ids, the forms of every agent as one report, a fill routed to the agent whose form it names, and a `blur` dropped when another agent has sent `focus`.
- **Realm:** the agent reads and writes a frame's elements through the top realm's native getters, setters and `dispatchEvent`, since a frame's elements belong to its own realm.
- **Transforms:** a scaled frame's focus box is scaled, so the menu lands under the field. Under a CSS zoom, rotation or skew there's no focus box, and so no menu.
- **Refused for good:** a frame whose page called `history.pushState`, a frame inside an open shadow root, and a frame whose document loaded before the frame above it was in use.
- **Sandbox headers:** a CSP `sandbox` that includes `allow-same-origin` is closed by the probe above. A top-level page sandboxed by its CSP header gets no agent (#512). **Limit:** a tab that a sandboxed page opens loses its sandbox and gets an agent like any page (#598).
- **Frame status:** a frame's submit candidate carries its document's address (`frameUrl`). Main accepts it only from the sender's origin, and follows that frame's commits through the 10 s late window. A 400 or more vetoes. A 200 with the form drawn again takes the sign-in back.

## Phase 3D: recipes and codes after the password (built 2026-11-19)

- **Recipes** (`packages/core/src/password-recipes.ts`, applied by `apps/desktop/src/passwords/agent/recipes.ts`) cover four identity providers' sign-in pages: the identifier and password steps of their hosted widgets. A recipe applies only to its own host, and only over https. A `*.` pattern covers subdomains, never the bare domain. A recipe adds only these:
  - **Fields.** Its `username` selector's field is the username. Its `password` selector's field is the current password, but only on a `type=password` field you can type in now. With a password, the form is a sign-in. Without one, a shown username makes a first step. Any other field that held those roles loses them. Sign-up, change and reset forms are never touched.
  - **Submits.** The element its `submits` selector matches submits the form that holds the recipe's fields. It goes through the click rule's refusals: never a toggle, a help link, a pressed button, or the password's own eye.
  - **Several forms.** The one with a visible recipe field, or a field you typed in or had filled. Then the nearest button, by shared scope. Two equally near, or a scope too deep to measure (more than 1,023 ancestors), gives none.
  - **Never frames.** A selector that matches nothing changes nothing.
- **Read-only sweep.** The providers' pages are checked by hand with `scripts/dev/signin-sweep/providers.mjs`, never in CI. Each recipe carries a `verified` date.
- **Codes after a password** follow Apple's appended-code list. `appendsCodeToPassword` in `packages/core/src/password-quirks.ts` matches by registrable domain, so a listed host covers its subdomains. On a listed site, a saved password followed by 6–8 digits is the same password, and no update card is shown. Five or nine digits are another password. On other sites, 6 digits after a saved password are a new password.
- **Trimming** (the maintainer's design 1A): on a listed site, a new sign-in's save card, whose password ends in 6–8 digits, saves it without the last 6. A digits-only password is never trimmed, nor a sign-up's, an update's, a generated password's, or the sign-in box's. Save sends both passwords, and the vault compares both before writing. If either matches a saved sign-in, nothing is written.
- **The card** shows *This site takes a sign-in code after the password, so Chord left off the last 6 digits.* Its *Keep them* switches to *Chord will save the password as you typed it.* The eye shows exactly what Save will save. The switch is disabled while Save waits on the late window.
