# Chord's data files

Settings → Your data → **Export** writes everything in Chord to one file you can keep, read, or bring to another computer. This page says exactly what's in that file, so you can read it or write one without Chord, and what's in the folder sync writes, which uses the same records ([Sync's folder](#syncs-folder)). The design and its reasons are in [S15](decisions/S15-your-data.md).

A file is **plain** (`Chord data 2026-11-30.jsonl`) or **encrypted with a passphrase** (`Chord data 2026-11-30.chorddata`). Chord tells them apart by the first line, never by the name. Both hold the same lines; the encrypted one deflates and encrypts them.

## The plain file

UTF-8 [JSON Lines](https://jsonlines.org): one JSON value per line, each line ending in `\n`, no byte-order mark. A reader should accept `\r\n` too (`\r` is JSON's whitespace). Any editor, `jq` or DuckDB reads it.

1. **The header**, the first line:

   ```json
   {"chord":"data","format":1,"kind":"export","app":"0.5.0","device":"9f2c4e1a7b3d5c60","created":"2026-11-30T14:03:11.204Z","includes":["setup","today","history","assistant"],"about":"https://github.com/anaremore/chord-browser/blob/main/docs/data-format.md"}
   ```

   | Field | What it is |
   |---|---|
   | `chord` | Always `"data"`: this is Chord's data. |
   | `format` | `1`. See [Versions](#versions). |
   | `kind` | `"export"`. A sync segment's is `"sync"`: see [Sync's folder](#syncs-folder). |
   | `app` | The Chord version that wrote it. |
   | `device` | The computer that wrote it: 64 random bits as 16 hex digits. Its stamps carry the same id. |
   | `created` | When, in UTC (ISO 8601). |
   | `includes` | What's in it, in order: `setup`, `today`, and `history` and `assistant` unless you switched them off, then `passwords` in an encrypted file that has them. Settings → Passwords → Export… writes an encrypted file of `passwords` alone. |
   | `about` | This page. |

2. **Records**, one per line, in this order: setup (chords, Pinned's folders, tabs and splits, Favorites, themes, settings, link routes, Effects, zoom, permissions), then Today's tabs and splits, then the icons they and Favorites use, then history, then the assistant's chats, then, in an encrypted file only, passwords. A reader that only wants setup can stop early.

3. **The end**, the last line: `{"end":<the number of records>}`. A file without it, or with a different count, was cut off or changed. A reader takes any object with a whole-number `end` and no `type` as the end line, since a later Chord may add to it.

**Limits.** No line is longer than 32 MiB of UTF-8: Chord leaves out a record that would be (a huge image, say) and says so, and refuses a longer line when it reads. A whole file holds at most 2 GiB of lines. Chord reads a file as it comes, a line (or a frame) at a time, never whole.

## Records

```json
{"type":"tab","id":"019a3c2e-7b1f-7c3d-9a1e-4f2b6c8d0e1a","at":[1764511391204,0,"9f2c4e1a7b3d5c60"],"set":{"pos":{"chord":"019a3c2d-…","section":"pinned","parent":null,"rank":"a1"},"url":"https://mail.example/","pinnedUrl":"https://mail.example/","title":"Inbox","customTitle":"Mail","icon":"sha256-3f…","muted":false,"created":1700000000200}}
```

| Key | What it is |
|---|---|
| `type` | What the record is (the table below). Lowercase letters, digits and `-`. |
| `id` | Which one. Chord's own ids are [UUIDv7](https://www.rfc-editor.org/rfc/rfc9562); some types use a natural key, such as a site or an address. |
| `at` | The stamp of every field in `set`: `[milliseconds since 1970 UTC, counter, device]`, compared in that order. Only setup has one. In an export it's when the row last changed; `0` means before Chord kept that time. The counter is at most 65,535, and the milliseconds no later than the end of the year 9999 (253402300799999): a stamp past either isn't one. |
| `set` | The fields this record sets. **A field that isn't there is "not set", never a default.** `null` is a value: "none". |

- One thing can take several lines, one per stamp: settings changed at different times, for example. Later lines add to earlier ones.
- `"deleted": true` in `set` deletes a thing (sync's tombstones). Exports never have them.
- **A type or field you don't know: pass over it, and keep it if you write the file back.** A newer Chord may add them; that's how format 1 grows.

### Types

`pos` (on folders, tabs and splits) is one field: `{"chord": <chord id>, "section": "pinned" | "today", "parent": <folder or split id> | null, "rank": <string>}`. Ranks are [fractional indexes](https://www.npmjs.com/package/fractional-indexing): siblings sort by rank as strings, then by id.

| Type | Id | Fields |
|---|---|---|
| `chord` | UUIDv7 | `name`; `icon` (an emoji, a symbol's name or a letter); `theme` (`{"stops": [{"l","c","h"}…] (1–3 OKLCH colors: l 0–1, c 0–0.4, h 0–360), "grain": 0–1, "appearance": "light" \| "dark" \| "auto", "themeId"?}`); `rank`; `profile` (`"default"` when it shares your sign-ins, else the id of its own; the sign-ins themselves are never exported); `created` (ms); `proxy` (its own proxy, or `null` for the proxy for every chord; see the `proxy` setting) |
| `folder` | UUIDv7 | `pos` (always Pinned); `title`; `collapsed`; `created` |
| `tab` | UUIDv7 | `pos`; `url` (where it is: a web address, or `chord://archive/`, Chord's archive page); `pinnedUrl` (a pinned tab's home, or `null`); `title`; `customTitle` (or `null`); `icon` (an `icon` record's id, or `null`); `muted`; `created`. A sandboxed popup's tab (#601) is never in a file or in sync: its page can't be opened again without the limits its site set, which a file can't carry. |
| `split` | UUIDv7 | `pos`; `direction` (`"row"`: side by side, or `"column"`); `sizes` (each pane's share, in pane order, adding up to 1); `created`. Its panes are the tabs whose `pos.parent` is the split, in rank order. |
| `favorite` | UUIDv7 | `url`; `title`; `icon`; `rank`; `created`; `chord`: the id of the chord it belongs to, or `null` for one in every chord (0.9.0; a file from before has none, and every Favorite in it is in every chord) |
| `theme` | its id | A theme you made: `name`; `stops`; `grain` |
| `settings` | `settings` | One field per setting ([below](#settings)) |
| `route` | the site, maybe with a path (`github.com/acme`) | `chord` (where its links open); `created` |
| `effects` | the site: its host without `www.`, with its port if any | `wet` (the site's Dry/Wet); `css` (your CSS, as written); `cssOn`; `hidden` (`[{"selector", "label", "on"}]`); `presets` (`"reading-width"`, `"dark"`, `"no-sticky"`: the ones that are on); `assistant` (the assistant's patches: `[{"ask", "summary", "css", "on"}]`). A switch that isn't there is on. Chord checks every stylesheet again before it uses it. |
| `icon` | `sha256-` and the hex of the bytes' SHA-256 | `mime` (`image/png`, …); `data` (the bytes, base64). Only icons a record above uses. |
| `zoom` | host | `factor` (0.25–5) |
| `permission` | origin (`https://meet.example`) | One field per permission (`camera`, `microphone`, `location`, `notifications`, `clipboard-read`): `"allow"` or `"block"`. Chord imports only blocks. |
| `page` | its address | `title`; `visits` (each visit's time in ms, oldest first); `typed` (how many times you typed it) |
| `thread` | UUIDv7 | An assistant chat: `chord`; `title`; `provider` (`"claude"`, `"codex"` or `"ollama"`: a model on the computer it was made on); `model` (or `null`); `scope` (`"every"`, `"ask"`, `"chord"`, `"all"`: what it may read); `created`; `updated`; `lastUsed` |
| `message` | UUIDv7 | `thread`; `created`; `body`, as Chord keeps it, by its `role`: `user` (`text`, `attachments` `[{"ref","url","title"}]`, `images`?), `assistant` (`text`, `citations` `[{"n","ref","url","title","quote","tabId": null,"page"?}]`, `status`, `error`?, `images`?), `tool` (`tool`, `summary`, `detail`, `ok`), `approval` (`tool`, `description`, `target`, `decision`), `divider` (`text`). An image there is `{"id","mime","width","height","prompt"?}`. |
| `image` | its id (24 hex digits) | An image in a chat: `mime` (PNG, JPEG or WebP); `width`; `height`; `data` (base64); `thumb` (the small JPEG the assistant's panel shows, base64, or `null`); `prompt` (what Codex made it from, or `null`) |
| `login` | UUID | **An encrypted file's only** ([below](#passwords)). A saved sign-in: `origin` (scheme, host and port, `https://example.com`); `username`; `password`; `note`; `realm` (the browser's own sign-in box's realm, or `null` for a page's form); `created` and `changed` (ms: when it was saved, and when its password last changed) |

History, the assistant's chats, icons and `login` records have no `at`: the first three never change once made, and a sign-in is merged by what it is, not when (below).

### Settings

Each setting that travels is a field of the `settings` record. A group's parts are fields of their own, with dotted names; a setting that's replaced whole (a list, the proxy) is one field.

| Fields | Values |
|---|---|
| `searchEngine` | `"google"`, `"duckduckgo"`, `"bing"`, `"brave"`, `"kagi"`, `"ecosia"` |
| `searchSuggestions`, `separateSignIns`, `sleepTabs`, `autoPip`, `pagePreviews`, `presentingHidesSidebar`, `sidebarPeek`, `tabReloadButton`, `navButtonsByAddress`, `keepScreenshots`, `googleFree`, `safeBrowsing`, `safeBrowsingAsked`, `encryptExports` | `true` or `false` |
| `colorScheme` | `"system"`, `"light"`, `"dark"` |
| `interface.contrast`, `interface.glass` | 0–1 |
| `motion.followSystem`, `motion.commandBar`, `motion.chordSlide`, `motion.tabMoves`, `motion.sidebar`, `motion.colorBlend` | `true` or `false` |
| `extensionButtons` | `"sidebar"` or `"titleBar"` |
| `archiveAfter` | `"12h"`, `"24h"`, `"7d"`, `"30d"`, `"never"` |
| `spellcheck.enabled`, `spellcheck.language` | `true`/`false`; a language like `"en-US"`, or `null` for the system's |
| `adBlocking.enabled`, `adBlocking.offSites` | `true`/`false`; the sites it's off for |
| `tabCounts.enabled`, `tabCounts.offSites` | `true`/`false`; the hosts whose counts are hidden |
| `assistant.enabled`, `assistant.keep`, `assistant.scope`, `assistant.readsNothing`, `assistant.neverSites`, `assistant.offChords`, `assistant.codexImages` | The assistant's settings (`keep`: `"forever"`, `"90d"`, `"30d"`) |
| `externalLinks` | `"mini"` or `"tab"` |
| `reader.size`, `reader.width`, `reader.theme`, `reader.font` | reader view's look |
| `effects.wet` | Dry/Wet for every site |
| `passwords.enabled`, `passwords.onChords`, `passwords.offChords` | Chord's own passwords: the switch (`true`/`false`); the chords they're on in although a password manager's extension is installed there, and the chords they're turned off in by hand (chord ids; `offChords` wins). A file without `offChords` (before 0.11.0) reads as none. When they lock (*Lock after*) stays on each computer |
| `shortcuts.mac`, `shortcuts.other` | Your keyboard shortcuts, by action (`{"tab.new": ["Ctrl+Alt+T"]}`): a Mac writes `mac`, Windows and Linux write `other`, and each reads only its own. |
| `proxy` | The proxy for every chord: `{"mode": "system" \| "none" \| "server" \| "pac", "server": {"scheme": "http" \| "https" \| "socks5", "host", "port", "bypass": [...]} \| null, "pac": <a PAC file's address> \| null}`. Never a password: one in a PAC file's address is taken out. Exported so a restore brings it back, but never synced: it's about the network a computer is on. A chord's own proxy, on its `chord` record, is the same shape. |

Not in a file, because they're about one computer or happen once: the interface size, update checks, the mini window's size, developer tools' side and size, the assistant's app and model, whether it may use models on this computer, when passwords lock, first run's flag. Themes you made are `theme` records.

### Passwords

**Only an encrypted file carries passwords** (docs/decisions/S17-passwords.md, decision 6), as `login` records, after everything else. A plain file never does: Chord's plain export leaves them out and says so, and an import passes over a `login` record in a plain file (counted with what it skipped).

```json
{"type":"login","id":"019a3c2e-7b1f-7c3d-9a1e-4f2b6c8d0e1a","set":{"origin":"https://example.com","username":"ada@example.com","password":"…","note":"","realm":null,"created":1764511391204,"changed":1764511391204}}
```

- **`origin`** is an origin, exactly as a URL's: scheme (`https` or `http`), host, and the port when it isn't the scheme's own. No path, no user or password in it. A record whose `origin` isn't one is left out.
- **Limits:** a username of at most 500 characters, a password of at most 1,000 (and at least one), a note of 4,000, a realm of 200, an origin of 2,048. Longer is left out, never cut.
- **What's not in it:** the password before the last change, which chords used it and when, and the sites you told Chord never to save for. Nor whether passwords are kept unlocked on a computer, or when they lock.
- **The file's passphrase is its own:** a file is never encrypted with the passphrase your passwords are locked with, and Chord never offers to use it.
- **Importing** one compares each with what's saved: the same origin, username and realm is the same sign-in. A new one comes in; one with the same password (and the file's note empty or yours) is left alone; one with another password or note keeps yours unless you choose the file's, and then keeps your password as the one before it. One Undo takes them back with the rest of the file. The passwords must be unlocked first, or a passphrase chosen for them.

**Sync's folder never carries passwords:** sync has no `login` records (S17's phase 5 will add a switch of its own).


## The encrypted file

```
chord-encrypted 1\n
{"chord":"data","format":1,…,"kdf":{"name":"scrypt","N":131072,"r":8,"p":1,"salt":"…"},"salt":"…","check":"…"}\n
[frame][frame]…[last frame]
```

1. **The first line** is `chord-encrypted 1`, so a person who opens the file can tell what it is. The `1` is the envelope's version (everything below), apart from the records' `format`.
2. **The header**, the second line: the plain file's header, readable, plus:
   - `kdf`: how the passphrase becomes a key: `scrypt` with `N`, `r`, `p`, and `salt` (base64, 32 bytes).
   - `salt`: this file's own salt (base64, 32 bytes).
   - `check`: base64 of a 12-byte nonce, then the word `chord` sealed with the check key (below), with its 16-byte tag. It tells a wrong passphrase from a damaged file before anything else is read.
3. **Frames**, each: a 4-byte length (big-endian: how many bytes follow in this frame), a 12-byte random nonce, the ciphertext, and its 16-byte GCM tag. A frame's plaintext is whole lines (about 256 KB of them, or one longer line), compressed with raw DEFLATE ([RFC 1951](https://www.rfc-editor.org/rfc/rfc1951): no zlib or gzip header). The frames' plaintexts, in order, are exactly the plain file's lines after its header: the records, then `{"end":…}`.

**The keys.**
- The passphrase, normalized to Unicode NFC and encoded as UTF-8.
- `root` = scrypt(passphrase, kdf salt, N, r, p, 32 bytes). With N=2¹⁷ and r=8 that takes 128 MiB; some libraries need their memory limit raised.
- `check key` = HKDF-SHA256(root, salt = kdf salt, info = `chord check 1`, 32 bytes). It must open `check` (AES-256-GCM, no associated data) to `chord`; otherwise the passphrase is wrong.
- `file key` = HKDF-SHA256(root, salt = the file's salt, info = `chord file 1`, 32 bytes).

**Each frame** is AES-256-GCM with the file key, its nonce, and as associated data: the SHA-256 of the header line (its bytes, without the `\n`), then the frame's index from 0 (8 bytes, big-endian), then one byte: 1 for the last frame, 0 for the others. So nobody can change the header, reorder frames, drop one or move one to another file; and a file whose last frame is missing was cut short. A frame is at most 40 MiB and inflates to at most 48 MiB. Chord reads scrypt with N a power of two from 2¹⁰, N < 2^(16·r), r up to 32, p up to 4, and 128·N·r at most 256 MiB; anything else reads as a newer Chord's.

**Decrypting in Python**, with the [`cryptography`](https://cryptography.io) package. Checked on 2026-10-26 with Python 3.12 and cryptography 44 against a file Chord wrote: its records came out byte for byte as the plain file's, with a passphrase typed in either Unicode form, and a wrong one failed.

```python
import hashlib, json, struct, sys, unicodedata, zlib
from cryptography.hazmat.primitives import hashes
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.hkdf import HKDF
from base64 import b64decode

def hkdf(key, salt, info):
    return HKDF(algorithm=hashes.SHA256(), length=32, salt=salt, info=info).derive(key)

def decrypt(data: bytes, passphrase: str) -> bytes:
    magic, header_line, frames = data.split(b"\n", 2)
    assert magic == b"chord-encrypted 1", "not an encrypted Chord file, or a newer one"
    header = json.loads(header_line)
    kdf = header["kdf"]
    assert kdf["name"] == "scrypt"
    kdf_salt = b64decode(kdf["salt"])
    root = hashlib.scrypt(unicodedata.normalize("NFC", passphrase).encode(), salt=kdf_salt,
                          n=kdf["N"], r=kdf["r"], p=kdf["p"], maxmem=2 * 128 * kdf["N"] * kdf["r"], dklen=32)
    check = b64decode(header["check"])
    if AESGCM(hkdf(root, kdf_salt, b"chord check 1")).decrypt(check[:12], check[12:], None) != b"chord":
        raise ValueError("wrong passphrase")  # cryptography raises InvalidTag first
    key = AESGCM(hkdf(root, b64decode(header["salt"]), b"chord file 1"))
    header_hash = hashlib.sha256(header_line).digest()
    out, at, index, last = [], 0, 0, False
    while at < len(frames) and not last:
        (length,) = struct.unpack(">I", frames[at:at + 4])
        nonce, body = frames[at + 4:at + 16], frames[at + 16:at + 4 + length]
        at += 4 + length
        last = at >= len(frames)
        aad = header_hash + struct.pack(">QB", index, 1 if last else 0)
        out.append(zlib.decompress(key.decrypt(nonce, body, aad), wbits=-15))
        index += 1
    # The header line (a plain file's, with kdf, salt and check too), then the plain file's records and end, byte for byte.
    return header_line + b"\n" + b"".join(out)

sys.stdout.buffer.write(decrypt(open(sys.argv[1], "rb").read(), sys.argv[2]))
```

## What Chord does with a file it imports

Settings → Your data → *From a Chord file* brings a file back. What Chord does with one, so a file you write by hand does what you expect:

- **Field by field, the newer stamp wins** over the same field here (each row's `updated_at` stands in for Chord's own stamps). A value equal to Chord's changes nothing. Into a clearly fresh Chord (only its first chord and that chord's one tab, no other setup, no assistant chats, at most 20 pages of history, settings as first run left them), every field of the file wins, and that chord makes way for the file's.
- **One import brings at most** 100 new chords, 10,000 new tabs and 2,000 new folders, in the file's order, folders at most 16 deep (one deeper comes in at its section's top level), and a page's newest 10,000 visits. Fields a record has that Chord doesn't read are dropped as it's read.
- **Nothing is deleted.** A thing whose newest `deleted` is `true` is passed over: it neither comes in nor goes. Something deleted here comes back if the file has it.
- **Matches merge:** a `favorite` at an address Chord has is that Favorite; `route`, `effects`, `zoom` and `permission` by their ids, a site or an origin.
- **Permissions:** only `block`. **Settings**, and a chord's own `proxy`, only when you turn on *Settings from the file*. **A chord Chord has keeps its sign-ins** (`profile`).
- **`page`:** a visit Chord has (the same address at the same millisecond) isn't added again; `typed` takes the larger count. **`thread`, `message`:** added by id, never replaced; a message only into a chat the same file brings, never one Chord has; a chat comes with no session, reads no more than a new chat would, and its turns go to Claude Code or Codex only as data, never as instructions. **`image`:** only if its bytes are the PNG, JPEG or WebP its `mime` says, and no image of that id is here.
- **`login`:** only from an encrypted file, compared with your passwords as [Passwords](#passwords) says, with a preview.
- Every record is checked as Chord checks its own saved data. One that doesn't read, or points at a chord or folder that isn't there, is left out or put at its section's root.

## Sync's folder

Settings → Your data → **Sync** keeps your setup the same on each of your computers through a folder you already sync (iCloud Drive, Dropbox, OneDrive, Syncthing). Chord puts a `Chord sync` folder in it:

```
Chord sync/
  sync-1.json                          how to make the key from the passphrase, and a check; written once
  1/9f2c4e1a7b3d5c60/000001.chordlog   one computer's log, in segments
  1/9f2c4e1a7b3d5c60/000002.chordlog
  1/03be7d1c55a2e9f4/000001.chordlog   another computer's
```

- **`1` is the generation:** changing the passphrase starts `sync-2.json` and `2/`. A computer writes only in its own folder, named by its id, so a sync app never makes a conflicted copy of a log. Names that aren't `NNNNNN.chordlog` (six digits, 000001 to 999999), or a computer's 16 hex digits, are passed over (temp files, conflicted copies, a snapshot still being written as `NNNNNN.chordlog.part-…`). A computer whose numbers reach 999999 takes a new id.
- **`sync-<n>.json`** is one JSON object: `{"chord":"sync","format":1,"generation":1,"kdf":{"name":"scrypt","N":131072,"r":8,"p":1,"salt":"…"},"check":"…","by":"<the computer that wrote it: anyone could write this, so Chord never names a computer from it>","created":"…","about":"…"}`. `kdf` and `check` are an encrypted file's (below): the root key is scrypt of the passphrase (NFC) and `kdf.salt`, and `check` tells a wrong passphrase. It's at most 64 KB.
- **A segment** is an encrypted file whose key comes from the folder's `sync-<n>.json` instead of its own header: the line `chord-encrypted 1`, then a header like an export's with `"kind":"sync"` and `generation`, `segment` (its number), `snapshot` (true or false) and `salt` (32 bytes, base64), but no `kdf` or `check`; then frames, appended over time. Its key is HKDF-SHA256(root, `salt`, `chord file 1`), as an encrypted file's is. A segment says where it belongs: one whose `device`, `generation` or `segment` don't match its place isn't read. **Its first frame holds its computer's `device` record and nothing else** (at most 8 KB, and its readable line and header at most 4 KB): a segment is real only once that frame opens with the key, which proves its header too (its hash is sealed into every frame). Anything else under a segment's name is junk: it never counts as a computer's newest segment, a snapshot, or a computer, and a newer envelope can't be told from it. A snapshot's header has `covers`: each earlier segment of its computer it replaces, as `[number, bytes, frames]` of what that computer wrote of it. A reader reads what a snapshot doesn't cover (a segment it doesn't name, whole; one longer than it names, from that byte and frame on), and a computer deletes only what its snapshot covers, while it's still that long. A new segment takes the first number past its computer's newest that nothing has. When a computer's newest segment has gone, doesn't end exactly where it left it (its size, and the bytes of its last frame), a covered one has grown, or a real one is past it, another copy of its profile writes there: it takes a new id. Not when the bytes past it are exactly those of a write of its own that it didn't hear finish (it keeps what it writes until it does): those are its own; and when they're only the first of them (a short write), it cuts its segment back to where it was and writes them again. A reader removes a removed computer's folder only once everything it read of it is in a snapshot of its own that's in the folder.
- **Frames** are an encrypted file's, with one difference: none is marked last (the flag in the associated data is always 0). A segment is open-ended, so a frame that's cut short, or doesn't open, is one the sync app hasn't finished delivering: a reader stops there and reads it again later. A segment closes at 1 MB and is never touched again. A reader takes a step of at most 16 MB read, 16 MB once inflated and 20,000 records at a time; a frame that opens but inflates past 8 MB, or holds more than 20,000 records, is passed over.
- **Records** are an export's, with stamps, setup only (no history, Today tabs, assistant chats, zoom or permissions), and four differences:
  - **A deletion** is a record that sets `"deleted":true`; only `"deleted":false`, stamped later, brings a thing back. A tab leaving Pinned is a deletion for sync.
  - **A pinned tab carries no `url`**, only its home (`pinnedUrl`), and its `title` and `icon` only while it's on its home. A chord carries no `proxy`, and settings no proxy: they're about the network a computer is on.
  - **`device`** records, by a computer's id: `name`, `os`, `app`, `removed` once another computer (or itself, turning sync off) took it off, and `rekeyed`, the generation it moved to when it changed the passphrase, written under the old one before it moved: the others name it from that.
  - **`never-read`** records, one for each site on the assistant's *Never read* list: `entry`, as it's written there (at most 500 characters), and `deleted`. Both are in every such record, with one stamp. The ID is the site (at most 1,000 characters), so two computers' changes to the list both stay, and a site taken off is taken off everywhere.
    - **The ID's rule is frozen,** since computers with different Chords have to give a site the same one:
      1. Cut white space at both ends (as JavaScript's `trim` does), then one scheme (a letter, then letters, digits, `+`, `-` or `.`, then `://`), then any `*.` or `.` in front.
      2. Read the rest as an address after `http://`, as the [URL Standard](https://url.spec.whatwg.org/) does, and take its host: lower case, other alphabets as punycode, IPv4's other forms as four numbers, IPv6 in brackets, and no user name, password, port, path or query. Then cut every dot at its end. (So a short IPv4 form with two dots at the end isn't read as IPv4.)
      3. If that isn't an address or leaves nothing, take what's before the first `/` or `:` of what step 1 left, and do step 2 with it as it is.
      4. Cut one `www.` in front.
      5. If there's still nothing (`my bank`, `a.example, b.example`), the ID is the entry, without the white space at its ends, in lower case.
    - **Taking a site off** sets `entry` to null and `deleted` to true, on the site's own record and on any other live one whose ID or `entry` gives that site. What was typed goes with it (a user name, a path), and **the host stays,** as the record's ID: that's how the others know. **Putting one on** always says both fields.
    - **The whole list goes along** in the settings record (`assistant.neverSites`), for Chords from before 0.18, which have only that. They keep its first 500 sites, and none over 300 characters. Beside it, with the same stamp, goes `assistant.neverSitesMark`, 8 hex digits that change with the list. A list without it in its record is from such a Chord.
    - **Reading such a list,** a Chord writes the records that one would have: for each site on it, `entry` and `"deleted":false` with **the list's own stamp**, whichever list wins. So every Chord writes the same records, whoever reads it first. A site that was taken off is back if the list is no older. Two cases can't be told apart, and then it's back too, with the next stamp above the taking off: both at the very same moment, and a taking off stamped later than the reader's own clock says it is now (a clock that's ahead). Once that time has come, such a list is like any from before a taking off.
    - **When the list itself no longer names every site that it and the records mean together,** a Chord writes it again, with its mark, at its next look (at launch, and every ten minutes while idle). A Chord from before 0.18 would otherwise go without a site until somebody changed the list. **Before the list, it writes every site's record it has,** whoever made it and with the stamps they have. So whoever reads the list knows all that made it, and computers that haven't read the same files agree instead of each writing the list its own way for ever.
    - **So an older Chord can put a site on the list, and can't take one off** that a newer one has read of: its list can't say whether a site was taken off or never heard of, and the safe way to be wrong is that a site stays. It can also bring back one that was taken off while it hadn't heard. Taking a site off on a Chord from 0.18 on works everywhere.
    - **A computer that joins again** with its own list (*Keep both*) says its sites as of the last change to any of the assistant's settings there. So it brings back one that was taken off elsewhere before that: the safe way again.
    - A file has the whole list and no such records. Importing one only adds to the list here: what it lacks stays, and each site it adds is put on as of the import. It brings the list to 10,000 sites at most, and Chord says how many it left out.
- **A snapshot** (`"snapshot":true`) holds everything its computer knew, each thing as one record per stamp: a reader passes over that computer's earlier segments, and the computer deletes them once it's written. So any one computer's log is enough to start from.
- **Merging is per field: the higher stamp wins**, and between equal stamps the larger value (its JSON with keys in order), so every computer ends the same whatever order it reads logs in. A change a computer makes is stamped above the value it replaces, whatever its clock says; reading a stamp moves its clock at most a minute past its wall clock. A record of a type Chord doesn't know is kept as it came and written back in snapshots, never used.
- **What Chord keeps of other computers' records:** a record must be a type sync carries (or one it doesn't know), with an id its type can have and a stamp (decided by the record alone, never the reader's clock); an icon whose bytes' SHA-256 is its id; at most 256 fields of at most 100 characters' names each, 2 MiB of JSON; at most 500 chords, 4,000 folders, 20,000 tabs, 4,000 splits, 500 Favorites, 200 themes, 10,000 *Never read* sites (with the ones taken off), 10,000 routes, 2,000 sites' Effects, 20,000 icons, 64 computers and 10,000 things of types it doesn't know, 100,000 things and 64 M characters in all, counting changes to things it has as much as new ones. Then each is checked as an import checks a file's.
- **Reading one with Python** works as for an encrypted file (above), with the root key from `sync-<n>.json`, each segment's own `salt`, and the last flag 0 for every frame.

## Versions

- **`format` is 1. Every later Chord reads every earlier format.** A format-1 file must open in every Chord to come.
- **Within format 1, changes are additions only**: new types, new fields, new values. A name never changes meaning; a new meaning gets a new name.
- `format` goes to 2, or the envelope to `chord-encrypted 2`, only when an older Chord would misread the file: a new cipher, say. An older Chord then says the file is from a newer Chord. A key derivation it doesn't know (Argon2id, one day) reads the same way. In sync's folder, a newer `sync-<n>.json`, segment or envelope pauses sync on an older Chord until it's updated.

## Never in a file

Passwords, except in an encrypted file ([above](#passwords)); cookies and sign-ins; open tabs' back/forward history (it can hold what you typed into forms); private windows; downloads; the archive; windows and their sizes; extensions; learned command bar picks; hover-preview pictures and screenshots; the assistant's provider sessions and the copies Codex keeps of its images. The one address of your computer's a file can hold is a proxy's configuration file, if you set one there.
