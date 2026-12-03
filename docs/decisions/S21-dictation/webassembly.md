# S21: Why the engine is WebAssembly, and not native code

**Status:** chosen (the planner, 2026-12-02), with 10 s pieces. It passes the four tests below, Intel narrowly. This is the
evidence; [plan.md](plan.md) is what's built. Native is the fallback, if real old laptops turn out too slow.

`ARCHITECTURE.md` §1 asks for this question before a native module: can WebAssembly do it? It can.

## What was tried

The same Parakeet model on ONNX Runtime's web build (`onnxruntime-web` 1.31.1, MIT, a 14.8 MB file), with four threads. The sound
features and the decoding are about 130 lines of JavaScript of our own. It ran in Node on the test Mac, and in a sandboxed
Electron 45.6 page in our E2E container.

| Measured | Native | WebAssembly, 4 threads |
|---|---|---|
| 5 s of speech, test Mac | 0.15 s | 0.5 s |
| 14 s of speech, test Mac | 0.37 s | 1.4 s |
| Load, test Mac | 0.9 to 1.3 s | 1.6 s |
| Memory once loaded, test Mac | 0.7 GB | 1.05 GB |
| After 20 pieces of 5 / 10 / 15 / 20 s, test Mac | 1.0 to 1.4 GB | 1.07 / 1.10 / 1.13 / 1.24 GB |
| Its peak, test Mac | 1.3 to 1.4 GB, while working | 1.8 GB, for the two seconds it loads |
| In the page, in the container | not compared | 1.1 GB, flat over 340 pieces of up to 20 s; 1.66 GB at its peak, while loading |

- sherpa-onnx's own WebAssembly build has one thread: 5 s for the 14 s clip. Too slow.
- **Two things memory depends on:** the encoder's weights in a file of their own (2.1 GB without), and
  `disable_prepacking`, which cost no time here. The loading peak is the weights being there twice, once as the page
  read them and once in WebAssembly's memory.
- **Shorter pieces wait less:** 10 s pieces took about half as long as 20 s ones, so the last piece would too. In the native engine's test, 10 s
  pieces had 5.4% word errors on minute-long clips against 5.1% (evidence.md). 10 s was chosen from Intel's numbers below.

## What it would change

| | Native | WebAssembly |
|---|---|---|
| Where it runs | A utility process: full Node, with your access to files and network | A sandboxed page: no Node, no files, no network |
| A flaw in the engine, set off by a crafted model | Has your own access | Stays in the page's sandbox |
| Packaging | Six native packages, signed, checked in each build | One set of files in the app, the same everywhere |
| Flatpak | Left out until one has loaded it | The same as the others |
| Electron's 2 GiB crash | Kept away by pieces of 20 s | Not there: WebAssembly's memory isn't Electron's allocator's (reasoned; 200 pieces were fine) |
| A new Electron | Loaded again in all six builds | A web page, as before |
| Speed | 1.5 to 4 times faster, by machine | |
| Our own code | A few lines | 130 lines of features and decoding, to test and keep |

## The walls, tried

The page's walls are in [plan.md](plan.md#the-engine-page). They were tried in a small Electron 45.6 app in our container (2026-12-02). The page
tries every way out it can, and servers on the same computer count what reaches them: HTTP, TCP, UDP and a name server.

| Walls | What got out |
|---|---|
| None | Requests of most kinds, a WebSocket, WebTransport, WebRTC, three name lookups, `chord://shell`, a file not on the list, the microphone |
| The content policy alone | WebRTC (STUN and TURN), two name lookups, a download, a new window, navigation, a file not on the list, the microphone |
| The session's rules alone (filter, dead proxy, WebRTC, permissions, navigation) | One name lookup, by `dns-prefetch` |
| Both | The same one |
| Both, and Electron's offline switch | The same one |
| **Both, with the engine in a worker** | **Nothing** |

- With both, and in the worker, the engine loaded with four threads and wrote its clip right.
- **Not shown:** not every probe had a control of its own, so this isn't every way out. Slice 1's tests give each one its own, and add `blob:`, `data:` and
  shared workers, WebSocket and WebTransport by name, and the worker with the policy off. `preconnect` made no connection even with no walls, so its probe proves nothing. The clipboard needs focus, which a hidden page
  never has, and Chromium refuses service workers on `chord://`, so those two were refused without our walls as well.
