# S21: Threat checklist

Reviewed before slice 1. Each row is something to show in a test, not only to believe. **Seen** means the spike showed it
in a small app ([evidence.md](evidence.md)); Chord's own row is still to write. See [plan.md](plan.md).

## The microphone

| # | What could go wrong | What stops it | The row |
|---|---|---|---|
| M1 | A site, or another page of Chord's, gets the microphone through dictation's permission | A session of its own, used by nothing else; only the capture view, its main frame, at its address, once | A page asks while you dictate: its own prompt, and no before you answer |
| M2 | An agent or the assistant starts dictation | A start takes the shell's role and a real press in that shell in the last second, never `isAgentInput`; no tool for it | Every other role; no press; an agent's press; an old press |
| M3 | More than the microphone is asked for | Audio alone, exactly. **Seen:** video, both and the screen refused | Each refused |
| M4 | **It goes on after you're done.** **Seen:** a spent permission stops nothing | Main closes the capture view at every end, and drops its port. **Seen:** stopped in 5 ms, 8 at most | The simulation: the view is closed after every end, in every order. Each end once, end to end |
| M5 | The view is only taken out of a window, not closed. **Seen:** it goes on | One function ends a session, and it always closes the view | A source scan: nothing else touches the view |
| M6 | A late yes to macOS's question, after you cancelled | The view is gone. **Seen** with a late answer | Cancelled while asking, then yes |
| M7 | It listens with no sign | The shell shows the sign before main makes the view; the system's own light stays | The order of the two |
| M8 | The permission is used again, or by another | Once, by that view. **Seen:** a second request, the shell, and the same address on another session refused | Each refused; the developer tools' sessions too |
| M9 | A private window, or dictation not released | Main refuses it, whatever the renderer shows | Each refused, and no view made |
| M10 | More than one at a time | One session in the app | Starts in two windows, in the same tick; while the first listens, works, and has failed |
| M11 | A press from a screen reader is refused with no word | The box says so and names the shortcut | By hand: VoiceOver, Narrator |
| M12 | It goes on as silence: muted, stalled, or a driver that never answers | A track that's muted or ended, from the start too, is *gone*. So is one that has delivered nothing for two seconds, by its own count: the view goes on with zeros for it, and a quiet room can be zeros too. Two seconds without a word from the view; two minutes to open | Each, in units; unplugged and muted by hand |
| M13 | The view sends your voice somewhere | Its session's walls, as the engine page's. Its one script and its worklet are fixed, and nothing from outside reaches them but sound | A request from it refused. Stated: it has a document, so a name lookup is possible (E6), with nothing there to make one |

**Stated limit:** main knows you pressed something in the shell, not which button. A shell taken over could start one at
every click, and get the words, never the audio. Linux may show no recording light.

## The audio and the words

| # | What could go wrong | What stops it | The row |
|---|---|---|---|
| A1 | Audio or words on disk | Memory only; nothing in logs, settings or crash notes | The profile folder is the same before and after, but for the draft you can see |
| A2 | Words sent before you read them | They only go in the box; Enter is Done while listening, and nothing while it works | Enter at every moment of it |
| A3 | **Enter or Esc answers a card in the chat** | Dictation takes both first, whatever else is held | ⌘↵, Ctrl+↵, Enter and Esc with a card waiting: the card still waits |
| A4 | Words from a server act on Chord | Plain text in a text field; capped; control characters dropped | Markup, 10 MB, bidi marks |
| A5 | Words land in another chat | Tied to the chat and box it started in | Switch chats while it works |
| A6 | A flood of audio, or the wrong shape | 4 MB in all, whole samples, a second at most each; else it ends | Each, from a view that misbehaves |
| A7 | Ctrl+. / ⌘. leaves it running | It ends dictation too | With and without a reply running |
| A8 | **The audio is lost with a crash, or kept after it's over** | Main alone holds it, 4 MB at most, and copies of what the engine hasn't written yet: with an engine that falls behind, 12 to 18 MB. It wipes it at the ends the plan's table says | The simulation: kept or wiped after every event, in every order |
| A9 | A late answer, from an old piece, process or request | Each has its session and number; another's is ignored; a request is aborted | Esc, then the answer; a new start, then the old answer |
| A10 | The last word is clipped | Done asks for the last samples and waits 250 ms at most | A clip that ends in speech; a view that never answers |

