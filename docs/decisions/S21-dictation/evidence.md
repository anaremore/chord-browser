# S21: Evidence

## The engine test

2026-12-02, on one MacBook Air (M3, 8 GB, macOS 27.2) in ordinary use: other apps open, about 5 GB in swap. So these are
a busy small computer's numbers, not a lab's. Nothing here was measured on Windows or an Intel processor.
The engine here is the native one; the one that's built is WebAssembly, measured in [webassembly.md](webassembly.md), on Intel and AMD too.

- **Parakeet:** TDT 0.6b v3, int8, 671 MB in four files, through sherpa-onnx 2.0.3, on the CPU, 4 threads. Run in
  Electron 45.6.0's own runtime (`ELECTRON_RUN_AS_NODE`), except where it says otherwise.
- **Whisper:** large-v3-turbo, q5_0, 574 MB, through whisper.cpp 1.9.6's server, on the CPU with 4 threads, and on the GPU.
- Every model file matched its published SHA-256 (`tokens.txt` has none published).

## The wait, and the memory

The wait is from the end of speech to the text. Five clips of each length: each twice for Parakeet, once for Whisper. Median, then the worst.

| Speech | Parakeet, CPU | Whisper, CPU | Whisper, GPU |
|---|---|---|---|
| 5 s | 0.15 s (0.15) | 3.3 s (3.4) | 1.2 s (1.8) |
| 15 s | 0.40 s (0.43) | 3.5 s (3.6) | 1.4 s (1.4) |
| 60 s, all of it at the end | 1.7 s (1.8) | 11.1 s (11.2) | 4.5 s (4.8) |
| 60 s, earlier pieces done while talking | 0.37 s (0.56) | not tested | not tested |

