# Chord's data files

Settings → Your data → **Export** writes everything in Chord to one file. This page says what's in it, so you can read or write one without Chord, and what the sync folder holds, which uses the same records ([Sync's folder](#syncs-folder)). Design: [S15](decisions/S15-your-data.md).

A file is **plain** (`Chord data 2026-11-30.jsonl`) or **encrypted with a passphrase** (`.chorddata`). Chord tells them apart by the first line, never by the name. Both hold the same lines.

## The plain file

UTF-8 [JSON Lines](https://jsonlines.org): one JSON value per line, each ending in `\n`, no byte-order mark. Readers accept `\r\n` too.

1. **The header**, the first line:

   ```json
   {"chord":"data","format":1,"kind":"export","app":"0.5.0","device":"9f2c4e1a7b3d5c60","created":"2026-11-30T14:03:11.204Z","includes":["setup","today","history","assistant"],"about":"https://github.com/anaremore/chord-browser/blob/main/docs/data-format.md"}
   ```

   | Field | What it is |
   |---|---|
   | `chord` | Always `"data"`. |
   | `format` | `1`. See [Versions](#versions). |
   | `kind` | `"export"`. A sync segment's is `"sync"`. |
   | `app` | The Chord version that wrote it. |
   | `device` | The computer: 64 random bits as 16 hex digits. Its stamps carry the same id. |
   | `created` | When, in UTC (ISO 8601). |
   | `includes` | In order: `setup`, `today`, `history` and `assistant` unless switched off, then `passwords` if present. Settings → Passwords → Export… writes `passwords` alone, encrypted. |
   | `about` | This page. |

2. **Records**, in order: setup (chords, Pinned's folders, tabs and splits, Favorites, themes, settings, link routes, Effects, zoom, permissions), Today, the icons they use, history, the assistant's chats, then passwords (encrypted files only). A reader that wants only setup can stop early.

3. **The end**, the last line: `{"end":<record count>}`. Missing, or a wrong count, means cut off or changed. A reader takes any object with a whole-number `end` and no `type`, since a later Chord may add to it.

**Limits.** A line is at most 32 MiB of UTF-8: Chord leaves out a longer record and says so, and refuses a longer line on read. A file holds at most 2 GiB of lines.

## Records

```json
{"type":"tab","id":"019a3c2e-7b1f-7c3d-9a1e-4f2b6c8d0e1a","at":[1764511391204,0,"9f2c4e1a7b3d5c60"],"set":{"url":"https://mail.example/","title":"Inbox","muted":false}}
```

| Key | What it is |
|---|---|
| `type` | What the record is (the table below). Lowercase letters, digits and `-`. |
| `id` | Which one. Chord's ids are [UUIDv7](https://www.rfc-editor.org/rfc/rfc9562); some types use a natural key, such as a site. |
| `at` | The stamp of each field in `set`: `[milliseconds since 1970 UTC, counter, device]`, compared in that order. Only setup has one; in an export, `0` means before Chord kept that time. The counter is at most 65,535; the milliseconds at most 253402300799999. |
| `set` | The fields this record sets. **A field that isn't there is "not set", never a default.** `null` is a value: "none". |

- One thing can take several lines, one per stamp; later lines add to earlier ones.
- `"deleted": true` in `set` deletes a thing (sync's tombstones). Exports never have them.
- **Pass over a type or field you don't know, and keep it when you write the file back.** That's how format 1 grows.

### Types

`pos` (on folders, tabs and splits) is `{"chord": <chord id>, "section": "pinned" | "today", "parent": <folder or split id> | null, "rank": <string>}`. Ranks are [fractional indexes](https://www.npmjs.com/package/fractional-indexing): siblings sort by rank as strings, then by id.

| Type | Id | Fields |
|---|---|---|
| `chord` | UUIDv7 | `name`; `icon` (an emoji, a symbol's name or a letter); `theme` (`{"stops": [{"l","c","h"}…] (1–3 OKLCH colors: l 0–1, c 0–0.4, h 0–360), "grain": 0–1, "appearance": "light" \| "dark" \| "auto", "themeId"?}`); `rank`; `profile` (`"default"` if it shares your sign-ins, else its own id; sign-ins are never exported); `created` (ms); `proxy` (its own, or `null` for the `proxy` setting's) |
| `folder` | UUIDv7 | `pos` (always Pinned); `title`; `collapsed`; `created` |
| `tab` | UUIDv7 | `pos`; `url` (a web address, or `chord://archive/`); `pinnedUrl` (a pinned tab's home, or `null`); `title`; `customTitle` (or `null`); `icon` (an `icon` id, or `null`); `muted`; `created`. A sandboxed popup's tab is never in a file or in sync. |
| `split` | UUIDv7 | `pos`; `direction` (`"row"` or `"column"`); `sizes` (each pane's share in pane order, adding up to 1); `created`. Its panes are the tabs whose `pos.parent` is the split, in rank order. |
| `favorite` | UUIDv7 | `url`; `title`; `icon`; `rank`; `created`; `chord` (its chord's id, or `null` for every chord; files from before 0.9.0 have none, and all their Favorites are in every chord) |
| `theme` | its id | A theme you made: `name`; `stops`; `grain` |
| `settings` | `settings` | One field per setting ([below](#settings)) |
| `route` | the site, maybe with a path, as in github.com/acme | `chord` (where its links open); `created` |
| `effects` | the site: host without `www.`, with its port if any | `wet` (Dry/Wet); `css`; `cssOn`; `hidden` (`[{"selector", "label", "on"}]`); `presets` (`"reading-width"`, `"dark"`, `"no-sticky"`: the ones on); `assistant` (`[{"ask", "summary", "css", "on"}]`). A switch that isn't there is on. |
| `icon` | `sha256-` and the hex SHA-256 of the bytes | `mime` (image/png, …); `data` (base64). Only icons a record above uses. |
| `zoom` | host | `factor` (0.25–5) |
| `permission` | origin (`https://meet.example`) | One field per permission (`camera`, `microphone`, `location`, `notifications`, `clipboard-read`, `window-management`): `"allow"` or `"block"`. Chord imports only blocks. |
| `page` | its address | `title`; `visits` (each visit's ms time, oldest first); `typed` (how many times you typed it) |
| `thread` | UUIDv7 | An assistant chat: `chord`; `title`; `provider` (`"claude"`, `"codex"` or `"ollama"`: a model on the computer it was made on); `model` (or `null`); `scope` (`"every"`, `"ask"`, `"chord"`, `"all"`: what it may read); `created`; `updated`; `lastUsed` |
| `message` | UUIDv7 | `thread`; `created`; `body`, by its `role`: `user` (`text`, `attachments` `[{"ref","url","title"}]`, `images`?), `assistant` (`text`, `citations` `[{"n","ref","url","title","quote","tabId": null,"page"?}]`, `status`, `error`?, `images`?), `tool` (`tool`, `summary`, `detail`, `ok`), `approval` (`tool`, `description`, `target`, `decision`), `divider` (`text`). An image there is `{"id","mime","width","height","prompt"?}`. |
| `image` | its id (24 hex digits) | A chat image: `mime` (PNG, JPEG or WebP); `width`; `height`; `data` (base64); `thumb` (the small JPEG the panel shows, or `null`); `prompt` (what Codex made it from, or `null`) |
| `login` | UUID | **An encrypted file's only** ([below](#passwords)). A saved sign-in: `origin` (`https://example.com`); `username`; `password`; `note`; `realm` (the browser sign-in box's realm, or `null` for a page's form); `created` and `changed` (ms) |

History, chats, icons and `login` records have no `at`: the first three never change once made, and a sign-in is merged by what it is, not when.

### Settings

Each setting that travels is a field of `settings`. Group parts are dotted fields; a setting replaced whole (a list, the proxy) is one field.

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
| `reader.size`, `reader.width`, `reader.theme`, `reader.font` | Reader view's look |
| `effects.wet` | Dry/Wet for every site |
| `passwords.enabled`, `passwords.onChords`, `passwords.offChords` | The switch (`true`/`false`); the chords it's on in although a password manager's extension is installed there, and the chords it's off in by hand (chord ids; `offChords` wins). *Lock after* stays on each computer. |
| `shortcuts.mac`, `shortcuts.other` | Keyboard shortcuts by action (`{"tab.new": ["Ctrl+Alt+T"]}`): a Mac writes `mac`, Windows and Linux write `other`, and each reads only its own. |
| `proxy` | `{"mode": "system" \| "none" \| "server" \| "pac", "server": {"scheme": "http" \| "https" \| "socks5", "host", "port", "bypass": [...]} \| null, "pac": <a PAC file's address> \| null}`. Never a password (one in a PAC address is taken out). Exported so a restore brings it back, never synced: it's about a computer's network. A chord's own `proxy` is the same shape. |

Not in a file: the interface size, update checks, the mini window's size, developer tools' side and size, the assistant's app and model, whether it may use models here, when passwords lock, and first run's flag.

### Passwords

**Only an encrypted file carries passwords** (decision 6 of [S17](decisions/S17-passwords.md)), as `login` records after everything else. A plain export leaves them out and says so; an import skips a `login` in a plain file and counts it.

```json
{"type":"login","id":"019a3c2e-7b1f-7c3d-9a1e-4f2b6c8d0e1a","set":{"origin":"https://example.com","username":"ada@example.com","password":"…","note":"","realm":null,"created":1764511391204,"changed":1764511391204}}
```

- **`origin`** is an origin as a URL gives it: scheme (`https` or `http`), host, and the port if it isn't the scheme's own. No path, user or password. A record whose `origin` isn't one is left out.
- **Limits:** username 500 characters, password 1,000 (at least one), note 4,000, realm 200, origin 2,048. Longer is left out, never cut.
- **Not in it:** earlier passwords, which chords used a password and when, the sites Chord was told never to save for, or whether and when passwords lock.
- **The file's passphrase is its own:** never the one your passwords are locked with.
- **Importing** matches a sign-in by origin, username and realm. A new one comes in; the same password is left alone; another password or note keeps yours unless you choose the file's, and then yours becomes the earlier password. One Undo takes them back. Passwords must be unlocked first, or a passphrase chosen for them.

**Sync's folder never carries passwords.**

## The encrypted file

```
chord-encrypted 1\n
{"chord":"data","format":1,…,"kdf":{"name":"scrypt","N":131072,"r":8,"p":1,"salt":"…"},"salt":"…","check":"…"}\n
[frame][frame]…[last frame]
```

1. **The first line** is `chord-encrypted 1`. Its `1` is the envelope's version, apart from the records' `format`.
2. **The header**: the plain header plus:
   - `kdf`: `scrypt` with `N`, `r`, `p`, and `salt` (base64, 32 bytes).
   - `salt`: this file's own salt (base64, 32 bytes).
   - `check`: base64 of a 12-byte nonce, then the word `chord` sealed with the check key (below), with its 16-byte tag. It tells a wrong passphrase from a damaged file.
3. **Frames**: a 4-byte big-endian length (the bytes that follow), a 12-byte random nonce, the ciphertext, and its 16-byte GCM tag. A frame's plaintext is whole lines (about 256 KB, or one longer line), in raw DEFLATE ([RFC 1951](https://www.rfc-editor.org/rfc/rfc1951)). Concatenated in order, the frames are exactly the plain file's lines after its header.

**The keys.**
- The passphrase, normalized to Unicode NFC, as UTF-8.
- `root` = scrypt(passphrase, kdf salt, N, r, p, 32 bytes). With N=2¹⁷ and r=8 that takes 128 MiB; some libraries need their memory limit raised.
- `check key` = HKDF-SHA256(root, salt = kdf salt, info = `chord check 1`, 32 bytes). It must open `check` (AES-256-GCM, no associated data) to `chord`, or the passphrase is wrong.
- `file key` = HKDF-SHA256(root, salt = the file's salt, info = `chord file 1`, 32 bytes).

**Each frame** is AES-256-GCM with the file key, its nonce, and as associated data: the SHA-256 of the header line (without the `\n`), the frame's index from 0 (8 bytes, big-endian), and one byte: 1 for the last frame, 0 otherwise. A changed header, or a reordered, dropped or moved frame, fails; a file missing its last frame was cut short. A frame is at most 40 MiB and inflates to at most 48 MiB. Chord reads scrypt with N a power of two from 2¹⁰, N < 2^(16·r), r up to 32, p up to 4, and 128·N·r at most 256 MiB; anything else reads as a newer Chord's.

**Decrypting in Python**, with the [`cryptography`](https://cryptography.io) package. Checked against a file Chord wrote: the records came out byte for byte as the plain file's, with the passphrase in either Unicode form, and a wrong one failed.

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

Settings → Your data → *From a Chord file* brings a file back. So a file you write by hand does what you expect:

- **Field by field, the newer stamp wins** (each row's `updated_at` stands in for Chord's stamps). Into a clearly fresh Chord, every field of the file wins, and that chord makes way for the file's.
- **One import brings at most** 100 new chords, 10,000 new tabs, 2,000 new folders (at most 16 deep) and a page's newest 10,000 visits. Fields Chord doesn't read are dropped.
- **Nothing is deleted.** A thing whose newest `deleted` is `true` neither comes in nor goes.
- **Matches merge:** a `favorite` at an address Chord has is that Favorite; `route`, `effects`, `zoom` and `permission` by their ids (a site or an origin).
- **Permissions:** only `block`. **Settings**, and a chord's `proxy`, only when you turn on *Settings from the file*. **A chord Chord has keeps its sign-ins** (`profile`).
- **`page`:** a visit at the same address and millisecond isn't added again; `typed` takes the larger count. **`thread`, `message`:** added by id, never replaced; a message only into a chat the same file brings, with no session, and its turns go to Claude Code or Codex only as data. **`image`:** only if its bytes are the type its `mime` says.
- **`login`:** only from an encrypted file, compared as [Passwords](#passwords) says, with a preview.
- A record that doesn't read, or points at a chord or folder that isn't there, is left out or put at its section's root.

## Sync's folder

Settings → Your data → **Sync** keeps your setup the same across computers through a folder you already sync (iCloud Drive, Dropbox, OneDrive, Syncthing). It holds a `Chord sync` folder:

```
Chord sync/
  sync-1.json                          how to make the key from the passphrase, and a check
  1/9f2c4e1a7b3d5c60/000001.chordlog   one computer's log, in segments
  1/03be7d1c55a2e9f4/000001.chordlog   another computer's
```

- **`1` is the generation.** A passphrase change starts `sync-2.json` and a `2` folder. A computer writes only in its own folder, so a sync app never makes a conflicted copy. Pass over names that aren't `NNNNNN.chordlog` (000001 to 999999) or a 16-hex computer id, and temp, conflicted or `.part-…` files. A computer reaching 999999 takes a new id.
- **`sync-<n>.json`** (at most 64 KB, written once): `{"chord":"sync","format":1,"generation":1,"kdf":{"name":"scrypt","N":131072,"r":8,"p":1,"salt":"…"},"check":"…","by":"…","created":"…","about":"…"}`. `kdf` and `check` are as above. `by` is whatever the writer claimed; anyone could write it, so Chord never names a computer from it.
- **A segment** is an encrypted file keyed from `sync-<n>.json`: the line `chord-encrypted 1`, a header with `"kind":"sync"`, `generation`, `segment` (its number), `snapshot` (true or false) and `salt` (32 bytes, base64), but no `kdf` or `check`, then frames. Its key is HKDF-SHA256(root, `salt`, `chord file 1`). One whose `device`, `generation` or `segment` don't match its place isn't read.
  - Its **first frame is its `device` record and nothing else** (at most 8 KB; its readable line and header at most 4 KB). The segment is real once that frame opens, which proves the header. Anything else under a segment's name is junk.
  - A snapshot's `covers` lists the earlier segments it replaces, as `[number, bytes, frames]`. Readers read the rest (an unnamed segment whole, a longer one from that byte and frame on), and a computer deletes what its snapshot covers while the segment is still that long.
  - A new segment takes the first number past its computer's newest that nothing has.
  - A profile copy takes a new id when its newest segment is gone, shorter than it was, covered and grown, or has a real segment past it. The computer's own unfinished write isn't a conflict: it keeps writing until done, and after a short write it cuts back and writes again.
  - A reader removes a removed computer's folder only once a snapshot of its own holds all it read of it.
- **Frames** are an encrypted file's, except none is marked last. A segment is open-ended: a frame cut short or not opening is still arriving, so readers stop and retry later. A segment closes at 1 MB. A reader takes at most 16 MB read, 16 MB inflated and 20,000 records per step; a frame inflating past 8 MB, or holding over 20,000 records, is passed over.
- **Records** are setup only, with stamps, and differ in four ways:
  - **A deletion** is `"deleted":true`; only a later `"deleted":false` brings a thing back. A tab leaving Pinned is one.
  - **A pinned tab has no `url`**, only `pinnedUrl` (and `title` and `icon` only on its home). Chords and settings carry no `proxy`: it's about a computer's network.
  - **`device`** records: `name`, `os`, `app`, `removed` (once a computer, or itself turning sync off, removed it), and `rekeyed` (the generation it moved to, written under the old one first).
  - **`never-read`** records, one per site on the assistant's *Never read* list: `entry` (at most 500 characters) and `deleted`, both in each, with one stamp. The ID is the site (at most 1,000 characters), so concurrent changes both stay and a site taken off is off everywhere.
    - **The ID rule is frozen**, so Chords agree:
      1. Trim white space, then cut one scheme (a letter, then letters, digits, `+`, `-` or `.`, then `://`) and any `*.` or `.` in front.
      2. Read the rest as an address after `http://`, per the [URL Standard](https://url.spec.whatwg.org/), and take its host: lower case, punycode, IPv4 as four numbers, IPv6 in brackets, no user name, password, port, path or query. Cut trailing dots (so a short IPv4 form with two trailing dots isn't IPv4).
      3. If that isn't an address or leaves nothing, take what's before the first `/` or `:` of step 1's result, and do step 2 with it.
      4. Cut one `www.` in front.
      5. If nothing is left (`my bank`, `a.example, b.example`), the ID is the entry, trimmed, in lower case.
    - **Taking a site off** sets `entry` to null and `deleted` to true on every live record giving that site. The typed part goes (a user name, a path); **the host stays** as the ID. **Putting one on** says both fields.
    - **The whole list** goes along in `assistant.neverSites` (for Chords before 0.18): its first 500 sites, none over 300 characters, with `assistant.neverSitesMark` (8 hex digits that change with the list) under the same stamp.
    - **Reading a list,** a Chord writes the records it implies, each with **the list's own stamp**, so every Chord writes the same. A site taken off returns if the list is no older, or when the two can't be told apart (the same moment, or a clock that's ahead); then with the next stamp up.
    - **A list that no longer names every site** that it and the records mean is rewritten, with its mark, at the next look (launch, then every ten minutes idle). **Before the list, it writes each site's record it has**, so computers agree.
    - **An older Chord can add a site, not take one off** that a newer one has read: it can't tell "taken off" from "never heard of", and the safe error is a site that stays.
    - **A file** has the whole list and no records. Importing adds to this list, up to 10,000 sites, and Chord says how many it left out.
- **A snapshot** (`"snapshot":true`) holds everything its computer knew, one record per stamp; readers skip its earlier segments, which it deletes after writing.
- **Merging is per field: the higher stamp wins**; ties go to the larger value (its JSON, keys in order), so every computer ends the same. A change is stamped above the value it replaces; a read stamp moves the clock at most a minute ahead. Unknown types are kept and written back, never used.
- **Limits on other computers' records:** a known or unknown type, an id its type allows, a stamp the record alone decides; icons whose SHA-256 is their id; 256 fields of 100-character names, 2 MiB of JSON; and at most 500 chords, 4,000 folders, 20,000 tabs, 4,000 splits, 500 Favorites, 200 themes, 10,000 *Never read* sites, 10,000 routes, 2,000 Effects sites, 20,000 icons, 64 computers, 10,000 unknown-type things, 100,000 things and 64 M characters in all.
- **Reading one with Python** works as above, with the root key from `sync-<n>.json` and each segment's own `salt`.

## Versions

- **`format` is 1. Every later Chord reads every earlier format.** A format-1 file must open in every Chord to come.
- **Within format 1, changes are additions only:** new types, fields and values. A name never changes meaning; a new meaning gets a new name.
- `format` goes to 2, or the envelope to `chord-encrypted 2`, only when an older Chord would misread the file (a new cipher, say). An older Chord then says the file is from a newer Chord, and so does one that meets an unknown key derivation. In sync's folder, a newer `sync-<n>.json`, segment or envelope pauses sync on an older Chord until it's updated.

## Never in a file

Passwords, except in an encrypted file ([above](#passwords)); cookies and sign-ins; open tabs' back/forward history (it can hold what you typed into forms); private windows; downloads; the archive; windows and their sizes; extensions; learned command bar picks; hover-preview pictures and screenshots; the assistant's provider sessions and Codex's copies of its images. The one address of your computer a file can hold is a proxy's configuration file, if you set one there.
