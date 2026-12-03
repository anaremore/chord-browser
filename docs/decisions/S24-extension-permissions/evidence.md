# S24: evidence

*2026-12-03. Electron 45.6.0, Chromium 156.0.8078.114, Linux x64 in the E2E container, against local stand-in sites. Three runs of
the harness. **Nothing was run on Windows or macOS.** The harness (`spikes/s24-extension-permissions`) and the prototype in Chord are
on the branch `spike/732-extension-permissions`, which is never merged.*

**The small extension:** Manifest V3 with a `key`, a worker, a popup and a content script. It requires `have.test`, and may ask for
any other `http` site.

## Way 1: loaded again, what was allowed required

| | Before | After | Loaded again as it was |
| --- | --- | --- | --- |
| `scripting.executeScript`, a function and a file | refused | runs, in its own world | refused |
| `tabs.sendMessage` to that file | nobody there | answered | nobody there |
| `fetch` from its worker and its page | refused by CORS | works, with `Lax`, `Strict` and `HttpOnly` cookies | refused by CORS |
| Chromium's own `tabs.get` | no address or title | both | neither |
| Another optional site | refused | refused | refused |

- **An API permission,** `tabs`: the same. It gave the address, and still no script in the page.
- **The ID** is the same with a `key`. Without one, it's the same only from the same folder.
- **Kept:** `storage.local`, an alarm, a registered script, a dynamic and a session blocking rule.
- **Not sent:** `onInstalled`.

| How it's loaded again | The old popup's `fetch` right after | Its worker answers after |
| --- | --- | --- |
| Taken out, then loaded | worked at once, 3 of 3 | 141 to 144 ms |
| Loaded over itself, from another folder | failed, then worked after 0.2 to 0.9 s | 262 to 1034 ms |
| Loaded over itself, its own folder's manifest changed | failed, then worked after 0.9 s | 274 to 1042 ms |

### A registered script, and its site taken back

Three runs more, taken out and then loaded each time. The extension registered a script for the site in its own world, one in the page's own
world, and one for every site.

| | In the site it was given | In one it never had | In one it requires |
| --- | --- | --- | --- |
| Registered before the site was allowed | doesn't run | | |
| Allowed | all run, the early one too | none | the one for every site |
| **Taken back,** a new page and a reloaded one | **none run, in either world** | none | the one for every site |
| Allowed again | run by themselves | | |

- `getRegisteredContentScripts()` goes on listing them all.
- **Kept after it was taken back:** `storage.local`, IndexedDB, the alarm, the dynamic and the session rule.

### What was open

| | Measured |
| --- | --- |
| The popup | open, with what was typed and its variables |
| Main's answer, which it was waiting for | arrives |
| `runtime.sendMessage`, `storage.local` | *Extension context invalidated* |
| `chrome.scripting` | gone |
| Its port to the worker | `onDisconnect` is called |
| An answer from the worker on its way | fails |
| The popup, reloaded | works |
| A content script that was running | a message and storage both fail |
| The same script run there again by the extension | works, beside the old one |

### A hidden frame in the old popup

A frame of the extension's own page, and one of the empty page Chromium makes for `_generated_background_page.html`, gave the same
results. From the old popup's script, through `frame.contentWindow.chrome`:

| | Measured |
| --- | --- |
| `runtime.id` | the same |
| `runtime.sendMessage` to the worker | answered |
| `scripting.executeScript` on the site just allowed | ran |
| `storage.local.get` | gave what was saved |
| `runtime.onMessage` with a function of the old popup's | heard the worker |

### The prototype in Chord

The extension library's script in the page makes that frame and passes the page's calls on. In the library, `storage.session`,
menus, the button's state and open pages' listeners are kept through that load. A yes comes by itself after 0.7 s, in place of a card.

**An extension from the Chrome Web Store that asks from its popup,** installed by Chord from its own signed package, with every site
a stand-in:

| | Measured |
| --- | --- |
| The click that asked then found the tab, ran a script there, sent it a message and said so in the popup | 20 of 20 |
| From the load's start to the pages brought back | 16 to 35 ms |
| The same from its options page | the page went on, and its `fetch` was tried |
| After a relaunch | still allowed, not asked again |
| On main today | told *no*; the rest of it works |

- **What it kept only in its worker's memory was lost.** When the click came within about a second of adding it, 3 of 12 runs
  failed that way: it had just heard that it was installed, and cleared what it had saved.
- **Its script in the tab that was already open stopped** until the extension ran it again.

## Way 2: in Chord

| | Measured |
| --- | --- |
| Code of Chord's choosing in the extension's world, in a page where it has none | no such world |
| The same, with an empty content script of Chord's that matches the site | runs, with a working `chrome.runtime` both ways |
| **What that empty script gives by itself** | **`fetch` from the worker and the page, with all the site's cookies, and no host permission** |
| `fetch` let through by changing the answer's CORS headers | failed |

So the script that would make this way possible gives away the sites before anyone is asked. An extension's own `content_scripts`
give the same, which is why the card counts those sites.

## Way 3: Electron's internals

- **`session.extensions`** has `loadExtension`, `removeExtension`, `getExtension` and `getAllExtensions`, and nothing for permissions.
- **Chromium's own `chrome.permissions` is there,** under the library's. From a page in a window on screen, with a click:

| | Measured |
| --- | --- |
| `contains` | right |
| `remove` of something required | *You cannot remove required permissions.* |
| `request`, for a site, an API, or what it already has | *Could not find an active window.* |

- **Why** (read in Chromium's source, `permissions_api.cc` and `extensions_browser_client.cc`): it first asks the browser for a
  window to show its prompt in. Electron implements neither that nor the prompt.
- **`activeTab`** in the manifest: no script, no address and no `fetch` (measured). Chromium gives it through
  `ActiveTabPermissionGranter`. None of Electron's extension files I read use that: its loader, system, browser client and tabs API.
