# S20: Dictation in the message box

**Status:** plan and mock, 2026-12-02. Nothing is built, and no app code starts before the owner picks from the
[mock](mock.html). For after 0.17.0.

Claims are marked **measured** (see [evidence.md](evidence.md)), **read** (in code or docs), or **not tested**.

## What the owner agreed to (2026-12-02)

- A microphone button and a hold-to-talk shortcut in the assistant's message box. The words land in the box for you
  to check. They're never sent by themselves.
- One setting, three engines: **On this computer** (the default), **Your own server**, and **Cloud** with your own key.
- API keys are allowed **for dictation only**. D8's rule against them in the assistant stands.
- Later, not here: voice typing into web pages.

## The engine

**Parakeet TDT 0.6b v3 (int8), through sherpa-onnx, on the CPU.** The evidence backs the starting point, with two
changes:

1. **It works in pieces of at most 20 seconds, cut at pauses.** Longer ones crash Electron: ONNX Runtime asks for one
   2 GiB block, and Electron's allocator ends the process (measured). Pieces are also more accurate on minute-long
   clips (5.1% word errors, against 17.0% in one pass), and they're worked through while you're still talking.
2. **No Whisper download at first.** Whisper large-v3-turbo is the more accurate one, most of all with noise behind you
   (17.0% word errors against 39.4% with loud voices) and in short commands (13.7% against 20.7%). But on the CPU it
   takes 3.3 s for a 5 s clip, where Parakeet takes 0.15 s (measured). It's fast enough only on the GPU, which stays free
   for a local model. People who want it, or who speak other languages, can use a server or the cloud.

**Why Parakeet anyway:** the words are there as you let go of the keys, you read them before you send them, and with
nobody speaking it wrote nothing where Whisper wrote *Thank you.* If the owner's own try says it isn't accurate enough,
Whisper on the GPU is the next thing to offer, as a choice.

What it costs: about 0.7 GB of memory while loaded, and 0.8 to 1.4 GB while working (measured). So the process starts
when you press the microphone and ends a minute after the last dictation. It loads in about a second, while you talk.

**Weak spots, stated:** voices nearby, speech from across a room, unusual names, and spoken web addresses
(*example.com slash pricing*). Only English was measured, and only on one Mac.

## Where the audio goes

```
microphone → shell renderer (AudioWorklet, 16 kHz mono) ─┬→ Chord Dictation (utility process) → words      on this computer
                                                         └→ main → your server or your service → words     the other two
```

- **On this computer:** a message port goes from the renderer straight to the process. Main never holds the audio.
- **The other two:** main makes the request, because main has the key. One WAV, one request, at the end.
- **Nothing is written to disk.** The audio is in memory until the words are in the box or you cancel. After a failure
  it's kept in memory, so *Try again* doesn't make you say it twice, and dropped when you type, send, close the panel,
  or after two minutes. Main logs lengths and outcomes, never words, audio, addresses or keys.
- **A crash of the process** takes nothing with it: it's started again and the piece is redone, once.
- The words are plain text, put in where the cursor was, so Undo takes them out. A missing space before `$` (seen) is
  put in. Nothing else is rewritten.

## The microphone

Chord's own UI session refuses every permission today (`configureUiSession`, read). Dictation gets one exception:

- Main allows it only when all of these hold: the permission is `media` with audio alone; the asker is the main frame
  of that window's shell, at Chord's own address; that shell said `dictation:start` in the last few seconds, after your
  click or key; the window is focused and not private; dictation is on.
- It's spent by one use. The next dictation asks again.
- **Sites, agents and the assistant gain nothing.** Site permissions go through another handler, on other sessions, and
  that isn't touched. An agent's clicks and keys go to its own tab, never to Chord's UI. The assistant has no tool for
  dictation.
- Capture ends with Done, Esc, letting go of the keys, the panel or window closing, the computer locking or sleeping,
  or two minutes.

**What macOS asks.** Its prompt shows `NSMicrophoneUsageDescription`, which speaks only of sites. New words: *Sites you
allow can use your microphone, for calls and voice notes. So can you, to dictate messages.* Your own server on the
network also needs `NSLocalNetworkUsageDescription`: *Reaches the speech server you set up on your network, and devices
you open in a tab.* Chord's macOS builds are unsigned today, so macOS may ask for the microphone again after an update
(not tested).

**Flatpak:** it already has `--socket=pulseaudio` for sites' microphones. Nothing new to ask for; the reason in
`flathub.md` gets a second line.

## While it listens

- The box itself becomes the sign: a red dot, *Listening*, bars that move with your voice, and the time (mock, A).
  Screen readers hear *Listening* and *Done*. With reduced motion the bars change in steps.
- **Esc** cancels and keeps nothing. It does only that: it never also stops a reply or answers a card waiting in the
  chat.
- **Enter** means Done, never Send.
- It stops by itself at **two minutes**, and says so ten seconds before.

## The shortcut

**⌃⇧D on macOS, Ctrl+Shift+D elsewhere,** while the message box has the keyboard.

- It's free in `shortcuts.ts` (read). Chord uses ⌘⇧D / Ctrl+Shift+D inside developer tools only, which is another view.
- **Not ⌘ on macOS.** Chromium doesn't report a letter's release while ⌘ is down, so Chord couldn't tell you'd let go
  (known behavior, not tested here).
- **A third kind of shortcut, `held`.** Page-first keys are menu accelerators: they fire on press and never say when
  you let go (read). A held key stays out of the menus. The shell hears its press and release, and Settings can still
  change it.
