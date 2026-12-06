# Chord Player: checking the services by hand

Chord Player (ARCHITECTURE.md §9, §16 D4; DESIGN.md §7.14) plays the streaming services Chord's stock Electron can't, in its own window, on castLabs ECS.

Automated:

- **E2E** (`apps/desktop/test/e2e/player.spec.ts`, Linux x64): installs the player from a stand-in release with a test-signed manifest, plays a Widevine test page, controls it from the Now playing card; also Back to Chord, closing, removal, a corrupted download refused, no player in private or Google-free mode.
- **Smoke test** (`apps/player/scripts/smoke.mjs`, every OS in the player workflow).
- **Unit:** the navigation lock (`packages/player-protocol/test/services.test.ts`).

The test licence server accepts any client. Real services also check production VMP signing, your account, OS, and often region and plan; none runs in CI. Check by hand once production VMP is on, before each player release, after an ECS bump to a new Electron major, and when a service is reported broken.

## Before you start

1. **A production-signed player:** the release manifest says `"vmp": "production"`, and CI's *Package* step logged a passing `verify-pkg` (Windows, macOS). Without the EVS secrets, real services refuse ECS's development signature on both (S14 §1).
2. **A Chord that installs it:** a release build with the update key, or a development build pointed at the release with `CHORD_PLAYER_FEED`, `CHORD_PLAYER_DOWNLOADS` and `CHORD_PLAYER_PUBLIC_KEY` (the PEM in `apps/desktop/src/main/update-key.ts`).
3. **An account** per service; Google-free mode off. Note the player's version and ECS build (Settings → General → Chord Player).

Offline signature check of an installed player:

```sh
python3 -m castlabs_evs.vmp verify-pkg --name-hint "Chord Player" "<root>/<version>"
```

`<root>` is `%LOCALAPPDATA%\Chord Player` (Windows) or `~/Library/Application Support/Chord Player` (macOS).

## For each service, on each OS

1. Open the service in Chord: the notice *[Service] won't play in Chord yet*, with **Open in Chord Player** (or **Install Chord Player (about N MB)**).
2. Click it. The player comes forward with the page and the chord's colors. The Chord tab shows *Playing in Chord Player*.
3. Sign in with the service's own form. A browser extension's password manager doesn't run in the player; the desktop app's autofill, copy-paste or an e-mailed code do. Where offered, try a third-party sign-in (a popup of the player's own); note any refusal (S14 §6).
4. Play. Picture and sound right; note the resolution (the provider's stats overlay, if any). Try fullscreen, and picture-in-picture where offered.
5. Switch tabs. The Now playing card shows what plays, with artwork, and *Back to the player*. Pause, Play and Mute on the card reach the player.
6. Follow a link leaving the service (help center, billing). It opens as a tab in Chord; the player stays put.
7. Click **Back to Chord** in the bar. Chord comes forward on the tab.
8. Close the player's window. The tab shows its page again. Open it from the notice: still signed in.

Note anything off, with the OS, the player's version and the service's error code, if any.

## Services

What to expect with production VMP (S14 §1). "Refuses" means its player shows an error. Named by kind, not brand.

| Kind | Sign-in to try | Windows, macOS | Linux | Notes |
|---|---|---|---|---|
| Video, subscription | E-mail and password, or a code | Plays; 1080p at most (no hardware DRM in ECS) | Plays; not guaranteed | Without production VMP: M7121-1331 / E100 |
| Music, subscription | E-mail, code; third-party popups | Plays | Plays | Without production VMP: licence calls 403 |
| Video, profile picker | The provider's own sign-in frame | Plays | Plays, reduced resolution | Error 83: platform verification failed |
| Video, store pages | Sign-in on its own country's domain | Plays | **SD only**, the provider's rule | Store pages outside the player's paths open in Chord |
| Video, TV-provider account | Its sign-in (S14 §3) | Plays (expected) | Not listed | A TV provider's sign-in opens in Chord and won't carry over |
| Music or video, others | Varies | Expected to play | Not documented | Record what you find |

**Ad-supported plans** load ad frames the lock blocks (S14 §3). Whether such a plan plays is unknown: note it.

## Each OS

**Windows 11, in the tab** (Chord 0.8, Chord Player 0.2+)

- Plays where the tab's page would be, corners rounded like the frame's; no second taskbar button, nothing extra in Alt+Tab.
- Drag, snap, maximize or resize Chord: the video stays over the tab, no visible lag. Minimize: it goes, and returns on restore.
- Switch tabs, chords, or open Settings: the video hides and returns on its tab.
- Ctrl+L, Ctrl+T, Peek, a pinned tab's hover preview, an extension's popup, the sidebar sliding over: a still picture stands in until it closes. Protected video may show black.
- Click the video (space pauses), then Ctrl+T, Ctrl+L, Ctrl+W, Ctrl+Tab: Chord does each.
- Fullscreen fills the screen; Esc puts it back over the tab. Closing or navigating the tab away closes the player.
- Two monitors with different scaling: drag across; the video lands over the tab.
- Close the Chord window it plays in while another is open: it goes to a window of its own, still playing.

**Windows 11, a window of its own** (an older Chord Player, or `CHORD_PLAYER_NO_DOCK=1` in development): joins Chord's taskbar button and Alt+Tab, with Windows' own controls and Snap layouts. Not blank after sleep or a display change.

**macOS (Apple silicon and Intel):** *Chord Player* in the Dock and Cmd+Tab. No Gatekeeper prompt (Chord downloads it, so no quarantine flag). Fullscreen gets its own Space. Back to Chord and Back to the player bring the other app forward.

**Linux (X11 and Wayland):** controls drawn in the bar; on Wayland the compositor places the window. On Ubuntu 23.10+, AppArmor blocks user namespaces: Chord offers the player only if `kernel.apparmor_restrict_unprivileged_userns` is 0, so on stock Ubuntu 24.04 check the notice offers only other browsers. Fedora offers and runs it.

## Updates, Google-free mode, removing it

- **Updates:** after a new `player-v*` release, Chord's daily check downloads it; Settings says *Version X starts the next time it opens*. After a player restart, Settings shows the new version and the old folder is gone.
- **A version that won't start** is skipped from then on; the previous one runs. To try it, rename the new version's executable and open the player.
- **Google-free mode** (Settings → Privacy) closes a running player; the notice then offers only other browsers.
- **Remove** (Settings → General → Chord Player): Remove, then *Remove it and its sign-ins?* Its folder goes: Windows `%LOCALAPPDATA%\Chord Player`; macOS `~/Library/Application Support/Chord Player`; Linux `~/.local/share/chord-player`.
