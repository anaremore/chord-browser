# S15: Your data — export, import and sync

*2026-10-25 · ROADMAP.md 0.5 · decision D14 (ARCHITECTURE.md §16). Reviewed 2026-10-25: all ten recommendations in §10 were taken. Built 2026-10-26 in three steps: export (§11), import (§12), sync (§13). The file format is in [docs/data-format.md](../data-format.md).*

**In short.** Export and sync share one record format. Export shipped first, then import, then sync.

- **A file is a header line, then one record per line (JSON Lines).** A record names one thing, the fields it sets, and a stamp: `{"type":"chord","id":"…","at":[…],"set":{"name":"Work"}}`. A deletion is a record that sets `deleted`.
- **Merging is per field: the newest stamp wins.** Stamps come from a hybrid logical clock. A change made after seeing another always beats it, even on a computer whose clock is behind.
- **An export is a snapshot. A sync log is the same records appended over time,** and compacting a log writes a snapshot.
- **The plain export is readable text:** about 3.8 MB for 50,000 visits. *Encrypt with a passphrase* deflates and encrypts the same lines, to about 1.4 MB.
- **Encryption is scrypt and AES-256-GCM,** both built into Electron 45's Node. Each file has its own key, and every chunk is authenticated, in order, with the end marked.
- **Import adds what's missing and updates what's older. It never deletes,** and one Undo takes it all back. Tabs arrive unloaded, Effects go through the sanitizer, Duet chats send nothing, and a file can't give a site your camera.
- **Sync gives each computer its own folder inside a `Chord sync` folder you pick.** Nothing else writes in that folder, so sync apps never make conflicted copies. A half-written file is read up to its last whole chunk.
- **Nothing heavy runs on main.** Export and import run in short-lived utility processes. Sync runs beside chord-data.

---

## 1. Records

### What a record is

```json
{"type":"tab","id":"019a3c2e-…","at":[1764511391204,0,"9f2c4e1a7b3d5c60"],"set":{"title":"Inbox","customTitle":"Mail"}}
```

- `type` and `id` name one thing. The ids are the model's own (§4).
- `set` holds the fields this record changes. Fields it doesn't list keep their values.
- `at` is the stamp of every field in `set`: `[milliseconds, counter, device]`. After merging, one thing's fields can carry different stamps; a snapshot writes one record per stamp.
- A deletion is `"set":{"deleted":true}`. A later edit elsewhere doesn't bring the thing back; only `"deleted":false` does (Undo, or an import that restores it, §5).
- History, Duet chats and icons are facts, not setup, so their records have no `at`. An icon's id is its content, so it never changes.

### The record types

`pos` is one field: `{chord, section, parent, rank}`. A move sets all four at once, so a merge can't leave a tab half-moved (§4).

