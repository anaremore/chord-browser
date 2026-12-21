# S9: Chrome extensions

**Result: partial.** Electron 45 alone runs 2 of 6 test extensions' service workers. The iamEvanYT fork of electron-chrome-extensions runs all 6, and uBO Lite blocks ads on its own. Password managers load to their sign-in screens. Sign-in, unlock and autofill weren't exercised (no accounts in automation). Evidence: `spikes/s9-extensions/` (Windows 11, Electron 45.0.0, Chromium 156, 2026-10-22).

**Recommendation:** ship on the fork, vendored as `packages/chrome-extensions` behind `ExtensionHost`, with Chord's own verified Web Store installer. See [Recommendation](#recommendation).

## Results per extension

| Extension | Electron 45 alone | Library 4.9.0 | Fork 4.9.5 |
|---|---|---|---|
| uBO Lite | **fail:** worker dies on `chrome.commands` | **fail:** `browser.commands` | **pass:** enables its own rulesets; blocks on first load |
| Dark Reader | partial: popup barely renders | **pass** | partial: loses `storage.sync` in the worker |
| Bitwarden | **fail:** worker dies on `webNavigation` | partial: popup shows sign-in | partial |
| 1Password | **fail:** worker dies on `contextMenus` | **fail:** `browser.windows` | partial: reopens its welcome tab each launch |
| Proton Pass | partial: popup loads | partial: popup clipped (upstream #177) | partial: popup 616×469 |
| Google Translate | **fail:** worker dies on `contextMenus` | partial: no menu item (created in `onInstalled`) | partial |

**Capabilities.** The fork plus Chord's work covers: MV3 workers (classic and module), content scripts (6 of 6), DNR blocking and redirect (uBO Lite enables its own rulesets), popups, `chrome.tabs` and `chrome.windows` through Chord's callbacks, context menus, `storage.sync` as a view of `local` (#1017), and isolation from other profiles and `chord-ui`. Electron alone lacks `contextMenus`, `commands`, `webNavigation`, `tabs.query` for the active tab, and `onInstalled`. Missing in both: `sidePanel`, `userScripts` (see S16), `fontSettings`, `downloads`, `privacy`. Native messaging works in the library, with framing bugs ⚠.

**Why workers die:** the library patches only `chrome`, but Chromium 148+ also exposes a native `browser` namespace, which some extensions use. The fork mirrors its APIs onto `browser`. `onInstalled` never fires in Electron, because its loader skips Chrome's install step, and that's likely why manifest-enabled DNR rulesets stay off ⚠.

**Blocking:** the fork plus enabled rulesets block the test ad and tracker requests, and a dynamic rule blocks a test host. Rulesets and dynamic rules survive a relaunch. The same rule doesn't touch the in-memory UI session.

## Libraries

| | electron-chrome-extensions 4.9.0 | Web Store helper 0.13.0 | iamEvanYT fork 4.9.5 |
|---|---|---|---|
| Activity | One maintainer; no npm release in 15 months; 31 open issues | same repo | `patched` branch, last push 2026-07-01 |
| Licence | GPL-3.0 **or** a Patron licence | MIT | the same dual licence |

**The fork fixes:** `browser` mirroring, `storage.session`, `dispatchRuntimeInstalled`, popup sizing, `tabs.getCurrent`, and a Web Store origin check. **Still broken in both:** the Web Store installer verifies no CRX signature; `storage.managed` aliases `local`, which makes some extensions' storage balloon (#158) ⚠; native messaging assumes one message per chunk and counts string length, not bytes ⚠. Upstream regressions to watch: #172 (MV3 workers broke in Electron 40), #184 (Electron 42+), #185 (nested extension iframes). A clean-room equivalent is about 4–6 engineer-weeks ⚠: revisit after 1.0.

## Licence

- **Chord's desktop app is `MIT AND MPL-2.0`** (`apps/desktop/package.json`). Full texts and third-party notices are in `LICENSES/`.
- **The vendored `packages/chrome-extensions` is GPL-3.0-only**, with its own licence files kept in its folder. A binary that ships it is therefore distributed under GPL-3.0 (decision D1, option a): ship `LICENSES/GPL-3.0.txt`, offer the Corresponding Source, and keep Chord's own files under MPL-2.0. MIT is GPL-compatible.
- Downstream redistributors inherit GPL-3 for binaries that include the library. A fork that wants MPL-only binaries replaces the `ExtensionHost` implementation. Not legal advice.

## Recommendation

1. **Library, not own implementation, for Phase 1.** Vendor the fork as `packages/chrome-extensions`. Chord code talks to it only through the MPL-2.0 `ExtensionHost` interface, one instance per profile session. Send generic fixes upstream.
2. **D1 = (a):** GPL-3 combined binaries, as ARCHITECTURE.md §16 recommends.
3. **Chord's own Web Store installer and updater** (MPL-2.0). Don't use the Web Store helper: it skips signature checks and needs a privileged preload in every frame.
4. **Chord owns the install step Electron skips:** record installed versions per profile, dispatch `onInstalled` once, and enable manifest-enabled rulesets on install. Retry with backoff for up to 15 s, since a worker that's still starting can't be sent to.
5. **Revisit clean-room after 1.0.**

## UI integration

- **Action buttons** are rendered by the shell from state main reads through the library: the sidebar URL pill, the minimal bar, and the Windows/Linux strip.
- **Popups** are a popover-style view: a WebContentsView above the tab views, sized to the popup. Chord measures the page itself with a script in its own isolated world (`apps/desktop/src/main/extensions/sizer.ts`), because `enablePreferredSizeMode` reports only for pages that start in the view's first renderer process. Size is clamped to 25×25–800×600 and to the window. A click outside, Esc, a tab switch or window blur closes it. This also works on Wayland.
- **`chrome.tabs`** maps onto live `TabNode`s (tab ID is `webContents.id`). `createTab` becomes `tab.open` in the active chord's Today. **`chrome.windows`** maps onto Chord windows; `popup` windows open as child windows, like OAuth popups.
- **Context menus** append to Chord's native menu. **Options pages** open as a normal tab. **Keyboard:** `commands` register in Chord's shortcut registry, unassigned unless `suggested_key` is set.
- **Limits** (2026-12-03): an extension has what its manifest requires, and no more. Optional permissions are refused without asking. An extension that counts on `activeTab` sees a tab's address only after your click on its button. The install-time permission prompt is planned, not built. See `packages/chrome-extensions/CHORD-CHANGES.md`.

## Installing from the Chrome Web Store

- **Download** from the store's update endpoint, which returns `version`, `codebase` and `hash_sha256`. The SHA-256 must match (6 of 6).
- **Verify CRX3** as Chromium's verifier does: every proof verifies over the signed header and zip; one key hashes to the requested ID; one is the store's publisher key. A flipped archive byte fails; a wrong ID is rejected.
- **Unpack** with a traversal-safe zip reader, and write the developer key into `manifest.json` so the ID stays the store ID.
- **Updates:** check on launch and on a timer. On a new version, download, verify, unpack beside the old one, reload, and dispatch `onInstalled {reason: 'update'}`.
- **Entry point:** "Add to Chord" on a store detail page, and Settings › Extensions.
- **Terms:** no user-facing store term about non-Chrome browsers was found ⚠.

## Security posture

- **Chord's UI is out of reach:** `chord-ui` is an in-memory session, where Electron refuses extensions. Scripting and tab calls against it fail, and DNR rules don't apply there.
- **Profiles are isolated:** a second profile's session had no extensions and no content-script worlds.
- **Extension pages count as tabs** in Electron alone. The library limits them to tabs Chord registers.
- **New surface:** the library's frame preload runs in every web page of a profile that has extensions (measure its cost, S16 §4). Native-messaging hosts keep the `allowed_origins` check. Extension webContents get the same window-open and navigation hardening as tabs.

## Risks

| Risk | Likelihood / impact | Mitigation |
|---|---|---|
| The fork or upstream breaks on an Electron major (40 and 42+) | High / high | Vendored code; the extension E2E suite gates the patch process. |
| Password-manager autofill fails where automation can't see (inline menus, #185) | Medium / severe | By-hand checks with real accounts on all three OSes. |
| GPL-3 binaries deter contributors or downstream users | Low / medium | The `ExtensionHost` seam keeps an MPL-only path; Chord's source stays MPL-2.0. |
| Google restricts non-Chrome downloads from the update endpoint | Low / high | Fall back to unpacked or `.crx` install. |
| Storage bloat (#158) and six workers per profile | Medium / medium | Fix the alias; measure memory with the suite loaded. |

## Still to check

- By hand, Windows first: sign in to a few password managers; autofill from the popup and the inline menu; context-menu autofill.
- Popups on screen (the spike never showed a window), and desktop-app links with the password managers' apps installed.
- uBO Lite on real ad-heavy pages; macOS and Linux (X11, Wayland) runs; the Web Store flow and a real version update end to end.
