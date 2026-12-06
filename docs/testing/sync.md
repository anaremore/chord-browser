# Sync: checking by hand

E2E covers Chord's part in the Linux container (`apps/desktop/test/e2e/sync.spec.ts`): two Chords on one folder through setup, edits, a wrong passphrase, removal, passphrase change, no keyring, and a moved folder. Unit tests cover the folder protocol (ARCHITECTURE.md §9).

`apps/desktop/test/sim/sim.test.ts` simulates three computers with real `chord.db`s and a sync app that delays, reorders, splits, duplicates and restores files. At each quiet point it checks six invariants: one merged copy, latest change everywhere, no deletion undone, nothing older put back, no Today tab gone without an Undo, and a lagging computer says so.

```sh
pnpm test:sim                                                # seeds 1 to 500
pnpm test:sim --from 1 --to 10000 --jobs 16 --dump <folder>  # a failing seed's trace goes to <folder>
SIM_FROM=<n> SIM_TO=<n> pnpm test:sim                        # one seed (SIM_TRACE=1 traces it)
```

After any sync change, run a few thousand seeds. Seeds 1 to 40,000 keep every invariant.

Not simulated: how each sync app uploads a growing file, delivers a half-written one, keeps files online only, makes conflicted copies, or whether the folder watch fires; real keychains too. Check these by hand before a release that ships sync, and when an app changes.

## Setting up

- Two computers at least, ideally three: Windows 11, macOS 14+, Linux (GNOME or KDE, with a keyring; and once without).
- A throwaway profile each: a packaged build with `--user-data-dir=<a temp folder>` (ARCHITECTURE.md §7). Delete those folders and the test `Chord sync` folder afterwards.
- A test account per sync app, with nothing else in the folder.
- On the first computer: pinned tabs in folders, a split in Pinned, a Favorite, a custom theme, a link route, Effects on a site, changed settings.
- On each, watch Settings → Your data → *Sync* (the card's line and the computers list).

## Every sync app

Between two systems at least. "Arrived" means the other shows it without a restart. Allow a minute, and bring the other window to the front.

| Check | Expected |
|---|---|
| *Turn on sync…* on the first, *Suggest one* | *On · <folder> › Chord sync · Up to date*; `sync-1.json` and `1/<16 hex>/000001.chordlog` in the folder, unreadable |
| *Turn on sync…* on the second | *<folder> syncs 1 computer already.* Wrong passphrase: *That passphrase doesn't open this folder.* Fresh Chord takes the synced setup; one with chords: *This computer has its own chords.* Each choice does what it says |
| Rename, recolor, pin, move, add a Favorite, change search engine, each computer in turn | Each arrives on the other, nothing doubled |
| Edit one chord's name on both, one offline, then online | Both end with the later edit's name |
| Rename on one, delete on the other | Stays deleted on both |
| Delete a chord the other shows, with Today tabs | That window moves on; the tabs sit atop its Today; *"Work" was deleted on another computer* has **Undo** |
| Unpin a tab on one, open on the other | Moves to Today there, still open |
| A split in Pinned, made on one | Arrives whole, both panes |
| Effects on a site, made on one | Apply on the other's next visit |
| Quit one Chord within 3 s of a change | Still arrives (written on quit) |
| Both running a day, a few changes | Nothing doubles; a few segments per computer, not hundreds |
| Remove the second from the first | After 6 s (Undo before), *This computer was removed from sync*; it keeps its data |
| Turn sync off on one | Undo offered; it leaves the other's list; data stays |
| *Change passphrase…* on one | Other says *The passphrase was changed on <name>*; old fails, new opens. `sync-2.json` and `2/`; `1/<id>` folders go once moved |
| *Lost it? Start over…* at the prompt | Other says *Sync was started again in this folder with a new passphrase.* and takes it; next `sync-<n>.json` |
| Quit, move the synced folder, restart | *Chord can't find the sync folder.* **Choose folder…** the new place: sync carries on. Another: *That isn't this sync's folder.* |
| Windows: rename the folder holding `Chord sync`, Chord behind Explorer | Renamed; Chord says *Chord can't find the sync folder.* (Windows refuses it while a Chord window is in front; macOS and Linux rename either way) |
| Set up on two computers at once, new folder | The second to find the other's file stops: *Sync was set up in this folder from two computers at once.* |

## Each app's own ways

| App | Check | Expected |
|---|---|---|
| Dropbox | *Make online-only* on `Chord sync` | Chord reads them; sync goes on |
| Dropbox | A conflicted copy | Passed over; nothing doubles |
| OneDrive | *Files On-Demand*, *Free up space* | As Dropbox's online-only files |
| OneDrive | Paused an hour, changes on both | All arrives on resume |
| iCloud Drive | *Optimize Mac Storage* on, folder evicted | macOS 14+: downloads as read. Older: `.000001.chordlog.icloud` placeholders; note what happens |
| iCloud Drive | iCloud for Windows | As on the Mac |
| Syncthing | One computer offline a while | All arrives; `.syncthing.*.tmp` files passed over |
| Syncthing | *Send Only* on one, *Receive Only* on the other | Receive-only changes wait (*3 changes to write*); note how Chord says so |
| Each | A change on one, the other left in front | Note the delay, with and without bringing it to the front (it also looks every five minutes) |

## The key on each computer

| System | Check | Expected |
|---|---|---|
| Windows | Quit and relaunch | Carries on (DPAPI keeps the key) |
| macOS | Relaunch; then a build signed differently | Carries on (Keychain); may ask once |
| Linux, GNOME keyring or KWallet | Relaunch | Carries on |
| Linux, `--password-store=basic` | Relaunch | *Sync is paused. Enter your passphrase.* once; *This computer has no safe place for the key*. With *Remember the key on this computer* on: *Kept without a keyring* |

## Afterwards

Delete the test profiles, the `Chord sync` folder in each app (and its trash), and the test accounts' copies. Note anything unexpected in an issue.