| | Parakeet, CPU | Whisper, CPU | Whisper, GPU |
|---|---|---|---|
| Load | 0.8 to 1.3 s | 6.4 s (its first load) | 0.5 to 0.6 s |
| Memory, loaded and idle | 691 MB | 703 MB | 757 MB |
| Peak after 5 / 15 / 60 s clips | 800 / 1,037 / 1,229 MB | 1,168 MB (all three) | 775 MB (may leave out some of the GPU's) |
| Peak after 340 pieces, longest order first | 1,440 MB, leveling off | not tested | not tested |

With 2 threads Parakeet took 0.19, 0.56 and 2.2 s.

## Accuracy

Word error rate, in English, after the same clean-up of case, punctuation and numbers for both. Lower is better.

| What | Clips | Parakeet | Whisper |
|---|---|---|---|
| Read aloud (LibriSpeech, *other*) | 60 | 5.0% | **4.3%** |
| The same, a fan-like noise at 5 dB | 60 | 9.0% | **6.0%** |
| The same, voices behind at 10 dB | 60 | 13.0% | **8.1%** |
| The same, voices behind at 5 dB (loud) | 60 | 39.4% | **17.0%** |
| Conversation in many accents (EdAcc) | 80 | **13.4%** | 15.3% |
| Things said to an assistant, some across a room (SLURP) | 120 | 20.7% | **13.7%** |
| Minute-long, pieces of 20 s at most | 7 | 5.1% | 3.0% (whole) |
| Minute-long, in one pass (Parakeet in plain Node) | 7 | 17.0% | |

- **Whisper is the more accurate one,** most of all with noise and in short commands. Parakeet is about 20 times faster
  on the CPU for a short clip.
- Parakeet gave nothing at all for 3 of the 120 commands. Whisper always gave something.
- **Nobody speaking** (silence, a quiet room, a fan): Parakeet wrote nothing. Whisper wrote *Thank you.* for silence.
  With faint voices behind, Parakeet wrote *Oh, yeah.*
- The noise was mixed in by us. The microphone's own noise removal, which Chord would turn on, isn't in these numbers.
- Minute-long: seven clips only, so a point or two either way means little.

**Names, addresses and numbers.** No public set has these, so 12 sentences were made with macOS's voices. They're
clearer than people are.

| You'd want | Parakeet | Whisper |
|---|---|---|
| Open example.com/pricing and compare it with this tab. | Open example.com slash pricing and… | as wanted |
| Go to docs.example.org/api/v2. | …docs.example.org slash a PI slash version 2. | …docs.example.org/api/version2 |
| Email the notes to maria.lopez@example.com. | …maria.lopez at example.com | …maria.lopez at example.com. |
| What's 15% of $2,480? | What's 15% of$2480? | What's 15% of $2480? |
| Draft a reply to Siobhan Nguyen… | …Shivon Wyn… | …Siobhan Wynn… |
| …my name, Oluwaseun Adeyemi, and the ZIP code 60614. | …Aluwasuna Diami… 60614. | …Alu Wasunadaemi… 60614. |
| My order number is 7492-AB6. | as wanted | as wanted |
| Call it version 45.6.0, not 45.5. | as wanted | as wanted |

## The speech detector

Silero VAD v6.0 (the 16 kHz file, at fba061dc), frame by frame as Silero's own code does, on ONNX Runtime's WebAssembly build. Two reviewers ran it too, and one held it to Silero's own answers (within 2.4e-6 on 130 clips).
**All the noise, the soft speech and the whispers were made by computer** ([noise.py](detector/noise.py), [whisper.py](detector/whisper.py); [listen.mjs](detector/listen.mjs) runs the detector). `noise.py` also softens the
accuracy test's clips, which aren't in the repository.

| Nobody talking, 36 clips each: 1, 3 and 8 s, −60 to −30 dB | The engine wrote words for | The highest the detector says | Clips over 0.15 |
|---|---|---|---|
| White noise | 3 | 0.34 | 3 |
| A room | 3 | 0.14 | 0 |
| A fan | 3 | 0.10 | 0 |
| A hum | 3 | 0.19 | 4 |
| Keys | 0 | 0.11 | 0 |
| Breath | 2 | 0.13 | 0 |
| Thumps | 1 | 0.82 | 16 |

The 15 clips with words are between 0.046 and 0.132. So a limit of 0.15 leaves out all of them.

| Speech | Clips | Under 0.15 | The lowest |
|---|---|---|---|
| The accuracy test's clips, whole | 452 | 0 | 0.88 |
| 162 of them, 20 and 30 dB softer with a little hiss | 324 | 0 | 0.24 |
| The same 776, cut as Chord cuts them | 904 pieces | 3, all the last quarter second of one sentence | 0.09 |
| Whispered sentences, at full level and 20 dB softer | 140 | 0 | 0.28 |
| Short sentences in macOS's *Whisper* voice | 8 | 0 | 0.21 |
| Single words in that voice, at two levels | 72 | 11 | 0.08 |
| Single words of two other voices, whispered by computer | 144 | 0 | 0.20 |

- **The engine's own confidence** is no use for it: with an average of at least 0.5, 13 of the 15 were left and 5 real clips lost; with 0.7, 4 were left and 55 lost.
- **The engine on whispers:** 26% word errors against what it wrote for the same sentences voiced. Of the 11 single words under the limit it had *Stop.* and *Tomorrow.* right.
- **How often the line shows:** 120 dictations of 20 to 90 s, sentences with pauses of 1 to 8 s, cut and judged as Chord does. Pieces with no speech: 65 of 987. With words: 3, each in a dictation of its own (two with a
  louder room, one with typing in the pauses).

## Electron

- **Long audio crashes it.** Clips of 5, 15 and 60 s in turn ended the process (signal 5) in all three runs, at most 30
  clips in. Random lengths up to 60 s ended it after more than 200. One 60 s clip alone was fine. The crash reports show
  ONNX Runtime's memory arena asking for one 2 GiB block (`0x80000000`), and Electron's allocator trapping. Plain Node
  ran even a 120 s clip, at 2.4 GB.
- **Pieces of 20 s at most don't.** 340 in a row, from the shortest to the longest first and then at random: no crash,
  a median of 0.38 s, at most 0.67 s. Pieces of 30 s survived too, but memory went on to 1.9 GB.
- **The addon's default audio read fails in Electron,** which doesn't allow external buffers. With `false` for that
  option, or with our own samples, it works.
- **A real utility process:** loaded and wrote down four clips in Electron 45.6.0 on Linux arm64, in our E2E container.
  Ending the process left the app running. (Its times aren't given: the
  machine was busy with another run.)

**What's published for each build** (sherpa-onnx 2.0.3):

| Build | Package | Compressed | Run by us |
|---|---|---|---|
| macOS arm64 | `sherpa-onnx-darwin-arm64` | 10.3 MB | Yes |
| macOS x64 | `sherpa-onnx-darwin-x64` | 11.5 MB | No: the file is for x86_64 (read) |
| Windows x64 | `sherpa-onnx-win-x64` | 9.0 MB | No: for x86-64 (read) |
| Windows arm64 | `sherpa-onnx-win-arm64` | 8.6 MB | No: for Aarch64 (read) |
| Linux x64 | `sherpa-onnx-linux-x64` | 11.3 MB | No: for x86-64 (read) |
| Linux arm64 | `sherpa-onnx-linux-arm64` | 14.2 MB | Yes, in the container |

## The request for the other two engines

`POST /v1/audio/transcriptions` with a WAV, `model` and `response_format=json` worked against whisper.cpp's server
started with `--inference-path /v1/audio/transcriptions`. Its default is `/inference` (its README). No cloud service was
called. OpenAI's guide lists the same request, WAV among the formats, and 25 MB a file (read); two minutes is 4 MB.

## The capture view

2026-12-02, a small app in Electron 45.6.0, in our E2E container (Linux arm64), with a PulseAudio server and a 440 Hz tone
playing into its microphone. The sound server's own list of who's recording is the proof, not Electron's word.

| What | Seen |
|---|---|
| A view made for it, never shown, with the check handler answering no | The tone came through, 440 Hz at 16 kHz |
| **The permission spent, every later request refused** | **It went on:** 32,512 more samples in 2 s, and still on the sound server's list |
| The view closed | Off the list after 5 ms (median), 8 ms at most, 13 times. Samples on their way came for up to 13 ms |
| The renderer crashed | Off the list after 7 ms |
| The view taken out of its window, not closed | Still recording |
| Closed while the permission was still being asked, then a yes | Nothing started |
| From making a view to its first sample | 50 ms (median), 81 ms at most, 12 times; 22 ms for one already loaded |
| The shell asking, a second request, video, audio with video, the screen, the same address on another session | All refused |

Video was asked for with Chromium's fake camera. macOS's and Windows' own prompts weren't tested.

**The network:** a session refuses a `Host` header (`ERR_INVALID_ARGUMENT`). With a proxy file set, a plain-http request to a
private address, with a 5,000-byte body, went to the proxy. Node's client connected to the address its `lookup` gave and
kept the name in `Host`. For an address written as numbers it never called `lookup`. With its own agent it called it
once for three requests, and with `agent: false` three times. A URL writes an IPv4 address inside IPv6 in hexadecimal
(`[::ffff:c0a8:101]`).

**Tailscale on the test Mac:** its address in fd7a:115c:a1e0::/48 is on a tunnel (`utun4`), as a /48, with no hardware
address. Wi-Fi's interface has one. Not looked at on Windows or Linux.

**A utility process** could read the home folder, start programs and open connections. With `env: {}` it had all of the
app's variables: 18 in the first run and 16 in the second, whose shell hadn't set up the sound server. With one variable of
ours it had that one, and one Electron adds on Linux (`DBUS_SESSION_BUS_ADDRESS`).

## Not tested

Windows and Intel speed · languages other than English · a real microphone · the owner's voice · macOS's prompt after
an update · any cloud service.

The clips and models were on the test computer only, and are deleted. Nothing from them is in the repo.
