# S21: Dictation in the message box

**Status:** the [mock](mock.html) is approved (2026-12-02); this plan is in review. No app code before the review is
clean. For after 0.17.0.

Claims are marked **measured** (see [evidence.md](evidence.md)), **read** (in code or docs), or **not tested**.

## What the owner decided (2026-12-02)

- A microphone button and a hold-to-talk shortcut in the assistant's message box. The words land in the box for you
  to check. They're never sent by themselves.
- One setting, three engines: **On this computer** (the default), **Your own server**, and **Cloud** with your own key.
- API keys are allowed **for dictation only**. D8's rule against them in the assistant stands.
- While it listens, the box itself is the sign (A in the mock).
- The default downloads 670 MB once, and takes 1.1 to 1.2 GB of memory while you dictate, with a peak of 1.8 GB for about two seconds as it loads
  (the WebAssembly engine, measured; [webassembly.md](webassembly.md)). **Parakeet is the default, if it
  does well in [the owner's own try](#the-owners-try).**
- Later, not here: voice typing into web pages.

## The engine

**Parakeet TDT 0.6b v3 (int8), through sherpa-onnx, on the CPU.** [webassembly.md](webassembly.md) proposes the same model in a
sandboxed page instead of native code. If that's taken, this section and *Packaging* change.

1. **It works in pieces of at most 20 seconds, cut at pauses.** Longer ones crash Electron: ONNX Runtime asks for one
   2 GiB block, and Electron's allocator ends the process (measured). Pieces are also more accurate on minute-long
   clips (5.1% word errors, against 17.0% in one pass), and they're worked through while you're still talking.
2. **No Whisper download at first.** Whisper large-v3-turbo is the more accurate one, most of all with noise behind you
   (17.0% word errors against 39.4% with loud voices) and in short commands (13.7% against 20.7%). But on the CPU it
   takes 3.3 s for a 5 s clip, where Parakeet takes 0.15 s (measured). It's fast enough only on the GPU, which stays free
   for a local model. People who want it, or who speak other languages, can use a server or the cloud.

**Weak spots, stated:** voices nearby, speech from across a room, unusual names, and spoken web addresses
(*example.com slash pricing*). Only English was measured, and only on one Mac.

## Who does what

```
shell (the box) ── "start", after your key or click ──→ main ── makes ──→ capture view (microphone)
      ↑ level, time, words                               │ ↑                    │
      └──────────────────────────────────────────────────┘ └── samples, a port ─┘
                                                         │
                 on this computer:  one piece at a time  ├──→ Chord Dictation (utility process) ──→ words
                 the other two:     all of it, at Done   └──→ your server, or your service ──→ words
```

- **The shell** shows the box and asks. It never gets the microphone or the audio.
- **Main** decides, owns the session (one in the whole app), ends it, and **holds the audio**.
- **The capture view** has the microphone, and nothing else.
- **The dictation process** has the model, and the piece it's working on.

### Who holds the audio

**Main does, whichever engine it is: at most 4 MB, in memory, until the words are in the box or the dictation is
cancelled.** Then it's overwritten and let go of.

- Samples go from the view to main over a port, and nowhere else. Main can always drop that port.
- **On this computer,** main cuts the pieces and sends the process one at a time, each tagged with its session and number.
  An answer with another tag is ignored. So when the process crashes, main still has the piece and sends it again, once.
- **After a failure** main keeps it for *Try again*, for two minutes at most.
- **Never on disk.** Main logs lengths and outcomes, never words, audio, addresses or keys.

**Stated limit:** overwriting reaches main's own copy. Copies made on the way (messages between processes, the
JavaScript heap) are let go of and not overwritten, and the system can swap memory to disk.

### Every way it ends

**The session is one state machine in main, pure and on its own:** off, asking, listening, working, failed. It's its own
pull request, with a seeded simulation over every order of these.

