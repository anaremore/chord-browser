# S21: Dictation in the message box

## As shipped in 0.19.0 (2026-12-05)

Read from 0.19.0's release notes. Nothing here was measured again for this note. The rest of this page is the plan as it was decided.

- **Slices 1 to 4 shipped, and the words as you talk** ([#724](https://github.com/anaremore/chord-browser/issues/724)). **Slices 5 and 6
  didn't:** there's no *Your own server* and no *Cloud*. In 0.19.0 dictation happens on your computer only, and your voice never
  leaves it. What's below on them is the plan for later.
- **Two models,** in Settings → Assistant → Dictation:
  - *Shows words as you talk*: English, a 660 MB download, about 1 GB while you dictate.
  - *Writes when you stop*: Parakeet, English and 24 more European languages, 670 MB, about 1.2 GB.

  Both need about 1.6 GB free as they start. Chord suggests one by the computer's language and what it has.
- **Downloaded from Hugging Face,** once, after you say so.
- **In English, what you say is tidied:** *um* goes, and numbers and web addresses are written as you'd type them (email addresses stay in words). *Tidy up
  what I say* turns that off. Words with no speech behind them stay out of the box, under it, with *Put it in*.
- **Limits:** two minutes at a time, and only in the assistant's message box.

**Status:** the [mock](mock.html) is approved (2026-12-02); the plan passed its review with a native engine, and the
engine's part is new since: WebAssembly in a page. That part passed its review too
(2026-12-02), and slice 1 builds it. For after 0.17.0.

Claims are marked **measured** (see [evidence.md](evidence.md)), **read** (in code or docs), or **not tested**.

## What the owner decided (2026-12-02)

- A microphone button and a hold-to-talk shortcut in the assistant's message box. The words land in the box for you
  to check. They're never sent by themselves.
- One setting, three engines: **On this computer** (the default), **Your own server**, and **Cloud** with your own key.
- API keys are allowed **for dictation only**. D8's rule against them in the assistant stands.
- While it listens, the box itself is the sign (A in the mock).
- The default downloads 670 MB once, and takes 1.1 to 1.2 GB of memory while you dictate, with a peak of 1.8 GB for about two seconds as it loads
  (measured). They'd said yes to 670 MB and about 1 GB. **Parakeet is the default:** settled on
  2026-12-02, after [the owner's own try](#the-owners-try).
- Later, not here: voice typing into web pages.

## The engine

**Parakeet TDT 0.6b v3 (int8) on ONNX Runtime's WebAssembly build, on the CPU, in a sandboxed page.** The planner chose it over
the native engine on 2026-12-02, on the measurements in [webassembly.md](webassembly.md). Native is kept as the fallback, if
real old laptops turn out too slow.

1. **It works in pieces of at most 10 seconds, cut at pauses.** They're worked through while you're still talking, so the wait at
   the end is for the last piece alone. On a slow computer 10 s pieces waited about half as long as 20 s ones. On minute-long
   clips they had 5.4% word errors, 20 s ones 5.1%, and one pass 17.0% (measured with the native engine).
2. **Its threads come from the computer's cores: three at most, and always one fewer than the system reports,** with at least one. So a core stays free
   for Chord. The rule for choosing it: the fewest threads within about 0.3 s of the fastest on the machines measured, and never a number that makes the slowest
   twentieth of key presses wait 50 ms more. Two are too slow on an eight-core Mac (1.8 s against 1.0 s with four) and on a four-core i7 (2.7 against 1.7).
   Three are 0.2 to 0.3 s behind four, and less of a load on a busy computer. **Typing wasn't slower with any number,** so four stays possible if people
   find it slow (webassembly.md has the numbers). Three on the i7, and any number on fewer than four cores, aren't measured.
3. **No Whisper download at first.** Whisper large-v3-turbo is the more accurate one, most of all with noise behind you
   (17.0% word errors against 39.4% with loud voices) and in short commands (13.7% against 20.7%). But on the CPU it
   takes 3.3 s for a 5 s clip, where Parakeet takes 0.5 s (measured, test Mac). It's fast enough only on the GPU, which stays free
   for a local model. People who want it, or who speak other languages, can use a server or the cloud.

**Weak spots, stated:** voices nearby, speech from across a room, unusual names, and spoken web addresses
(*example.com slash pricing*). Only English was measured, and accuracy on only one Mac.

**Speed, stated.** The wait after the last word of a 10 s message (measured): in the page with
three threads, 2.0 to 2.1 s and 2.3 s on two Windows runners, where four took 1.7 to 1.8 s and 2.0 s. In Node, 1.3 s on the test Mac with three, and 1.7 to 2.0 s on
a calm 2018 Intel i7 with four. The aim is about 2 s, so a four-core computer is at the edge of it.

- **Two slow cores would probably miss it:** 2.5 to 2.7 s with two threads on that i7. No real old laptop was tried.
- **A busy computer waits longer:** 6 s on that i7 with 29 programs wanting its four cores, and 12 s in another run.
- **The first message after a minute's rest** also waits for what's left of loading: 4 to 6 s in the page on the Windows runners, and 5 to 12 s in Node on that busy i7.
  It starts when you start to talk, so only a message shorter than that waits for it.

## Who does what

```
shell (the box) ── "start", after your key or click ──→ main ── makes ──→ capture view (microphone)
      ↑ level, time, words                               │ ↑                    │
      └──────────────────────────────────────────────────┘ └── samples, a port ─┘
                                                         │
                 on this computer:  one piece at a time  ├──→ engine page (sandboxed, no network) ──→ words
                 the other two:     all of it, at Done   └──→ your server, or your service ──→ words
```

- **The shell** shows the box and asks. It never gets the microphone or the audio.
- **Main** decides, owns the session (one in the whole app), ends it, and **holds the audio**.
- **The capture view** has the microphone, and nothing else.
- **The engine page** has the model, and the piece it's working on.

### Invented words

The engine writes a word or two for some sound with nobody talking: *Yeah.*, *Mm-hmm.*, *Yes.* It did for 15 of 252 clips of noise, and for 42 of 252 in an earlier set. Its own confidence doesn't tell them
from soft real words. So a small **speech detector listens to each piece too.** Words with no speech behind them aren't put in the box. They're shown under it, and go in if you say so.

- **Silero VAD v6.0** (`silero_vad_16k_op15.onnx`, 1.3 MB, MIT), inside Chord, with its hash in a test and its license in the notices. It runs in the engine's own sealed worker, on the same runtime,
  and takes about 1% of the sound's own length.
- **The engine writes every piece all the same.** The detector only adds whether there's speech in it. So nothing is lost that the engine could write, and a pause that gave no words shows nothing.
- **The limit is low:** 0.15 of 1, once in a piece, is enough. The [numbers](evidence.md#the-speech-detector): none of 776 clips of speech was under it, and all 15 invented ones were.
- **What's shown:** *Left out: “No.”* with **Put it in,** or *Maybe heard: “Yeah.”* when that's all there was. You see at a glance whether you said it. In 120 long dictations with pauses in them, it showed in 3.
- **Those words are text you may not have said,** so they're treated as dictated text: only in that window and chat, in main, two minutes at most. Esc, typing, sending, a new dictation, another chat, the window, sleep and
  quitting end them. No log has them, and the assistant doesn't before you put them in and send. The sound is wiped at once.
- **They go in at the cursor,** not back in the middle.
- **If the detector can't say** (it isn't there, fails, or never answers), it counts as speech.
- **What can still be lost:** a word the engine itself doesn't write. It wrote about three quarters of whispered words right. A left-out piece with several words is offered whole or not at all.
- **What it doesn't do:** other people talking, and a TV, are speech.

### Who holds the audio

**Main does, whichever engine it is: at most 4 MB, in memory, until the words are in the box or the dictation is
cancelled.** Then it's overwritten and let go of.

- Samples go from the view to main over a port, and nowhere else. Main can always drop that port.
- **On this computer,** main cuts the pieces and sends the page one at a time, each tagged with its session and number.
  An answer with another tag is ignored. So when the page crashes, main still has the piece and sends it again, once.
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
| The window closed, its shell crashed or reloaded; **quitting** | Closed at once. The quit then waits for the engine's process, under the limit all its parts share (quit.ts) | Ended | Wiped | Gone |
| The window loses focus while listening | As Done | As Done | Kept | *Writing it down…* |
| The computer locks or sleeps; **the microphone is unplugged;** the capture view crashes | Closed at once, with no wait for last samples | Goes on with what was heard | Kept | *Writing it down…*, or why, if nothing was heard |
| The microphone is refused, missing, or there was no sound | Closed at once | None | Wiped | The reason, and *Try again* |
| Words with no speech behind them | (closed already) | Over | Wiped. The words are kept, two minutes at most | *Left out* or *Maybe heard*, and *Put it in* |
| The engine page crashes, or takes too long | (as it was) | The same piece once more in a new page; then failed | Kept | The reason, and *Try again* |
| The server fails | (closed already) | Over | Kept, two minutes at most | The reason, and *Try again* |
| **After a failure:** typing, sending, closing the line, two minutes | | | Wiped | Off |
| **A start in a second window** while the first is listening or working | The first goes on | Goes on | Kept | The second says *You're already dictating in another window.* |
| The same while the first has failed with audio kept | The second starts | The first's is over | The first's is wiped | The first's line goes |

- **The last samples:** without the short wait in Done, the last word would be clipped. 250 ms is a limit, not a delay: samples
  on their way came within 13 ms in the spike.
- **While the system still asks for the microphone,** there's nothing to write down: ✓, the second tap, and locking the computer all end it.
- **A piece that fails while you talk** doesn't stop you. No more are written down then, and once you're done it says so, with all of it kept. *Try again* writes down only what's missing.
- **Letting go of the shortcut while the system asks** isn't done: you have to let go to click Allow. It goes on as after a tap.
- **It never listens in a window you've left.** If the window lost the keyboard while the system asked, and isn't back within a second after the microphone opens, it's over and nothing is written down.
- **Closing the microphone and wiping the audio come first,** before anything else is told, and nothing that fails there can stop them. If the box can't show the sign, the dictation is over.
- **Audio kept for *Try again* goes when the computer sleeps,** since the two minutes may not run meanwhile.
- **Nothing heard:** only a piece with no sound at all (80 dB under the loudest there can be) isn't given to the engine. Anything else is, and if it writes no words for any of it, nothing was heard. A
  higher limit would lose what someone said and not say so. **The engine does write words for noise,** so a speech detector listens first ([Invented words](#invented-words)).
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
- **It has a sealed session of its own,** with the engine page's walls: no network, a fixed list of three files, nowhere to go. That session allows one thing, once: `media` with audio alone, asked by that view's
  main frame at that address. So Chord's UI session goes on refusing everything, always, and the view that hears you can send it nowhere but to main. (The first plan had the UI session allow it
  once. This is stricter, and slice 1 had already made the walls.) The check handler answers no, which works (measured).
- **macOS and Windows are asked first,** before any view is made, so a no is said as one. macOS asks you the first time.
- **Limits main keeps itself:** two minutes to open, the system's question included; two seconds without a word from the view, after which what was heard is written down; and two minutes in all. A microphone that's
  muted or taken away by the system ends it at once. One that stops without a word is seen in the view, by what the track says it has delivered (four seconds at first, then two).
- **Done goes on for 150 ms more,** inside main's 250: about 30 ms of the last word was lost without it (measured by a reviewer, in Chrome).
- **The view opens no speakers** (`sinkId: none`): a slow or missing output would have been heard as silence.
- **Refused, all measured:** the shell, while the view is allowed; a second request from the view; video; audio with
  video; the screen; the same address on another session; and now a request, and where you are.
- **Your key or click comes first.** Main takes a start only within a second of a real press in that shell, which it
  hears itself (`before-input-event`, `before-mouse-event`) and which isn't `isAgentInput`. The window must be focused
  and not private, with dictation on and released. The shell matches the shortcut's keys, in the message box, and main only knows that some key was pressed there.
- **macOS's question** takes the focus away, and by then you've let go: it goes on as after a tap, if you're back within a second (above). If you cancel while it's open, a late yes starts nothing (measured with a late
  answer in the container; macOS's own prompt isn't tested).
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

## The engine page

The engine and its model run in a page of their own, on `chord://dictation-engine`. It's never shown, and it isn't a tab. It has
a WebAssembly engine's memory around the engine, and Chromium's sandbox around the page (on Linux: seccomp, and no new privileges, measured).

**Its walls.** They were tried in a small Electron 45.6 app in our container, against servers that count what reaches them
(measured, unless it says otherwise; [webassembly.md](webassembly.md#the-walls-tried)):

- **A session of its own,** in memory, with no cache, shared with nothing. It refuses every permission, device and
  download. Spelling is off in it, since a new session can fetch a dictionary. Its storage is cleared each time the page closes.
- **`ProxyService` has to be told to leave it alone.** Every session is handed to it as it's made (`index.ts`, *session-created*), and it would set
  the real proxy over the one below, and could loosen WebRTC's rule. So this one is made inside an explicit exemption. `forget` afterwards isn't
  enough: a try that has begun goes on (read).
- **No network, three times over:** a filter that cancels every request outside a fixed list; a proxy that isn't there (port 9 on this computer,
  with loopback included); and WebRTC kept to that proxy.
  The page opens only once the session itself answers with that proxy (`resolveProxy`): setting one isn't the same as its being in use (#462).
- **A fixed list of files.** Its protocol handler knows each by its whole name: the page, two scripts, the engine's files from the app, and the model's four
  big files. It answers nothing else, and no other `chord://` address. The page names a file; main has the paths.
- **The content policy:** `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; connect-src 'self'; base-uri 'none';
  form-action 'none'; frame-ancestors 'none'`. It's on every answer, not only the page's, so the workers have it too. No other page of Chord's has `'wasm-unsafe-eval'`.
- **Cross-origin isolated,** which threads need (`SharedArrayBuffer`): `Cross-Origin-Opener-Policy: same-origin` and
  `Cross-Origin-Embedder-Policy: require-corp`. Only this session's handler sends them, so no other page of Chord's changes.
- **It goes nowhere:** navigation, redirects, frames and new windows are refused.
- **The engine is in a worker, not in the page's document.** With all of the above, one thing still got out: a `dns-prefetch` link looked
  a name up, and a name can carry words. Electron's offline switch didn't stop it. Such a link needs a document, and a worker has none. With the engine in the
  worker, nothing got out (measured). The document's one script starts the worker and passes the port on.

**What it reaches over its port,** which is all it has:

- **Its preload hands over one port, once,** and exposes nothing. The page has no role, so Chord's IPC channels refuse it. One answers any page by
  design: the passwords agent's ask, and for a page that isn't a site's, its answer is `null`.
- **Main sends:** the number of threads, and one piece at a time: 10 s at most, with its session and number. No path, key, address, history, or anything else.
- **It can say four things:** it's ready; it couldn't start; a piece's **token numbers**; it couldn't do a piece. *It couldn't start* is fixed words, with
  no reason in it.
- **It never sends text.** Main turns the numbers into words with the model's own list, which main reads and checks itself. So the page can only make
  words out of that list's 7,928 bits, and none has an invisible character in it (measured: no control, format, zero-width, tag or direction marks). The
  model's own marks (`<|en|>`) aren't written. Main takes out what isn't visible text all the same, as it must for a server's answer.
- **The cap follows the piece:** 25 tokens for each second of it, and 10 more. The fastest of the 452 test clips had 24 characters a second, and a token
  is at least one character.
- **One answer for each piece sent.** Anything else ends the page, as a crash does: a second answer, another piece's, one before it's ready, too many
  tokens, or a number that isn't in the list.

**The model gets in through that list,** streamed by main from the disk, so main never has one whole in memory. **The worker checks the bytes it
holds** before ONNX Runtime sees them: each 16 MB part against its pinned SHA-256, which is in the worker's own script. So what's loaded is what's
pinned, even if a file changed after main's own check (below). For the 610 MB file it takes 0.07 s with four at once, and 0.23 s one by one (measured in
Node on the test Mac). A part that doesn't match is *it couldn't start*, and main checks the files again.

**Its life:**

- **Time limits:** 60 s to load, 30 s for a piece, and **60 s for everything after Done**, whatever is left to do. Loading took 4 to 6 s on the Windows runners, and up to 28 s in a busy container. The slowest 10 s piece
  took 13 s, on a swamped runner (measured). Past the limit it's closed, and said.
- **Memory:** 1.1 to 1.2 GB once loaded, and 1.8 GB for about two seconds as it loads. It levelled off over 300 pieces. When memory ran out, the page died alone, and main and another
  page went on (4 of 4, measured in the container).
- **After a crash** main sends the same piece once more, to a new page. **Only after a crash:** one that was too slow would be too slow again, and one
  that couldn't start wouldn't start. Not when memory is low either: then it's said at once.
- **A crash is noticed at once.** An error nobody caught in the worker ends the worker. That closes the port, and main takes a closed port as a crash, so
  nobody waits for the 60 s.
- **It's gone only when its process is.** Closing a page doesn't promise that. Main kills the page's process, and opens no new page
  before Electron has said it's gone (`render-process-gone`). Otherwise there could be two, at over 1 GB each. **It's a kill and never a forced crash:** where the system
  keeps a crashed program's memory on disk, your voice would be in it. One that crashes by itself can still leave that behind, as any program can.
- **It isn't slowed for being hidden** (`backgroundThrottling: false`). Chromium gives hidden pages less of the processor, and someone is waiting for this
  one. What keeps Chord smooth is the free core. Typing was
  measured both ways, and so was the speed: no difference, on Windows or Linux.
- It's closed a minute after the last dictation, and right away when memory is low. Never while you talk: the next piece is coming, and it would have to load again.
- **Low memory,** on Windows and Linux: less than 1.6 GB free before it loads, swap included. (Windows says one number for both, what programs can still be given.) In a container without swap, loading was killed with 0.7, 1.0 and
  1.3 GB available, three times out of three each, and went well with 1.6 GB and more (measured). Then it isn't loaded early, and isn't tried again after a crash. macOS makes swap as it
  needs it, and loaded it with 1.7 GB available on an 8 GB Mac: there it's 0.5 GB (not measured). Once loaded: 0.3 GB, anywhere (not measured).

**Stated limits:**

- A flaw in the engine, set off by sound, stays in WebAssembly's own memory. It could write wrong words into your box, all of them visible, and no more. A
  crafted model doesn't get that far: its parts are checked first.
- Someone who also broke V8, from inside that worker, would have the whole page process: the piece in it, **every later piece until the page closes,** and
  what Chromium gives any page's process. The filter and the dead proxy are outside it and still hold. Name lookups would be open to them, and probably
  WebRTC's own sockets, whose limit may be kept inside that process (not tested). Lookups could carry words out slowly; those sockets could carry the sound
  itself. They'd have no file and no Node. Breaking the sandbox too would be a flaw in Chromium itself, as with any website.
- Main sees a message only once it has been copied in. So a page that was taken over could send a huge one, and main's memory would feel it before it's
  refused and the page ended.
- The engine's own files are as safe as Chord's: they're inside the app's archive, which Electron checks on macOS and Windows as it reads it. Linux has no
  such check (read).

## While it listens

- The box is the sign: a red dot, *Listening*, bars that move with your voice, and the time. Screen readers hear
  *Listening* and *Done*.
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
- **Ctrl+Shift+Esc opens Task Manager on Windows,** so Esc while the keys are held can't cancel there. Let go first, or click ✕.
- **Held down, Enter and Esc count once.** What the first press did (Done, Cancel) never becomes Send, Stop or a card's answer as it repeats.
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

- **Pinned:** each file's address, size and SHA-256 are in Chord's code: the four that are published, and the five Chord loads.
- **Split here:** once the published encoder file has arrived and its hash is right, Chord makes its own two from it, byte for byte (`scripts/speech-model/split.mjs`, which
  moves into Chord). Their hashes are checked as well, and then the published file is deleted. The other three files are used as they are.
- **Checked before it's loaded:** the hash, after the download, again when a file's size or modified time has changed,
  and again after the engine page has crashed. One that doesn't match is deleted and never loaded.
- **It picks up where it stopped** only on a `206` whose range starts where we stopped and whose total is the pinned
  size. Anything else starts that file over. It stops at the pinned size, however much is sent.
- It needs 1.5 GB free while it's made, since the encoder is there twice, and 0.7 GB after. It says so first if there isn't.
- **Its folder** is in the profile folder, `speech-models/` and a name from the model's hash. It's shared by every chord, and left out of exports, sync
  and backups.
- **Who deletes it:** *Remove* in Settings, once the engine page has closed. When a Chord update brings another
  model, main deletes the old folder after the new one has been checked. At launch it deletes folders it doesn't know
  there.
- **The first-use card** says where it comes from (*It comes from Hugging Face.*) and what it takes (*While you dictate it takes about 1.2 GB of memory.*). If there's less free than dictating
  needs as the card opens, it says that there, before the 670 MB: *This computer doesn't have enough free memory to dictate right now. It needs 1.6 GB.* *Download* still works: that may pass.
- **Google-free mode** changes nothing: none of it comes from Google.
- **Credit:** *Parakeet TDT 0.6b v3 by NVIDIA, CC BY 4.0. Chord uses a converted copy.* in Settings and in the notices, with
  ONNX Runtime beside it. What's converted: to ONNX and int8 by the sherpa-onnx project, and here the encoder's weights go in a file of their own, none of them changed.

### Where it comes from

**First, the place where it's published:** `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` on Hugging Face, at one exact revision (`ed5d7456…`). Four files, 671 MB together. The owner would like it from there.

- **No upload of ours is needed for it,** so dictation can ship without a release of the model.
- **The published file works as it is, split here** (measured): all its weights are there in one piece each, and Chord's two files come out with the hashes that were already pinned. It took about a second on the test Mac,
  with 0.3 GB of memory. An older disk will take longer (not measured). So neither the engine nor its hashes change.
- **It answers with a redirect** to another address of theirs (`*.hf.co`; seen: `us.aws.cdn.hf.co`), with a new link each time. So redirects are followed here, only to https and only to `huggingface.co` and
  `hf.co` addresses, and the hash is what decides. It picks up from the middle: a `206` with the right range and total (measured).
- **They see your IP address,** as any download does, and the screen names them: *From Hugging Face*. No account, no cookie kept, and nothing of yours is sent.
- **It can go away or change hands.** The revision and the hashes mean that it can't become something else, only be missing.

**Then, if it isn't there:** Chord's own GitHub releases, with the same four files and the script, under the tag `speech-model-1`. Then `-2` for another model; a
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
| Words, and no speech behind any of them | Maybe heard: “Yeah.” | Put it in |
| The same for a part of it | Left out: “No.” | Put it in |
| The download stopped | The download stopped. Chord has 240 of 670 MB and picks up from there. | Continue, Remove it |
| No room for it | There isn't room for the speech model. It needs 1.5 GB. | (none) |
| Your server isn't answering | Your speech server isn't answering. | Try again |
| The address isn't local | Use https for this address. Plain http only works on your own network. | Open Settings |
| The key is refused | The service didn't take your key. | Check it (opens Settings) |
| Another window is dictating | You're already dictating in another window. | (none) |
| The engine stopped twice, or took too long | Chord couldn't write that down. | Try again |
| Memory is low | There isn't enough free memory to write that down. Close something, then try again. | Try again |

*Nothing heard* is for a microphone with no sound at all, and for when the engine wrote nothing.

## Packaging

**There's no native module.** `ARCHITECTURE.md` §1 asks whether JavaScript or WebAssembly can do it before one is added, and they can. Slice 1 writes that
in §16, with the numbers, and with native as the fallback and what would bring it back (proposed): a real four-core laptop of the last six or seven years that takes more than about 3 s, not busy.

- **One set of files, the same in all six builds:** ONNX Runtime's web build (`onnxruntime-web`, MIT, its version pinned and its hash in the lockfile), 14.8 MB of WebAssembly and
  about 80 KB of script, unpacked. They go in `out/`, so they're **inside `app.asar`**, where its integrity check covers them, and never beside it. What it adds to each installer is measured in slice 1.
- **Only the CPU build's files.** The package also has WebGPU and WebGL builds. They're left out, and a test lists what's in.
- **ONNX Runtime's repository isn't there today** (404 since 2026-11-17, reported). The package is, pinned by its hash. **Before the flag goes on:** is the repository
  back, or is there another home that's kept up? If neither, the engine is decided again (D17 in `ARCHITECTURE.md` says what it means for a security fix).
  The exact package file is to be kept in `speech-model-1` beside the model, so a build never depends on npm still having it.
- **Nothing to sign or match to a processor,** and no rebuilding for a new Electron.
- **Flatpak has the same files as the rest,** so dictation on this computer isn't left out there any more. A Flatpak running it is still to be tried, with the others before release.
- **Every build shows that it loads, while the flag is still off.** A start-up switch (`--check-dictation-engine`) makes the
  packaged app open the page with all its walls, start the engine with two threads, run a model of a few hundred bytes from the repo, say so, and quit. It opens no
  window, downloads nothing and needs no flag. The packaged tests run it on all six builds, after signing. It finds a file left out, or a policy or an Electron that stops threads.

## Off until it's ready

`DICTATION_RELEASED` in core, as agents' actions had. **Main will enforce it, from slice 2a on,** which has the first calls to refuse: with it off, every `dictation:` call is refused,
no view is ever made, nothing is downloaded, and the engine page opens only for the load check above. Slice 1 has nothing that starts it. The shell and Settings then have nothing to show.

## Tests

- **CI needs no model and no microphone.** A fake engine (a script with the same messages) and Chromium's fake audio
  device with a WAV of ours.
- **The session:** a seeded simulation over every event in every order. It checks every row of the table above: the view
  closed, the audio kept or wiped, the sign, one session at most, and no words twice, late or in another chat.
- **Units, tables:** the permission rule, one row for each condition; the piece cutter (never over 10 s); the threads for each number of cores; the features and the decoding; the key machine
  (hold, tap, repeats, every release order, lost focus, macOS's prompt); which addresses may use http; the download's
  states; a marker key and marker words searched for in every view, sync record, export, error and log.
- **E2E journeys:** dictate, check, send; Esc and ⌘↵ with a card waiting; first use, cut off, continued; a server that's
  slow, wrong, redirecting or huge; a site asking for the microphone while you dictate still gets its own prompt.
- **The engine page's walls, end to end:** every way out, from the worker and from the document, against servers that count. The document's `dns-prefetch`
  is the one that's known to get out, and it's written down as that. **Each probe has its own control:** the same probe with no walls, which has to get out,
  or the row says it proves nothing. Also `blob:`, `data:` and shared workers; WebSocket and WebTransport by name; and the worker with the content policy off,
  so the session's rules are shown to hold alone.
- **Each build, before release:** the packaged app loads the real engine and writes down one clip.
- **By hand:** the owner with their own voice, macOS's prompt, VoiceOver and Narrator, and the keys above.

## Slices

The [threat checklist](threat-checklist.md) is reviewed before slice 1. After 3, and with the guard against invented words: the words as you talk
([#724](https://github.com/anaremore/chord-browser/issues/724)), once its numbers are in and the owner has seen its look.

| | What | Tier |
|---|---|---|
| 1 | The engine page and its walls, the pieces, the features and decoding, and the fake engine; the engine's files in all six builds and their load check; the flag; the §16 decision | **A** |
| 2a | The session: the state machine and its simulation | **A** |
| 2b | The microphone: the capture view, the one permission, the limits; VoiceOver and Narrator by hand | **A** |
| 3 | The message box, the `held` shortcut, the failures | B |
| 4 | The model: download, checks, first-use card, Settings | **A** |
| 5 | Your own server: the two clients and the address rules | **A** |
| 6 | Cloud, and the key | **A** |

The flag goes on when 1 to 4 are in, and ONNX Runtime's source has been looked for again (*Packaging*). 5 and 6 can ship with them or right after.

**Before the flag goes on,** measured or tried, and not yet:
- **Real microphones,** on macOS and on Windows: that soft speech comes through, and what a muted one gives.
- **Memory:** the Mac's 0.5 GB before it loads, and 0.3 GB once it's loaded, anywhere.
- **macOS's own question,** VoiceOver and Narrator, and the shortcut on real keyboards.
- **An old laptop:** the wait after the last word.

### Words while you talk (#724)

**The owner's answer, 2026-12-03:** *yes, lets have options to use either one. Reasonable defaults but within settings users can choose their model.* And of the look ([live-words.html](live-words.html)): *yes, looks good*. The mock was corrected after the
measurements: Parakeet isn't better with accents any more.

- **Two ways to write, by what they do for you.** *Shows words as you talk*: NVIDIA's Nemotron Speech Streaming, English. *Writes when you stop*: Parakeet, English and 24 other European languages. You never choose a model by its name.
- **The default** (the owner, after trying it on Windows: *seems good. whatever you recommend*)**:** words as you talk with four processors or more and 8 GB or more. On a Mac: with Apple's processor and 16 GB, until one with 8 has been measured in the app. The other one elsewhere. What you chose is never replaced, not even when its model is gone.
- **The same page, walls and worker.** Main sends one step of sound at a time, 1.12 s, and gets token numbers (`main/dictation/steps.ts`, `renderer/dictation-engine/live.ts`). The first step takes 0.7 s of talk, after half a second of silence.
- **What has shown doesn't change while you talk.** Each step's words are shown over the box, in order, once. They go in it as it ends, as one thing to undo. An engine that's started again hears the five steps before first, which is all the model remembers.
- **The detector:** a step's words count if there was speech in it or in the nine before it.
- **It ends as before.** ✕ and Esc leave the box as it was. The key that stops everything, another chat, a closed panel and a quit keep what you said. If you left the window while the system asked for the microphone, nothing stays, whatever ends it.
- **On a computer that's too slow for it,** the line says so, with *Write when I stop instead*. (The words are the planner's, 2026-12-03.)
- **No cutting at pauses** (#757) is needed for it.

### Later: other languages

**Nothing is decided, and nothing is downloaded or built before the owner has chosen.** The table is in [evidence.md](evidence.md), *Other languages*. The advice from it:
- **You choose by language,** never by model. Each one is a download of its own, after slice 4.
- **Arabic and Hindi:** Nemotron 3.5, which brings Korean, Turkish and Vietnamese too.
- **Japanese:** the same clips through Nemotron 3.5 and Haas-ja, and the better one.
- **Chinese:** X-ASR zh-en, a quarter of the size.
- **Before any is offered:** its speed and memory in the engine's page, clips shorter than a second, and the same clips judged by someone who reads the language.
- **Until then** people who speak them can use their own server or the cloud (slices 5 and 6).

### Later: figures and web addresses

The engine writes some prices and addresses as words: *five hundred dollars*, *example dot com*. Turning them into figures and addresses would be a slice of its own. **The owner hasn't been asked yet.**

- **Where:** in main, on the finished words, before they go in the box. A pure function with a table of cases. No model, and it works with every engine.
- **English first,** and only when the words are English. Another language's number words are another table.
- **Only what it's sure of,** and otherwise the words stay as they were said:
  - Amounts: a whole number in words with *dollars*, *euros*, *pounds* or *percent* right after it. Not *a couple of hundred dollars*, not *one of five dollars*, and not a number that could be read two ways (*twenty twenty*).
  - Addresses: a word, *dot*, and an ending from the public suffix list, which Chord has. With *slash* and *at* only beside such an address. Not *the dot com boom*.
- **What it takes:** about 200 lines with its table, and the test clips again to see that nothing else changed. The risk is in changing what was right: each change it makes on the 452 clips is looked at by hand.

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
4. The words appear with how long they took, through pieces of 20 seconds. **The script uses the native engine, so its
   waits are shorter than Chord's will be:** on the test Mac about 0.3 s for 10 s of speech, where Chord's takes about 1 s.
5. Given a server's address, it can send the same recording there too and show both. Off unless the address is typed in.
6. **Delete everything** on the page removes the one folder it made, after showing which. The browser's microphone
   permission is theirs to take back, and the page says where.

**What to say:** about ten things they'd really ask, with a name, a number and a web address among them. Three times:
quiet, with their usual noise, and from where they'd sit back.

**What to look for:** would they have to fix more than about one word in ten, in their usual room? Then Parakeet isn't
the right default for them, and the choice goes back to this plan. What they said stays with them; only a yes, a no and
what bothered them comes back.
