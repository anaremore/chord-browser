# Chord's changes to electron-chrome-extensions

Changes made by Chord contributors to the vendored source (fork commit `25cf4d7`). The diff against
the commit "Vendor electron-chrome-extensions 4.9.5 (iamEvanYT fork), unmodified" shows each one.

## 2026-10-22

- **`src/browser/index.ts`**
  - A `preloadPath` option: Chord bundles the preload itself, so the path is passed in rather than
    resolved from `node_modules`.
  - Methods for an app that draws its own toolbar: `getActionState()`, `getActionIcon()`,
    `activateAction()` and `getActionMenuItems()`.
  - `enableStaticRulesets()`: turns on declarativeNetRequest rulesets from the extension's service
    worker. Chrome does this at install; Electron skips that step.
- **`src/browser/impl.ts`**: an `openActionPopup` hook. When the app implements it, the library calls it
  instead of opening its own popup window. Chord shows popups in a view inside its window instead.
- **`src/browser/api/browser-action.ts`**
  - `getIcon()`, factored out of the `crx://` handler.
  - `getState()` and `activateClick()` are public.
  - The `openActionPopup` hook.
  - A `browser-action-updated` event on every change, not only when preload observers are registered.
  - The icon response body is a `Uint8Array`; `Buffer` isn't a `BodyInit` in current Node typings.
  - *(2026-10-25)* `getIcon()` reads icons an extension draws (`action.setIcon`'s `imageData`), which arrive as
    pixels (`src/browser/api/pixels.ts` makes them a PNG), picks the closest size from a set, and falls back to the
    extension's own icon when one it set can't be read, rather than none. Upstream dropped `imageData` from
    Manifest V3 extensions, so Tampermonkey, which draws its icon in its service worker, showed no icon at all.
  - *(2026-12-18)* Per-tab action state is stored in a `Map<number, ExtensionAction>` and `tabId` is validated as a
    non-negative integer so an extension cannot pollute `Object.prototype` via `tabId: '__proto__'`.
- **`src/browser/api/pixels.ts`** *(new, 2026-10-25)*: pixels to PNG (RGBA, no filter, Node's `zlib`), with
  the checks on what an extension sends (sizes add up, at most 512 px a side).
- **`src/browser/router.ts`**: `queueAndSendEvent()` waits for the *target* extension's listener. Before,
  any extension's listener for the same event ended the wait, and the event could be sent to no one.
  This affected `dispatchRuntimeInstalled()`. A candidate for upstream.
- **`src/renderer/index.ts`** *(2026-10-25)*: `action.setIcon` turns `imageData` into `{ width, height, rgba }` (the bytes as
  base64) in the extension's own world, before the call crosses to the preload, where an `ImageData` can't go; the
  canvas-based conversion, which a service worker can't run, is gone.
- **`src/renderer/index.ts`**: extension service workers listen for `chord.enableStaticRulesets` and call
  `chrome.declarativeNetRequest.updateEnabledRulesets()`.
- **`src/preload.ts`**: no debug logging into every web page's console, and no `printIsolatedWorlds` debug
  global.
- **`src/browser/api/lib/native-messaging-host.ts`** and a new **`native-messaging-frames.ts`**: messages to a
  native host are sized in bytes, not characters. Messages from it are reassembled across stdout chunks, and
  several in one chunk are all delivered. A message over Chrome's 1 MB limit, or one that isn't JSON,
  disconnects. Before, non-ASCII or large messages (password managers send both) broke. A candidate for
  upstream.

New files, not from upstream: `package.json`, `tsconfig.json`, `build-types.mjs`, `types/` (generated),
`src/browser/api/lib/native-messaging-frames.ts`, `test/`, this file, and `README.md`. Upstream's README is kept as `UPSTREAM-README.md`.

## 2026-11-26

- **`src/browser/impl.ts`**: `navigateTab`, `reloadTab` and `goTab` hooks (#326).
- **`src/browser/api/tabs.ts`**: `chrome.tabs.update({ url })`, `reload`, `goBack` and `goForward` call those hooks when
  the app implements them, rather than moving the page itself. Chord holds such a load until the tab's session is
  ready (its proxy set, its ad-blocking rules on), and drops a load already waiting for it. Without the hooks, as
  upstream. With `navigateTab`, `tabs.update({ url })` answers before the load starts (upstream waited for `loadURL`),
  and its tab details have no `pendingUrl`: the tab still shows its old address until the load begins.

## 2026-11-30

- **`src/browser/router.ts`** (#564): `queueAndSendEvent()` drops an event still waiting for its extension's listener
  when that extension unloads, and resolves `false` (not sent). Before, it waited on, so a later load of the same ID (an
  update, or a Remove then Add again) heard it: an update heard its old version's unheard `runtime.onInstalled`, and
  an Add again heard `install` twice. `waitForListener()` takes an optional `AbortSignal`.

## 2026-12-03

Extensions are told apart, and given what they ask for, as in Chrome.

- **`src/browser/sender.ts`** *(new)*: which extension a message is from, by its sender: a page's own origin or a service worker's
  scope, as the browser process has it.
- **`src/browser/router.ts`**:
  - Every message's extension comes from `sender.ts`. Content scripts run in websites' frames, so theirs is the one they say, and
    they have only what an extension opens to them (`storage.session`, after its `setAccessLevel`).
  - **Every handler and event declares what it needs** (`Rule`): a permission, or `none` in so many words. One that doesn't can't be
    registered, and an undeclared event isn't sent. `test/rules.test.ts` holds the whole table.
  - A listener is one document's, sent to its own frame, with its extension's ID first, and asked for its permission at each send.
  - `crx-msg-remote` is gone, with the option to call for another session.
- **`src/browser/api/site-access.ts`** *(new)*: whether host permissions cover a site, by the address's own parts (http and https).
- **`src/browser/api/cookies.ts`**: the `cookies` permission and access to the cookie's site, for each call and each change. There's one
  store, and partitioned cookies can't be told apart: any other store, or a `partitionKey` with a site in it, is refused. `getAll()` leaves
  out what the extension can't reach; the others fail, as in Chrome.
- **`src/browser/api/permissions.ts`**: `has()` and `canReach()`, for the other APIs. In Manifest V3, sites are `host_permissions` alone.
- **`src/browser/api/web-navigation.ts`, `notifications.ts`, `context-menus.ts`**: need their permission. Context menu items are kept by
  extension and ID, so two extensions can use the same one.
- **`src/browser/api/browser-action.ts`**: a popup is a page of the extension's own. The parts for the library's own toolbar element are
  gone: `activate`, the observers, `activateContextMenu` and the `crx://` protocol (Chord draws its own buttons).
- **`src/browser/api/tabs.ts`**: `insertCSS` needs access to the site; removing a tab that isn't there sends nothing.
- **`src/browser/store.ts`, `api/tabs.ts`** (#745): which tab is in front is the app's to say. A tab that's added isn't taken for the one
  shown, and the app's `selectTab` is called only when an extension asks for a tab to be shown (`tabs.update({ active: true })`). Before, each
  added tab was made the active one and the app was told to show it.
- **`src/browser/api/common.ts`**: tabs and windows open websites, their source (`view-source:` with http or https), the extension's own
  pages, and `data:`, `about:` and `blob:` addresses. Not files, nor a file's source, nor `mailto:` and other apps' addresses
  (Chord has no prompt for opening another app, and refuses them in every tab).
- **`src/browser/api/storage.ts`**, **`lib/storage-area/index.ts`**: `storage.session.setAccessLevel` works. What changed before it is said first, so it goes only to those who could hear it then. What's still waiting as the extension unloads is never said.
- **`src/browser/api/lib/native-messaging-host.ts`**, **`runtime.ts`**: a native host is its page's or service worker's: it hears only from
  it, and stops when that goes or its extension unloads, also while still starting: its input is closed, so it still reads
  what was said last, and it's made to stop after 2 s. One still there as Chord quits is told
  to stop then. Its manifest has to be of the name asked for, and on Windows its path can be from
  the manifest's folder. What it wrote as
  it exited is still heard, and at most 64 MB waits for one that doesn't read. A service worker is kept running while a port is
  open. `sendNativeMessage` fails when its host exits without an answer; before, it waited for good. Chrome's own messages say why.
- **`src/preload.ts`**, **`src/renderer/index.ts`**, **`event.ts`**: only an extension's own pages and service worker, and content scripts'
  worlds, get the APIs, each tied to its extension, with nothing of the library's left for the extension's script. An API that isn't
  granted isn't there. Content scripts no longer get `action`, `commands`, `runtime.openOptionsPage` or native messaging. A call that
  fails with a callback sets `chrome.runtime.lastError`. Two extensions' content scripts in one page each hear their own events.
- **Removed:** `src/browser-action.ts` (`<browser-action-list>`) and `src/browser/partition.ts`: Chord used neither.

**Limits.** Chord gives nothing for `activeTab` (Chrome lets an extension at the tab you click it on) but that tab's address (below), and
`permissions.request` asks you only in the extension's own pages and its worker, after a click (below). So some extensions do less than in Chrome:

- one with `cookies` whose sites are optional reaches only the sites you've allowed it, and one that has only `activeTab` can't reach any cookies;
- a Manifest V2 one with only `activeTab` can't use `tabs.insertCSS`;
- in a window an extension made or its action's popup (Chord opens those pages' links itself, `apps/desktop/src/main/extensions/links.ts`):
  - a page another extension lists for websites only (`matches`) isn't opened, nor any extension's from a website shown there;
  - a website framed inside the extension's own page can have that extension's own pages opened: which frame asked isn't known;
- an API behind an optional permission (`contextMenus`, `notifications`, `webNavigation`, `cookies`, native messaging) isn't there until it's given.

### Loaded again as it's given more (#732)

Chord gives an extension more by loading it again, with what it was given among what its manifest requires. The library keeps what it set through that, and
its open pages go on.

- **`src/browser/router.ts`**: `keepThrough()`, around that load: what its open pages listen for stays. `onGone()` tells the APIs as an extension is gone, and
  not as it's only loaded again. Whether it's there at the end is what was heard of it: Electron still has one that went by itself for a while. **`browser-action.ts`, `context-menus.ts`, `storage.ts`** ask that, where they asked `extension-unloaded`.
- **`src/browser/router.ts`**: `queueAndSendEvent()` sends `runtime.onInstalled` to an extension with a service worker once its worker listens. A page of it kept through its
  load again hears it then too, but doesn't end that wait. One that's out has no worker to wait for.
- **`src/browser/api/permissions.ts`**: `onChanged()`, as what an extension has is read again. **`context-menus.ts`** drops the items of one that lost
  `contextMenus`, and asks for it as a menu's built and as an item's clicked: without it, a click says nothing and gives no `activeTab`. **`notifications.ts`**
  shows none whose icon was still being read as the permission went. What else is kept with a permission, each with a row in `test/loaded-again.test.ts`:
  notifications, native hosts and the tabs `activeTab` was clicked on go at every load. `storage.session` is the extension's own data, out of its reach until it
  has `storage` again. Who listens is asked at each send.
- **`src/browser/index.ts`**: `loadAgain()`, and the pages it then brings back (`crx-loaded-again`, answered with `crx-brought-back` by that very
  frame). Only the document that was there before the load: Electron's frame stays the same object as its page is loaded again (measured), so documents are counted.
  `permissionsChanged()` sends `permissions.onAdded` and `onRemoved`.
- **`src/renderer/index.ts`**: `bringBack()`. An extension's page goes on after that load, but its `chrome.*` is dead. The page makes a hidden frame of Chromium's own
  empty page for the extension, whose APIs live, and its own calls go there. `chrome`, `chrome.tabs` and the events stay the objects they are. What the
  page listens for on Chromium's events is listened for again, each event once: `storage.local` and `managed` are one object here, with one `onChanged`. The library's own
  events are main's, and go on; the page says them again all the same, as main forgets them if the extension went as ever before this. An API that came is added. One that was
  taken back goes, with what listened there, and so does what it added to another (`runtime.connectNative`): given again, it's as in a page that's just opened. What
  the page itself put on `chrome` stays.
  `scripting`, `tabs` and `userScripts` stay getters of the library's own (#921): as a page is brought back, the library alone says what they are, made from
  the frame's, whose calls ask main as the page's did; given since, one is there; taken back, it's nothing. A refusal's `runtime.lastError` says the tab's ID
  there too. A storage area the library made in the frame hears the session's changes itself, so the page's doesn't as well.
- **`src/renderer/event.ts`**: an event's callbacks are removed by a key. A function that goes over Electron's bridge is a new one each time, so `removeListener`
  on the library's events did nothing: measured, a page still heard what it had stopped listening to. `hasListener()` and `hasListeners()` answer for them now.
- **Only in pages at the top of a V3 extension that lists something optional.** In those pages, and in its worker, Chromium's events are wrapped from the start.
- **What's sent from such a page** is from the frame's address (`…/_generated_background_page.html#` and the page's). In the extension's own pages and worker,
  `sender.url` is the page's and `sender.frameId` is 0.
- **Limits:** a content script sees the frame's address. What a call answers with is the frame's: an array is one, but not an `instanceof Array` of the
  page's. A worker that answers such a page with `tabs.sendMessage(…, { frameId: sender.frameId })` doesn't reach it: without `frameId`, or with `documentId`, it does (measured).
  A page that writes itself anew (`document.open()`) loses the frame, and is dead again. The extension's frames inside other pages aren't brought back.
  A function the page took from `chrome` before (`const send = chrome.runtime.sendMessage`, or a polyfill's bound copy) stays dead.

### Asking for more (#732)

- **`src/browser/impl.ts`**: `requestPermissions()` is told who asked (the frame and its page, or the worker). **`store.ts`**: `asksItself`, true when
  the app answers that: then **`api/permissions.ts`**' `request()` leaves what can be asked for, and whether there was a click, to the app, which throws
  Chrome's own errors for them, in Chrome's order.
- **`src/browser/api/permissions.ts`**: `clickedOn()` also emits `extension-clicked`, for its button or its menu item: the app counts that as a click in it.

### A tab's address, title and icon (#743)

They're for an extension with `tabs`, with host access to that site, or whose own page it is, as in Chrome. The rest of a tab (its ID,
window, whether it's active, loading or playing) is every extension's.

- **`src/browser/api/tab-access.ts`** *(new)*: the rule, for a whole tab and for a change; which address a tab has; and `activeTab`'s clicks.
- **`src/browser/api/permissions.ts`**: `tabFor()`, which every tab that goes out goes through, and `clickedOn()`.
- **`src/browser/router.ts`**: `sendToEach()` sends each extension what it may hear, or nothing. A rule says `tabs` when an answer or an event
  has tabs in it. `test/tab-access.test.ts` runs each of them as an extension with no permissions, and checks that the rules say which.
- **`src/browser/api/tabs.ts`**:
  - `query()` by address or title finds only tabs it may see.
  - `url` is the page that's there, as before: Electron's `getURL()` is the last address that came, and it doesn't say one still to come. So there's
    no `pendingUrl`, and `tabs.create()` answers with an empty `url`.
  - An icon is kept with the site it's from, and given only while the tab is there. Electron tells of a page's icons only when they aren't the
    last it told of, and tells nothing for a page that failed to load.
  - `onUpdated` says a new address together with `status`, as Chrome does, also for `pushState`.
- **`src/browser/api/windows.ts`**: tabs only with `populate`, and from `create()`, as in Chrome.
- **`src/browser/api/browser-action.ts`, `context-menus.ts`**: the tab sent with a click is as the extension may see it. With `activeTab`, your
  click on its button or menu item shows it that tab's address, title and icon until the tab goes to another site, or fails to. It gives nothing more
  (#744). A menu item's own `pageUrl`, `frameUrl`, `linkUrl` and `srcUrl` are given with the click, as in Chrome.
- **A limit:** an extension's item on its own button's menu counts for the tab the library has as the active one. That can be a tab of yours that
  lies under an agent's.
- **Not changed, as in Chrome:** the tab in a message's `sender` is whole. It's Chromium's own, and is of the page or script that's
  talking to its extension.

**Later that day:**

- **`src/browser/index.ts`, `src/renderer/index.ts`** (#686): `enableStaticRulesets()` and the service workers'
  `chord.enableStaticRulesets` listener, both Chord's own (2026-10-22, above), are gone. They needed a service worker, and
  answered before Chromium had. Chord turns the rulesets on from a page of the extension instead (`main/extension-page.ts`).
- **`src/browser/store.ts`, `src/browser/api/windows.ts`** (#849): `windows.remove` asks the app to close the window, whose page may keep it. It was
  forgotten, and `onRemoved` said, before it closed. Both come as it closes now, once. `test/window-stays.test.ts`.
- **The same two files** (#858): a window that has closed is never added or listed, and `windows.create` fails if it closes before it's there. Each window is
  watched once, also when its last tab goes and another comes. A closed window is no longer the last focused one.

## 2026-12-04

- **`src/browser/index.ts`, `src/browser/api/runtime.ts`, `src/browser/api/lib/native-messaging-host.ts`** (#836): `hasNativeHost()`,
  whether an extension has a native host open. Chord never ends the process of one that has.

## 2026-12-05

- **`src/browser/impl.ts`, `src/browser/api/tabs.ts`, `src/browser/router.ts`, `src/renderer/index.ts`, `src/preload.ts`**
  (#920, #921): a `hiddenTab` hook, for pages that are no tab to extensions (Chord's agents' tabs). Electron's own
  `chrome.scripting` (`executeScript`, `insertCSS`, `removeCSS`) and `chrome.tabs.executeScript` find a page by its ID,
  any page in the session. So the extension's world asks main first (`tabs.scriptable`), and a page the hook names is
  refused with the same error as a tab that doesn't exist. The library's own `chrome.tabs` calls never had such a page,
  as it's never added as a tab. Also `chrome.tabs.executeScript` (Manifest V2), `getZoom`, `setZoom`, `getZoomSettings`
  and `setZoomSettings`, and `chrome.userScripts.execute` where Electron has it: Electron's own, which find a page by
  its ID too. Main's answer is a plain true or false: a frame has it before the call returns (`crx-scriptable`, a
  synchronous message), a service worker in a function of its own. No promise the extension's script can reach is waited
  on, and the built-ins used are taken before its script runs. For a no, Electron's call is still made, with an ID no
  page has (2147483647), and the ID is put back in its error's message and `lastError`'s: its checks, words and
  callbacks are its own. `scripting` is wrapped wherever Electron gives it. `scripting`, `tabs` and `userScripts` stay
  as they're made on `chrome`, and the global `chrome` stays that object, in an extension's pages and workers (an
  assignment to it is taken and changes nothing). `browser` is the extension's own. The APIs go to the extension's
  documents by their own origin (`src/preload.ts`): its pages, and blob: and filesystem: documents it made.
- **`src/preload.ts`, `src/frame-gate.ts`** (new, #922): Chord's tabs load the session's frame preloads in every frame, so
  an extension's own frames (in its popup, or in a page) get its APIs and the checks above, as its pages do. Content
  scripts' worlds get the APIs where they did before: a tab's top frame, and every frame of an agent's tab
  (`contentScriptsHere`). Whether a frame's page is an agent's tab's is asked of Chord's main once per document, by
  `sendSync` on `AGENT_TAB_ASK` (a process can hold frames of more than one page), by whichever preload asks first; the
  answer is kept on the preloads' world's global for the others, Chord's own among them. The
  package exports `./frame-gate` for them.
- **`src/preload.ts`** (#941): in an extension's documents, a frame's blank page on its way to another of the
  extension's documents (`about:blank?chord-fresh-frame` and a fragment of its own, which Chord's main sends it to first, so that document
  gets a window of its own) is a load the page doesn't hear, in an iframe, frame, object or embed: a capture listener on
  the document, added before the page's first script, stops that one. Main tells the frame's element as it holds it
  (`chord-frame-held`, from the frame): an embed's next load is stopped then (its window can't be read), and a held frame
  in an open shadow root gets the same listener on its root. The page hears its frame's own document's load.
- **`src/preload.ts`** (#941): in an extension's documents, the document's load waits for frames in it still on their
  way to one of the extension's documents (found by the document's windows, and those main said it holds: an iframe,
  frame, object or embed with such an address whose document is still blank; not `srcdoc`, nor sandboxed without
  `allow-scripts`): a capture listener on the window, added before the page's first script, stops the trusted load and
  fires one untrusted `load` at the window once each has loaded (its own load dispatched again there, if its frames held
  it), is gone or sent elsewhere by its element, main says it stays where it is (`chord-frame-stays`, until it says it
  holds it again), or 10 s have passed. Frames sent on meanwhile are waited for too. Its target is the window, not the document as the browser's is.
- **`src/browser/api/web-navigation.ts`** (#941): that blank page (`about:blank?chord-fresh-frame`), in a frame Chord's
  main holds (it keeps them for each page under `Symbol.for('chord.freshFrameHolds')`), isn't reported in its
  navigation events, nor is the start of a navigation Chord's main stops as it starts (it marks its details with
  `Symbol.for('chord.stoppedStart')`) (`getAllFrames` and `getFrame` still show a frame there while it's on it).
- **`src/preload.ts`** (#941, #946, #947): a document at one of an extension's addresses whose origin is opaque (sandboxed by
  its frame's attribute, a window such a frame opened, or a sandbox page of its manifest) gets no extension APIs, as in Chrome:
  in the page's world, `chrome` is a frozen empty object that can't be replaced (or, if Electron's can't be, every property on
  it, `runtime`, `scripting`, `tabs` and `userScripts` included, reads as undefined, falling back to non-writable data values if
  non-configurable). An extension subframe (`globalThis.top !== globalThis`) also asks main synchronously (`crx-frame-allowed`)
  whether a non-web-accessible commit slipped through while a blank page was leaving; if disallowed, `stopDisallowedFrame`
  strips `chrome`, stops HTML parsing (`stop()`), and replaces the document with `about:blank` before any script runs.

## 2026-12-09

- **`src/browser/api/permissions.ts`**: `parseMatchPattern`, `normalizeExplicitOrigin`, `explicitOriginContains` and
  `scriptableOriginContains` parse an authority's host and optional port separately, as Chrome's `URLPattern` does. An
  omitted or `*` port covers any port on that host (`http://127.0.0.1/*` covers `http://127.0.0.1:8765/*`), while a named
  port covers that port alone; subdomain wildcards reject IPv4 and IPv6 addresses, and malformed patterns fail closed even
  when `<all_urls>` is granted.
- **`src/browser/api/common.ts`**: `matchesPattern` (used by `tabs.query({ url })`) matches by parsed URL parts rather than
  turning `*` into `.*` across the whole address string: `<all_urls>` covers `http`, `https`, `ws`, `wss`, `file` and `ftp`
  only, `*.domain` matches both bare `domain` and its subdomains (never IP literals or query/fragment substrings), bracketed
  IPv6 hosts canonicalize through `URL`, optional ports match the URL's or scheme's default port, and `matchesGlob` (shared
  with `matchesTitlePattern` and `permissions.ts`' `pathContains`) matches `*` wildcards in linear time without regex
  backtracking against `pathname + search` (ignoring `#hash`).
- **`src/browser/store.ts`, `src/browser/api/tabs.ts`, `src/browser/api/windows.ts`**: `getCurrentWindow(event)` resolves
  the observed profile window containing the calling frame (a tab, or a view such as Chord's action popup attached to that
  window's `contentView`), falling back to `getLastFocusedWindow()` for service workers. `tabs.onActivated` updates
  `active` and `highlighted` in `tabDetailsCache` only for tabs in the activated tab's window (preserving other windows'
  active tabs); `tabs.query` supports `currentWindow`, `lastFocusedWindow`, `windowId: WINDOW_ID_CURRENT` and `index`;
  `windows.getCurrent` resolves the caller's window; and `windows.update` handles `focused`, `drawAttention` and
  `state: 'fullscreen'`.

## 2026-12-21

### `storage.sync` is one store everywhere (#1017)

`storage.sync` was the `local` object wherever the library runs, but a content script in a page's frame had Electron's own `sync`, another store:
neither saw what the other wrote, and a change made through `sync` said it was `local`'s.

- **`src/renderer/sync-view.ts`** (new): `sync` is a view of `local`, in an extension's pages, its worker and its content scripts, frames' too. Every write
  through it puts a key of Chord's, `__chord_sync__`, in `local` in the same call, with a new value each time: a change that comes with it is `sync`'s, any other
  is `local`'s. `local.get()` of everything, `local.getKeys()` and the events don't show the key (`local.get('__chord_sync__')` or `sync.get({ __chord_sync__: … })`, by name, does). No data moves: `sync` still
  reads what's in `local`, so an older Chord has it too. What Electron's own `sync` holds is read under it (`local`'s wins) and goes as it's removed through `sync`.
- **`src/preload.ts`, `src/renderer/index.ts`**: a content script in a page's frame gets the view, and nothing else of the library's. It's made before the script
  runs, whether or not it looks at `storage`: Chromium gives each world a `browser` of its own, whose `storage` is the same object as `chrome`'s, and nothing
  says when that's looked at.
- **`sync`'s constants:** `QUOTA_BYTES` is `local`'s, as `getBytesInUse()` counts all of `local`. `MAX_ITEMS` isn't there, as `local`'s items would be counted too. Both are as
  they were in pages and workers. An item's size and how often it may write are Chrome's: a script that cuts what it writes by one needs a number, and one in a
  frame had it.
- **Limits:**
  - A blank frame (`about:blank`) has no preload: a script there has Electron's own `sync`, sees `__chord_sync__` in `local` and its events, and hears a change made
    through `sync` as `local`'s.
  - A frame that's there as its extension is given `storage` has Electron's own `sync` until it's loaded again (by the code).
  - Removing a key that only Electron's own `sync` had fires no event. `local.clear()` or `local.remove()` can uncover a value it had. More than 120
    `sync.remove()` or `clear()` calls a minute may be past Electron's own limit on writes to it: a value it had is then still read.
  - Removing through `sync` with `local` too full for the key says `local`, if the key isn't there already.
  - A removal through `sync` that Chromium began and then refused leaves the key marked: the next `local.clear()` says `sync`.
  - One context's `sync.remove()` or `clear()` in the middle of another's write can say the other area. `sync.get()` around another's
    `sync.remove()` can answer with a value Electron's own `sync` had.
  - An older Chord shows `__chord_sync__` in `local.get(null)` and `local.getKeys()`, and in a page's frames its `sync` has what was there before this, not what's saved since.
  - A write through `sync` that changes nothing fires no event a script hears, but Chromium's own fires, and can wake the extension's worker.
  - `getBytesInUse()` is `local`'s: it counts `__chord_sync__` for an extension that uses `sync`, and not what's in Electron's own.
  - `local` closed to content scripts (`setAccessLevel`) closes `sync` to them too. A `sync.remove()` or `clear()` refused so has still removed what Electron's own `sync` had.
  - A `sync.get()` that Electron's own `sync` refuses asks `local` twice, and can mix two moments.
  - As before in pages, workers and top frames, and new to a page's frames, which had a `sync` of their own: both areas share their keys, `sync.clear()` empties `local`,
    and `sync`'s quotas aren't enforced. `managed` is `local`, as before.
