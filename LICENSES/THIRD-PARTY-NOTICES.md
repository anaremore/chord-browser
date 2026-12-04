# Third-party notices

Chord's own source is MIT ([LICENSE](../LICENSE)). It builds on the work and services below. This file travels with every copy of Chord, in its `licenses` folder, next to the license texts it mentions.

## Services

### Safe Browsing by Google

Chord's warnings about suspected phishing, malware and unwanted software come from the [Google Safe Browsing API](https://developers.google.com/safe-browsing) (v5, Local List Mode), used for non-commercial purposes under [Google's terms](https://developers.google.com/safe-browsing/v4/usage-limits) and the [Google APIs Terms of Service](https://developers.google.com/terms).

- Advisory provided by Google: <https://developers.google.com/safe-browsing/v4/advisory>.
- Google works to provide the most accurate and up-to-date information about unsafe web resources, but it can't guarantee that its information is comprehensive and error-free: some risky sites may not be identified, and some safe sites may be identified in error.
- What Chord sends: only when an address's 4-byte hash prefix is on one of the lists kept on your computer does Chord ask Google about that prefix. The address itself is never sent.
- Settings → Privacy turns it off; Google-free mode keeps it off. Builds made without Chord's API key (development, forks) don't include it.

### EasyList and EasyPrivacy

Chord blocks ads and trackers with [EasyList and EasyPrivacy](https://easylist.to/), by the EasyList authors. A copy comes with every build (compiled into `out/main/ad-blocking`), and installed copies fetch fresh ones from easylist.to about every four days.

- What Chord sends: a request for each list, from a session of its own with no cookies. easylist.to (served through Cloudflare from GitHub Pages) sees your IP address and when you ask, as any site would. Nothing about the pages you visit is sent; they're checked against the lists on your computer.
- Settings → Privacy turns blocking off, which also stops the requests. Google-free mode doesn't change it: the lists aren't Google's.

### Speech models, from Hugging Face

Dictation writes down what you say on your computer, with a speech model you download once, when you say so. Chord ships none. Each comes from a converted copy on [Hugging Face](https://huggingface.co/), at one exact version, and every file is checked against its SHA-256 before it's used.

- **Parakeet TDT 0.6b v3** by NVIDIA ([the model](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3)), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Chord uses a converted copy: exported to ONNX and int8 by the sherpa-onnx project ([the copy](https://huggingface.co/csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8)), and on your computer the encoder's weights are moved to a file of their own, none of them changed. NVIDIA doesn't endorse the copy or Chord.
- **Nemotron Speech Streaming 0.6b** by NVIDIA ([the model](https://huggingface.co/nvidia/nemotron-speech-streaming-en-0.6b)). Licensed by NVIDIA Corporation under the [NVIDIA Open Model License](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/). Chord uses a converted copy ([the copy](https://huggingface.co/csukuangfj2/sherpa-onnx-nemotron-speech-streaming-en-0.6b-1120ms-int8-2026-04-25)), with the encoder's weights moved to a file of their own on your computer, none of them changed. By downloading it you accept NVIDIA's license.
- What Chord sends: the request for each file, from a session of its own with no cookies. Hugging Face sees your IP address and when you ask. Nothing you say is ever sent.

## Components

| Component | License | Where |
|---|---|---|
| [Electron](https://www.electronjs.org/) and [Chromium](https://www.chromium.org/) | MIT, and Chromium's own licenses (BSD-3-Clause and others) | Each release's `LICENSE` and `LICENSES.chromium.html`, next to the executable |
| electron-chrome-extensions (the iamEvanYT fork), vendored as `packages/chrome-extensions` | GPL-3.0-only | [GPL-3.0.txt](GPL-3.0.txt); Chord's changes are in its CHORD-CHANGES.md |
| Crest's command bar ranking, adapted in `packages/core/src/rank.ts` | MPL-2.0 | [MPL-2.0.txt](MPL-2.0.txt) |
| [pdf.js](https://mozilla.github.io/pdf.js/), the assistant's PDF reader (`out/main/pdf.js`) | Apache-2.0 | [Apache-2.0.txt](Apache-2.0.txt) |
| [Readability](https://github.com/mozilla/readability) (`@mozilla/readability`, © 2010 Arc90 Inc and Mozilla), reader view's article finder: its source is in `out/main/index.js` and runs in pages' isolated worlds | Apache-2.0 | [Apache-2.0.txt](Apache-2.0.txt) |
| [ONNX Runtime](https://onnxruntime.ai/)'s web build (`onnxruntime-web`, © Microsoft Corporation), the speech engine's page (`out/main/dictation-engine`) | MIT, and the licenses of what it's built from | [MIT-onnxruntime.txt](MIT-onnxruntime.txt), [onnxruntime-ThirdPartyNotices.txt](onnxruntime-ThirdPartyNotices.txt) |
| [Silero VAD](https://github.com/snakers4/silero-vad) v6.0 (`silero_vad_16k_op15.onnx`, © 2020-present Silero Team), which tells whether anyone speaks: `speech.onnx`, in the speech engine's page (`out/main/dictation-engine`) | MIT | [MIT-silero-vad.txt](MIT-silero-vad.txt) |
| [Ghostery's adblocker engine](https://github.com/ghostery/adblocker) (`@ghostery/adblocker` and its `@ghostery/*` and `@remusao/*` packages), in ad blocking's worker (`out/main/ad-blocking.js`) | MPL-2.0; the source of each version is on npm and GitHub | [MPL-2.0.txt](MPL-2.0.txt) |
| [EasyList and EasyPrivacy](https://easylist.to/), the lists ad blocking uses, and the rules and engine Chord compiles from them (`out/main/ad-blocking`) | GPL-3.0 or CC BY-SA 3.0, or any later version ([the lists' licence](https://easylist.to/pages/licence.html)); Chord distributes them under the GPL-3.0 | [GPL-3.0.txt](GPL-3.0.txt) |
| [CSS Tokenizer and CSS Parser Algorithms](https://github.com/csstools/postcss-plugins) (`@csstools/css-tokenizer`, `@csstools/css-parser-algorithms`, © 2022 Romain Menke, Antonio Laguna), the CSS parser Effects' sanitizer uses, in its worker (`out/main/effects.js`) | MIT | [MIT-csstools.txt](MIT-csstools.txt) |
| The [Public Suffix List](https://publicsuffix.org/) (© Mozilla and its contributors), as `tldts` (MIT) bundles it: how Chord's passwords tell one site from another (`out/main/index.js`, `out/main/data.js`) | MPL-2.0 | [MPL-2.0.txt](MPL-2.0.txt) |
| Chromium's password form parser and username vocabulary (`form_data_parser.cc`, `html_based_username_detector.cc` and its vocabulary, `password_manager_constants.h`, `kCardCvcRe`; © The Chromium Authors), transliterated in `packages/core/src/password-parser.ts` and `password-vocabulary.ts`, and with its test cases in `packages/core/test/password-parser.test.ts`; built into the passwords agent (`out/main/passwords/agent.js`) | BSD-3-Clause | [BSD-3-Clause-Chromium.txt](BSD-3-Clause-Chromium.txt) |
| [duckduckgo-autofill](https://github.com/duckduckgo/duckduckgo-autofill)'s credential matchers (`matching-config-source.js`, © 2021 Duck Duck Go, Inc.), in `packages/core/src/password-vocabulary.ts` and the passwords agent. Its labelled test forms are fetched for Chord's tests only (`apps/desktop/test/forms`) and are in neither the repository nor a release | Apache-2.0 | [Apache-2.0.txt](Apache-2.0.txt) |
| [Apple's password-manager-resources](https://github.com/apple/password-manager-resources) (© 2019–2026 Apple Inc.): its password rules parser, transliterated in `packages/core/src/password-rules-parser.ts`, and its `password-rules.json`, `change-password-URLs.json` and `websites-that-append-2fa-to-password.json`, vendored in `packages/core/vendor/apple-password-manager-resources`; how Chord's generator meets a site's rules, where *Change password on the site* goes, and which sites take a one-time code after the password (`out/main`) | MIT | [MIT-Apple-password-manager-resources.txt](MIT-Apple-password-manager-resources.txt) |
| [Onest](https://github.com/googlefonts/onest), Chord's typeface | SIL Open Font License 1.1 | `OFL.txt` beside the fonts |

Other libraries bundled into Chord's own code (React, Motion, lucide-react, zod, immer, dnd-kit, fractional-indexing, uFuzzy, tldts and their dependencies) keep their MIT, ISC or CC0 licenses, listed in `pnpm-lock.yaml`.
