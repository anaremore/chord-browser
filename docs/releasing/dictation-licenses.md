# Dictation: notices and licenses

What has to be true for dictation in release builds (`DICTATION_RELEASED`). Texts read on 2026-12-03. Not legal advice.

Chord **ships** an engine and a speech detector, and **no speech model**: the person downloads one.

## What Chord ships

| What | License | In Chord now |
|---|---|---|
| ONNX Runtime's web build, `onnxruntime-web` 1.31.1 (© Microsoft Corporation), in `out/main/dictation-engine` | MIT, and its components' licenses | `LICENSES/MIT-onnxruntime.txt`, `LICENSES/onnxruntime-ThirdPartyNotices.txt`, a row in `LICENSES/THIRD-PARTY-NOTICES.md` |
| Silero VAD v6.0 (`speech.onnx`, © 2020-present Silero Team), same folder | MIT | `LICENSES/MIT-silero-vad.txt`, a row in `LICENSES/THIRD-PARTY-NOTICES.md` |

**The MIT condition** (both): *The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.*

It's met: every build ships `LICENSES` in its `licenses` folder (`apps/desktop/electron-builder.config.ts`, `extraResources`), and Settings → About links the notices. **Nothing to add for what's shipped.**

- ONNX Runtime's repository answered 404 on 2026-12-03, so the link is to the package. Look again before a release that touches it (ARCHITECTURE.md D17).
- The sound features and decoding are Chord's own TypeScript, following NVIDIA NeMo's recipe and sherpa-onnx's greedy search (both Apache-2.0): a recipe followed, not copied lines. Copied lines would need Apache-2.0's notice.

## What the person downloads

Two models, each fetched only on request, from a converted copy on Hugging Face at a pinned commit (`packages/core/src/speech-models.ts`). Chord moves the encoder's weights into a file of its own; no weight changes.

### Parakeet TDT 0.6b v3 (*Writes when you stop*)

- Made by NVIDIA, under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode). Downloaded: `csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8` at `ed5d7456`. Its card says *NVIDIA does not endorse this package.*
- **The condition** (Section 3(a)(1)), *if You share the Licensed Material, including in modified form*: keep the creator's identification, copyright and license notices, the disclaimer reference, a link where practicable, an indication of modifications, and the CC BY 4.0 text or a link. Section 3(a)(2) allows that *in any reasonable manner based on the medium*.
- Chord doesn't share the model; the person fetches it. Chord credits it anyway, and would have to if it hosted a copy.

### Nemotron Speech Streaming 0.6b (*Shows words as you talk*)

- Made by NVIDIA under the NVIDIA Open Model License Agreement (*Last Modified: October 24, 2025*). Downloaded: `csukuangfj2/sherpa-onnx-nemotron-speech-streaming-en-0.6b-1120ms-int8-2026-04-25` at `b0b6bae3`.
- **Its conditions, in short:**
  - Using, reproducing, modifying or distributing the model binds you to the agreement.
  - Commercial use is allowed; derivative models may be made and distributed; NVIDIA claims no ownership of outputs.
  - Bypassing a technical limitation, guardrail, encryption or authentication ends the licence.
  - NVIDIA may update the agreement, and continued use means accepting it. Use must follow NVIDIA's Trustworthy AI terms.
  - **If you distribute the model**, give recipients the agreement and a `Notice` text file: *Licensed by NVIDIA Corporation under the NVIDIA Open Model License*.
  - You indemnify NVIDIA against third-party claims from your use or distribution. No use of NVIDIA's trade names beyond describing the origin and reproducing the notice.

**The copy Chord downloads carries neither the agreement nor a Notice file** (at `b0b6bae3` it holds the model files, `tokens.txt`, test sounds and a card pointing to NVIDIA's page). **Accepted (2026-12-03):** Chord states the license in its own words, with the link, on the card and in Settings.

**If Chord ever hosts either model** (a `speech-model-1` release, not built): the NVIDIA model needs the agreement and a `Notice` file with that line; Parakeet needs its attribution, the license link, and a note that it was converted.

## What the card, Settings and the notices say

Decided in the plan and approved mocks; checked in the code on 2026-12-03.

| Where | Parakeet | Nemotron |
|---|---|---|
| The first-use card, before *Download* | The size, the memory, that it comes from Hugging Face | The same, plus *By downloading it you accept NVIDIA’s license.* with the agreement's link, and *Licensed by NVIDIA Corporation under the NVIDIA Open Model License* |
| Settings → Assistant → Dictation | | Before the first download, *By downloading it you accept NVIDIA’s license.*; afterwards the link *NVIDIA’s license* |
| Settings → About | *Parakeet TDT 0.6b v3 by NVIDIA, CC BY 4.0.* | *Nemotron Speech Streaming 0.6b: Licensed by NVIDIA Corporation under the NVIDIA Open Model License.* Then *Chord uses converted copies.* |
| `LICENSES/THIRD-PARTY-NOTICES.md`, *Services* | *Speech models, from Hugging Face* | The same |

**The NVIDIA wording (decided 2026-12-03):** *Licensed by NVIDIA Corporation under the NVIDIA Open Model License*, the agreement's own sentence, on the card and in Settings → About.

**Still open:** Parakeet's line has no link. A link to its page and to CC BY 4.0 would meet Section 3(a) whoever is held to be sharing it.