- Only on Linux. The walls are Chromium's and Electron's own, the same on each system (read), and the tests will run on all of them.

## Our own 130 lines

Sound to features (NeMo's log-mel), and the model's output to words (the TDT decoding). They're held to the model's own recipe, and to the native engine's words:

- **Features:** a clip made by a formula, compared number by number with what librosa makes of it. It's an outside reference for the
  model's own recipe. The native engine's library isn't one: it differs from that recipe a little, as test 1 shows.
- **Decoding:** what the model answered at each step of a public-domain clip, recorded. The words must be the ones the native
  engine wrote for that clip. So CI needs no model.
- **The whole thing,** by hand when either changes: the same 452 clips. The code for the app wrote the same words as the
  prototype in all 452, in the real page (measured), so test 1 is its result too.

## The model's files and their license

The encoder is converted: its weights are moved to a file of their own, and no weight is changed. The model is CC BY 4.0, which allows
that and asks us to say so: *Parakeet TDT 0.6b v3 by NVIDIA, CC BY 4.0. Chord uses a converted copy.* It's converted on the
person's own computer, from the published file (plan.md, *Where it comes from*).

## What decides it

### 1. Accuracy: passes, with one set to know about

The same 452 clips through both engines (2026-12-02). Word errors, and a 95% range for the difference from comparing clip by clip:

| Set | Clips | Native | WebAssembly | Difference |
|---|---|---|---|---|
| **All** | 452 | 16.1% | 15.8% | -0.3 (-1.2 to +0.7) |
| Read aloud | 60 | 5.0% | 5.1% | +0.1 (-0.7 to +1.2) |
| A fan-like noise, 5 dB | 60 | 9.0% | 8.9% | -0.1 (-0.9 to +0.8) |
| **Voices behind, 10 dB** | 60 | 13.0% | 14.3% | **+1.2** (-0.9 to +3.7) |
| Voices behind, 5 dB | 60 | 39.4% | 36.7% | -2.7 (-7.6 to +2.1) |
| Accents | 80 | 13.4% | 13.0% | -0.3 (-1.0 to +0.4) |
| Commands | 120 | 20.7% | 21.3% | +0.6 (-2.9 to +4.8) |
| Names, addresses and numbers (synthetic) | 12 | 17.1% | 15.5% | -1.6 (-5.8 to +1.5) |

- The bar was about one point on each set. One is at +1.2, within what chance gives with 60 clips.
- **The words differ in 188 clips, and it's our features and decoding, not WebAssembly.** The same JavaScript around ONNX
  Runtime's native build agrees with WebAssembly on 352 clips, and with sherpa-onnx on 262.
- It wrote nothing for 8 clips, and native for 4. Six variants of the features (the window, the edges, the floor, quiet around the
  clip) moved each set by about a point either way and fixed none. So ours stays as the model defines it, and isn't tuned to these clips.

### 2. Intel and older PCs: passes, narrowly on the oldest

The bar: an ordinary 10 s message is in the box within about 2 s of the end of speech, with four threads on a four-core Intel or AMD PC of
a few years ago. Measured on GitHub's runners (2026-12-02), which are shared virtual machines with four logical processors:

| A 10 s message, middle of 6 to 8 | Native, 1 / 2 / 4 threads | WebAssembly, 1 / 2 / 4 threads |
|---|---|---|
| Windows, AMD EPYC 9V45 | 0.6 / 0.5 / 0.7 s | 2.0 / 1.2 / **1.1 s** |
| Windows, AMD EPYC 9V74 | 1.3 / 0.8 / 1.0 s | 2.8 / 1.6 / **1.6 s** |
| Intel Mac, i7-8700B (2018), calm | 1.9 / 1.2 / 1.1 s | 4.7 / 2.7 / **1.7 s** |
| The same, a little earlier | 2.0 / 1.2 / 1.1 s | 4.9 / 2.5 / **2.0 s** |
| The same, just started, 29 programs wanting its four processors | 2.4 / 1.8 / 2.4 s | 5.2 / 3.7 / **6.0 s** |

- **It's 1.5 to 3 times slower than native on the same machine,** and a busy machine costs it more. Another run on the Intel Mac
  had 12.3 s with four threads, and native 5.5 s. How busy that one was wasn't recorded.
- **What isn't shown:** a real older laptop. Two slow cores would wait longer than 2 s (2.5 to 2.7 s with two threads on the i7).
- **A minute** waited about as long after the last word as a 10 s message, since the earlier pieces are done while you talk:

| A minute, the wait after the last word | Native, 10 / 20 s pieces | WebAssembly, 10 / 20 s pieces |
|---|---|---|
| Windows, EPYC 9V74, 4 threads | 0.9 / 0.9 s | 1.4 / 1.5 s |
| The same, 1 thread | 1.3 / 1.3 s | 2.5 / 4.0 s |
| Intel Mac, 2 threads, busy | 1.1 / 1.7 s | 3.6 / 6.1 s |

- **So pieces of 10 s:** no difference on a fast computer, and nearly half the wait on a slow one. It costs about 0.3 points of
  word errors on long clips (5.4% against 5.1%, measured with the native engine only).
- **Loading:** 2.1 to 2.3 s on Windows, 5 to 12 s on the busy Intel Mac. It loads while you talk, so a first short message waits for what's left of it.
- **More than four threads is slower.** 10 s of speech on the eight-core test Mac, with 2 / 3 / 4 / 6 / 8 threads: 1.8 / 1.3 / 1.0 / 1.6 / 1.5 s (middle of 6, and the
  same order in a second round). The plan takes three, to leave a core free: below.

**Typing while it works,** with the real page and model in Electron 45.6 on two Windows runners with four logical processors (2026-12-02). A letter every 50 ms in a
window of its own, and how long until it was painted; and how late main's own loop ran. Two rounds each, with the page slowed for being hidden and not: no difference, so they're together.

| | 10 s of speech, 2 / 3 / 4 threads | Typing: the slowest 5%, nothing else / writing / loading | Main's loop: the latest 1%, nothing else / writing / loading |
|---|---|---|---|
| AMD EPYC 9V74 | 1.8 to 2.0 / 2.0 to 2.1 / 1.7 to 1.8 s | 19 to 27 / 19 to 29 / 29 to 31 ms | 15 / 15 to 16 / 14 to 15 ms |
| AMD EPYC 7763 | 2.2 to 2.5 / 2.3 / 2.0 s | 23 / 23 to 28 / 31 to 35 ms | 15 / 15 / 15 ms |

- **Two threads or three on four logical processors** (Node, 2026-12-03, 10 s of speech): on an EPYC 9V74 and a Xeon 6975P-C, 1.6 and 1.5 s with two, 1.8 s with three, and the processor had 41 to 45% less to do with two. Those have two real cores. With four real ones it's
  the other way round: on an Arm machine three took about 29% less time than two, and on the i7's four processors two took 2.5 to 2.7 s where four took 1.7 to 2.0.
- **So three stays, on x64 too.** Half the logical processors would change only a computer with exactly four: two threads, not three. That's right for an older laptop with two cores of two threads each. It's wrong for one with four single ones, such as
  Intel's N100 and other cheap new ones, or an i3-8100: those would wait about 40% longer (reckoned from the Arm machine), and they're the slow ones. Node can't tell the two apart. The gain is 0.2 to 0.3 s on 10 s of speech, the loss more than that.
- **No number of threads made typing slower** in any way you'd notice: 12 ms at most, while the model streams through main.
- Two logical processors there are one real core, so three threads are no faster than two. On computers with four real cores they are.
- **It's slower in the page than in Node:** 1.7 to 1.8 s against 1.6 s for the same clip length on the 9V74, and loading is 4.0 to 4.6 s against 2.3 s.

### 3. Memory: the page dies alone

- **Out of memory while loading,** four times, in a container with 900 MB and with 1,500 MB for everything: the page was killed, main was told
  (`render-process-gone`, *killed*), and it and another open page went on.
- **The peak** is 1.8 GB for about two seconds on an 8 GB Mac already using 5 GB of swap. It loaded.
- Not shown: macOS or Windows ending a page for memory. That's the same event in Electron (read).

### 4. The stress test: passes

The shortest to the longest, then 300 pieces of random length up to 20 s, in the sandboxed page: none failed, and memory stayed
between 1,066 and 1,167 MB. Loading took 28 s once in that busy container, so its time limit is now 60 s.