| What happens | The view and its port | The work | The audio main holds | The sign |
|---|---|---|---|---|
| **Done:** ✓, Enter, letting go, the second tap, two minutes | Asked for its last samples; closed when they've come, or after 250 ms | Goes on with the last piece, or sends the request | Kept | *Writing it down…* |
| **The words are in the box** | (closed already) | Over | Wiped | Off |
| **Esc, ✕, Ctrl+. / ⌘.** while asking or listening | Closed at once | Ended; a late answer is ignored | Wiped | Off |
| The same while working | (closed already) | The request is aborted, or the piece's answer ignored | Wiped | Off |
| **Another chat** opened or started; the panel closed; the assistant or dictation turned off; the engine, address, model or key changed | Closed at once | Ended, as with Esc | Wiped | Off |
| The window closed, its shell crashed or reloaded; **quitting** | Closed at once; never holds up a quit | Ended | Wiped | Gone |
| The window loses focus while listening | As Done | As Done | Kept | *Writing it down…* |
| The computer locks or sleeps; **the microphone is unplugged;** the capture view crashes | Closed at once, with no wait for last samples | Goes on with what was heard | Kept | *Writing it down…*, or why, if nothing was heard |
| The microphone is refused, missing, or nothing was heard | Closed at once | None | Wiped | The reason, and *Try again* |
| The process crashes, or takes too long | (as it was) | The same piece once more in a new process; then failed | Kept | The reason, and *Try again* |
| The server fails | (closed already) | Over | Kept, two minutes at most | The reason, and *Try again* |
| **After a failure:** typing, sending, closing the line, two minutes | | | Wiped | Off |
| **A start in a second window** while the first is listening or working | The first goes on | Goes on | Kept | The second says *You're already dictating in another window.* |
| The same while the first has failed with audio kept | The second starts | The first's is over | The first's is wiped | The first's line goes |

- **The last samples:** without the short wait in Done, the last word would be clipped. 250 ms is a limit, not a delay: samples
  on their way came within 13 ms in the spike.
- With a tap, moving to the page in the same window leaves it listening, so you can look something up as you talk. Held,
  it's letting go.

**The words** are plain text, put in at the cursor as typed text is, so Undo takes them out. They go only to the chat
and box they were started in. A missing space before `$` (seen) is put in. Nothing else is rewritten.

## The microphone

**A permission that's spent doesn't stop the microphone.** With every later request refused, capture went on (measured),
and Electron has no way to take it back. So the microphone is in a view that main can end:

- For each dictation, main makes a small view of its own on `chord://dictation`, with a role of its own and no channel
  but its port. It's never shown. It's closed at every end, and the sound server saw the recording stop 5 ms later,
  8 ms at most (measured). Taking it out of a window isn't enough, so it's always closed, and main drops its end of the
  port with it.
- **It starts in about 50 ms,** 81 ms at most, from making the view to the first sample (measured). So there's no view
  kept waiting.
- **Chord's UI session allows one thing, once:** `media` with audio alone, asked by that view's main frame at that
  address. Only the `chord-ui` session does. `configureUiSession` also sets up the developer tools' sessions (read), and
  those go on refusing everything. The check handler goes on answering no, which works (measured).
- **Refused, all measured:** the shell, while the view is allowed; a second request from the view; video; audio with
  video; the screen; the same address on another session.
- **Your key or click comes first.** Main takes a start only within a second of a real press in that shell, which it
  hears itself (`before-input-event`, `before-mouse-event`) and which isn't `isAgentInput`. The window must be focused
  and not private, with dictation on and released. For the shortcut, main matches the keys itself.
- **macOS's question** takes the focus away. Losing focus counts for nothing until capture starts; by then you've let
  go, so it goes on as after a tap. If you cancel while it's open, a late yes starts nothing (measured with a late
  answer in the container; macOS's own prompt isn't tested).
- **Two minutes** is main's own limit, whatever the views do.
- **A screen reader's press may send no key or click at all,** so main would refuse it. VoiceOver and Narrator are tried by
  hand in slice 2b. If a press is refused, the box says so and names the shortcut, which is always a real key.

**Sites, agents and the assistant gain nothing.** Site permissions go through another handler, on other sessions. An
agent's clicks and keys go to its own tab. The assistant has no tool for dictation.