**Stated limit:** wiping reaches main's own copy. Copies made between processes and in the JavaScript heap are let go of,
not overwritten, and the system can swap memory to disk.

## The key

| # | What could go wrong | What stops it | The row |
|---|---|---|---|
| K1 | It reaches a renderer | One way in, no way back; views say only that there is one | No view or reply holds it |
| K2 | It reaches sync, an export, a backup, an error or a log | It isn't a setting; kept by the system's key store; `dictation:` is in `SECRET_CHANNELS` | Search all of them for a marker key, a malformed request with it too |
| K3 | It's sent to another address | Tied to the address it was saved for; redirects refused; https only | Change the address; a 302 and a 307 to another host |
| K4 | Linux without a keyring | Until you quit, and said | `basic_text`: nothing written |

## The network

| # | What could go wrong | What stops it | The row |
|---|---|---|---|
| N1 | Your voice in the clear across the internet | http only to loopback, private and link-local addresses, and Tailscale's with Tailscale on | A table: each kind, and the edges of each range |
| N2 | A name that changes between the check and the request | Looked up once; every address must pass; the checked list goes in through `lookup`, with `agent: false`. **Seen:** Node's own agent skipped `lookup` on later requests | A name that answers differently the second time; one good and one bad address; two requests in a row; a first address that doesn't answer |
| N3 | An address written as numbers skips the check. **Seen:** Node never calls `lookup` for one | Checked before the request | 8.8.8.8, 0x08080808, 134744072, 127.1, [::ffff:8.8.8.8] |
| N4 | `0.0.0.0`, `::`, IPv4 in IPv6, NAT64 | Only `::ffff:0:0/96` is unwrapped, and judged as IPv4; the rest refused | Each, in both ways of writing it |
| N5 | **A proxy carries plain http off.** **Seen:** through a session, a proxy file did | Plain http uses Node's client, with no proxy, and Settings says so | A proxy, a proxy file and `HTTP_PROXY`: none sees it |
| N6 | Tailscale's ranges with Tailscale off | Judged before the private ranges, since one is inside `fc00::/7`; this computer's own address is looked at each time, on an interface with no hardware address | On, off, and turned off between two requests; the same range handed out on Wi-Fi; a `.ts.net` name that answers with a public address |
| N7 | The request carries your sign-ins | Its own session, no cookies | A server that looks for them |
| N8 | A server that never answers, never stops, or redirects | 30 s; 64 KB; no redirects | Each |
| N9 | A web page sets the address | Settings' role only | Refused from every other role |

**Stated limit:** on someone else's network, a private address can be someone else's computer. Settings says it.

## The model's download (slice 4)

Written before its code, 2026-12-03, for review. E1, E3 and E14 below are its neighbors: what reaches the engine is checked there once more, in 16 MB parts, at every load. E2's row is made exact by D4 to D7.

