# Spike S14: a Widevine player

*2026-10-25 · D4 (ARCHITECTURE.md §16) · prototypes in `spikes/widevine-player/` · re-run: `node spikes/widevine-player/run-linux.mjs`. The spike's CI workflow isn't on main; Windows and macOS were run from a branch.*

**Built 2026-10-25 as Chord Player** (`apps/player`; ARCHITECTURE.md §9). Since then castLabs EVS signs only builds with its own fuses or ones castLabs accepts, so the player keeps `GrantFileProtocolExtraPrivileges` on.

**Result: go, with a window of its own (a) on every OS.** ECS installs the CDM and plays Widevine test streams on Windows, macOS and Linux, up to 4K, with picture-in-picture and fullscreen. The navigation lock held in all 14 cases tested, and the control channel answers in well under a millisecond. Real services need production VMP signing through castLabs' EVS, and some refuse Linux whatever you do.

Gluing the player over Chord's content area (b) works, with a seam per OS (§2). True embedding (c) was rejected.

## The question

S12 kept Chord on stock Electron, because ECS trails Chromium's security fixes by weeks. S14 asks whether the streaming services can still play in Chord, through a **small companion app on ECS** that opens only those services and hands every other link back to Chord. Two things decide it: can it play them on each OS, and how much does it look like part of Chord?

## How it was tested

- **Builds:** the player on ECS 44.9.3+wvcus (Chromium 152); a stand-in for Chord on stock Electron 45.0.0 with a sidebar and content area like Chord's.
- **Content:** Shaka Player with its Widevine demo assets and a no-auth licence proxy: a 768×576 title, and a 4K title in AVC and VP9.
- **Where:** Linux x64 in the E2E container (Xvfb with openbox, and headless Weston); Windows Server 2025 and macOS 26 (Apple silicon) on CI runners. Nothing ran on a desktop someone uses.
- **Probes:** a fresh profile (CDM install, EME, playback, picture-in-picture, fullscreen, memory, CPU); the component updater off; the host scenarios, with real drags injected on Windows and macOS and measured from outside both processes; and a census of each service's pages, without an account.
- **Limits:** VMs without a GPU or display, so HDCP can't be checked. No real service was played.

## 1. Playback

ECS installs the CDM in under 2 seconds and plays every test stream on all three OSes, in software (L3).

| | Windows x64 | macOS arm64 | Linux x64 |
|---|---|---|---|
| CDM install | 0.5 s, Widevine 4.10.3112.0, 23.0 MB | 1.9 s, same version, 20.4 MB | 0.6–0.8 s, same version, 22.0 MB |
| Robustness offered | `SW_SECURE_CRYPTO`, `SW_SECURE_DECODE` (AVC, VP9, AV1) | same | same |
| `HW_SECURE_*`, HEVC, persistent licences | no | no | no |
| 768×576 title | plays, first frame 1.1–1.5 s, 0 dropped | same | same |
| 1080p, AVC and VP9 | plays, 0 dropped | plays, 0 dropped | plays, 0 dropped |
| 4K, AVC and VP9 | plays, 0 dropped | plays, 4 of 156 dropped (AVC) | plays, 1 of 155 dropped (AVC) |
| Video in `capturePage` | yes | yes | yes |
| Picture-in-picture, fullscreen | works | works (fullscreen in its own Space) | works |

- **The session is `SW_SECURE_DECODE` everywhere:** the CDM decodes in software, where most of the CPU goes (§8).
- **Resolution is the licence server's choice.** The test proxy hands out every key to an L3 client, so 4K plays. Real services decide by robustness and VMP status; at L3 browsers typically get 720p or 1080p.

### Which services allow development-signed builds

castLabs: development-signed builds work with "Widevine UAT or servers accepting development clients"; production needs EVS. Linux has no VMP, so its CDM doesn't support it.

