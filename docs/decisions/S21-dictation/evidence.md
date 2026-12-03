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

## Words while you talk (#724)

Measured on 2026-12-03 on GitHub's runners. The scripts are on the throwaway branch `measure/streaming-model` at d7dcc522 and `measure/dictation-live`.

**Parakeet can't do it well:** it writes whole pieces, so a piece has to be written again and again as it grows. The table is in #724.

**Two models made for it,** NVIDIA's Nemotron Speech Streaming: one for English (the March 2026 checkpoint) and Nemotron 3.5 for many languages. Both have 600 million parameters. The int8 ONNX files are by `csukuangfj2`
on Hugging Face, at 52056fdc and b0b6bae3 (English, 0.56 and 1.12 s steps), ab43d895 and cba1c96c (3.5, the same). They ran in sherpa-onnx 2.0.3, native, on Linux x64.

Word errors, after the same clean-up as above. Parakeet's first six columns are from Chord's own page. Its last three are sherpa-onnx's, cut as Chord cuts.

| | All 440 | Read | Fan | Voices, 10 dB | Voices, 5 dB | Accents | Commands | Long, with pauses | 20 dB softer | 30 dB softer |
|---|---|---|---|---|---|---|---|---|---|---|
| Parakeet | 15.8% | 5.1 | 8.9 | 14.3 | 36.7 | **13.0** | 21.3 | 16.2 | 15.8 | **19.9** |
| English, 0.56 s steps | 12.0% | **4.4** | **6.9** | 9.4 | **15.9** | 16.2 | **15.3** | 12.0 | 15.3 | 20.5 |
| English, 1.12 s steps | **11.8%** | 5.0 | 7.2 | **7.7** | **15.9** | 16.0 | 16.0 | **11.1** | **14.3** | 21.1 |
| 3.5, 0.56 s steps | 19.8% | 6.6 | 15.5 | 16.4 | 33.4 | 21.6 | 24.5 | 16.3 | 21.7 | 29.8 |
| 3.5, 1.12 s steps | 18.5% | 7.0 | 12.6 | 14.4 | 31.1 | 20.9 | 23.6 | 15.2 | 19.6 | 27.2 |

- **Sizes:** 60 clips in each of the first four sets, 80 accents, 120 commands, 25 long ones (five sentences with pauses of 1 to 8 s), 150 in each of the soft ones.
- **How sure:** the English one with 1.12 s steps against Parakeet, drawing the clips again 2,000 times, 95% of the results: all, 2.4 to 5.8 points better. Commands, 1.0 to 10.2 better. Long, 2.5 to 7.8 better. Accents, 1.4 to 4.8
  **worse**. Read aloud and the two soft sets could be chance.
- **Nobody talking,** 252 clips of noise: no words from any of the four. Parakeet wrote some for 17 in sherpa-onnx, and for 15 in Chord's own page.
- **Nothing written for speech,** of the 440: Parakeet 8, the English one 1 and 2, 3.5 10 and 9.
- **Words that have shown never changed,** in any clip, with either model.
- **The English one may have heard some of these clips before.** The card's list of what it was trained on has LibriSpeech's training part, not the test part the read clips are from, and neither the accents' set nor the commands'. But most of it is 250,000 hours of NVIDIA's own, which aren't listed.

**What each step takes,** the English one in ONNX Runtime's WebAssembly build in Node, not yet in Chord's engine page. The middle of three rounds over one clip. A step has to take less than its own length.

| Machine, four logical processors | 0.56 s: 2 / 3 / 4 threads | 1.12 s: 2 / 3 / 4 threads |
|---|---|---|
| Windows, AMD EPYC 9V74 (two runs) | 0.32, 0.31 / 0.33, 0.33 / 0.27, 0.30 s | 0.40, 0.38 / 0.41, 0.42 / 0.35, 0.38 s |
| Linux, Intel Xeon 6975P-C | 0.27 / 0.31 / 0.27 s | 0.35 / 0.40 / 0.34 s |
| Windows, Arm Cobalt 100 | **0.72** / 0.51 / 0.40 s | 0.96 / 0.68 / 0.53 s |

