<p align="center"><img src="apps/desktop/build/icon.png" width="128" height="128" alt=""></p>

# Chord

A calm, colorful, open-source browser built around a vertical sidebar. Tabs live in **chords**: sets of pinned and everyday tabs, each with its own color. A command bar reaches everything. No account, no telemetry, no lock-in.

Windows, macOS, and Linux (X11 and Wayland) are all first-class.

> **Status: preview.** The latest preview is on [chordbrowser.com](https://chordbrowser.com) and [Releases](https://github.com/anaremore/chord-browser/releases), for Windows, macOS and Linux; [RELEASE_NOTES.md](RELEASE_NOTES.md) says what's in each. The Windows builds are signed, and Windows and the AppImage update themselves. See the [roadmap](ROADMAP.md) for what's next.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="site/public/images/chord-dark-2880.webp">
  <img src="site/public/images/chord-light-2880.webp" alt="Chord: a sidebar tinted in the chord's colors, with pinned tabs, a folder and open tabs, beside a Wikipedia article">
</picture>

## What's in it

Everything here works on `main` today and comes with the latest preview.

- **Vertical sidebar:** pinned tabs that remember their home page, other tabs that tidy themselves into an archive, nestable folders, and drag-and-drop everywhere.
- **Chords:** separate sets of tabs, each with its own color theme and, optionally, separate sign-ins. Switch with ⌘/Ctrl+1–9 or a swipe.
- **Command bar** (⌘/Ctrl+T): one place to search open tabs, pinned tabs, history, the archive, and actions.
- **Minimal mode:** collapse the sidebar and Chord shrinks to one slim bar.
- **Split view:** two to four tabs side by side, kept together in the sidebar.
- **Peek and the mini window:** links from pinned tabs open in a Peek over the page, and links from other apps in a small window you can move into a chord.
- **Passwords:** a vault on your computer, locked with a passphrase only you know. It fills and saves sign-ins (two-step ones and Google's, Microsoft's, Okta's and Auth0's included), makes strong passwords for sign-ups, and brings passwords in from other browsers and managers, or takes them out. Never synced.
- **Chrome extensions**, including password managers.
- **Pop-out video:** a playing video floats into picture-in-picture when you switch tabs.
- **Safe Browsing:** a warning before suspected phishing and malware sites and downloads, from Google's lists, checked on your computer. Release builds only (it needs Chord's API key); off in Google-free mode.
- **Security:** a part of a page that its site limits, such as an embedded ad or a mail message, stays limited in new tabs, in Peek and after a relaunch.
- **Assistant** (⌘/Ctrl+E): a side panel for quick conversations, using your own Claude Code or Codex app and subscription. You choose what it can read, from your tabs down to nothing at all; it cites what it read, and never sees your sign-in. It can fill in a form you ask it to, once you've checked each value, and click and type in the tab you're on when you ask, asking first before it acts on a new site and every time before it submits, pays, sends, deletes or leaves the site. Or use a model on your own computer with [Ollama](https://ollama.com), to read the page and help you write; what you ask stays there. Turn it off in Settings and it's gone.
- **Dictation:** talk instead of typing to the assistant: press the microphone beside Send, or hold ⌃⇧D / Ctrl+Shift+D. It's written down on your computer, your voice never leaves it, and nothing is sent until you send it. The first time, Chord asks before it downloads a speech model, once, from Hugging Face: one that shows your words as you talk, in English (about 660 MB), or one that writes when you stop, in English and 24 other European languages (about 670 MB).
- **Agents:** let the AI agents you run (Claude Code, Codex, Antigravity) browse in Chord, in tabs of their own, after you say yes: read, click, type and fill in forms, asking before they act on a new site and every time before a risky step. They read one of your tabs only when you share it, and never see your passwords. Off until you turn it on in Settings → Agents.
- **Links that open an app:** a link to Zoom, Slack or your mail app opens it once you say yes, and Chord says which site asks.
- **Effects:** restyle a site your way, with your own CSS, hidden elements, presets, or styles the assistant writes. Dry/Wet takes them off at once. They're styles only, and never load anything.
- **Developer tools** dock beside the page, as in Chrome, or pop out into a window.
- **Proxies:** one for every chord, or one for a chord of its own (HTTP, HTTPS or SOCKS5, or a configuration file), in place before any page loads.
- **Your data:** export everything to one file, plain text anyone can read ([docs/data-format.md](docs/data-format.md)) or encrypted with a passphrase; bring a file back in, with one Undo; and sync your setup between your computers through a folder you already sync, encrypted with your passphrase.

| | |
|---|---|
| ![The command bar over a page, with open tabs, a site search and suggestions for "wiki"](site/public/images/command-bar-1440.webp) | ![Split view: a Wikipedia article and an MDN page side by side](site/public/images/split-view-1440.webp) |
| **Command bar:** tabs, history, the archive and actions in one place. | **Split view:** pages side by side, one entry in the sidebar. |
| ![The assistant filling in a ticket order in the tab, its card asking: Place the order on example.com? with Allow, Don’t and Show me](site/public/images/assistant-acting-1440.webp) | ![Settings, Appearance: the color scheme and a library of themes for the chord](site/public/images/themes-860.webp) |
| **Assistant:** answers from your tabs, and clicks and types in the one you’re on, asking first. | **Themes:** each chord has its own colors, light or dark. |
| ![The assistant listening, with a question in the message box as it’s being said](site/public/images/dictation-1440.webp) | ![The assistant’s card, Talk instead of typing, asking before it downloads a speech model](site/public/images/dictation-model-1440.webp) |
| **Dictation:** talk instead of typing to the assistant, on your own computer. | **Its speech model:** downloaded once, only when you say so. |

## Try the preview

Download the file for your system from the latest [release](https://github.com/anaremore/chord-browser/releases). `arm64` builds (`aarch64` for the `.rpm`) are for Apple silicon Macs and ARM PCs; `x64` (`amd64` or `x86_64` on Linux) for Intel and AMD.

The Windows builds are signed. The macOS builds aren't yet, so macOS warns you before the first launch; the steps below get you past that. Each release lists the files' SHA-256 checksums in `SHA256SUMS.txt`, and [chordbrowser.com/install](https://chordbrowser.com/install) has these steps too. From 0.2.1, Chord on Windows and the AppImage updates itself: it downloads each new version in the background and installs it when you restart. Earlier versions, macOS, and the `.deb` and `.rpm` only say a new version is out (you can turn that off in Settings → About); download it and install it over the old one. Your tabs and settings stay.

**Windows 10 and 11:** run `Chord-<version>-win-<arch>-setup.exe`. It installs for your account only, with no admin prompt.
- If SmartScreen says *Windows protected your PC*, click **More info**, then **Run anyway**. The installer is signed, but SmartScreen can still warn about a new publisher's first releases.

**macOS:** open `Chord-<version>-mac-<arch>.dmg` and drag Chord to Applications. A signed release just opens. Until then, the first time you open it, macOS says it can't verify Chord. Click **Done**, then:
- **macOS 15 and later:** open **System Settings → Privacy & Security**, scroll to *Security*, click **Open Anyway** next to Chord, and confirm with your password.
- **macOS 14 and earlier:** Control-click Chord in Applications, choose **Open**, then **Open** again.
- After an update, macOS may ask whether Chord can use *Chord Safe Storage* in your keychain (it encrypts your cookies). Click **Always Allow**. Until you answer, Chord shows its window but can't load pages, so if pages stay blank after an update, look for that prompt behind the window. The first signed release asks once more; after that, updates don't ask.

**Linux:**
- **Debian and Ubuntu:** `sudo apt install ./Chord-<version>-linux-<arch>.deb`. The package sets up the browser sandbox, including on Ubuntu 23.10 and later.
- **Fedora, RHEL and derivatives:** `sudo dnf install ./Chord-<version>-linux-<arch>.rpm`.
- **AppImage:** `chmod +x Chord-<version>-linux-<arch>.AppImage`, then run it. Chord never runs without its sandbox, which needs unprivileged user namespaces. Ubuntu 23.10 and later block those for apps without an AppArmor profile, so use the `.deb` there.

**Linux package repositories (coming soon).** These repositories aren't live yet, so the commands below don't work today; use the `.deb` or `.rpm` above. Once they are, `apt upgrade` and `dnf upgrade` keep Chord up to date, and a `.deb` or `.rpm` you installed by hand moves over by itself.

- **Debian and Ubuntu:**
  ```sh
  curl -fsSL https://dl.cloudsmith.io/public/chord-browser/chord/gpg.key | sudo gpg --dearmor -o /usr/share/keyrings/chord-archive-keyring.gpg
  echo "deb [signed-by=/usr/share/keyrings/chord-archive-keyring.gpg] https://dl.cloudsmith.io/public/chord-browser/chord/deb/any-distro any-version main" | sudo tee /etc/apt/sources.list.d/chord.list
  sudo apt update && sudo apt install chord
  ```
- **Fedora and RHEL:**
  ```sh
  sudo tee /etc/yum.repos.d/chord.repo <<'EOF'
  [chord]
  name=Chord
  baseurl=https://dl.cloudsmith.io/public/chord-browser/chord/rpm/any-distro/any-version/$basearch
  enabled=1
  gpgcheck=1
  repo_gpgcheck=1
  gpgkey=https://dl.cloudsmith.io/public/chord-browser/chord/gpg.key
  EOF
  sudo dnf install chord
  ```
- The repositories are signed. The key's fingerprint will be listed here when they go live.

**Flatpak (coming soon).** Chord isn't on Flathub yet. To build the Flatpak from source yourself, see [docs/releasing/flathub.md](docs/releasing/flathub.md#build-it-yourself).

To try a build without touching your everyday profile, start it with `--user-data-dir=<folder>`, as you would Chrome.

**Make Chord your default browser:** Settings → General → **Make default**. On Windows this opens Windows Settings at Chord's entry: Windows doesn't let apps make themselves the default. On macOS, the system asks you to confirm.

**Where your data lives:**

| OS | Profile folder |
|---|---|
| Windows | `%LOCALAPPDATA%\Chord\User Data` |
| macOS | `~/Library/Application Support/Chord` |
| Linux | `~/.config/Chord` |
| Linux (Flatpak) | `~/.var/app/io.github.anaremore.chord-browser/config/Chord` |

Deleting that folder resets Chord. To uninstall, use Windows' *Installed apps*, drag Chord to the Trash on macOS, or run `sudo apt remove chord` (Debian, Ubuntu) or `sudo dnf remove chord` (Fedora, RHEL).

## Documents

- [ARCHITECTURE.md](ARCHITECTURE.md): how Chord is built, and why.
- [DESIGN.md](DESIGN.md): principles, design tokens, motion, components, and key flows.
- [ROADMAP.md](ROADMAP.md): phases and milestones.
- [docs/releasing/](docs/releasing/patch-runbook.md): the 72-hour security-patch runbook, [Flathub](docs/releasing/flathub.md), and the [apt and dnf repositories](docs/releasing/linux-repos.md).

## Building from source

Requires Node.js 24 and pnpm 10.

```sh
pnpm install
pnpm dev
```

To build an installer for your own OS and architecture (written to `apps/desktop/release/`), then smoke-test it:

```sh
pnpm --filter @chord/desktop package
pnpm --filter @chord/desktop test:packaged
```

`package:dir` skips the installer and builds only the app folder.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md). Please report security issues privately, as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE). One file, the command bar's ranking (`packages/core/src/rank.ts`), is adapted from [Crest](https://github.com/pauljoda/Crest) and stays under the [Mozilla Public License 2.0](LICENSES/MPL-2.0.txt).

Release builds include [electron-chrome-extensions](packages/chrome-extensions) for Chrome extension support. That library is GPL-3.0, so Chord's release builds are distributed under the [GPL-3.0](LICENSES/GPL-3.0.txt), with the source at each release's tag. Chord's own source stays MIT.

Dictation runs its speech model with [ONNX Runtime](https://onnxruntime.ai/) and tells speech from noise with [Silero VAD](https://github.com/snakers4/silero-vad), both under the MIT License ([ONNX Runtime](LICENSES/MIT-onnxruntime.txt) and [what it's built from](LICENSES/onnxruntime-ThirdPartyNotices.txt), [Silero](LICENSES/MIT-silero-vad.txt)). Chord ships no speech model: the one you download is NVIDIA's, [Parakeet TDT 0.6b v3](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/), or [Nemotron Speech Streaming 0.6b](https://huggingface.co/nvidia/nemotron-speech-streaming-en-0.6b). Licensed by NVIDIA Corporation under the [NVIDIA Open Model License](https://www.nvidia.com/en-us/agreements/enterprise-software/nvidia-open-model-license/). Chord uses converted copies.

The assistant reads PDFs with Mozilla's [pdf.js](https://github.com/mozilla/pdf.js) (`pdfjs-dist`), and reader view finds articles with Mozilla's [Readability](https://github.com/mozilla/readability) (`@mozilla/readability`), both under the [Apache License 2.0](LICENSES/Apache-2.0.txt). Effects check stylesheets with the CSS Tokenizer and CSS Parser Algorithms from [csstools](https://github.com/csstools/postcss-plugins), under the [MIT License](LICENSES/MIT-csstools.txt). Ad blocking uses [Ghostery's adblocker engine](https://github.com/ghostery/adblocker), under the [Mozilla Public License 2.0](LICENSES/MPL-2.0.txt), and [EasyList and EasyPrivacy](https://easylist.to/) (`apps/desktop/build/ad-blocking`), which Chord distributes under the [GPL-3.0](LICENSES/GPL-3.0.txt). Every build ships the files in [LICENSES](LICENSES) in its `licenses` resources folder.