- **Without EVS, assume most major services refuse Windows and macOS builds;** with EVS, reports from other ECS apps suggest most play. **On Linux,** several are capped at standard definition and some refuse it.
## 2. Seamlessness

The stand-in is a 900×600 window. The player covers its content area (232 px in from the left, 8 px from the other edges) and is moved three ways: a real drag (Windows, macOS), 100 `setPosition` steps of 16 ms, and 60 `setSize` steps. **Trailing** is time during which the player's rectangle isn't where it should be relative to the stand-in's.

### (a) A window of its own

A frameless window: a 40 px bar in the chord's colors (service name, *Back to Chord*, close) above the service. It works everywhere, Wayland included, and moving, resizing, fullscreen, Spaces and picture-in-picture are the OS's own.

- **Windows:** with Chord's AppUserModelID it joins Chord's taskbar button (one button, two windows).
- **macOS:** a second app with its own Dock icon and Cmd-Tab entry, until packaged. As an accessory app it leaves both, and Mission Control is then the only way back to it except through Chord.
- **Linux:** a separate window; on X11 it can share Chord's `WM_CLASS`, and on Wayland its `app_id` (both inferred).

### (b) Glued over Chord's content area

A borderless window with no taskbar entry (`skipTaskbar`). The host sends its content area's rectangle over the control channel on every `move`, `resize`, `minimize`, `restore`, `hide` and `show`, and asks the player to `moveAbove` when the host is focused.

| (b), measured | Windows | macOS | Linux X11 (openbox) |
|---|---|---|---|
| Real drag | **Under a frame:** off 8 % of the drag, episodes median 0.8 ms, at most 2.6 ms, by up to 8 px. An owned player: 9 %. | **Trails throughout:** Electron sends about 10 `move` events a second, so the player sits still 200–900 ms at a time, up to 64–80 px off, for 83–86 % of the drag. | not measured (no XTest) |
| Host's own `setPosition`, 16 ms steps | 4.7 % of the time off, under a frame | 42–51 % off, episodes median 10–17 ms, p95 81–116 ms | under 2 %, the sampler's own noise |
| Resize | 10–12 % off, p95 3.7–9.7 ms | 26–62 % off, p95 29–109 ms | under 2.5 % |
| Clicking Chord brings it above the player? | **Yes,** unless the player is *owned* by the stand-in, which keeps it above | **Yes, and the player stays behind.** Only a non-activating panel stays above, over every app. | **Yes,** despite `moveAbove`; a transient-window hint keeps it above |
| Focus | Clicking the player makes it the foreground window; the channel says when it has focus | Focusing the player activates the player *app*, and Chord turns inactive. A panel is the exception. | the player takes focus |
| Chord's shortcuts while the player has focus | forwarded in 0.4 ms | forwarded in 0.3–1 ms | forwarded in 0.2–0.3 ms |
| Taskbar, Alt+Tab, Cmd+Tab | off the taskbar; Alt+Tab still lists it unless owned | a second Dock app; as an accessory, neither | skip-taskbar state |
| Fullscreen from the page | fills the display; back in place after | its own Space; back after | fills the screen |
| A hung player (busy 2.5 s) | no effect on Chord's keys | not measured | not measured |

- **What a drag looks like:** on macOS the video visibly lags, and stalls up to 0.9 s and then jumps. On Windows the player is off for at most 3 ms at a time.

**Rejected: (c), a child window.** The player becomes a child of Chord's window, so the OS moves and clips it, and it can't trail. It works only on Windows and X11, and on Windows it fails where it matters: Chord's own popovers, toasts and command bar draw *under* the player; the page gets no keyboard focus; fullscreen fills Chord's window, not the screen; and the two windows' input queues stay attached. macOS needs private APIs, and Wayland can't do it.

### Linux: X11 and Wayland

- **X11 allows (b)**, and a transient-window hint keeps the player above Chord.
- **Wayland allows neither (b) nor (c).** "Wayland deliberately forbids apps from accessing global screen coordinates", and `setPosition` isn't supported. Cross-client embedding doesn't exist. On Wayland the player can only be (a), and it plays everything there (probe passed, including 4K, picture-in-picture and fullscreen).

