# S7: Automatic picture-in-picture

**Result: works on Windows, as built** (Electron 45.0.0, Windows 11), in `apps/desktop/src/main/auto-pip.ts` (ARCHITECTURE.md §9). macOS and Linux: E2E in CI only.

| Question | Result |
|---|---|
| Start without a click? | Only with `userGesture`, from an isolated world. |
| Works once the tab is off screen? | Yes; the video keeps drawing: detached, minimized or blurred. |
| *Back to tab* in the PiP window | No event reaches Chord. PiP ends with the video still playing; that's how Chord recognizes it. |
| ✕ | Ends PiP, then Chromium pauses the video. Chord can't stop that, so ✕ means stop. |
| `disablePictureInPicture` | Entering throws; Chord skips those videos. |
| Chromium's automatic PiP; Document PiP | Neither works: automatic PiP never fires when hidden; Document PiP shows no window (#39633). |

## Chord's rules

- **When:** switching tabs or chords, in any window. Not on minimize or on switching apps.
- **Which video:** the largest playing one, at least 200×112, not `disablePictureInPicture`, searched through shadow roots and frames. A **muted** video counts only if the page has made sound since it loaded.
- **Not when:** the page is already in PiP, another tab's video is out, or the setting is off.
- **Back:** returning to the tab, or the PiP glyph in its sidebar row, ends PiP. Never slept or archived while popped out.

## Not verified

macOS and Linux real controls; Wayland placement; EME services (no Widevine, D4).