**Stated limit:** main knows you pressed something in the shell, not that it was the microphone. A shell taken over by
someone else could start a dictation at your next click, and at every click after it. It couldn't hear the audio, only
get the words. The system's recording light would show on macOS and Windows; Linux may have none.

**What macOS asks.** Its prompt shows `NSMicrophoneUsageDescription`, which speaks only of sites. New words: *Sites you
allow can use your microphone, for calls and voice notes. So can you, to dictate messages.* They ship when the flag goes
on, not before: until then they wouldn't be true. Your own server on the
network also needs `NSLocalNetworkUsageDescription`: *Reaches the speech server you set up on your network, and devices
you open in a tab.* Chord's macOS builds are unsigned today, so macOS may ask for the microphone again after an update
(not tested).

## The audio on its way

- 16 kHz, one channel, in an AudioWorklet, with Chromium's own noise removal on.
- **Over a port, never an IPC call:** those stop at 256 KB (`ipc.ts`, read), and two minutes is 4 MB.
- **Main counts the bytes** and stops at 4 MB. Each message must be whole samples and no longer than a second. Anything else
  ends the session, as a crash of the view does.

## The dictation process

It's a utility process. **That's full Node with your own access to your files and network, not a sandbox** (measured: it
read the home folder, and could start programs). What keeps it small:

- **An environment of one variable.** `env: {}` is *not* empty: the process then gets all of Chord's (measured).
- It takes one piece at a time, with its length checked, and only from main. Main alone gives it the model's path.
- It's given no key, address, database or session, and it makes no request.
- **Time limits:** 30 s to load, 30 s for a piece. Loading took about a second, and 19 s in a busy container; a 20 s
  piece took 0.4 s (measured). Past the limit it's ended, and said.
- **After a crash** main sends the same piece once more, to a new process. Not when memory is low: then it's said at once.
- It ends a minute after the last dictation, and right away when memory is low. What counts as low is measured in
  slice 1.

**Stated limit:** a flaw in sherpa-onnx or ONNX Runtime, set off by a crafted model, would have your own access. So only
our pinned model is ever loaded (below).

## While it listens

- The box is the sign: a red dot, *Listening*, bars that move with your voice, and the time. Screen readers hear
  *Listening* and *Done*. With reduced motion the bars change in steps.
- **Dictation takes Enter and Esc first, whatever else is held,** before the box's own keys. With a card waiting in the
  chat, ⌘↵ / Ctrl+↵ approves it and Esc refuses it (`Assistant.tsx`, read). While you dictate they do neither.
  - **Enter** is Done while listening. During *Writing it down…* it does nothing, so it can't send half a message.
  - **Esc** cancels and keeps nothing. It never also stops a reply.
- **Ctrl+. / ⌘.** (*Stop every agent and assistant reply*) ends dictation too.
- It stops by itself at two minutes, and says so ten seconds before.

## The shortcut

**⌃⇧D on macOS, Ctrl+Shift+D elsewhere,** while the message box has the keyboard.

- It's free in `shortcuts.ts` (read). Chord uses ⌘⇧D / Ctrl+Shift+D inside developer tools only, which is another view.
- **A third kind of shortcut, `held`.** Page-first keys are menu accelerators: they fire on press and never say when
  you let go (read). A held key stays out of the menus. Settings can still change it.
- **No ⌘ in a held key on macOS.** Chromium doesn't report a letter's release while ⌘ is down (known behavior, not tested
  here). `checkCombo` refuses it with the reason. Saved and synced changes are checked the same way when they're read,
  with the platform, and fall back to the default.
- **Repeats:** only the first press starts it. Letting go of any part of the combination ends it. The letter is then
  swallowed until it's released, or it would type into the box.
- **Hold or tap:** held for more than 0.3 s, letting go is Done. A quick tap starts it and leaves it on, and another
  tap is Done. So nobody has to hold keys down to dictate.
- Losing focus while it's held counts as letting go.

To check by hand on real keyboards: macOS, Windows with two keyboard layouts (Ctrl+Shift switches them there), and
Wayland.

## The key