## 3. Navigation lock

**Only documents are locked:** top-level navigations, popups and frames. A document is what runs code under its own origin. Subresources (CDNs, APIs, licence servers, media) load freely, since they run inside a service's own page, as it chose.

**How** (`apps/player`, `applyLock`):
- `will-navigate` and `will-redirect` stop a page before it leaves, and hand its address to Chord, so the service's page stays as it was.
- `setWindowOpenHandler` opens allowed popups (sign-in) as player windows, and hands the rest to Chord.
- `will-frame-navigate` and `webRequest` block frames from elsewhere. `webRequest` is the backstop for any main-frame request that gets through.
- Downloads and external protocol links are handed to Chord.
- Permissions: only `mediaKeySystem`, `fullscreen` and `pointerLock`, and only for the services' pages.

**Measured** (all three OSes): a link, `target=_blank`, `window.open`, a form POST, `location.assign` or a plain-HTTP link stays on the page and is handed to Chord in 1–5 ms. A 302 redirect and a meta refresh elsewhere are handed to Chord. A frame from elsewhere is blocked. A popup or frame on an allowed host is allowed. Mail links and downloads are handed to Chord.

**The hosts** (`spikes/widevine-player/shared/allowlist.mjs`). A host matches itself and its subdomains, over HTTPS only. Each service gets its own pages and sign-in pages. The census found that, with this list, nothing a service's pages navigated to went to Chord. The usual CAPTCHA and bot-challenge frames are allowed for every service. Identity providers' sign-in pages are allowed as popups, never as frames, since on several services their frames are tracking pixels. Ad and tracking frames are blocked.

**What a lock can't cover:**
- **TV-provider sign-ins** go through the provider's own login page, and there are dozens. Handed to Chord, the sign-in lands in Chord's cookies, not the player's.
- **Checkout and 3-D Secure frames** vary by bank. Billing belongs in Chord.
- **Google sign-in** may refuse the player whatever the list says (blocked inside ECS v40.7).
- **Third-party scripts inside a page** still run in ECS's engine. Whether an ad tier plays with its ad frames blocked is unknown.

**Handing links back to Chord:** over the control channel (the normal path); if Chord isn't running, the player starts Chord's executable with `--single-argument <url>`, through the path Chord already has for links from other apps (`apps/desktop/src/main/os-links.ts`). Not a custom protocol, since any app or page could invoke one.

## 4. Control channel

`packages/player-protocol/src/channel.ts`, measured end to end on all three OSes.