| # | What could go wrong | What stops it | The row |
|---|---|---|---|
| D1 | **Something downloads that nobody asked for** | Only *Download* and *Continue*, each with a press of yours in that page, which counts once and for about a second. Main hears most of them itself (`press.ts`); the preload keeps the ones it can't, a button that was held and a screen reader's (`preload/press.ts`). *Remove* takes one too, since it costs the download again. After a press that changes what's there, the next half second does nothing (`still.ts`), in a build with dictation, with the assistant on, never from a private window. Nothing starts or goes on at a launch | Each refused; a press from an agent; a launch with a half-done one: no request |
| D2 | It isn't clear where it comes from before it starts | The card names Hugging Face, the size and the memory, before *Download* | The card's words; no request before the press |
| D3 | **The request says who's asking** | Its own in-memory session, no cookies kept or sent, no referrer, no account, nothing in the address but the file's. The User-Agent is the one every page gets | A server that writes down every header of each request, redirects too, and sets a cookie: the next one doesn't have it |
| D4 | **It goes around the proxy, or goes out when a set proxy fails** | `Proxies.ready` for its session before every request, also each *Continue*, for 30 s at most: a proxy that can't be set is a connection that broke, and nothing starts by itself later; it's handed to the proxy as any session is | Every chord's proxy set, changed while it loads, and one that can't be set: what reaches the server, and by which way |
| D5 | **A redirect leads somewhere else** | Followed one at a time, five at most: https only, to `huggingface.co`, `hf.co` or a name under either. Anything else ends it. The address they answer with is never kept or shown. **Seen on 2026-12-03,** with requests for the headers alone: the three big files answer 302 to `us.aws.cdn.hf.co`, and `tokens.txt` 307 to an address on `huggingface.co` itself | To http, another host, `hf.co.example`, an address in numbers, a login page, a loop |
| D6 | **A resumed file is a mix of two** | The address has the commit in it. It goes on only with a `206` from exactly where we stopped and the pinned total. A `200` starts that file over, if it says the pinned length first: what's here isn't given up for an error page. Anything else ends it. The hash of the whole file decides | 200, 206 with a wrong start or total, 416, a changed file behind the same address |
| D7 | **It never ends, or fills the disk** | No more bytes than pinned, whatever is sent. The room is looked at before it starts and before the split, with 200 MB to spare; a full disk stops it and keeps what there is, which can be removed wherever it's said. What an earlier start had made is cleared before the room is counted. 30 s without a byte ends it, and so does less than 10 KB a second over two minutes: *Continue* goes on from there | More than asked; a server that sends a byte a second, and none; `ENOSPC` in the middle and in the split |
| D8 | **A file that isn't the pinned one is used** | Size and SHA-256 of each published file before anything reads it, and of Chord's own after the split. A wrong one is deleted, and that file is fetched once more; wrong again ends it, and says so | One byte changed in each file; the split's output changed |
| D9 | The split, which reads a file from outside, does harm | It runs after the hash is right, so on bytes we know. In a worker thread, with a limit on its memory, and its walk refuses what it doesn't know | A file that isn't a model, cut short, with lengths past its end (units, below the hash) |
| D10 | **Half of it is taken for all of it** | Everything is made in `<id>.part`, and put in place by one rename when all five are right. `hasModel` (all five files, under the finished name) is the one rule for the microphone, the card and Settings. A model's folder is never added to. **Taking one away is one rename too,** and it's deleted after. What's left of that, or beside a finished model, goes at the next launch, and as dictation is first used. Nothing starts while one is being taken away, and what's said then is what's there. **An older model** goes once the new one is there and the engine isn't using the old one. A newer Chord has the older ones' ids; an older Chord leaves what it doesn't know, so going back costs no download. *Remove* takes away that one model, whole or half done, and the older ones it knows | Killed at each step: after each file, in the split, before and after the rename. The next start goes on or starts over, and never shows a microphone that can't work. *Cancel* and *Download* at once; a folder that can't be taken away: all of it stays, and that's said |
| D11 | **It's read while it changes:** removed, or replaced by a newer one | One owner in main. *Remove* refuses while you dictate, ends the engine, waits until its process has gone, then deletes | *Remove* while it listens, works and loads, on Windows too; twice; while it downloads |
| D12 | Someone else's files are deleted | Only in the models' own folder, only names of the form Chord makes, never through a link, and nothing is written through one either; what it doesn't know stays | A link to another folder in there, a file of yours, a name that's nearly one of ours |
| D13 | Two windows start two downloads, or one cancels what the other asked for | One download in the app; every window shows the same | *Download* in two at once; *Cancel* in the other |
| D14 | Chord can't quit, or a quit loses it | Quitting stops the request and the worker, as a part of the ordered quit; what has arrived stays. It's shown as stopped the next time, with *Continue*. The ordered quit waits 2.5 s at most for all its parts; the request and the worker are ended, not waited for | Quit at each step; the time it takes |
| D15 | The model is changed on disk later | The engine's check refuses it (E14). Then main looks at each file, deletes the model if one is wrong, and says so, with *Download* again. Never in a loop | One byte changed, size and time put back; after a crash that has nothing to do with it, nothing is deleted |
| D16 | It goes into an export, sync, a backup or a log | Its folder is in none of them; a log has the step that failed and no address. *Clear all* in Settings → Assistant is chats alone. **Removing Chord leaves the profile folder, the models in it too** (read in each packager's files, not run): on Windows the uninstaller removes registry entries and Chord Player's folder, on macOS there's none, the Linux packages' scripts touch nothing in a home folder, and Flatpak leaves its folder unless it's asked to delete data. So *Remove* is in Settings | Search each for the folder's name |
| D17 | It slows Chord | Nothing at a launch but one look whether a folder is there. The request's bytes go from Chromium to the file in main, hashed and split in the worker. With four processors or fewer, the worker rests as long as it works. Pages keep their own connection | Main's loop and typing while it loads: **measured** on GitHub's Windows and Linux with four processors and 660 MB of made-up bytes, as fast as they go and at 20 MB a second. Main was at most 6 ms later than without it, a key was painted as soon as before, and main's memory grew by 130 to 215 MB for the while. Making it ready took 4 to 5 s |
| D19 | Dictation or the assistant is turned off while it loads | It stops, as in a quit. What there is stays, for *Continue* or *Remove* | Each, in each step |
| D20 | **Two models:** the other one is fetched, or used, without being asked for | One at a time, and only the one whose own *Download* was pressed. The one you have goes on working meanwhile. The one you asked for is used once it's there. One you chose and then removed isn't replaced by the other: the microphone asks, as the first time | *Download* for the other while one loads: off until that one is over. Each order of choosing, loading and removing, as a table |
| D21 | The model is changed while you dictate (you choose another, or the one you asked for has come), or its engine is still there | The dictation is written to its end with the engine it has, and one that failed can still be tried again. The other model is used from the next one on. The last engine's process has to be gone before the next model's starts: each takes over a gigabyte | Changed while it listens, while it writes, and twice in a row. *Remove* for the one in use while you dictate is off |
| D22 | **NVIDIA's license isn't seen before the download** | The card and the row in Settings say it, with the link, before *Download* | The words, in both places; not for the other model, which has another license |
| D18 | The list of models says something a person chose | The list is in Chord's code. The window names one by its id, and main knows the rest | An id that isn't one, a path as an id |

**Decided for it (for the planner's read):**
- **Two models in the app** (the owner's yes, 2026-12-03): *Shows words as you talk* and *Writes when you stop*. A model is an entry: its id (the first half of its hash), its name and credit, its languages, the published files with their commit, sizes and hashes, Chord's own files, and how the one becomes the other (*split*, or as they are). The folder is `speech-models/<id>`.
- **After a quit or a failure it waits for you:** the approved *The download stopped. Chord has 240 of 670 MB and picks up from there.* It tries again by itself only for a connection that breaks, three times, while Chord is open.
- **No uploads, and no other source yet.** If Hugging Face doesn't have it any more, it says that the download stopped. Chord's own release as a second source waits for the owner's yes, and isn't built.
- **The button is in the box from the start,** where dictation is on. The first press opens the card. *Use something else* comes with slices 5 and 6, and isn't there before.
- **Settings** in this slice: *Dictate messages* (on or off) and the model's row, with its size, *Remove*, and its credit. The choice of where it's written down comes with 5 and 6.

**Words that aren't in the mock, for a yes:**
- While it's checked and split, after the last byte: *Getting the speech model ready. This takes a moment.* (No number, and no *Cancel*: it's seconds. Measured first.)
- A model that was changed or damaged: *The speech model was damaged, so Chord removed it.* With *Download again*.
- *Remove* while you dictate in some window: the button is off, with *You're dictating.* beside it.

## Words while you talk (#724)

Written with its spike, 2026-12-03, for review. The engine page, its walls and what it may say are the same as for pieces (E1 to E19). What's new is that the words go in the box while the microphone is open.

| # | What could go wrong | What stops it | The row |
|---|---|---|---|
| L1 | **Words go in another box,** or after the dictation is over, or stay when you never were there | Each step's words are checked as all of them are now: the same window, the same chat, the same dictation. Once it's over, what comes is nobody's. Ending one takes back what came, unless whoever ends it says it stays | Another chat, a closed panel, another window, *Try again*, between any two steps |
| L2 | **Words are lost, doubled or out of order** | Main puts them in by the step's number, each once, and never one before the last. What has shown never changes | Answers in every order; a box that isn't there for one of them; a crash in the middle |
| L3 | An engine that crashed writes the middle of a word, or says again what's in the box | A new one first hears the five steps before, which is all the model remembers. What it writes for them is thrown away, and it has the time to hear them | The steps before are in what it's sent, again after a crash. With the real model: the engine killed before step 1 and before step 3, and the same words as without |
| L4 | **Noise is written down as words** | A step's words count if the detector heard speech in it or in the nine steps before: ten seconds, what a piece is judged by. Others are held and offered after | The same clips as for pieces. Speech, a pause of ten seconds, then noise |
| L5 | The engine can't keep up, and the words fall behind | Nothing is lost: the steps wait in main, in order, and an engine that still answers is never ended. Once three steps running took longer than they last, or one three times as long, the box says that this computer is too slow for it, with *Write when I stop instead*. It never changes by itself | A slow engine, while you talk, after done and after the end. Two processors, Arm and two virtual Macs, measured |
| L6 | *✕* leaves words you took back, or takes out what you had typed | They're shown over the box, and go in it once, as it ends. Until then the box, its selection and what Undo knows are as they were | In the middle of a text, over selected text, after a failure, while the keyboard is elsewhere, *Edit and send again*, another chat in the same frame |
| L7 | A message goes without its last word | Enter ends the dictation, and sends only once it's over. *Writing it down…* shows from the first press | Enter twice at once |
| L8 | The page sends text, or more of it | Token numbers alone, as for pieces, and no more for a step than it could hold | Each wrong shape, for a step |

## The model and the engine page

**Seen** here means the walls spike: a small Electron 45.6 app in our container, and servers that count what reaches them.

| # | What could go wrong | What stops it | The row |
|---|---|---|---|
| E1 | A changed model file reaches the engine | Pinned SHA-256, of the published files before they're split and of Chord's after, after the download, when its size or time changes, and after a crash | One byte changed; changed with its time put back, then a crash |
| E2 | A resumed download is a mix of two files, or a redirect leads elsewhere | Redirects only to https at `huggingface.co` and `hf.co`, or GitHub's for the fallback. Only a `206` from where we stopped, with the pinned total; capped at the pinned size; the hash at the end | A redirect to http and to another host; 200, a wrong start, a wrong total, more than asked |
| E3 | A file is removed or replaced while it's in use | The page closes first | Remove while it works, on Windows too |
| E4 | Someone chooses the model's path, or the page reads another file | A fixed list by whole name; main has the paths. **Seen:** `/secret.txt`, `%2e%2e%2f`, `file:` and `chord://shell` refused | Each, from the worker |
| E5 | **The page sends words out, or the sound** | The filter, the dead proxy, WebRTC kept to it, the policy, nowhere to go, and the engine in a worker. **Seen:** nothing reached a server or the name server | Every way out that was tried: requests, sockets, WebTransport, WebRTC, workers (`blob:`, `data:` and shared ones too), imports, navigation, windows, forms, downloads, and lookups by each. Each has its own control that gets out with no walls. The worker again with the policy off |
| E6 | **A name lookup carries words.** **Seen:** from the document, `dns-prefetch` got past every other wall, and Electron's offline switch | The engine runs in a worker, with no document. The document's script is fixed, and only starts it | The same probe in the worker; a source scan: the document loads one script |
| E7 | The page gets more than it needs | Its preload hands over one port and exposes nothing; no role; samples and a number of threads only | What it's given, listed; every IPC channel refuses it, but the passwords agent's ask, which answers `null` |
| E8 | **What it says acts on main, or hides words in your message** | It sends token numbers, never text, and main has the list. One answer for each piece, and no more tokens than the piece could hold; anything else ends it. Main takes out what isn't visible | Each wrong shape, too many, not in the list, twice, for another piece, before it's ready; no token in the pinned list has an invisible character |
| E9 | **Its session is given the real proxy, or a looser WebRTC rule.** Every new session is handed to `ProxyService` | Made inside an explicit exemption; opened only once `resolveProxy` gives the dead one; spelling off; one function makes it | With a proxy set before, and changed while it's open: still the dead one, and WebRTC's rule too. A source scan for who makes it |
| E10 | Isolation, or `'wasm-unsafe-eval'`, spreads to Chord's other pages | Only this session's handler sends those headers | The shell's and Settings' headers are the same as before |
| E11 | It hangs, never loads, or dies quietly | 60 s to load, 30 s for a piece, 60 s for everything after Done; then closed and said, with no second try. *It couldn't start* is its own message; a closed port is a crash | A fake engine that never answers; a worker that throws; one that can't start |
| E12 | It takes the computer's memory. 1.1 to 1.2 GB, and 1.8 GB for two seconds at loading | Pieces of 10 s at most; closed after a minute, or at once when memory is low; no new try then. No new page before the last one's process has gone. It's killed, never crashed, so no copy of its memory is left on disk. **Seen:** 300 pieces levelled off; out of memory, the page died alone (4 of 4) | Longest first, 300 pieces; the page killed while loading and while working |
| E13 | It takes the processor from everything else | Three threads at most, and one core always free | The threads for 1, 2, 3, 4 and 16 cores; typing and main's delay, measured on a four-core computer |
| E14 | **What the engine loads isn't what main checked** | The worker checks each 16 MB part it holds against its pinned hash, before ONNX Runtime sees it | A file changed between main's check and the load: it couldn't start |
| E15 | Something is left in its session | In memory, no cache, and cleared at each close | What the page stored is gone in the next one |
| E16 | The engine's files change under us, are missing from a build, or don't load there | Pinned version, the lockfile's hash, a list of what goes in, all inside `app.asar`, and each packaged app's own load check, with the flag off | A package without one isn't made; the check on all six builds |
| E17 | **The speech detector leaves out what someone said** | The engine writes every piece; the detector only says whether there's speech in it, and what it can't say counts as speech. Words without are offered, shown for two minutes | 776 clips of speech, 324 of them made much softer: all have it. No detector, a broken one, one that hangs or says no number. Stated: a word the engine doesn't write itself is lost |
| E19 | Words someone may not have said get somewhere | They're dictated text: that window's box only, never a log, never the assistant before they're put in and sent; gone after two minutes and at every end | Each end; another window and chat; the simulation |
| E18 | The detector's file is changed | It's inside the app's archive, as the engine's own files are, and its hash is in a test. One that was changed could only let noise through or leave sound out | The hash; each packaged app's own check runs it |

**Stated limits:**

- The wait is about 2 s or less on a calm four-core computer. Two slow cores would probably miss that, and a busy computer waits longer.
- Someone who broke the engine and then V8 would have the page's process, with every later piece until it closes. They could send words out by name lookups,
  and probably the sound by WebRTC's sockets (not tested). No file and no Node: that would take a flaw in Chromium's sandbox too.
- Main sees a message only once it has been copied in, so a huge one costs memory before it's refused.
- Electron checks the engine's own files on macOS and Windows only.