- Typed once in Settings, sent to main, and never sent back. Settings only learns that there is one.
- `dictation:` joins `SECRET_CHANNELS` (`ipc.ts`), so a bad request's contents never reach an error or a log.
- Kept with `safeStorage`'s async API, as the sync key is. On Linux with no keyring it's kept until you quit, and
  Settings says so.
- It's not a setting, so it can't reach sync or an export. The address and model are settings of this computer only,
  and are left out of both too.
- It goes only to the exact https address it was saved for. Changing the address removes it. Redirects are refused, so
  it's never carried to another site.

## The model download

- **Pinned:** each file's address, size and SHA-256 are in Chord's code.
- **Checked before it's loaded:** the hash, after the download, again when a file's size or modified time has changed,
  and again after the process has crashed. One that doesn't match is deleted and never loaded.
- **It picks up where it stopped** only on a `206` whose range starts where we stopped and whose total is the pinned
  size. Anything else starts that file over. It stops at the pinned size, however much is sent.
- It needs 1 GB free, and says so first if there isn't.
- **Its folder** is in the profile folder, named by the model's hash. It's shared by every chord, and left out of exports, sync
  and backups.
- **Who deletes it:** *Remove* in Settings, once the dictation process has ended. When a Chord update brings another
  model, main deletes the old folder after the new one has been checked. At launch it deletes folders it doesn't know
  there.
- **Google-free mode** changes nothing: none of it comes from Google.
- **Credit:** *Parakeet TDT 0.6b v3 by NVIDIA, CC BY 4.0* in Settings and in the notices, with sherpa-onnx and
  ONNX Runtime beside it.

### Where it comes from

Chord's own GitHub releases: four files, 670 MB together, under the tag `speech-model-1`. Then `-2` for another model; a
release is never changed. It's published as a pre-release and never as *Latest*. **Nothing is uploaded before slice 4 needs it
and the owner has been asked.** What reads our releases, and what each does with that tag:

| Reads releases | What it does with `speech-model-1` |
|---|---|
| Chord's updater (`releases.ts`) | Ignores it: not a version. Measured with the code of 0.1.0, 0.2.0, 0.9.1, 0.14.1, 0.16.0 and main. (A tag of `1.0.0` would have been offered to everyone.) |
| The site's download links (`site/tools/latest.mjs`) | Ignores it: only `v1.2.3` counts (measured). Its workflow runs and changes nothing. |
| Chord Player (`pickPlayerRelease`) | Ignores it: only `player-v…` (measured). |
| `release.yml`, `player-release.yml` | Don't start: they want `v*` and `player-v*` tags (read). |
| `release-prep.mjs`, the release skill | Never list releases; they're given a version (read). |
| `ci.yml`, *The last release's setup* | Took the newest release of any kind. Fixed by #698, which goes in first. |
| `linux-repos.yml` | Would fail for want of a `.deb`, once its upload is on. Fixed by #698 too. |

## Your own server, and the cloud

One request for both: `POST /v1/audio/transcriptions` with a WAV, a model name and `response_format=json`.

- whisper.cpp's server answers at `/inference` unless told otherwise (read). An address with a path is used as it is.
  Without one, *Check* tries both and keeps the one that answers. The request worked against whisper.cpp 1.9.6
  (measured).
- **Whisper in Python and no server** (faster-whisper, say): it needs a server in front that takes this request. Speaches
  is one built on faster-whisper (read, not run). You install and start it yourself; Chord never does.
- No redirects. 30 seconds, then it says the server isn't answering. The answer is capped at 64 KB and read as plain
  text, without control characters.
- **Cloud** says plainly that your voice goes to the service, that it may charge you, and that it has its own rules on
  what it keeps. The address starts as OpenAI's and can be another service's.

**Two clients, by the kind of address.** A session can't be held to a checked address: it refuses a `Host` header, and a
proxy file carried a plain recording to a proxy (both measured).

| | Who sends it | Proxy |
|---|---|---|
| **https** | A session of its own, in memory: no cookies, no cache, no permissions | Yours, as set |
| **http** | Node's client, straight to the address that was checked | **None, and Settings says so** |

**Plain http goes only to this computer or the local network:**