- **Transport:** newline-delimited JSON over a named pipe on Windows, and a Unix socket in a new 0700 folder on macOS and Linux. Lines are capped at 64 KB. Chord is the server and takes one player at a time.
- **Environment:** Chord starts the player with a cleaned environment. With the host's variables as they were, the player's zygote died at once on Linux.
- **Per-launch secret** (256 bits): on macOS and Linux it travels on the player's stdin; on Windows, in the environment, since an Electron main process has no usable stdin there. The player deletes it before it opens any window. It's never on the command line, which any local process can read.
- **Neither side sends it.** Each side answers the other's nonce with an HMAC over both nonces. A wrong secret, a second client, or a client silent for 3 s is dropped.
- **Messages:** Chord → player: `window`, `navigate`, `bounds`, `above`, `play`, `pause`, `mute`, `focus`, `fullscreen`, `close`. Player → Chord: `ready`, `media` (for the Now playing card), `open`, `key` (Chord's shortcuts while the player has focus), `focus`, `fullscreen`. Requests carry an `id`; answers carry `re`.

| Measured | Windows | macOS | Linux (X11; Wayland) |
|---|---|---|---|
| Start to authenticated channel | 96–195 ms | 374–549 ms | 160–209 ms; 172 ms |
| Request round trip, median (p95) | 0.11–0.19 ms (0.25–0.36) | 0.08–0.11 ms (0.21–0.87) | 0.21–0.23 ms (0.36–0.43) |
| `pause` → card says paused | 1.3–3.9 ms | 1.7–3.3 ms | 1.3–2.1 ms |
| `close` → process gone | 110–121 ms | 205–219 ms | 84–90 ms |

Chord's Now playing logic would move into the player unchanged.

## 5. Install and update

| | Windows x64 | macOS arm64 | Linux x64 |
|---|---|---|---|
| ECS download | 158.8 MB | 130.9 MB | 123.4 MB |
| Unpacked | 386.7 MB | 322.9 MB | 296.5 MB |
| Where (per user) | `%LOCALAPPDATA%\Chord\Widevine Player\<version>\` | `~/Library/Application Support/Chord/Widevine Player/<version>/` | `~/.local/share/chord/widevine-player/<version>/` |

The player's own code is a few hundred kilobytes; the download is ECS itself, plus the CDM (20–23 MB) on first run.

**Installing:** from the DRM notice, *Play here with Chord's Widevine player (160 MB)*. Chord downloads, checks, unpacks into a versioned folder, and starts it. No installer, no admin prompt, nothing registered with the OS. Removing it means deleting the folder.

**Checking it:** the release publishes a signed manifest per OS and architecture (version, ECS version, URL, size, SHA-512), signed with the same Ed25519 key as Chord's updates (ARCHITECTURE.md §14.4). Chord refuses a manifest that doesn't verify, then checks the download against the manifest's hash. Windows and macOS builds are code-signed, and macOS notarized.

**Updating:** ECS builds a fraction of Electron's releases, mostly at the start of each month. A scheduled check (`scripts/dev/ecs-lag.mjs`, or Renovate) opens a PR for each new `+wvcus` stable. CI builds, VMP-signs and code-signs it. Chord checks daily, and switches versions when the player is next closed; the old version stays until the new one has started once. **Never more than one ECS major behind:** if ECS has no stable build of a supported Electron major, Chord says the player is out of date rather than run it (S12's rule, in a smaller box).

### EVS (VMP signing) in CI

Production VMP needs a personal EVS account (free). Steps from castLabs' EVS wiki:

1. Sign up with `castlabs_evs.account signup` on your own machine, and store the account name and password as secrets of a protected GitHub environment.
2. In the player's release job, after packaging, with `EVS_NO_ASK=1`: `castlabs_evs.account reauth`, then `castlabs_evs.vmp sign-pkg <folder>` and `verify-pkg <folder>`.
3. **Order matters:** macOS, VMP-sign *before* code signing. Windows, *after*, because anything that touches the executable afterwards breaks the VMP signature.
4. Use the default `streaming` signature (persistent licences are gone from the browser CDM since ECS 42). Linux gets no VMP.
5. **Tokens expire about monthly:** re-run `reauth` from CI each time. EVS has been paused once at Widevine's request, so a release must not depend on it.

Then check the result with castLabs' VMP Lab: `PLATFORM_SOFTWARE_VERIFIED` is what most services need.

## 6. Signing in without Chord's extensions

The player has no extensions, so a password manager's browser extension can't fill its sign-in pages. Sessions last weeks to months, so sign-in happens once per service. Several services sign in with a one-time code instead. The password managers' desktop apps and copy-paste work. Passkeys depend on incomplete WebAuthn support (untested). Chord's extension stack in the player isn't recommended (an engine weeks behind, for one sign-in each). Chord filling the player's page isn't possible: it would be a cross-process injection channel into another engine's renderer.

## 7. Google-free mode

**The player can't be used in Google-free mode.** The first launch fetches the CDM from Google's update endpoint, over plain HTTP. With the component updater off, a fresh profile has no Widevine at all. With it off and a CDM already installed, Windows and macOS lose Widevine too, and Linux keeps playing, though the CDM would never be updated. A running session also calls Google after about a minute. So in Google-free mode Chord shouldn't offer the player. The notice's *Open in…* another browser stays.

## 8. Cost

Idle with the page open and paused, then playing 1080p (AVC), each averaged over 10 s. These are VMs without a GPU, so CPU is higher than on real hardware.

| | Windows x64 | macOS arm64 | Linux x64 |
|---|---|---|---|
| Idle: memory | 259–263 MB private | 653 MB resident | 503 MB PSS |
| Idle: CPU | 0.3 % | 0.8 % | 0.3–0.7 % |
| Playing 1080p: memory | 274–277 MB private | 771 MB resident | 485–532 MB PSS |
| Playing 1080p: CPU | 30–42 % (CDM 15–23 %) | 47 % (CDM 30 %) | 29–32 % (CDM 16–18 %) |

- **Resident sizes overcount** shared pages. Private bytes and PSS are the fair numbers: **about 250–500 MB for a second engine while it's open.** It costs nothing once closed.
- **The player should quit when its last window closes.**

## Recommendation

**Go**, on two conditions the maintainer has to meet first: an EVS account for production VMP (§5), and code signing for Windows and macOS, which Chord needs anyway.

| OS | Ship | Why not the others |
|---|---|---|
| Windows | **(a)**, in Chord's own taskbar group | (b) is good *as an owned window*: a frame of trail, above Chord, out of Alt+Tab. Worth building later. (c) hides Chord's popovers and breaks fullscreen. |
| macOS | **(a)**, a regular app named *Chord Widevine Player* | (b) trails during drags, and Chord either falls behind the player or loses activation. A panel floats over every app and Space. (c) needs private APIs. |
| Linux X11 | **(a)** | (b) works, but shipping it on X11 alone would make Chord behave differently on X11 and Wayland, for the services that work least well on Linux. |
| Linux Wayland | **(a)** | (b) and (c) are impossible by design. |

**Why (a), even though (b) looks better in a screenshot:** it's the same everywhere, Wayland included, with no z-order fights, focus tricks or input coupling, and a person can understand it: *the service opens in Chord's Widevine player*. The seams of (b) show exactly when people look: while dragging, clicking, or switching apps. (a) still gets Chord's colors, *Back to Chord*, the Now playing card, forwarded shortcuts, links back to Chord, and one taskbar group on Windows.

**What to build, in order:**
1. The player app (`apps/player`): the lock, the channel, a Chord-colored bar, spellcheck off, and quit when its last window closes.
2. Release CI: ECS bump PRs, VMP and code signing, signed manifests (the player's own workflows, not yet on the branch this record was checked against).
3. In Chord: *Play in Chord's Widevine player* in the notice; install and update through the signed manifest; hand-off, Now playing and shortcut forwarding over the channel; hidden in Google-free mode.
4. On Linux, label it honestly: some services refuse Linux or cap it at SD.

**If people ask for (b) later:** Windows first, as an owned window following `move` events, with Chord hiding the player whenever it shows something over the content area. macOS only as a non-activating panel, accepting the trail. X11 as a transient window. Never on Wayland.

## Not verified

- **Any real service.** Nothing here signed in to or played a streaming service.- **EVS signing itself**, and whether a signed player reaches `PLATFORM_SOFTWARE_VERIFIED`.
- **Real hardware:** GPU decoding, HDCP (every version reads `output-restricted` on the VMs), high-DPI, several monitors, 120 Hz.
- **A person's drag on Linux X11** (only programmatic moves were measured), macOS Spaces and Mission Control, and Linux and Windows arm64.
- **Desktop Windows 11.** Everything ran on Server 2025 runners at 100 % scale.
- **Passkeys and password managers' desktop autofill** in the player, and whether ad tiers play with their ad frames blocked.
- **How long a Widevine CDM works without updates** (the Google-free Linux case), and Gnome and KDE on Wayland.