- **Busy while you talk,** 1.12 s steps: about a third of the time on x64 with two threads, 60% on Arm with three. With two, Arm only just keeps up.
- **Loading:** 2.5 to 2.8 s on x64, 3.7 s on Arm. **Memory:** 0.8 to 1.1 GB.
- **From letting go to the last word:** one or two steps, however long you talked. So 0.4 to 0.8 s on x64 with 1.12 s steps. **Reckoned from the steps, not timed.** Parakeet on the same two kinds of processor with two threads, timed: 0.2 to 0.3 s after
  1 s of speech, 0.5 s after 3 s, 0.8 s after 5 s, 1.5 to 1.6 s after 10 s.
- **Not measured:** an old laptop, a Mac, the engine's page, a person's voice, typing while it works.

### In Chord's own engine page (2026-12-03, after the owner's yes)

The real page, worker and walls in Electron, with the 1.12 s steps. The scripts are on the throwaway branches `measure/live-page`, `measure/live-page-win` and `measure/live-clips`.

**Accuracy,** GitHub's Linux, the same 440 clips, the 25 long ones and the 300 soft ones, through `main/dictation/steps.ts` and the detector:

| | All 440 | Read | Fan | Voices, 10 dB | Voices, 5 dB | Accents | Commands | Long, with pauses | 20 dB softer | 30 dB softer |
|---|---|---|---|---|---|---|---|---|---|---|
| English, 1.12 s, Chord's page | **11.1%** | 5.2 | 7.1 | 8.9 | 16.1 | 13.2 | 14.4 | 11.1 | 12.8 | 18.7 |

- **Better than in sherpa-onnx** (11.8%), most with accents (13.2% against 16.0%), so about what Parakeet has there (13.0%). My guess is the half-second of silence Chord puts first. Not tested by itself.
- **The detector:** speech in all 765 clips, and no word held back. **Noise,** 252 clips: no words at all. It found speech in 30 of them, as before.

**Speed,** with the sound arriving as it does from a microphone, over 30 s. A step has to take less than 1.12 s. *After* is the last word after you let go, over six lengths from 1 to 30 s.

| Computer | Threads | A step, middle / slowest 5% | First words, loaded | After | Processors busy |
|---|---|---|---|---|---|
| Windows x64, AMD EPYC 9V74, 4 logical | 2 | 0.43 / 0.62 s | 1.3 s | 0.5 to 0.8 s | 0.8 |
| | 3 | 0.45 / 0.48 s | 1.2 s | 0.6 to 0.9 s | 1.3 |
| Linux x64, the same | 3 | 0.46 / 0.48 s | 1.2 s | 0.6 to 0.9 s | 1.3 |
| Windows Arm, Cobalt 100, 4 | 2 | 1.23 / 3.8 s: **behind** | 1.9 s | 1.8 to 5.1 s | 1.7 |
| | 3 | 0.79 / 0.90 s | 1.5 s | 1.2 to 1.5 s | 2.1 |
| Windows x64 held to 2 | 1 | 0.71 / 0.78 s | 1.4 s | 1.1 to 1.4 s | 0.6 |
| Windows Arm held to 2 | 2 | 1.43 / 1.57 s: **behind** | 1.9 s | 1.9 to 2.5 s | 1.9 |
| macOS Intel i7-8700B, 4, a virtual machine | 3 | 5 / 12 s: **far behind** | 1.2 s | 1.6 to 13.7 s | 1.5 |
| macOS M1, 3, 7 GB, a virtual machine | 3 | 18 / 23 s: **far behind** | 23 s | 1.3 to 12.9 s | 1.4 |
| MacBook Air M3, 8 GB with 7.4 GB swapped (in Node, no window) | 3 | 0.58 s (middle) | not measured | not measured | 1.5 |