- A name is looked up once, and **every** address it has must pass. Node is then given the whole checked list through
  `lookup`, so one that doesn't answer isn't the end of it.
- **`agent: false` on every request.** Node's own agent kept the connection and called `lookup` once for three requests;
  with `agent: false`, three times (measured).
- **Node never calls `lookup` for an address written as numbers** (measured), so those are checked before the request.
- **Only `::ffff:0:0/96` is unwrapped:** an IPv4 address written inside IPv6 is judged as that IPv4 address, in
  hexadecimal too, which is how a URL writes it (measured). Nothing else is unwrapped.
- **Tailscale first** (100.64.0.0/10 and fd7a:115c:a1e0::/48, which is inside fc00::/7 below): allowed only while this
  computer has an address in fd7a:115c:a1e0::/48 **on an interface with no hardware address,** looked at for each request.
  It's encrypted then. Otherwise both ranges are refused, since phone carriers use the first too. A name ending in `.ts.net`
  proves nothing by itself.
  - Why not its prefix length: on this Mac Tailscale's own address is a /48, not a /128 (measured), so asking for a
    /128 would refuse it. A network can hand out such an address on Wi-Fi, which has a hardware address; a tunnel has none
    (measured on this Mac). Windows and Linux are looked at in slice 5.
  - **Stated limit:** another VPN that uses the same range looks the same.
- **Then allowed:** loopback, private (10/8, 172.16/12, 192.168/16, fc00::/7) and link-local addresses.
- **Refused:** `0.0.0.0`, `::`, NAT64's addresses, and everything else.

**On someone else's network, a private address is someone else's computer.** 192.168.1.20 at a café isn't yours. There's
no cheap way to tell one such network from another, since homes and cafés use the same addresses. So Settings says it:
*On your network. Your voice isn't encrypted on the way, and on another network this address may be someone else's
computer.*

## Private windows and presenting mode

- **Private windows** have no assistant panel, so there's nowhere to dictate (read). Main refuses a start from one anyway.
- **Presenting mode** leaves it working. The sign is on screen for whoever is watching, as the box's words are.

## When it can't

| What happened | What it says | The way out |
|---|---|---|
| The system refuses the microphone | Chord can't use your microphone. macOS is set not to let it. | Open Settings (the system's own) |
| No microphone | No microphone found. | Try again |
| Nothing heard | Nothing heard. Is the right microphone on? | Try again |
| The download stopped | The download stopped. Chord has 240 of 670 MB and picks up from there. | Continue, Remove it |
| No room for it | There isn't room for the speech model. It needs 1 GB. | (none) |
| Your server isn't answering | Your speech server isn't answering. | Try again |
| The address isn't local | Use https for this address. Plain http only works on your own network. | Open Settings |
| The key is refused | The service didn't take your key. | Check it (opens Settings) |
| Another window is dictating | You're already dictating in another window. | (none) |
| The engine stopped twice, or took too long | Chord couldn't write that down. | Try again |
| Memory is low | There isn't enough free memory to write that down. Close something, then try again. | Try again |

*Nothing heard* is decided by how loud it was, before any engine runs: voices in the background made Parakeet write
*Oh, yeah.* (measured).

## Packaging

This is Chord's **first native module** (read). `ARCHITECTURE.md` §1 asks for a decision in §16 before one: slice 1 writes it,
with the measurement that JavaScript or WebAssembly wouldn't do, or says why that isn't the question. sherpa-onnx publishes one for each of our six builds, 9 to 14 MB
compressed (measured sizes). It ran in Electron 45.6 on macOS arm64, and in a real utility process on Linux arm64
(measured). The other four are only read: the files are there, for the right processors.

- **Each build carries its own processor's files.** Releases are one build per system and processor, macOS too.
- **They're copied on purpose.** Packages leave `node_modules` out (read), so the build puts the files in a folder under
  `out/`, and `extraResources` copies that folder beside the app. `packageBlocker` stops a package without them, as it
  does for `window-owner.exe`.
- **Signed:** on macOS with the app. On Windows, `.node` files aren't signed today (read), so they're added to what's
  signed, and `release.yml` checks them.
