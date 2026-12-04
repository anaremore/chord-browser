# Dictation: notices and licenses

What has to be true before dictation is turned on (`DICTATION_RELEASED`). The texts and pages below were read on 2026-12-03. This isn't legal advice.

Chord **ships** an engine and a speech detector. It ships **no speech model**: the person downloads one from where it's published (#803).

## What Chord ships

| What | License | In Chord now |
|---|---|---|
| [ONNX Runtime](https://onnxruntime.ai/)'s web build, [`onnxruntime-web` 1.31.1](https://registry.npmjs.org/onnxruntime-web/1.31.1) (© Microsoft Corporation), in `out/main/dictation-engine` | MIT, and the licenses of what it's built from | `LICENSES/MIT-onnxruntime.txt`, `LICENSES/onnxruntime-ThirdPartyNotices.txt`, a row in `THIRD-PARTY-NOTICES.md` |
| [Silero VAD](https://github.com/snakers4/silero-vad) v6.0 (`speech.onnx`, © 2020-present Silero Team), in the same folder | [MIT](https://github.com/snakers4/silero-vad/blob/master/LICENSE) | `LICENSES/MIT-silero-vad.txt`, a row in `THIRD-PARTY-NOTICES.md` |

**The condition, MIT** (both):

> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.

It's met: every build ships `LICENSES` in its `licenses` folder (`electron-builder.config.ts`, `extraResources`), and Settings → About links the notices. **Nothing to add for what's shipped.**

- ONNX Runtime's own repository, `github.com/microsoft/onnxruntime`, still answered 404 on 2026-12-03, so the link here is to the package. Dictation ships on the pinned package all the same; look again before each release that touches it (ARCHITECTURE.md D17).
- The sound features and the decoding are Chord's own TypeScript, following the recipe of NVIDIA's [NeMo](https://github.com/NVIDIA/NeMo/blob/main/LICENSE) and the greedy search of [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx/blob/master/LICENSE) (both Apache-2.0). Read in the code's comments: a recipe followed, not lines copied. If any were copied, they'd need Apache-2.0's notice.

## What the person downloads

Two models, each fetched only when asked for, from a converted copy on Hugging Face at a pinned commit (`packages/core/src/speech-models.ts`). Chord then moves the encoder's weights into a file of their own on the person's computer; no weight is changed.

### Parakeet TDT 0.6b v3 (*Writes when you stop*)

- Made by NVIDIA: [model page](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3). [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/legalcode).
- Downloaded: [`csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8`](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8) at `ed5d7456`, converted by the sherpa-onnx project. Its card says `cc-by-4.0`, and: *NVIDIA does not endorse this package.*

**The condition** (Section 3(a)(1)) applies *If You Share the Licensed Material (including in modified form)*. You must:

> retain the following if it is supplied by the Licensor with the Licensed Material: identification of the creator(s) of the Licensed Material and any others designated to receive attribution […]; a copyright notice; a notice that refers to this Public License; a notice that refers to the disclaimer of warranties; a URI or hyperlink to the Licensed Material to the extent reasonably practicable; […] indicate if You modified the Licensed Material and retain an indication of any previous modifications; and […] indicate the Licensed Material is licensed under this Public License, and include the text of, or the URI or hyperlink to, this Public License.

and Section 3(a)(2) lets it be done *in any reasonable manner based on the medium*, such as a link.

Chord doesn't share the model: the person fetches it. Chord credits it all the same (the plan's decision), and would have to if it ever hosted a copy.

### Nemotron Speech Streaming 0.6b (*Shows words as you talk*)

- Made by NVIDIA: [model page](https://huggingface.co/nvidia/nemotron-speech-streaming-en-0.6b). [NVIDIA Open Model License Agreement](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/), *Last Modified: October 24, 2025*.
- Downloaded: [`csukuangfj2/sherpa-onnx-nemotron-speech-streaming-en-0.6b-1120ms-int8-2026-04-25`](https://huggingface.co/csukuangfj2/sherpa-onnx-nemotron-speech-streaming-en-0.6b-1120ms-int8-2026-04-25) at `b0b6bae3`.

**Its conditions, quoted:**

- Accepting it: *By using, reproducing, modifying, distributing, performing or displaying any portion or element of the Model or Derivative Model, or otherwise accepting the terms of this Agreement, you agree to be bound by this Agreement.*
- What it grants: *Models are commercially usable. You are free to create and distribute Derivative Models. NVIDIA does not claim ownership to any outputs generated using the Models or Derivative Models.*
- It ends: *If You institute copyright or patent litigation against any entity (including a cross-claim or counterclaim in a lawsuit) alleging that the Model or a Derivative Model constitutes direct or contributory copyright or patent infringement, then any licenses granted to You under this Agreement for that Model or Derivative Model will terminate as of the date such litigation is filed.*
- It ends: *If You bypass, disable, reduce the efficacy of, or circumvent any technical limitation, safety guardrail or associated safety guardrail hyperparameter, encryption, security, digital rights management, or authentication mechanism (collectively “Guardrail”) contained in the Model without a substantially similar Guardrail appropriate for your use case, your rights under this Agreement will automatically terminate.*
- It can change: *NVIDIA may update this Agreement to comply with legal and regulatory requirements at any time and You agree to either comply with any updated license or cease Your copying, use, and distribution of the Model and any Derivative Model.*
- Use: *Use of the Models under the Agreement must be consistent with NVIDIA’s [Trustworthy AI terms](https://www.nvidia.com/en-us/agreements/trustworthy-ai/terms/).*
- Passing it on: *If you distribute the Model, You must give any other recipients of the Model a copy of this Agreement and include the following attribution notice within a “Notice” text file with such copies: “Licensed by NVIDIA Corporation under the NVIDIA Open Model License”*
- The person covers NVIDIA: *You will indemnify and hold harmless NVIDIA from and against any claim by any third party arising out of or related to your use or distribution of the Model, Derivative Models or outputs.*
- Names: *This Agreement does not grant permission to use the trade names, trademarks, service marks, or product names of NVIDIA, except as required for reasonable and customary use in describing the origin of the Model and reproducing the content of the “Notice” text file.*

**The copy Chord downloads carries neither the agreement nor a Notice file.** At `b0b6bae3` the repository holds the three model files, `tokens.txt`, test sounds and a three-line card that points to NVIDIA's page; no license text, no Notice file, no license tag. **Accepted (2026-12-03):** Chord says the license in its own words, with the link, on the card and in Settings.

**If Chord ever hosts either model** (the plan's second source, a `speech-model-1` release, which isn't built): the NVIDIA one needs a copy of the agreement and a `Notice` file with the exact line above, and Parakeet its attribution, the license's link, and that it was converted.

## What the card, Settings and the notices have to say

Decided in the plan and the approved mocks; the card and Settings' links come with #803.

| Where | Parakeet | Nemotron |
|---|---|---|
| The first-use card, before *Download* | The size, the memory, that it comes from Hugging Face. | The same, and *The model is made by NVIDIA. By downloading it you accept NVIDIA’s license.* with the agreement's link |
| Settings → Assistant → Dictation, the row | | Before its first download, *By downloading it you accept NVIDIA’s license.*; afterwards the link *NVIDIA’s license* |
| The card and Settings, the credit | *Parakeet TDT 0.6b v3 by NVIDIA, CC BY 4.0.* | *Nemotron Speech Streaming 0.6b by NVIDIA. Licensed by NVIDIA Corporation under the NVIDIA Open Model License.* In Settings, then *Chord uses converted copies.* |
| `THIRD-PARTY-NOTICES.md` | The text below | The text below |

**One wording for NVIDIA's (decided 2026-12-03):** *Licensed by NVIDIA Corporation under the NVIDIA Open Model License*, the agreement's own sentence, in Settings and on the card. The line built into Settings still says *by NVIDIA, NVIDIA Open Model License*; the code changes.

One thing still open:

- **Parakeet's line has no link.** A link to its page and to CC BY 4.0 would meet Section 3(a) whoever is held to be sharing it.

## To add to `LICENSES/THIRD-PARTY-NOTICES.md`, with #803

Under *Services*, once a download exists:

```markdown
### Speech models, from Hugging Face

Dictation writes down what you say on your computer, with a speech model you download once, when you say so. Chord ships none. Each comes from a converted copy on [Hugging Face](https://huggingface.co/), at one exact version, and every file is checked against its SHA-256 before it's used.

- **Parakeet TDT 0.6b v3** by NVIDIA ([the model](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Chord uses a converted copy: exported to ONNX and int8 by the sherpa-onnx project ([the copy](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8)), and on your computer the encoder's weights are moved to a file of their own, none of them changed. NVIDIA doesn't endorse the copy or Chord.
- **Nemotron Speech Streaming 0.6b** by NVIDIA ([the model](https://huggingface.co/nvidia/nemotron-speech-streaming-en-0.6b)). Licensed by NVIDIA Corporation under the [NVIDIA Open Model License](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/). Chord uses a converted copy ([the copy](https://huggingface.co/csukuangfj2/sherpa-onnx-nemotron-speech-streaming-en-0.6b-1120ms-int8-2026-04-25)), with the encoder's weights moved to a file of their own on your computer, none of them changed. By downloading it you accept NVIDIA's license.
- What Chord sends: the request for each file, from a session of its own with no cookies. Hugging Face sees your IP address and when you ask. Nothing you say is ever sent.
```