- **The first time,** or a minute after the last: the engine loads as you start to talk. First words after 4.6 to 4.7 s on Windows x64, 5.5 to 5.8 s on Linux, 6.2 to 6.4 s on Arm. What was said meanwhile comes together.
- **Memory** of the page's process on Windows and Linux: 0.9 GB settled, 1.6 to 1.8 GB for a moment as it loads. On the two virtual Macs 1.1 to 1.2 GB.
- **Typing in a window beside it,** a letter every 50 ms: painted after 17 ms with and without it on Windows x64, 14 to 16 ms against 13 to 16 on Linux. Main's loop: no difference on Windows.
- **The split** of the published file: 5.1 s on Linux, 6.2 s on Windows, 5.4 s on Windows Arm, 17.5 s on the Intel Mac, 2.2 s on the M1, 1.3 s on the M3. Before the checks, and without giving way.
- **Not measured:** an old laptop, a real Mac with a window, a person's voice.

**The files** are about 662 MB for the English one: the encoder 653, the decoder 7, the joiner 2.

**Licenses** (texts read, 2026-12-03):
- **English: the NVIDIA Open Model License** of October 2025. Free, for business too, and nothing on what it writes. It ends if you sue someone over the model's patents or copyright, or take out its safety limits. NVIDIA may change it
  *to comply with legal and regulatory requirements*. You cover NVIDIA against claims from your use or distribution. Passed on, it needs its text and a notice with it.
- **3.5: OpenMDW-1.1.** Free to use and pass on with the license and its notices. It ends if you sue over the model's patents or copyright. Nothing on what it writes.

## Other languages

Parakeet has 25 European languages, and none of Japanese, Chinese, Arabic or Hindi. This is from the models' cards, papers and licenses (2026-12-03). **Nothing of it was run here.**

Percent wrong on FLEURS, lower is better. Arabic and Hindi count words, Japanese and Chinese characters, so compare down a column only. Makers' own numbers, but for those marked *o*, which are someone else's.

| Model | Arabic | Hindi | Japanese | Chinese | In Chord's engine | Download | License |
|---|---|---|---|---|---|---|---|
| Nemotron 3.5, 0.6B | 12.0 | 6.8 | 11.5 | 19.3 | Near it, with some new code | 683 MB | OpenMDW-1.1 |
| Qwen3-ASR 0.6B | 25.5 | 19.1 | 8.3 | 2.9 | Runs, probably much slower | 985 MB | Apache-2.0 |
| Whisper medium | 20.4 | 26.8 | 7.1 | 12.1 | About three times small's work | 0.8 GB or more | MIT |
| Haas-ja v1.0 | | | 3.7 | | The nearest of all | 659 MB | Apache-2.0 |
| Parakeet 0.6B ja | | | 5.5 *o* | | Only its simpler decoder | 656 MB | CC BY 4.0 |
| X-ASR zh-en | | | | 5.8, on web recordings | Another encoder, easy decoding | 176 MB | Apache-2.0 |
| FastConformer 115M | 8.2 | | | | Parakeet's family | 132 MB | CC BY 4.0 |
| IndicConformer 600M | | 13.2 *o* | | | Parakeet's family | 659 MB | MIT |

- **What Nemotron 3.5 can't do,** as others report it: in another app's test, 704 of 1,214 clips shorter than a second came back empty. In conversational Hindi the first word was missing in 45% of the clips, and a second of silence in front mostly cured that.
  Its Chinese is far behind models made for it. In English it's worse than Parakeet (above, measured).
- **Left out:** Whisper small (it makes words up in silence), SenseVoice (its license is unclear), and several that are too big.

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

an old laptop · languages other than English · a real microphone · the owner's voice · macOS's prompt after
an update · any cloud service.

The clips and models were on the test computer only, and are deleted. Nothing from them is in the repo.