- **Repeats:** only the first press starts it; repeats are ignored. Letting go of any part of the combination ends it.
  The letter is then swallowed until it's released, or it would type into the box.
- **Hold or tap:** held for more than 0.3 s, letting go is Done. A quick tap starts it and leaves it on, and another
  tap is Done. So nobody has to hold keys down to dictate.
- Losing focus in the middle counts as letting go.

To check by hand on real keyboards: macOS, Windows with two keyboard layouts (Ctrl+Shift switches them there), and
Wayland.

## The key

- Typed once in Settings, sent to main, and never sent back. Settings only learns that there is one.
- Kept with `safeStorage`'s async API, as the sync key is. On Linux with no keyring it's kept until you quit, and
  Settings says so.
- It's not a setting, so it can't reach sync or an export. The address and model are settings of this computer only,
  and are left out of both too.
- It goes only to the exact https address it was saved for. Changing the address removes it. Redirects are refused, so
  it's never carried to another site.

## The model download

- **Pinned:** each file's address, size and SHA-256 are in Chord's code. A file that doesn't match is deleted and
  never loaded.
- **From Chord's own GitHub releases** (my recommendation, the owner decides). The license allows it, updates already
  come from there, and nobody's download depends on a third party keeping the file. It needs the four files, 670 MB
  together, uploaded once.
- It picks up where it stopped. It needs 1 GB free, and says so first if there isn't.
- It lives in its own folder in the profile folder. It's shared by every chord, left out of exports, sync and backups,
  and removed from Settings.
- **Google-free mode** changes nothing: none of it comes from Google.
- **Credit:** *Parakeet TDT 0.6b v3 by NVIDIA, CC BY 4.0* in Settings and in the notices, with sherpa-onnx and
  ONNX Runtime beside it.

## Your own server, and the cloud

One client for both: the `POST /v1/audio/transcriptions` request with a WAV, a model name and `response_format=json`.

- whisper.cpp's server answers at `/inference` unless told otherwise (read). An address with a path is used as it is.
  Without one, *Check* tries both and keeps the one that answers. The request worked against whisper.cpp 1.9.6
  (measured).
- **https anywhere. Plain http only to this computer or the local network:** loopback, private and link-local
  addresses. The name is looked up once, the address checked, and that address used, so a name can't change in
  between. Settings says *Your voice isn't encrypted on the way.*
- A session of its own, in memory: no cookies, no cache, no permissions, and your proxy settings. No redirects.
  30 seconds, then it says the server isn't answering.
- The answer is capped at 64 KB and read as plain text, without control characters.
- **Cloud** says plainly that your voice goes to the service, that it may charge you, and that it has its own rules on
  what it keeps. The address starts as OpenAI's and can be another service's.

## Private windows and presenting mode

- **Private windows** have no assistant panel, so there's nowhere to dictate (read). Main refuses `dictation:start`
  from one anyway.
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
| The key is refused | The service didn't take your key. | Check it (opens Settings) |
| The engine stopped twice | Chord couldn't write that down. | Try again |

*Nothing heard* is decided by how loud it was, before any engine runs: voices in the background made Parakeet write
*Oh, yeah.* (measured).

## Packaging

This is Chord's **first native module** (read). sherpa-onnx publishes one for each of our six builds, 9 to 14 MB
compressed (measured sizes). It ran in Electron 45.6 on macOS arm64, and in a real utility process on Linux arm64
(measured). The other four are only read: the files are there, for the right processors.

- It's unpacked beside the app, signed with it on macOS and Windows, and loaded only by the dictation process.
- macOS ships one universal app, so both processors' files go in: about 22 MB more to download.
- Electron refuses the external buffers the addon uses by default, so Chord passes its own samples (measured).

## Tests

- **CI needs no model and no microphone.** A fake engine (a script with the same messages) and Chromium's fake audio
  device with a WAV of ours.
- **Units, tables:** the permission rule, one row for each condition; the piece cutter (never over 20 s); the key
  machine (hold, tap, repeats, every release order, lost focus); which addresses may use http; the download's states;
  the key never in a view, sync record, export or log.
- **E2E journeys:** dictate, check, send; Esc with a reply running; first use, cut off, continued; a server that's
  slow, wrong, redirecting or huge; a site asking for the microphone while you dictate still gets its own prompt.
- **Each build, before release:** the packaged app loads the real engine and writes down one clip.
- **By hand:** the owner with their own voice, and the keys above.

## Slices

| | What | Tier |
|---|---|---|
| 1 | The dictation process, the pieces and the fake engine; the native package in all six builds | B, with every build checked |
| 2 | The microphone: the one exception, the capture, the limits | **A** |
| 3 | The message box, the `held` shortcut, the failures | B |
| 4 | The model: download, first-use card, Settings | B |
| 5 | Your own server: the client and the address rules | **A** |
| 6 | Cloud, and the key | **A** |

Nothing shows until 1 to 4 are in. 5 and 6 can ship with them or right after. The
[threat checklist](threat-checklist.md) is reviewed before slice 2.

## For the owner

1. **Listening: A or B** in the mock. A is my pick: you can't miss it, and you can see that it hears you.
2. **Where the model comes from:** Chord's own GitHub releases (my pick), or Hugging Face.
3. **The size:** 670 MB once, and about 1 GB of memory while you dictate. Is that fine as the default?
4. **Speed over accuracy** for the default: Parakeet answers at once, and Whisper makes fewer mistakes in noise. My pick
   is Parakeet, with a try in your own voice and room before it ships. Whisper isn't offered as a download at first.