- **Flatpak** builds offline from the lockfile's packages, so the Linux package comes in with the others (read). It's not
  built or run there yet. **Until a Flatpak has loaded it, dictation on this computer is left out there,** and the other
  two engines stay.
- Electron refuses the external buffers the addon uses by default, so Chord passes its own samples (measured).
- **Every build shows that it loads, while the flag is still off.** A start-up switch (`--check-dictation-engine`) makes the
  packaged app start the process with its real small environment, load the native files, say so, and quit. It loads no model,
  opens no window and needs no flag. The packaged tests run it on all six builds, after signing. Windows may need
  `SystemRoot` in that environment; this is what finds out.

## Off until it's ready

`DICTATION_RELEASED` in core, as agents' actions had. **Main enforces it:** with it off, every `dictation:` call is refused,
no view is ever made, nothing is downloaded, and the process starts only for the load check above. The shell and Settings then have nothing to show.

## Tests

- **CI needs no model and no microphone.** A fake engine (a script with the same messages) and Chromium's fake audio
  device with a WAV of ours.
- **The session:** a seeded simulation over every event in every order. It checks every row of the table above: the view
  closed, the audio kept or wiped, the sign, one session at most, and no words twice, late or in another chat.
- **Units, tables:** the permission rule, one row for each condition; the piece cutter (never over 20 s); the key machine
  (hold, tap, repeats, every release order, lost focus, macOS's prompt); which addresses may use http; the download's
  states; a marker key and marker words searched for in every view, sync record, export, error and log.
- **E2E journeys:** dictate, check, send; Esc and ⌘↵ with a card waiting; first use, cut off, continued; a server that's
  slow, wrong, redirecting or huge; a site asking for the microphone while you dictate still gets its own prompt.
- **Each build, before release:** the packaged app loads the real engine and writes down one clip.
- **By hand:** the owner with their own voice, macOS's prompt, VoiceOver and Narrator, and the keys above.

## Slices

The [threat checklist](threat-checklist.md) is reviewed before slice 1.

| | What | Tier |
|---|---|---|
| 1 | The dictation process, the pieces and the fake engine; the native package in all six builds and their load check; the flag; the §16 decision | **A** |
| 2a | The session: the state machine and its simulation | **A** |
| 2b | The microphone: the capture view, the one permission, the limits; VoiceOver and Narrator by hand | **A** |
| 3 | The message box, the `held` shortcut, the failures | B |
| 4 | The model: download, checks, first-use card, Settings | **A** |
| 5 | Your own server: the two clients and the address rules | **A** |
| 6 | Cloud, and the key | **A** |

The flag goes on when 1 to 4 are in. 5 and 6 can ship with them or right after.

## The owner's try

The smallest way to hear how it does with a real voice, microphone and room. It isn't part of Chord and isn't in the
repo. It comes before slice 3 at the latest.

**What it is:** one script, run by the owner on their Mac or Windows PC with Node: `node try-dictation.mjs`.

1. It says what it will do, and asks before it downloads anything: the 670 MB model, checked against its hashes, and
   sherpa-onnx. Both go in one new folder of its own.
2. It opens a page in their browser, served from this computer only, on an address with a random part in it. The
   browser asks for the microphone. Chrome or Edge is best: it's the same capture, with the same noise removal, as Chord's.
3. **It records only while the button is held,** with the level showing, for two minutes at most. The audio goes to the
   script's memory and nowhere else. It's never written to disk.
4. The words appear with how long they took, through the same 20-second pieces as the plan.
5. Given a server's address, it can send the same recording there too and show both. Off unless the address is typed in.
6. **Delete everything** on the page removes the one folder it made, after showing which. The browser's microphone
   permission is theirs to take back, and the page says where.

**What to say:** about ten things they'd really ask, with a name, a number and a web address among them. Three times:
quiet, with their usual noise, and from where they'd sit back.

**What to look for:** would they have to fix more than about one word in ten, in their usual room? Then Parakeet isn't
the right default for them, and the choice goes back to this plan. What they said stays with them; only a yes, a no and
what bothered them comes back.