| Type | Id | Fields | From | Export | Sync |
|---|---|---|---|---|---|
| `chord` | UUIDv7 | `name`, `icon`, `theme`, `rank`, `profile` (`default`, or the id of its own sign-ins), `created`; `proxy` (its own, or `null`; §11) | `chord`, `Chord` | ✓ | ✓, without `proxy` |
| `folder` | UUIDv7 | `pos`, `title`, `collapsed`, `created` | `node` + `folder` | ✓ | ✓ |
| `tab` | UUIDv7 | `pos`, `url`, `pinnedUrl`, `title`, `customTitle`, `icon`, `muted`, `created` | `node` + `tab` | Pinned and Today | Pinned only, without `url` |
| `split` | UUIDv7 | `pos`, `direction`, `sizes`, `created`; its panes are the tabs whose `pos.parent` is the split | `node` + `split` | ✓ | Pinned only |
| `favorite` | UUIDv7 | `url`, `title`, `icon`, `rank`, `created` | `favorite` | ✓ | ✓ |
| `theme` | UUIDv7 | `name`, `stops`, `grain` | `settings.themes` | ✓ | ✓ |
| `settings` | `settings` | one field per setting, dotted (`adBlocking.offSites`) | `setting` | the portable ones | the portable ones |
| `route` | the route key (`git.example/acme`) | `chord`, `created` | `link_route` | ✓ | ✓ |
| `effects` | the site (`news.example`) | `wet`, `css`, `cssOn`, `hidden` (`[{selector, label, on}]`), `presets`, `duet` (`[{ask, summary, css, on}]`) | `effect` | ✓ | ✓ |
| `icon` | `sha256-` and the hex of its bytes | `mime`, `data` (base64) | `favicon`, used by a record above | ✓ | ✓ |
| `zoom` | host | `factor` | `site_zoom` | ✓ | — |
| `permission` | origin | one field per permission: `allow` or `block` | `site_permission` | ✓ | — |
| `page` | its address | `title`, `visits` (ms, oldest first), `typed` (a count) | `history_url` + `history_visit` | ✓, a switch | — |
| `thread` | UUIDv7 | `chord`, `title`, `provider`, `model`, `scope`, `created`, `updated`, `lastUsed` | `duet_thread` | ✓, a switch | — |
| `message` | UUIDv7 | `thread`, `created`, `body` (without a citation's `tabId`) | `duet_message` | ✓ | — |
| `image` | its id (24 hex characters) | `mime`, `width`, `height`, `data`, `thumb`, `prompt` | `<userData>/duet/images/` | ✓ | — |
| `device` | device id | `name`, `os`, `app`, `removed`, `ownProxies` (#592) | — | — | ✓ (§6) |

- **A pinned tab syncs its home, not where you've browsed to.** A new copy opens at `pinnedUrl`, and `title` and `icon` are written only while the tab is on that address. Browsing in a pinned tab is activity, not setup (D14).
- **Unpinning counts as a deletion for sync.** On another computer the tab leaves Pinned: an open copy moves to that computer's Today, and an unloaded one goes. Pinning it again writes the whole record.
- **Effects:** `EffectsRecord` in `packages/core/src/effects.ts` anticipates this. Its `updatedAt` becomes the stamp. Each item's switch is in it, and one that isn't there reads as on. Every record read is checked by `effectsFromRecord` and then the sanitizer worker.
- **Unused columns aren't exported:** `chord.duet_enabled` and `tab.zoom`.

### Which settings travel

| | Settings |
|---|---|
| Exported and synced | search engine and suggestions; color scheme; contrast, tint and motion; extension buttons; whether new chords get their own sign-ins; archive and sleep timing; auto picture-in-picture; page previews; presenting; sidebar peek; keep screenshots; spelling; Google-free mode; Safe Browsing and whether its notice was answered; ad blocking and its sites; tab counts and their sites; Duet's switches, scope and never-sites; where links from other apps open; reader view; Effects' Dry/Wet everywhere; whether exports are encrypted |
| Exported, never synced (this computer's network) | the proxy for every chord, and a chord's own. Which chords have one syncs, as ids on the `device` record. |
| Keyboard shortcuts | per OS family: a Mac writes `shortcuts.mac`, Windows and Linux write `shortcuts.other` |
| Neither (about this computer) | interface size, mini window size, DevTools' side and size, update checks, Duet's app and model |
| Moved out | custom themes become `theme` records, so two computers that each add one keep both |

- **Safe Browsing travels with its notice answer.** Its rules still hold: on only once answered, and off in Google-free mode.
- **A list is one field.** If two computers change the same list at once, only the later one is kept. Accepted: the window is narrow.

### Left out, and why

| Left out | Why |
|---|---|
| Passwords | Your password manager's job (D12). Chord holds none. |
| Cookies and site storage | Chromium's encrypted stores, tied to this computer; a copy is a copy of your sign-ins. |
| Site permissions. **Decided: exported, imported as blocks only, never synced.** | An `allow` from a file would let a site use your camera or location without asking. A `block` is safe. |
| Downloads, private windows | Files that aren't in the export; private windows are never saved. |
| The archive. **Decided: left out.** | Its pages are in history. Its entries can hold form contents, and an entry older than 30 days would be swept at launch anyway. |
| Back/forward history (`nav_state`) | Chromium's own `pageState`, form contents included. Tabs come back at their address. |
| Windows and their layout; live state | This computer's screens; loading, sound, sharing, crashed. |
| Extensions | Installing one runs code from the web and needs your click. Maybe later. |
| Learned command bar picks | They rebuild from the imported visits within days. |
| Caches (hover previews, unused favicons) | They come back as you browse. |
| Duet's provider sessions | The CLI's own cache. Chord's transcript is the chat (ARCHITECTURE.md §11.5). |

## 2. The file

### Plain

UTF-8 JSON Lines with `\n` line endings and no byte-order mark. The first line is the header:

```json
{"chord":"data","format":1,"kind":"export","app":"0.4.0","device":"9f2c4e1a7b3d5c60","created":"2026-11-30T14:03:11.204Z","includes":["setup","today","history","duet"],"about":"https://github.com/anaremore/chord-browser/blob/main/docs/data-format.md"}
```

- **Order:** setup, then Today tabs, icons, history and Duet, so a reader that only wants setup can stop early.
- **The last line, `{"end":<records>}`,** tells a whole file from a cut-off one.
- **`docs/data-format.md` ships with export.** It lists every type and field and how to decrypt, so nothing depends on Chord.

### Encrypted

```
chord-encrypted 1\n                                   a line a person can read
{"format":1,"kind":"export",…,"kdf":{…},"salt":"…","check":"…"}\n   the header: readable, and authenticated
[frame][frame]…[last frame]
```

A frame is a 4-byte length, a 12-byte nonce, the ciphertext and a 16-byte tag. Its plaintext is about 256 KB of whole lines, deflated.

### Versions

- **`format` is 1. Every later Chord reads every earlier format, forever.**
- **Within format 1, changes are additions only.** A missing field means "not set", never a default that overwrites.
- **An older Chord reads what it knows.** Import skips the rest and says how much (*12 items from a newer Chord were skipped*). Sync keeps the rest as it came and writes it back when it compacts.
- **A name never changes meaning.** `format` goes to 2 only when an older Chord would misread the file, and an older Chord then refuses: *This file is from a newer Chord.*

### Sizes

Measured on generated data of the realistic profile (12 chords, 260 pinned tabs, 60 Today tabs, 24 Favorites, 30 routes, Effects on 40 sites, 200 icons, 50,000 visits on 15,000 pages, 200 Duet messages). ⚠ Real titles compress differently.

| Part | Plain | Deflated (inside an encrypted file) |
|---|---|---|
| Setup (607 records) | 480 KB, two-thirds of it icons | 270 KB |
| Today tabs | 26 KB | 7 KB |
| History (14,985 pages) | 3.0 MB | 1.0 MB |
| Duet, without images | 250 KB | 90 KB |
| **All of it** | **3.8 MB** | **1.4 MB** |

- **Duet images go in as they are,** base64 in a plain file.
- **A sync folder holds about 270 KB per computer.** An everyday change adds a frame of well under 1 KB.
- **Time:** reading 50,000 visits takes 70–77 ms; the whole export 209 ms plain and 787 ms encrypted (§11).

### Extension and MIME type

- **Plain:** `Chord data 2026-11-30.jsonl`, type `application/jsonl`. ⚠ That type isn't registered with IANA, and Chord doesn't need it to be.
- **Encrypted:** `Chord data 2026-11-30.chorddata`, type `application/vnd.chord-browser.data`.
- **Sync segments:** `.chordlog`, and only inside the sync folder.
- **Not `.chord`:** ChordPro uses it. Import goes by the file's first line, not its extension.

## 3. Encryption

### What Electron 45 has

Checked 2026-10-25 with Electron 45.0.0's own Node (24.22.0) on Windows. Its crypto is BoringSSL, not OpenSSL:

| | Result |
|---|---|
| AES-256-GCM | Works. 8 MiB in 8 ms. |
| ChaCha20-Poly1305, XChaCha20 | Not ciphers here: ChaCha20 exists only as an experimental Web Crypto algorithm. |
| Argon2id (`crypto.argon2Sync`) | Throws *Argon2 algorithm not supported*. |
| scrypt | Works at N=2¹⁷, r=8, p=1 in 516–531 ms. Node's default `maxmem` refuses those parameters, so Chord sets it. |
| HKDF; zlib deflate, brotli | Work. zstd is experimental in Node 24. |

### The choices

- **KDF: scrypt, N=2¹⁷, r=8, p=1.** About 128 MiB and 0.5 s here, OWASP's minimum. Argon2id would need a WebAssembly build (⚠ not evaluated) for one derivation per export, import and computer. The header names the KDF, so a later Chord can move on.
- **Passphrase:** NFC-normalized. At least 12 characters (code points), at most 1,024. *Suggest one* offers five words from Chord's list of 1,738 (`packages/core/src/words.ts`), about 54 bits. There's no recovery (D14).
- **Cipher: AES-256-GCM,** the only AEAD Electron's Node ships. ⚠ Some arm64 boards lack AES instructions, but software AES is quick at a few MB.
- **Keys.** The root key is scrypt of the passphrase and the KDF salt. Each file (an export, or one sync segment) has a random 32-byte salt, and its key is HKDF-SHA256(root, file salt, `chord file 1`). Each frame gets a random 96-bit nonce, and each key seals only a few frames, far below GCM's random-nonce limit.
- **The key check:** the header's `check` is the word `chord` under HKDF(root, KDF salt, `chord check 1`). It tells *wrong passphrase* from *damaged file* before any data is read.
- **What's authenticated:** each frame, with the SHA-256 of the header line, its index and a last-frame flag. Nobody can edit the header, reorder frames, drop one, or move one to another file. A cut-short export is caught by its missing last frame. A sync segment is open-ended, so a missing tail reads as "not arrived yet" (§6).
- **What isn't hidden:** file sizes, when files change, how many computers sync, and the header.
- **Readable without Chord:** scrypt, HKDF, AES-GCM and raw deflate are in common libraries. `docs/data-format.md` gives the steps.

### Plain or encrypted

**Plain by default.** Readable JSON is what "no lock-in" means, and a forgotten passphrase is a worse failure for a backup than a file someone else might read. *Encrypt with a passphrase* is a switch that Chord remembers. A plain export with history or chats says *Anyone with the file can read it.* **Sync is always encrypted:** the folder sits in someone else's cloud and changes every day.

### The key on each computer

- Sync runs without asking each time, so each computer keeps the derived root key, never the passphrase.
- It's stored with `safeStorage`'s async API (Keychain, DPAPI, or the Linux secret service). Electron 46 removes the sync API.
- **Linux with no secret store:** `safeStorage` falls back to `basic_text`, which protects nothing. Chord then keeps no key and asks for the passphrase after each launch (question 6).
- `safeStorage` works only in main, which reads the key once and hands it to sync.

## 4. Ids and merging

### Ids

- **Chords, nodes, Favorites, themes, Duet threads and messages use UUIDv7** (`packages/core/src/ids.ts`): 48 bits of time and 74 random bits. Two computers won't collide.
- **Natural keys where computers should agree:** link routes by route key, Effects by site, zoom by host, permissions by origin, history by address, icons by content hash, plus `settings` and the `default` profile. Two computers adding a route for one site end up with one route.
- **Duet images have 96 random bits;** Effects' Duet patches get new ids when read from a record.
- **Device ids are 64 random bits,** made the first time export or sync needs one, and never exported.

The one trap is first run: every computer starts with its own "Personal" chord. Joining sync deals with it (§6).

### The clock

A **hybrid logical clock**: `[wall ms, counter, device]`, compared in that order.

- **A new stamp** takes the wall clock if it's past the last stamp seen; otherwise the last stamp's milliseconds plus one in the counter. Past the counter's top (65,535), it takes the next millisecond.
- **A stamp is valid on its own data alone:** a counter of at most 65,535, milliseconds no later than the end of the year 9999, a computer id. Never on the reader's clock, so every computer takes or refuses the same records.
- **Reading another computer's stamp moves this clock up to it, but never more than a minute past this computer's wall clock.** The last stamp is saved, so a clock set back doesn't go backwards.
- **A change made here is stamped above the value it replaces,** whatever the clocks say. With the wall clock alone, a computer an hour slow would lose, for an hour, to changes it had already seen.
- **A clock far ahead still wins races** until real time catches up. That can't be corrected when reading, or computers would disagree. Instead Chord says so: stamps more than five minutes ahead show in Settings → Sync, naming the computer.

### Merging

- **Per field, the higher stamp wins.** The merge is commutative, associative and idempotent, so neither arrival order nor a repeated read changes the result.
- **Merged values pass the checks a restore uses** (`restoreSettings`, `restoreRoutes`, `settleSplits`, `validTheme`, `cleanSiteEffects`). Google-free mode and Google search can't both win.
- **Changes from another computer never go into this computer's log;** only your own commands do. Otherwise a value two Chord versions tidy differently could bounce forever.

### Order in the sidebar

Ranks merge as they are, through `pos`: fractional-index strings with the id as a tiebreak (`packages/core/src/nodes.ts`). The later move wins, and every computer sorts the same way.

### When two computers move the same tab

- **The later move wins whole.** The tab is never half in one place and half in another.
- **Into a folder another computer deleted,** it shows at the root of that chord's Pinned.
- **Into a chord another computer deleted,** it goes with the chord, as that delete meant. Undo there brings both back.
- **A cycle** (folder A into B on one computer, B into A on the other): the folder whose `pos` is newest goes to its section's root, on every computer.
- **Edits to different fields both stay.** **Edit against delete: the delete stays,** and the edit is kept, so Undo brings back the edited version.

### Tombstones

Kept forever in v1. Each is about 90 bytes, and setup is deleted rarely. Dropping them safely needs every computer to have seen them.

## 5. Import and restore

- **Into a new profile,** everything comes in: it's a restore. A profile with only its first-run chord counts as new, and that chord makes way.
- **Into a profile with data, import adds what's missing and updates what's older. It never deletes.**
  - Things compare field by field. Without sync, stamps are the rows' `updated_at` (migration 17 adds it to `setting`, `favorite` and `link_route`, so an old export can't overwrite yesterday's edit). With sync on, this computer's stamps are sync's own (§7), and what an import brings keeps the file's stamps.
  - **Tombstones are ignored both ways.** Something you deleted here comes back if the file has it, since importing is the choice.
  - **Matches merge instead of doubling:** a Favorite with the same address, a route or Effects for the same site.
  - **History:** visits match by address and time, so importing twice adds nothing. Typed counts take the larger.
  - **Duet:** threads and messages are added by id; a thread whose chord isn't here goes to the chord you're in.
- **One Undo takes it all back,** history included, from the toast or Settings.

### Nothing runs or loads until you open it

- **Tabs arrive unloaded.**
- **Effects** pass `effectsFromRecord`, then the sanitizer writes out only known rules and nothing that fetches, as for Effects you write. They apply as stylesheets on the next visit. The preview lists the sites, and Effects can be left out, since a file could restyle a site to hide a warning.
- **Duet chats send nothing.** They keep no provider session, so writing in one starts a new session. An imported chat's earlier turns reach the CLI only as untrusted, quoted data (ARCHITECTURE.md §11.4), never in the instructions. Their text renders as React elements, never HTML. Links must be http(s), and images must be PNG, JPEG or WebP by their bytes, within a size cap.
- **Permissions:** only `block` decisions come in.
- **Settings:** the preview names each change. They come in by default for a new profile; for a profile with data they're off until you turn them on, since a file could turn off ad blocking or Safe Browsing.
- **Everything is checked the way a restore checks saved data:** types, lengths, addresses, allowed values, references. Lines over 32 MB and files over 2 GB are refused.

## 6. Sync's folder protocol

```
<the folder you pick>/Chord sync/
  sync-1.json                          KDF, salt and key check, written once
  1/9f2c4e1a7b3d5c60/000001.chordlog   this computer's log, in segments
  1/9f2c4e1a7b3d5c60/000002.chordlog
  1/03be7d1c55a2e9f4/000001.chordlog   another computer's log
```

`1` is the passphrase generation. A computer writes only in its own folder.

**Writing.** Changes are stamped in chord-data as they're saved (§7). Chord writes them about 3 seconds after the last change, and on quit, as one frame appended to the newest segment. A segment closes at 1 MB and is never touched again, so a sync app uploads it once. Each segment starts with a `device` record.

**Reading.**
- Chord watches the folder where the OS allows it, and looks every five minutes and whenever Chord comes to the front. ⚠ Watching cloud folders isn't reliable.
- **A frame cut short, or failing its check at the end,** means the sync app hasn't delivered it yet. Chord stops there and tries at the next change.
- **A segment that got shorter** (an older copy delivered) is read again from the start.
- **Names other than `NNNNNN.chordlog` are ignored,** including temp files and conflicted copies.
- **Online-only files** are downloaded when read. ⚠ That covers on-demand cloud folders and iCloud's optimized storage. Setup suggests keeping the folder on the computer.

**Compaction.** At most daily, once a computer's segments pass twice the size of a snapshot, or 500 frames. The new segment holds everything that computer knows, each field with its stamp, from its own changes and others' alike. It's marked as a snapshot that replaces the earlier segments, which the computer then deletes, so any one computer's log is enough to start from. A reader that sees the deletions before the new segment has lost nothing.

**A new computer joins.**
1. *Turn on sync…* in Settings → Your data → Sync, then pick the folder. Chord finds `Chord sync` and asks for the passphrase; the key check catches a wrong one.
2. Chord reads each computer's newest snapshot and what came after, and merges them.
3. If this computer has only its first-run setup, the synced setup replaces it. If it has its own chords, pinned tabs or Favorites, Chord asks: *Use the synced setup* (this computer's chords go, with Undo, and its Today tabs move to the first synced chord) or *Keep both* (everything stays, and this computer's things are stamped with their rows' `updated_at`, so its settings don't overrule the synced ones for having joined last).
4. The computer writes its first segment: a snapshot, plus its `device` record.

The first computer writes `sync-1.json`. If two set up the same empty folder at once, the second stops: *Set up sync on one computer first, then join from the others.*

**Removing a computer.** *Remove* writes `removed: true` to its `device` record. It stops when it next syncs, keeps its data, and says so. Its changes up to then still count everywhere. Removing doesn't take the key from a lost laptop; changing the passphrase does.

**Turning sync off** removes the computer from the folder, not its data.

**Changing the passphrase** starts generation 2: a new `sync-2.json`, and this computer's snapshot under `2/`. The other computers find a generation they can't open, and pause until the new passphrase is entered. Each deletes its `1/` folder once it has moved, and the computer that changed the passphrase deletes `sync-1.json` after 30 days. **A lost passphrase** works the same way, through *Start over*. The synced copy is gone; each computer's data isn't (D14).

**Copies of one profile.** Before appending, a computer checks that its newest segment ends where it left it. If not, another computer is writing under the same id, so this one takes a new id and joins again.

**A newer Chord elsewhere** (a higher `format`, or a cipher this one doesn't know) pauses this computer until it's updated.

## 7. Where the work runs

Main only routes, as performance rule 1 asks.

**Export runs in a short-lived utility process** (ARCHITECTURE.md §9, *Your data: export*). Main flushes pending writes and shows the save dialog, then starts the process with the database path, the image folder, the target, the options and the passphrase. The process opens `chord.db` read-only, in one read transaction; WAL gives it a steady snapshot while chord-data keeps writing. It streams rows through core's record functions into `<name>.part`, renames it when done, and reports progress at most ten times a second.

**Import runs in the same kind of process,** since a file from elsewhere is untrusted work. It reads, decrypts and checks every line, and makes the preview's counts. For setup it reads this computer's stamps over its own read-only connection, decides what wins, and sends main `data.merge` commands in parts of 200 things, with what they replace kept for Undo. History and Duet go straight to chord-data over a port, in batches. Effects go to main's Effects service and its sanitizer.

**Sync runs beside chord-data.**
- **The folder work** (watching, reading, writing, scrypt, AES) runs in a worker thread inside chord-data's process, so a slow cloud folder never touches the thread that answers searches.
- **chord-data's own thread owns the sync tables.** It stamps your changes in `write()`, in the same transaction, and merges what the worker read in slices of a few milliseconds.
- **What changed goes to main as one push,** applied as `sync.apply`: no Undo toast and nothing written to the log. A quiet toast appears only when something you're looking at goes away.

**Packages and migrations.** Migration 17 (with export) adds `updated_at` to `setting`, `favorite` and `link_route`, plus a small `meta` table. `packages/data/src/export.ts` turns rows into records over a read-only connection, with the record codecs in `packages/core/src/records.ts`. Migrations 18–20 belong to import and sync (§12, §13). Core gets the pure parts (codecs, clock, field merge, settle step), table-tested without Electron (`packages/core/src/merge.ts`, `packages/core/src/sync.ts`).

**Performance checks** are in `apps/desktop/test/e2e/perf.spec.ts`: the 50,000-visit export while typing in the command bar, and with sync on, the cost of one change and memory with the worker on and off.

## 8. UI sketch

Settings → **Your data**, in place of today's Import, which moves in as a group. DESIGN.md §8.8 has the card as built.

- **Export:** a row, *Export your data*, with **Export…**. The card lists what goes in (*6 chords · 214 pinned tabs in 18 folders · … · your settings.*), then switches for *History* and *Duet chats*, and *Encrypt with a passphrase* (two fields, *Suggest one*, *Chord can't open the file without it, and can't get it back for you.*). Off, with history in: *Anyone with the file can read it.* Then *Saved Chord data 2026-11-30.jsonl, 3.8 MB* and *Show in folder*.
- **Import:** a row, *From a Chord file*, with *Bring back an export, here or on another computer. Nothing here is removed.* and **Choose a file…**. Encrypted files ask for their passphrase first. The preview says where the file came from, what's new, and what's newer than yours. It names *Settings from the file* changes (*Search engine: DuckDuckGo → Google*). Then **Import**, with **Undo** in the toast and in Settings.
- **Sync:** off, *Sync your setup*, with **Turn on sync…**; the card takes the folder, then the passphrase (*Start syncing*, or *Join*), then, only if this computer has its own setup, *Use the synced setup* or *Keep both*. On, a line such as *Up to date* or *Last change from Laptop, 2 minutes ago*, the computers listed (*Remove* on the others), and *Pause* · *Change passphrase…* · *Turn off*.
- **Problems** each get one card: *Sync is paused. Enter your passphrase.*, *The passphrase was changed on Laptop.*, *Chord can't find the sync folder.*, *Another computer has a newer Chord.*, *This computer was removed from sync on Nov 30.*

## 9. Build order and tests

Built in three steps, each with table-driven unit tests and a journey in the Linux container (never on the desktop): **export** (§11; model → record → model for every type, the container's failure cases, and a seeded profile's plain and encrypted files); **import** (§12; the merge planner's cases, hostile files, and export-then-import-then-Undo, with and without data); **sync** (§13; the clock, the field merge, a property test that merging logs in any order gives one result, the folder protocol against an in-memory filesystem, and a two-Chord journey). Real sync apps are checked by hand from `docs/testing/sync.md`.

## 10. Open questions

**Decided 2026-10-25: all ten as recommended.** In short: plain export by default, with the *Anyone with the file can read it* line (1); settings from a file off for a profile with data (2); site permissions exported, blocks only on import (3); the §1 settings table as it is (4); one *Your data* page (5); Linux asks for the passphrase after each launch, with *Remember on this computer anyway* behind a warning (6); scrypt now (7); Duet images included (8); at least 12 characters with *Suggest one* (9); tombstones forever and extensions out of v1 (10).

## 11. Building export: decided and found (2026-10-26)

Export is built as §1–§3, §7 and §8 say, apart from what's here.

### Decided

- **Proxies are settings, exported and never synced.** `settings.proxy` and a chord's own `chord.proxy` are setup you typed, so a restore brings them back. Neither holds a password (D12). They're never synced, because they're about this computer's network, and a wrong one fails closed. A synced laptop proxy would stop every page on a desktop. Which chords have one does sync, as ids (`ownProxies`).
- **On import,** a proxy is a setting like any other: named in the preview, on for a new profile, off for one with data. A chord's own comes in only with *Settings from the file* (§12).
- **Setting shapes.** A group a settings change merges part by part is a field per part, with dotted names. A value replaced whole (the proxy, a list) is one field. Every key of `Settings` says how it travels (`SETTING_TRAVEL`, core's `records.ts`), typed so a new setting doesn't build until it does.
- **Stamps from rows.** A row's `updated_at` moves only when its value changes. A pre-migration row has 0: older than anything a file has.
- **The encrypted file, exactly:** each frame's plaintext is the plain file's lines after the header, the end line included, so a decrypted file reads as a plain one. A frame's associated data is the SHA-256 of the header line, its index (8 bytes, big-endian) and a last-frame byte. `check` is a nonce, then `chord` sealed with the check key. A reader passes over a frame that fails, so *Import what's readable* gets everything else.
- **Readers refuse what costs too much:** a key derivation over 256 MiB, a frame over 40 MiB or inflating past 48 MiB, a line over 32 MiB, a file over 2 GiB. A key derivation Chord doesn't know reads as *newer*. Writers keep to the same limits and say how many records they left out.
- **The envelope has its own version** (`chord-encrypted 1`), apart from the records' `format`.
- **Never a password, even in a proxy's PAC address:** one there is taken out on export.

### Found

- **A read-only second connection from another process works.** A writer kept committing every 50 ms while a reader held one transaction for 1.5 s; the reader's counts didn't move, and the writer never failed or waited (`packages/data/test/export.test.ts`).
- **`node:sqlite` in a second utility process works** on Linux X11, and Python decrypts a file with `hashlib.scrypt` and `cryptography`.
- **Timings** (`perf.spec.ts`, 4 CPUs, 50,000 visits): plain 209 ms, encrypted 787 ms (about 500 of it scrypt). While 35 letters were typed, every keystroke stayed within 16 ms; main's longest task went from 1.6 to 5.2 ms, nearly all of it `utilityProcess.fork`.

### Not done here

- ⚠ **Flatpak:** a file saved outside Downloads comes back through the document portal, which lets Chord write the chosen file and nothing beside it. When `<name>.part` can't be made, export writes the chosen file in place. Not tried in a Flatpak.

## 12. Building import: decided and found (2026-10-26)

Import is built as §5, §7 and §8 say, apart from what's here. ARCHITECTURE.md §9 *Your data: import* has the flow and the table of where each rule for untrusted input is enforced.

### Decided

- **This computer's side is read, not asked for,** over the import process's own read-only connection, so chord-data's thread does nothing for a preview or a plan. The merge is records against records (`planMerge`, `packages/core/src/merge.ts`).
- **A new profile** is only a clearly fresh Chord: the one first-run chord, at most one Today tab, nothing pinned, no folders, Favorites, themes, routes, Effects, permissions, Duet chats, and at most 20 pages of history. In doubt, it's a profile with data, and *Settings from the file* starts off. The first-run chord makes way, and Undo brings it back.
- **A setting still at its default counts as never set,** since each profile's first save stamps every setting. A default takes the file's value; a changed one is weighed by its stamp.
- **Settings are checked together** through restore's own checks. A value Chord can't use stays out, and what changes with it is named (Google-free mode moves search off Google).
- **A chord you have keeps its sign-ins.** `profile` never changes on a chord here, since changing it signs the chord out of every site.
- **Duet:** an earlier turn reaches a session that hasn't seen it only in your message, as marked-untrusted JSON. A chat continued on another computer gains no turns by import; a message comes in only to a chat the same import adds. An imported chat reads no more than a new one would, and an approval in it grants nothing. Its images are written by the import process only if their bytes match their type, and Undo deletes exactly the names kept, each checked as an image file's name.
- **Visits and proxies:** every import skips visits Chord has (same page, same millisecond). Proxies come only with *Settings from the file*.
- **One import at a time, of either kind** (`ImportGate`). **Undo takes exactly its own visits:** each batch takes ids above every id this session has used, and Undo deletes by those ranges.
- **A split comes in whole,** so an import stopped between parts never leaves an empty split.
- **Limits:** one import brings at most 100 new chords, 10,000 new tabs, 2,000 new folders, and folders nest at most 16 deep (`IMPORT_LIMITS`). Setup kept in memory is capped, and a page's visits come in at most 10,000 at a time.

### Found

- **A Node `Buffer`'s `slice` is a view, not a copy.** On a reused buffer the next read overwrote a line's first part, losing one record per megabyte. It copies explicitly now.
- **Performance:** importing 50,000 visits took 550–600 ms and undoing them 340–360 ms, with main's longest task 4–6 ms. What fixed it: a title is set only when an untitled page needs one, Undo runs in slices of 100 pages, history in batches of 50 pages or 1,000 visits, and checkpoints at 250 pages while an import writes.

### Not done here

- Undo from Settings lasts while its card is open, as browser import's does.
- ⚠ **Flatpak:** a file chosen outside Downloads comes through the document portal; not tried.
- ⚠ **Big files:** reading is linear, measured to 3.1 MB. A 2 GB file of images wasn't tried.

## 13. Building sync: decided and found (2026-10-26)

Sync is built as §4, §6, §7 and §8 say, apart from what's here. ARCHITECTURE.md §9 *Your data: sync* has the flow; [docs/data-format.md](../data-format.md#syncs-folder) has the folder's format.

### Decided

- **The worker thread, in chord-data's process,** does the folder work. chord-data's thread owns the tables, merges a slice at a time, and pushes what changed to main.
- **`sync_record` keeps each field's value and stamp, and `local`,** what this computer last wrote. Stamping compares the model with `local`, so it stamps only what you changed.
- **Stamping by origin, one rule.** Each write says whose it is: *yours* (anything you did), *sync's* (another computer's change applied), or *tidying's* (making way for the synced setup, or Chord adjusting on its own).
  - Yours are stamped as of when you made each change (`WriteOp.at`).
  - Sync's and tidying's are never stamped; they update `local` only. Tidying may take away only what the merged copy doesn't hold live.
  - A change of yours is stamped above the value it replaced when that value's stamp is ahead. A value this computer never showed isn't one it replaced: the later one wins.
- **Deletions.** An explicit deletion of one thing by id is stamped whenever the copy knows the thing, live or gone. An absence inferred from a list shape (the themes' list) is stamped only for what was here.
- **The drift rule.** A row you wrote (`row_origin`) that differs from the copy is your change, stamped at its row's time. Any other difference, such as a projection change after an upgrade, only refreshes `local`.
- **Equal stamps:** the larger value (its JSON, keys in order) wins, so the merge stays commutative. **Icons are facts:** the first copy of an id stays, and one whose bytes don't hash to its id is refused.
- **Joining:** a clearly fresh Chord takes the synced setup without asking. *Use the synced setup* keeps this computer's chords, and what's pinned in them, for Undo this session. *Keep both* joins everything, each thing with its row's stamp. Changes made while a join waits for your choice are noted and stamped as the join ends.
- **Writes too big for one short transaction** (a chord with thousands of pinned tabs going, or coming back with Undo) go as an intent, recorded first and written a part at a time. One stopped before it was whole never happened.
- **Turn off and Remove** happen when their Undo runs out (6 s). Turning off writes `removed` to the folder first.
- **Limits** (`SYNC_LIMITS`, `packages/core/src/sync.ts`), per type, in all, and per thing, far past §2's profile. A pass reads at most 64 computers, 16 MB per step and 20,000 records.
- **The folder on disk** reads only regular files, and writes or removes nothing that resolves outside `Chord sync` or goes through a link.
- **Passphrase changes** are announced under the old passphrase, sealed, so others name the change from that and never from a `sync-<n>.json` anyone with folder access could write. *Start over* is a change made without the old key. *Choose folder…* takes a folder only if its `sync-<n>.json` opens with this computer's key.
- **Remember the key on this computer** (question 6): on Linux without a keyring, the card offers a switch, off by default, saying the key would then be kept where any program you run could read it.

### Found

- **Worker threads inside a utility process work,** with `node:sqlite` in them (`spikes/s15-sync-worker`), so the fallback process wasn't needed.
- **Windows holds a folder that a watch is open on,** so a rename of the folder fails while Chord runs. So on Windows the folder is watched only while a Chord window is in front; behind, the five-minute look and the look on focus find changes a little later.
- **Performance:** one change costs `write()` 0.2 ms with sync on, and its frame 2–6 ms on the worker. Keystroke searches stayed within 16 ms while joining a large merge, after: checkpoints on the worker's own connection while sync is busy; searches waiting only for history's writes; big flushes in batches of 25–100 things; and each sync step timed by name (`SyncTimings.steps`).

### Closed security review findings

Nine security reviews, an 80-seed property test and a simulation found the defects below. Each was reproduced, and each fix has a test of its repro. The invariants that now hold:

- **Clock.** Counters are capped at 65,535 and carry into the next millisecond. Another computer's stamp moves this clock at most a minute past its wall clock. A change here is stamped above what it replaces, so it always wins. A record that breaks the clock is refused by its data alone, and a far-ahead clock is named in Settings.
- **Segments.** A segment is real only once its first frame opens with the key, so a planted file can't hide a log, force a new id, or stall reading. Snapshots record what they cover, and delete only this computer's own covered segments. A removed computer's folder goes only once everything in it has been read here and has been quiet for a day.
- **Copies of one profile.** A write looks past its own segment, and a copy never deletes another's logs. A computer whose segment ends differently from how it left it takes a new id; more than three new ids in a day stops writing and says so.
- **Bounded reading.** Junk is remembered in chord-data (`sync_junk`) and looked into in bounded passes, budgeted per folder, so junk can't stop reading for good. A failed step is tried again later, up to 10 minutes apart, and says so in Settings.
- **Appends.** Bytes a write is about to append are recorded first (`meta.appending`), so a write that failed after its bytes landed is settled by the next write: exactly those bytes are its own, and the rest is cut back. A short write throws and is never taken as done.
- **Deletions and stamps.** A deletion is stamped only by your change, and only for what the copy knows. Sync's and tidying's changes never stamp. Reconciling is a pure diff of `local` against the merged copy, run at launch, after a failed apply, and every 10 minutes while idle, so nothing merged stays unapplied and nothing applied is pushed twice.
- **Persistence.** A batch refused for a reason that can pass (`FULL`, `IOERR`, `BUSY`, `LOCKED`, `READONLY`, by result code) is kept and sent again, and never dropped while it can pass. Chords that stay are written first, chords that go last, and a chord's deletion goes in one transaction with its nodes', so a crash can't leave it partly emptied.
- **Deletion order.** A chord's tombstone goes out first. Pinned tabs and folders another computer took from a chord that stays are kept for Undo.
- **Untrusted input.** Icons over 128 KB of base64 are refused. Links and junctions named `Chord sync` are never written through. Reading uses regular files only.
- **Simulation.** `apps/desktop/test/sim/sim.test.ts` runs three computers and a copy of one profile, each with a real chord.db, over an in-memory folder and a sync app that delays, reorders, splits, keeps conflicting copies and puts old versions back, with crashes, full disks and hung folders. It checks: one merged copy; every latest change kept; nothing gone that no one deleted; no older value of yours over a newer one; no Today tab without an Undo; a computer that hasn't caught up shows a problem. Seeds 1 to 40,000 kept every invariant. Each seed that found a defect runs with `pnpm test`.

### Not done here

- **Keystrokes with 5,000 pinned tabs, outside sync:** main's store takes 165–197 ms to delete or restore such a chord, and the sidebar 450 ms to draw them on Undo (the pinned list isn't windowed). Left for the sidebar's and store's own work.
- **After *Use the synced setup*,** a tab waiting for a deleted chord shows this computer's values, set aside, until a later edit lets the synced one apply. Nothing is lost.
- **Seeds past 40,000** haven't been run.
- **A removed computer's log put back to an old version** while every computer that read past it stays off for a day or more: what was past there is gone once the folder is pruned. Each of them keeps it in its copy.
- **A pinned tab whose making is gone from the folder,** on a computer that never had it, stays unapplied, since nothing can make it without its home.
- **The simulation** runs on fake timers with an in-memory folder and sync app. The unit tests, the E2E journeys and `docs/testing/sync.md` cover what it can't reach.
- **A file call that never returns** holds one of the process's four file threads. With two stuck, no other worker starts until one returns.
- **A segment damaged in place** (same size, bytes changed) by someone with write access stops readers at that frame until its computer's next snapshot.
- **A computer that took a new id** because its segment was gone leaves its old id in the others' list. *Remove* takes it off.
- **Platforms:** the journeys ran in the Linux container and run in CI on every OS. `safeStorage` with a real keychain wasn't tried.
- ⚠ **Real sync apps** (iCloud Drive, Dropbox, OneDrive, Syncthing) haven't been run, nor watching of cloud folders. The checklist is `docs/testing/sync.md`.
- ⚠ **Flatpak:** a folder chosen through the document portal; not tried.
- **Effects' Duet patches get new ids** each time another computer's change to their site is applied, as for an import.

## What was checked, and what wasn't

**Checked:**
- Electron 45.0.0's own Node (24.22.0) on Windows: its crypto is BoringSSL; AES-256-GCM, scrypt and HKDF work; ChaCha20-Poly1305 and Argon2id don't.
- Node 24's docs (zstd experimental; `node:sqlite` `readOnly`; `crypto.argon2` arrived in 24.7). Electron's docs (`safeStorage` is main-only; `basic_text` protects nothing on Linux). OWASP's scrypt minimum.
- Export, import and sync as described in §11–§13: read-only second connections, worker threads in utility processes, keystroke timings under load, and Python decryption.

**Not checked (⚠ above):** the sizes (generated data); how each sync app uploads, holds online-only files and delivers half-written ones; cloud-folder watching; `application/jsonl`'s registration (from secondary sources); AES on arm64 boards without AES instructions; the build estimates.
