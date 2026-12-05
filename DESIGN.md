# Chord — Design

Status: **draft for review** · Last updated 2026-10-22 · Companion: [ARCHITECTURE.md](ARCHITECTURE.md)

This document is the bar every UI change is reviewed against. Values here become code in `packages/tokens`. Components never hardcode a color, size, radius, duration, or spring. If something you need isn't here, add a token, don't hardcode it.

---

## Contents

1. [Principles](#1-principles)
2. [Identity and voice](#2-identity-and-voice)
3. [Layout anatomy](#3-layout-anatomy)
4. [Tokens](#4-tokens)
5. [Chord themes](#5-chord-themes)
6. [Motion](#6-motion)
7. [Components](#7-components)
8. [Key flows](#8-key-flows)
9. [Empty states and copy](#9-empty-states-and-copy)
10. [Accessibility](#10-accessibility)
11. [Platform adaptations](#11-platform-adaptations)
12. [Design QA](#12-design-qa)
13. [Open design questions](#13-open-design-questions)
14. [Keyboard shortcuts](#14-keyboard-shortcuts)

---

## 1. Principles

Each principle has a test, so reviews can say "this fails principle 3" instead of "this feels off".

| # | Principle | In practice | Test |
|---|---|---|---|
| 1 | **Content first** | Chrome recedes. Web pages get the most space; the sidebar is the only persistent chrome, and it can hide. | At the default window size the page gets ≥ 80% of the window width. No chrome element animates while you're reading. |
| 2 | **Every interaction has a response** | Nothing snaps, pops, or jumps. Hover, press, drag, open, close, and arrive each get feedback within one frame and motion that explains what happened. | Record the interaction at 120 fps: no frame where an element teleports. |
| 3 | **Personality without noise** | Color, texture, and playfulness live in the sidebar, the chord themes, and transitions. Never in the page, never in your way. | Remove the moment of delight: does the task get slower? Then it was in the way. |
| 4 | **Fast is a feature** | Motion is for continuity, never for waiting. Typing never animates results. | Any animation that delays the user's next possible action is a bug. |
| 5 | **Native where it counts** | Window controls, menus, shortcuts, scrolling, and text rendering follow the platform. Chord's own personality lives in the space between. | A Windows user never hunts for the close button; a Mac user never sees Ctrl. |
| 6 | **Forgiving** | Every destructive action can be undone from a toast, and recovered later from the archive or Recently deleted. | No confirm dialogs for anything undoable. |
| 7 | **Keyboard is first-class** | Everything you can click, you can do from the keyboard and find in the command bar. | Complete every flow in §8 without a pointer. |

---

## 2. Identity and voice

**Name.** A *chord* is several notes played together. Inside Chord, each set of tabs is itself a chord: the tabs are the notes, and they play together with their own color. The identity stays musical but quiet. No music-note clip art.

**Mark.** Three rounded notes of different lengths, stacked and stepped like a chord on a staff and like tabs in a sidebar. Each note is one *Dusk* hue (Lilac, Rose, Coral), and each overlaps the one above through a cutout in the body's color. They sit on a pale body that runs from lilac-white to peach, so the colors carry the icon at any size. The sources are SVGs in `apps/desktop/build/` (ARCHITECTURE.md §15.1). The welcome card (§8.1) draws the same notes from the same numbers (`Onboarding.tsx`, `Mark`): the icon's geometry, gradients and shadows, with the cutouts in the card's color. It must not resemble Arc's arch, and it uses no Arc color pairings. Still to do: a monochrome version for menus and tray, and an Icon Composer `.icon` with layered glass for macOS 26 (electron-builder supports this).

**Signature motion.** On first launch the three bars land one after another (60 ms stagger, `bouncy` spring), like a chord being struck. That is the only place the logo animates.

**Voice.**
- Friendly, plain, brief. Sentence case everywhere. Verbs on buttons ("Make it the default", not "OK").
- Talk about outcomes, not mechanisms. Say "Keep sign-ins separate", not "isolated session partition". Say "unpinned tabs" in the interface (the word "Today" left it in 0.13.0). Say "Archive", not "history of closed tabs".
- Never blame. Say "That page couldn't load", not "You entered an invalid URL".
- A wink is welcome in empty states and onboarding. Everywhere else, be clear.

**Words we use:** chord (a set of tabs with its own color; lowercase in running text, so the app stays "Chord") · Pinned · unpinned tabs · Folder · Archive · Split · Peek · Mini window.
**Words we avoid:** space and workspace (we say *chord*), session, profile (except in Settings → Advanced), tab group, incognito (we say *private window*), AI (we say *the assistant*). The assistant has no name: in the interface it is its icon, and where a word can't be avoided (Settings, a tooltip, a screen reader) it is *Assistant*. Copy drops the subject where it can: *Ask anything*, *Couldn’t answer.*, not *Ask the assistant*.

---

## 3. Layout anatomy

### 3.1 Window

```
macOS                                            Windows / Linux
┌──────────────┬──────────────────────────────┐  ┌──────────────┬──────────────────────────────┐
│ ● ● ●   ‹ › ⟳│                              │  │ ≡   ‹ › ⟳    │ 🔒 example.com · Title  ─ ▢ ✕│ ← 40 px strip (WCO)
│ ┌──────────┐ │ ╭──────────────────────────╮ │  │ ┌──────────┐ │ ╭──────────────────────────╮ │
│ │example.com│ │ │                          │ │  │ │example.com│ │ │                          │ │
│ └──────────┘ │ │                          │ │  │ └──────────┘ │ │                          │ │
│ ✦ Personal   │ │        web page          │ │  │ ✦ Personal   │ │        web page          │ │
│ ▸ Reading    │ │   (rounded, inset 4 px,  │ │  │ ▸ Reading    │ │                          │ │
│ ◉ Mail       │ │    soft shadow)          │ │  │ ◉ Mail       │ │                          │ │
│ ── Clear ──  │ │                          │ │  │ ── Clear ──  │ │                          │ │
│ + New tab    │ │                          │ │  │ + New tab    │ │                          │ │
│ ◉ Docs       │ │                          │ │  │ ◉ Docs       │ │                          │ │
│              │ │                          │ │  │              │ │                          │ │
│ ▣ ⤓   • ● • +│ ╰──────────────────────────╯ │  │ ▣ ⤓   • ● • +│ ╰──────────────────────────╯ │
└──────────────┴──────────────────────────────┘  └──────────────┴──────────────────────────────┘
  sidebar 248      frame inset: 4 top/right/bottom   frame top = strip bottom; inset 4 right/bottom
```

- **Sidebar:** default 248 px, resizable 200–400. It snaps to 248 with a gentle detent when you drag within 8 px of it. It sits directly on the window material (vibrancy, Mica, or solid) with the chord tint over it.
- **Content frame:** a 4 px bezel (`frame-inset`) from the window edges, as thin as it can be while the rounded corners still read. Its radius is the platform `radius-frame` token, with `shadow-frame` and a 1 px hairline. The shell draws the shadow and hairline; the web view sits inside.
- **Back, Forward and Reload on Windows and Linux** *(2026-11-12)*: at the sidebar header's right edge, beside the top strip's address, with the gap between them and ◧ part of the drag region. Settings → Appearance → *Keep Back, Forward and Reload beside the address* (on by default; `settings.navButtonsByAddress`) puts them back beside ◧, as drawn above. On: hiding the sidebar moves them to the bar's start, and a peek shows them at the header's end again. Off: they stay put through both, as §3.3 and §6.5 describe. macOS always has them at the header's end.
- **Top strip (Windows and Linux only):** 40 px, needed for native caption buttons via Window Controls Overlay (and Snap Layouts on Windows 11). It is not wasted space: it shows site identity and page actions, and it's the window drag region. On Linux the caption buttons can be on the left; the layout reads `env(titlebar-area-x/width)` and the sidebar header makes room.
- **Assistant panel (when open):** a second frame to the right of the content frame. Default 380 px, range 320–560, separated by an 8 px gap. It is a calm neutral surface, not tinted: chat is for reading.

### 3.2 Sidebar, top to bottom

| Row | Height | Contents |
|---|---|---|
| Header | 40 | macOS: traffic lights (≈ 68 px reserved, `trafficLightPosition` centered in the row) then back/forward/reload. Windows/Linux: app menu ≡ (native menu) then back/forward/reload. |
| URL pill | 36 | Site-info icon + registrable domain (full URL on hover). Click or ⌘L edits the address **in place**: the pill becomes a text field with the URL selected, and results drop down beneath it (§7.3). Hover reveals copy link · page actions. *(2026-10-24:)* On macOS with the sidebar docked, reader view's button (§7.11) sits just right of the pill while the page reads as an article; with a top strip (Windows, Linux) or the minimal bar, it's there instead. *(2026-10-25:)* Effects' button (§7.15) sits after it while the site has Effects. |
| Chord header | 28 | Chord icon (16) + name (`text-label`). Hover shows the ⋯ menu (Edit theme, Rename, Keep sign-ins separate, Delete). |
| Pinned | 32 / row | Pinned tabs and folders, nestable; indent 12 px per level, visually capped at 4 levels. *(2026-11-15:)* Grows with its rows up to about half the chord's pane (`share-pinned-max`, down to whole rows), then scrolls on its own, with a thin scrollbar as Today's; while there's more below, its lower edge fades out over `size-pinned-fade` (14 px), a hard edge with reduce transparency. Below the cap it's as it was. Today keeps the rest. Each chord's Pinned and Today stay where you scrolled them while Chord runs. |
| Favorites | 40 + 8 | *(As built, M1.2.)* Tiles, in a wrapping grid, each a site's icon on an `item-hover` square (`radius-md`). The one for the tab you're on is raised. A tile switches to this chord's tab on that site, or opens it in Today. Drag a tab onto the row to add it; right-click to remove. *(2026-11-09:)* A Favorite is one chord's own or in every chord: a new one is the chord's you added it in, and right-click offers *Only in {chord}* · *In every chord*. A chord's row is the shared ones and its own, in one order. Deleting a chord takes its own (Undo brings them back). *(2026-10-24:)* A tile whose tab makes sound wears a small speaker on its corner (`volume-x` while muted); its row mutes it. |
| Today divider | 24 | Hairline + "Clear" (`text-micro`), which appears on hover or focus and archives all Today tabs. |
| New tab | 32 | "+ New tab", muted. Same as ⌘T. |
| Today | 32 / row | New tabs arrive at the top. |
| (flex) | — | Toasts stack here, above the footer. |
| Presenting | 44 | *(Built 2026-10-24, §7.13.)* Only while presenting mode is on, with Turn off. |
| Now playing | 36 or 84, + 28 a row | *(Built 2026-10-24, §7.10.)* Only for media you left playing (or played from the card) in a tab the window isn't showing, or paused there in the last minute. More than one: a row each for up to two more. |
| Extensions shelf | 32 | Only when the chord's profile has extensions: pinned extensions' buttons (16 px icons in 28 px hit areas, with badges and tooltips), then the puzzle piece, which lists every extension with a pin toggle. A popup opens beside its button. Hidden when Settings puts extension buttons in the title bar. Right-click a button: the extension's items, Options, Unpin, Remove (with Undo), Manage in Settings. |
| Footer | 44 | Archive · Downloads on the left; chord switcher in the center (icons 20 px; active one in a pill; scrolls with fade edges past ~6); + New chord on the right. |

### 3.3 Sidebar collapsed: minimal mode

Every sidebar feature folds away. What remains is one 40 px bar with the basics, like Dia, so the browser all but disappears.

```
macOS
┌──────────────────────────────────────────────────────────────────────────────┐
│ ● ● ●  ◧  ‹ › ⟳   youtube.com / I Can't Believe What I Saw in Paris…         ◫ │ ← 40 px bar, chord-tinted
│ ╭──────────────────────────────────────────────────────────────────────────╮ │
│ │                                web page                                  │ │
Windows / Linux
│ ◧  ‹ › ⟳   youtube.com / I Can't Believe What I Saw in Paris…        ◫   ─ ▢ ✕ │
│ ╭──────────────────────────────────────────────────────────────────────────╮ │
```

| Element (left → right) | Behavior |
|---|---|
| Sidebar toggle ◧ | Click or the toggle shortcut (§13) docks the sidebar again. Hovering the toggle for 300 ms, or pointing at the left window edge, *peeks* the sidebar over the page without docking it. *(Built 2026-10-25:)* Settings → Appearance → *Show the sidebar when you point at the window's edge* turns both on. It's off by default (the maintainer's call, 2026-10-25): then only a click or the shortcut brings the sidebar back. |
| Back · Forward · Reload | As in the sidebar header. Unavailable buttons sit at 40% opacity rather than disappearing, so nothing shifts. |
| Address field | `domain / title`: domain in `fg`, the slash and title in `fg-muted`, one line, truncated at the end. Click or ⌘L and the field *grows into* the command bar in place (shared-element morph), with the URL selected. Hover shows the site-info icon. |
| Speaker | *(Built 2026-10-24.)* Only while the tab on screen makes sound: the row's speaker (§7.2), which the hidden sidebar can't show. Click mutes or unmutes the tab. |
| Presenting | *(Built 2026-10-24.)* Only while presenting mode is on: a chip that turns it off (§7.13), standing in for the sidebar's card. |
| Reader view | *(Built 2026-10-24.)* Only while the page reads as an article, or shows in reader view: a book, pressed while it's open (§7.11). It sits right after the address, before the speaker; the Windows and Linux top strip has it there too with the sidebar docked. |
| Effects | *(Built 2026-10-25.)* Only while the site has Effects: their button (§7.15), raised while they're wet. It sits after reader view's book. |
| Drag region | Everything not interactive drags the window. Double-click follows the platform (maximize on Windows/Linux; the macOS title-bar preference). |
| Downloads | Present only while a download is active or just finished. |
| Extension actions | Only the puzzle piece, which lists every extension, so popups stay one click away while the header stays clean. With Settings → Extensions → "Show extension buttons: In the title bar", the pinned buttons sit here too: before ⋯ on Windows/Linux, and in the sidebar's header row on macOS (its title bar) while the sidebar is docked. |
| Assistant | The assistant's icon (two speech bubbles, `◫` in the diagrams) and nothing else, when the assistant is on; absent otherwise. It has no name: the tooltip and accessible name say *Assistant*. The same icon marks the assistant everywhere: Settings, the command bar, and tabs it read. ✦ stays Chord's own mark and the first chord's icon. |
| Window controls | Windows/Linux caption buttons (WCO). On macOS the traffic lights sit at the far left instead. |

- **The peek is the sidebar itself.** *(Built 2026-10-25, reworked the same day.)* It slides in over the page exactly where it sits when docked, full height, with its header row (toggle, back, forward, reload) and URL pill. Those land exactly over the bar's own, which sit where the sidebar header had them, so nothing shows twice. It wears the window's tint (sized to the window, so it runs on into the bar) and grain on a solid surface, since over the page nothing shows through it, with `shadow-popover` along its edge. It never docks on hover, which would resize the page whenever the pointer brushed the edge; clicking its ◧ docks it. *(Before the rework it floated on a card below the bar, without the header and the URL pill; the maintainer preferred the real sidebar.)*
- **The bar carries the chord's tint and grain** (same generator), so you always know which chord you're in without one extra element.
- Horizontal swipes on the bar switch chords exactly as on the sidebar: the tint crossfades and the address field updates.
- **Nothing becomes unreachable when collapsed:**
  - Tabs, pinned tabs, chords, the archive, and actions are all in the command bar (⌘T).
  - Chords also respond to ⌘1–9 and to swiping the bar.
  - Ctrl+Tab cycles recently used tabs.
  - Undo toasts appear at the frame's bottom-left.
- **The content frame keeps its 4 px bezel and rounded corners.** It's the one piece of identity that never folds away.
- In OS fullscreen the bar slides away too and returns when you point at the top edge.
- Collapsed or docked is remembered per window.

### 3.4 More windows, and private windows

- **⌘N** opens a window on the chord you're in, cascaded from the one you were in, with the command bar open. Every window lists the chord's tabs, and each shows its own. A tab shows in one window at a time: clicking one that another window is showing brings it to you, and that window goes back to the tab it used before.
- **⌘⇧N** opens a private window. It has a single chord of its own, named "Private" and marked with an eye-off glyph where the chord's icon goes. Its colors are quiet graphite, always dark, whatever the color scheme.
  - Its switcher shows only that chord. There's no New chord, no Archive button, no Pinned section, and no extensions shelf.
  - Its empty state says: "This window is private. Chord won't remember the sites you visit in this window. Files you download are kept."
  - Closing it forgets everything at once, with no confirmation.

---

## 4. Tokens

### 4.1 Architecture and enforcement

```
packages/tokens/src/
  primitives.ts    raw scales (spacing, radii, neutral ramp, type sizes, springs)
  semantic.ts      roles: color.sidebar.fg, radius.row, motion.overlay, …
  platform.ts      per-OS overrides (radius.frame, size.strip, font smoothing)
  theme.ts         createChordTheme(): user input → semantic color roles (§5)
build → tokens.css  :root, [data-platform], [data-appearance] custom properties
       tokens.ts    typed exports for JS-driven motion and canvas drawing
       docs/tokens.md  generated reference table
```

- **Three tiers.** *Primitives* are never used in components. *Semantic* roles are what components use. *Component* tokens exist only when a component genuinely needs its own knob.
- **Styling** is CSS Modules plus custom properties. No runtime CSS-in-JS on hot paths.
- **Lint.** stylelint 17 built-ins, with `overrides` exempting `packages/tokens`:
  - `color-no-hex`
  - `color-named: never`
  - `function-disallowed-list` (rgb, hsl, oklch)
  - `unit-disallowed-list: ["px", "ms", "s"]`
  - `declaration-property-value-allowed-list` for shadows and z-index
- A custom lint rule `chord/no-raw-motion` (not written yet; it would be an Oxlint JS plugin) rejects numeric literals in Motion `transition` props; they must come from `motion.*` tokens.
- Debug builds have a **4 px grid overlay** toggle (⌘⌥G).

### 4.2 Typography

**Typeface: Onest** (SIL OFL, variable weight 100–900, has tabular figures).

Why Onest:
- It's warm and slightly playful without being childish, and its large x-height (0.527 em) reads well at the 12–13 px sizes the sidebar lives at.
- It's actively maintained and covers Latin and Cyrillic.
- It doesn't carry another product's identity the way Inter or Geist now do.
- Runner-up: Geist (x-height 0.530).

Bundling: one variable `woff2`, preloaded. `font-display: block` is safe because the font is local, so there's no flash. Page titles in other scripts fall back to the system UI font automatically.

| Token | Size / line | Weight | Tracking | Use |
|---|---|---|---|---|
| `text-micro` | 11 / 16 | 500 | +0.01 em | keycaps, badges, the divider's "Clear", footer labels |
| `text-small` | 12 / 16 | 450 | 0 | secondary lines, toasts, URLs in results |
| `text-body` | 13 / 20 | 450 | 0 | sidebar rows, menus, settings, assistant messages |
| `text-label` | 13 / 20 | 600 | 0 | Chord name, buttons, active row |
| `text-title` | 15 / 20 | 600 | −0.005 em | dialog and card titles, preview titles |
| `text-input` | 18 / 24 | 450 | −0.01 em | command bar input |
| `text-heading` | 24 / 32 | 600 | −0.015 em | onboarding steps, empty-state titles |
| `text-display` | 36 / 44 | 650 | −0.02 em | first-run welcome only |

- Numbers that change (counts, times, download progress) use `font-variant-numeric: tabular-nums`.
- Weights 450 and 650 rely on the variable axis; they render crisper than 400 and 700 on Windows' grayscale antialiasing.

**Reading scale** (reader view, §7.11; `packages/tokens/src/reader.ts`): six body sizes, 15, 17, 19, 21, 24 and 28 px (19 to start, between Safari's and Firefox's). Each has its title (1.75×, 650), h2 (1.35×, 650), h3 (1.15×, 600), h4 (600), body (450), captions (0.85×) and code (0.9×), every line height on the 4 px grid (about 1.6× for body text), and a paragraph gap of about one em. Line widths, in ems of the body: narrow 30, medium 36, wide 44 (about 60, 70 and 85 characters). Fonts: Onest, or the computer's reading serif (Charter on macOS, Sitka on Windows, the desktop's serif on Linux), so no second typeface ships; code in the computer's monospace.

### 4.3 Spacing and sizing (4 px grid)

| Spacing | `space-1` | `space-2` | `space-3` | `space-4` | `space-5` | `space-6` | `space-8` | `space-10` | `space-12` | `space-16` |
|---|---|---|---|---|---|---|---|---|---|---|
| px | 4 | 8 | 12 | 16 | 20 | 24 | 32 | 40 | 48 | 64 |

| Size token | Value | Size token | Value |
|---|---|---|---|
| `size-row` | 32 | `size-icon-sm` / `size-icon` / `size-icon-lg` | 12 / 16 / 20 |
| `size-header` | 40 | `size-favicon` | 16 |
| `size-hit-min` | 24 (WCAG 2.2 AA target size) | `size-chord-icon` | 20 |
| `sidebar-width` | 248 (200–400) | `assistant-width` | 380 (320–560) |
| `frame-inset` | 4 | `strip-height` (Win/Linux) | 40 |
| `command-bar-width` | clamp(480, 56% of frame, 680) | `preview-width` | 280 |

Only borders and focus rings may be off-grid (1 px and 2 px). Text is vertically centered in rows by layout, never by off-grid padding.

### 4.4 Radius, elevation, layers

**Radius:** `radius-xs` 4 · `radius-sm` 8 · `radius-md` 12 · `radius-lg` 16 · `radius-full`.
- **Concentric rule:** an inner radius equals the outer radius minus the padding, with a minimum of 4. Example: command bar 16 with 8 padding gives rows of 8.
- **`radius-frame` per platform:** macOS 12 (pairs with macOS 26's larger window corners) · Windows 8 (matches Windows 11 window corners) · Linux 12. To be tuned from screenshots.

| Elevation | Light | Dark | Used by |
|---|---|---|---|
| `shadow-raised` | `0 1px 2px oklch(0 0 0 / .08), 0 0 0 1px oklch(0 0 0 / .04)` | `0 1px 2px oklch(0 0 0 / .4), inset 0 0 0 1px oklch(1 0 0 / .06)` | active tab pill, keycaps |
| `shadow-frame` | `0 0 0 1px oklch(0 0 0 / .06), 0 2px 6px oklch(0 0 0 / .06), 0 12px 32px -12px oklch(0 0 0 / .16)` | `0 0 0 1px oklch(1 0 0 / .07), 0 12px 32px -12px oklch(0 0 0 / .6)` | content frame, assistant panel, split panes |
| `shadow-lift` | `0 8px 20px -6px oklch(0 0 0 / .22)` | `0 8px 20px -6px oklch(0 0 0 / .6)` | a row being dragged |
| `shadow-popover` | `0 12px 32px -8px oklch(0 0 0 / .22), 0 0 0 1px oklch(0 0 0 / .06)` | `… / .6`, hairline `oklch(1 0 0 / .08)` | hover previews, toasts |
| `shadow-card` | `0 4px 10px -3px oklch(0 0 0 / .24), 0 0 0 1px oklch(0 0 0 / .06)` | `… / .6`, hairline `oklch(1 0 0 / .08)` | the popover's cards (find, permissions, sign-in, screen sharing): their view is sized to them with `space-3` around, which the shadow stays inside, since a bigger view would take the page's clicks |
| `shadow-modal` | `0 24px 64px -16px oklch(0 0 0 / .32), 0 0 0 1px oklch(0 0 0 / .06)` | `… / .7` | command bar, Peek |

**Layers (inside one view):** `z-base` 0 · `z-raised` 1 · `z-sticky` 10 · `z-drag` 20 · `z-popover` 30 · `z-toast` 40 · `z-modal` 50. Stacking *across* views (shell, tabs, popover, overlay) is set in ARCHITECTURE.md §5, not by z-index.

### 4.5 Neutrals and roles

The neutral ramp is OKLCH with a whisper of the chord hue (chroma 0.006), so grays harmonize with each theme. Lightness steps:

| step | 0 | 50 | 100 | 200 | 300 | 400 | 500 | 600 | 700 | 800 | 850 | 900 | 950 |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| L | .995 | .975 | .955 | .92 | .86 | .74 | .62 | .52 | .42 | .32 | .27 | .22 | .17 |

**Semantic color roles** (every one is generated per chord, §5):
- `fg`, `fg-muted`, `fg-subtle`
- `item-hover`, `item-active-bg`, `item-active-fg`
- `divider`
- `accent`, `accent-fg`
- `focus-ring` (the OS accent)
- `surface` (frames, the assistant), `surface-raised` (command bar, toasts, previews), `scrim`
- `danger`, `warning`, `success` (used sparingly: download failed, permission blocked, update ready)

### 4.6 Icons and favicons

- **Icons:** Lucide (ISC). 16 px at stroke 1.75 in rows, 20 px at stroke 1.5 in the footer. Active state = `fg` color plus filled variants where Lucide provides them; never color alone. Icon-only buttons always carry `aria-label` and a tooltip after 600 ms.
- **Chord icons** are user content: emoji (platform emoji font), a curated set of 48 Lucide symbols, or a single letter.
- **Favicons** are first-class. Exact fallback rules are in §7.4.

---

## 5. Chord themes

### 5.1 What the user picks

```ts
type ChordTheme = {
  stops: Oklch[];           // 1–3 colors chosen on the wheel or from swatches
  grain: number;            // 0–1, default 0.2
  appearance: 'light' | 'dark' | 'auto';   // auto follows the OS
};
```

**Curated swatches**, each defined at display lightness L 0.72:

| Coral | Tangerine | Honey | Moss | Mint | Lagoon | Sky | Periwinkle | Lilac | Orchid | Rose | Graphite |
|---|---|---|---|---|---|---|---|---|---|---|---|
| H 30 · C .14 | 55 · .15 | 85 · .13 | 130 · .11 | 165 · .10 | 200 · .10 | 235 · .11 | 270 · .12 | 300 · .12 | 330 · .13 | 5 · .13 | 260 · .015 |

**Gradient presets:** *Dusk* (Lilac → Coral; Chord's signature) · *Sea Glass* (Mint → Sky) · *Citrus* (Honey → Tangerine) · *Aurora* (Mint → Periwinkle → Orchid) · *Ember* (Rose → Tangerine) · *Fog* (Graphite → Periwinkle).

**First chord default:** the OS accent color's hue, available on all three platforms. Chord ships the *Dusk* preset as a fallback if the accent can't be read.

**New chords** take the first gradient preset and icon that no other chord uses yet. The icons are ✦ ♪ ♫ ♩ ♬ ◆ ● ▲ ★, a nod to the name. The new chord opens empty, with its name selected so typing renames it. In the switcher, each chord's icon wears that chord's own accent, so the footer previews every chord's color.

**Custom icons:** click the icon in the chord header (or right-click a chord → *Change icon…*). The picker drops down inside the sidebar with:

- a field for any emoji or letter (the OS emoji panel works there: Win + . or ⌃⌘Space)
- 24 symbols
- 24 emoji

Only the first character counts (an emoji with its modifiers is one), and letters are capitalized.

### 5.2 `createChordTheme()` — a pure, tested function

1. **Resolve the appearance.** `auto` follows `nativeTheme`.
2. **Map stops into the appearance's band** so any pick looks calm:
   - Light: `L = 0.94 − 0.5·C`, `C = 0.7·min(C, 0.16)` (0.8 looked loud in the token preview)
   - Dark: `L = 0.26 + 0.4·C`, `C = 0.7·min(C, 0.16)`
3. **Geometry:**
   - 1 stop: a flat tint.
   - 2 stops: linear 160°.
   - 3 stops: a linear 160° base (stop 1 → stop 3) plus a soft radial of stop 2 at (30%, 60%), 70% size.
4. **Material composition.** The tint group sits over the OS material at alpha 0.72 (light) or 0.80 (dark). With no material (Linux, Windows 10, *Reduce transparency*), it composites over neutral 50 (light) or 900 (dark) and becomes opaque.
5. **Text colors:**
   - `fg` = L 0.24 / C 0.02 at the mean hue (light), or L 0.96 / C 0.01 (dark).
   - `fg-muted` = L 0.42 (light) or L 0.78 (dark).
6. **Contrast guard.**
   - Sample the composited gradient at 9 points, assuming worst-case material (light material as L 0.90, dark as L 0.28).
   - `fg` and `fg-muted` must each reach **≥ 4.5:1** at every sample.
   - If not, nudge the tint lightness away from the text by 0.01 per step (max 15 steps), then reduce chroma.
   - *As built (M1.6):* `fg-muted` and `fg-subtle` are text too (descriptions, keycaps, hints). Each moves away from its grounds until it reaches ≥ 4.5:1 on all of them: the tint's samples, `surface`, `surface-raised`, and each of those under an `item-hover` fill.
   - Unit tests run this over 10,000 random inputs.
7. **Accent.** The most chromatic stop at L 0.58 (light) or 0.76 (dark), `C = min(0.16, 1.2·C)`. It must reach ≥ 3:1 against `surface` (non-text contrast). Used for the selected command bar row, loading progress, the assistant's send button, and split focus rings.
   - *As built (M1.6):* the accent is also text (Undo in a toast, links), so it reaches ≥ 4.5:1 on both surfaces, with and without a hover fill, and ≥ 3:1 over every sample of the tint.
   - **Focus ring:** the OS accent (or the chord's accent when the OS has none), with its lightness moved until it reaches ≥ 3:1 against the tint, both surfaces, hover fills and the active row's pill. It's the theme's `--color-focus-ring`.
   - **Fallback favicons** (§7.4): when neither white nor ink reaches 4.5:1 on a site's square, the square moves away from the letter until it does.
8. **Interaction roles:**
   - `item-hover` = `fg` at 6% (light) / 7% (dark).
   - `item-active-bg` = white at 78% plus `shadow-raised` (light), or white at 10% plus an inset hairline (dark).
   - `divider` = `fg` at 10%.
9. **Grain.** A pre-rendered 256 px tile of soft fractal value-noise at low contrast (deterministic, from `scripts/generate-grain.mjs`; no runtime `feTurbulence`), applied with `soft-light` *inside* the isolated tint group so it never blends with the desktop. Per-pixel static reads as dirt, not paper. Opacity = `grain × 0.20` (light) or `grain × 0.28` (dark).

### 5.3 Theme crossfade

- Each chord's sidebar content carries its own theme variables.
- The fixed chrome (header, URL pill, footer) gets `fg` interpolated in OKLCH each frame: one style write.
- The tint itself is **two stacked tint groups** whose opacities crossfade. Compositor-only; no gradient repaint per frame.

---

## 6. Motion

### 6.1 Rules

1. **Springs for anything spatial** (position, size, scale). Short fades only for opacity and color. Never linear, never bare `ease`.
2. **Interruptible always.** A new input retargets the running spring from its current position *and velocity*.
3. **Only transform and opacity** animate in the shell UI. No animated `width`/`height`/`top`; layout changes use FLIP (Motion `layout`). `filter` and `backdrop-filter` never animate.
4. **Web content never animates per frame.** Frame size changes use the snapshot technique (ARCHITECTURE.md §5).
5. **Typing never animates.** Command bar results swap instantly.
6. **Exits are quicker than entrances**: about 0.75× the entrance duration, or `fade-fast`.
7. **Stagger** is at most 12 ms per item, for at most 6 items; beyond that everything moves together.
8. **Under 400 ms.** No functional animation takes longer to *visually arrive* (t90). Decorative onboarding moments are the only exception.

### 6.2 Springs

Values are for Motion's `{type: 'spring', stiffness, damping, mass}`, mass 1. The t90, settle, and overshoot columns were **simulated numerically** (dt 0.5 ms, unit step), not estimated.

| Token | Stiffness | Damping | ζ | Overshoot | t90 | Settles (±0.5%) | Used for |
|---|---|---|---|---|---|---|---|
| `press` | 1500 | 74 | 0.96 | 0% | 95 ms | 172 ms | press-down scale (0.97), toggles, checkbox ticks |
| `snappy` | 700 | 50 | 0.94 | 0% | 137 ms | 243 ms | active-tab pill glide, folder chevron, hover-card reposition, sidebar slide-in (hidden mode) |
| `overlay` | 600 | 42 | 0.86 | 0.5% | 132 ms | 196 ms | command bar, Peek, toasts, assistant panel enter |
| `smooth` | 450 | 38 | 0.90 | 0.2% | 160 ms | 256 ms | list reflow, reorder make-room, folder expand/collapse, split resize settle |
| `bouncy` | 500 | 30 | 0.67 | 5.7% | 114 ms | 305 ms | **arrivals**: a drop settling, pin landing, new chord icon, archive "gulp" |
| `release` | 360 | 34 | 0.90 | 0.2% | 179 ms | 287 ms | gesture release (chord swipe, sidebar resize); seeded with gesture velocity |
| `gentle` | 260 | 31 | 0.96 | 0% | 230 ms | 417 ms | theme crossfade, scrims, empty-state illustrations |
| `playful` | 220 | 14 | 0.47 | 18.5% | 140 ms | 769 ms | **decorative only**: logo strike, onboarding flourishes, "Surprise me" dice. Never on functional UI. |

The tokens package also emits each spring as a CSS `linear()` easing plus duration. Simple hover and press transitions get spring feel with zero JavaScript.

### 6.3 Fades and timing

| Token | Value | Use |
|---|---|---|
| `fade-fast` | 90 ms, `cubic-bezier(.2,0,0,1)` | hover backgrounds, close-button reveal, exits |
| `fade-base` | 140 ms | tooltips, scrim in, crossfades |
| `fade-slow` | 220 ms | empty-state copy, onboarding text |
| `delay-hover-intent` | 500 ms | hover previews |
| `delay-tooltip` | 600 ms (0 ms while another tooltip is open: "warm" mode) | tooltips |
| `delay-spring-load` | 600 ms | a folder opens while you drag over it |
| `toast-duration` | 6 s, paused on hover or focus | undo toasts |

The command bar scrim is `oklch(0 0 0 / .18)` light and `oklch(0 0 0 / .36)` dark. Electron views can't blur another view's pixels by default. If spike S4 shows `View.setBackgroundBlur` works over a tab view, the command bar surface becomes 85% opaque with a 24 px blur. Otherwise it stays opaque. No fake blur.

### 6.4 Chord swipe (follows the trackpad 1:1)

| Phase | Behavior |
|---|---|
| **Engage** | Two-finger horizontal scroll over the sidebar once `|dx| > 8 px` and `|dx| > 1.5·|dy|` (axis lock). Vertical list scrolling is unaffected. |
| **Track** | The chord's content panel (header, pinned, Today) moves exactly with the fingers, following the OS natural-scroll direction. The neighbor chord slides in beside it. Tint crossfade progress `p = |offset| / sidebarWidth`. The footer's switcher pill travels proportionally. |
| **Edges** | Rubber band at the first and last chord: `shown = (1 − 1/(x·0.55/d + 1))·d`, with `d` = sidebar width. |
| **Release** | On `gestureScrollEnd` or `gestureFlingStart` from the shell view's `input-event` stream (fallback: 80 ms without wheel events). Commit if `p > 0.5` or velocity > 0.5 px/ms toward the neighbor; otherwise spring back. Uses the `release` spring seeded with the gesture's velocity. |
| **Content** | The page swaps to the target chord's active tab **at the moment of commit**, in one frame. Pages never slide; they are too heavy to move per frame (§6.1 rule 4). |
| **Interrupt** | A new swipe during the settle catches the panel where it is. Velocity carries over, so it never jumps back to zero. |
| **Keyboard / click** | ⌘1–9 or a switcher click plays the same transition with the `release` spring from rest. Jumping more than one chord does not slide past the in-between ones: it crossfades with a 24 px drift. |

*As built* (`shell/swipe.ts`, `shell/useChordSwipe.ts`):
- **Interrupt:** a swipe that starts during a spring-back catches the pane where it is, with its velocity. During a commit's settle (about 300 ms), new input waits.
- **Momentum:** what arrives after a release is ignored until it pauses for 120 ms, or the OS reports a new gesture.
- **Flick back:** a release past half the width that is flicked back faster than 0.5 px/ms springs back instead of committing.
- **Mouse tilt wheel or Shift+wheel:** line-based deltas, or a first step of 50 px or more, switch one chord per notch with the usual slide. Repeats while held are ignored.
- **Switcher pill:** it moves at the commit, not proportionally while tracking.

### 6.5 Choreography of the key moments

| Moment | Motion (distinct for each, so close ≠ archive ≠ pin) |
|---|---|
| **Hover a row** | Background fades in (`fade-fast`); the close × fades in at the right. |
| **Activate a tab** | The active pill *glides* from the old row to the new one (shared `layoutId`, `snappy`). If the rows are more than 400 px apart, or in different sections, it crossfades instead. |
| **Close** | Row content drifts 8 px left and fades (`fade-fast`); the row's height collapses (`smooth`); rows below close the gap. |
| **Archive** (auto or Clear) | The row shrinks to 0.92 and fades. A favicon ghost arcs toward the footer's Archive button (`bouncy`, 280 ms), and the Archive button does a small gulp (scale 1 → 1.12 → 1, `bouncy`). For more than one tab, ghosts stagger 12 ms each, up to 6. |
| **Pin** | The row lifts (`shadow-lift`), travels into its pinned slot, and lands with `bouncy` (~6% overshoot). The pinned section blooms with a brief accent tint (`fade-slow`). |
| **Drag pick-up** | Scale 1.03 plus `shadow-lift` (`snappy`). Other rows make room live (`smooth`). Hovering a closed folder for 600 ms opens it (chevron rotates, `snappy`). |
| **Drop** | The row settles into its slot with `bouncy`, and the shadow fades. Cancel (Esc) flies it home with `smooth`. |
| **Folder open/close** | Chevron rotates 90° (`snappy`). Children reveal via height (`smooth`) with a 12 ms stagger fade. The folder glyph crossfades between closed and open. |
| **Toast** | Enters by sliding up 12 px and fading in (`overlay`); leaves with `fade-fast` and a 6 px drop. Up to 3 stack like a deck (older ones scale to 0.96, offset −6 px). |
| **Command bar** | Scrim fades in (`fade-base`). The panel goes from scale 0.97, y −8 to rest, opacity 0 → 1 (`overlay`). On Enter it fades out in `fade-fast` *while* navigation starts. |
| **New chord** | The switcher icon pops from 0.6 → 1 (`bouncy`), the sidebar slides to the new chord, and the empty-state art blooms in (`gentle`). |
| **Collapse sidebar** | The sidebar slides out to the left (`snappy`). Back/forward/reload and the URL pill glide up into the bar (shared layout), and the pill morphs into the address field. The page frame widens using the snapshot technique (`smooth`). Docking reverses every piece.<br>*As built:* the page's picture glides on `smooth` (ARCHITECTURE.md §5, *The frame snapshot*) while the sidebar slides 24 px left and fades, on `smooth` rather than `snappy`; docking reverses it. On Windows and Linux the bar's back/forward/reload sit exactly where the sidebar header had them, so they stay put: the header's slide away with the sidebar while the bar's fade in. ⚠ *Not yet:* on macOS they don't glide from the header's right end into the bar (they fade in there), and the URL pill doesn't morph into the bar's address field. |
| **Sidebar peek** (collapsed) | The sidebar slides in *over* the page with `shadow-popover` (`snappy`) and slides away 300 ms after the pointer leaves. The page doesn't move. While a tab, a folder or a favorite is dragged it stays, wherever the pointer goes: what's let go on it is the sidebar's, not the page's under it. As it goes, the keyboard is back where it was, unless you pressed beside it while it was out (the assistant, the toolbar), or have typed there or in the sidebar since your latest press: that keeps it, and the rest of what you type never goes to the page. |
| **Edit the address (⌘L)** | The URL pill (or, in minimal mode, the bar's address field) becomes the input where it sits: its text and position stay put while the results panel grows down beneath it (`overlay`). With *Animate into the command bar* off (§6.8), it appears instantly. |
| **Assistant panel** | The panel slides in from the right with `overlay`. The page's frame narrows through the snapshot technique: the bitmap scales over one `smooth` spring, then the real view is placed once. *As built:* closing slides it out in `fade-base` (exits are quicker) while the frame widens the same way, and the keyboard leaves the panel as it starts to go. A panel already open when the window opens is just there. |

*As built* (`shell/ArchiveArc.tsx`, `shell/today-motion.ts`):
- **Archive:** only rows that were on screen animate. A flight is a copy of the row's own icon, flown by the compositor; at most 6, 12 ms apart. Main says which tabs it's archiving just before the patch that removes them (`sidebar:archived`), so an archived row never leaves like a closed one. With reduced motion, rows go at once and the Archive button's highlight fades over 90 ms.
- **Close** drifts 8 px left and fades (`fade-fast`); **pin** lifts 8 px toward Pinned and fades, and the row lands in Pinned with `bouncy`. Rows arriving together start 12 ms apart, up to 6.

### 6.6 Reduced motion

`MotionConfig reducedMotion="user"` is set at the root. Motion's default is `"never"`, so this has to be explicit. When the OS asks for reduced motion, Motion disables transform and layout animations and keeps opacity and color. On top of that:

| Normally | With reduced motion |
|---|---|
| Spatial springs (pill glide, reorder, pin flight, archive arc) | Instant position change plus a 90 ms highlight fade on the destination |
| Chord swipe | Still tracks the fingers 1:1 (direct manipulation is fine). On release it crossfades over 120 ms instead of springing. Keyboard switches crossfade. |
| Command bar, Peek, toasts | Opacity only, `fade-base` |
| Theme crossfade | 120 ms opacity |
| `playful` and `bouncy` flourishes | Off |
| Loading spinner | A static loading dot that pulses opacity slowly (no rotation) |

### 6.7 Performance rules

- Keep under 50 nodes animating at once. Layout animations are skipped for rows outside the viewport.
- The Today and Pinned lists virtualize beyond 150 rows (Pinned scrolls on its own past half the pane); reorder animations apply only to mounted rows.
- `will-change: transform` is set only during an animation, never at rest.
- Every interaction in §6.5 has a scripted trace test. Long Animation Frames over 8 ms (120 Hz) or 16 ms (60 Hz) fail locally on reference hardware.
- Input never waits for motion: a field is focused and typeable on the first frame of its entrance animation.
- **One render a frame.** Updates from main (state patches, the assistant's, the extension bar's) render the shell once a frame however many arrive in it, and a key or click first renders whatever is waiting (ARCHITECTURE.md §6.2).
- **Web content moves at most twice per frame-size change** (out of sight at its new size, then into place), never per frame; the perf spec counts it.

*As built* (`shell/virtual.ts`, `shell/today-motion.ts`, `shell/Tabs.tsx`):
- **The window.** Above 150 rows, a list mounts the rows in view and 3 more past each edge; spacers stand in for the rest, so the scrollbar is true. The rows past the edges come a frame after the list mounts (a chord switch), since they don't show.
- **Pinned's cap** (2026-11-15). Pinned grows with its rows up to about half the chord's pane (`share-pinned-max`, rounded down to whole rows so no row shows cut at either end), then scrolls on its own and is windowed as Today is (so 5,000 pinned tabs mount about 14 rows); Today keeps the rest of the pane. At the cap, while there's more below, its lower edge fades out over 14 px (`size-pinned-fade`, a mask on the scrolling list, so the scrollbar's lower end fades with it: a scrollbar outside the masked box would need a wrapper and a measured scrollbar width); with reduce transparency it's a hard edge, and rows leaving it go out within it. Below the cap nothing changes: Pinned doesn't scroll or clip, so the active pill gliding in from Today, a lifted row's shadow and a landing's overshoot show as before. At the cap, the tab on screen is scrolled into view in Pinned when it's switched to (Ctrl+Tab, the command bar) or pinned at its end, not when its row is clicked, mid-drag or with a row picked up. Before, a Pinned taller than the window ran out of it, under the footer: Today was hidden, and pinned rows past the window couldn't be reached.
- **Where you left them.** Each chord's Pinned and Today keep where they were scrolled while Chord runs (not across restarts), so switching back to a chord finds its lists as they were, the rows there mounted before the first frame.
- **Always mounted,** wherever they are: the tab on screen (its pill glides from there, and it's the trees' Tab stop), a row being dragged, a row picked up with Space, and the row with the keyboard (or about to get it).
- **Rows aren't Motion components,** in Pinned or Today: mounting one costs about as much as the rest of the row. The lists animate their rows with the Web Animations API, from their indices (every row is 32 px), so nothing is measured. Only rows near the viewport animate. A second move before the first settles adds onto it, so the row carries on from where it is. The active pill is still a Motion `layoutId`.
- **Drag and drop** (dnd-kit) is set up only for rows on screen, a frame after they mount: a drag starting measures every one. Within a list, rows make room through React, in the order the drag has them so far (a folder springing open mid-drag keeps the dragged row where it was), and stay in that order until main has the move. Drags keep global indices, scroll at either list's edges (Pinned's only at its cap, and not a list already at that end), and land among rows that weren't mounted when they began, across the lists and into folders too.
- **Leaving.** A row that leaves its list animates out in its own element, put back where it was; rows that scroll out of the window just go.
- **The keyboard** walks the trees in state order, not the DOM's, and scrolls a row into view in its own list (mounting it) before focusing it.

### 6.8 Motion settings

Speed beats animation. Settings → Motion lets people switch off each larger animation. Switched off means **instant** (no animation is created at all), not shortened.

| Setting | Default | Covers |
|---|---|---|
| Follow system motion settings | On | Everything in §6.6 |
| Animate into the command bar | On | The ⌘L address morph and the ⌘T panel entrance |
| Slide between chords | On | The chord switch. A trackpad swipe still follows your fingers; release just snaps. |
| Animate tab moves | On | Pin flight, archive arc, reorder make-room, drop settle, close collapse |
| Animate the sidebar | On | Collapse and dock, peek slide-in, folder open and close, the assistant's panel opening and closing, and the Now playing card coming and going. Off, docking, collapsing and the assistant take no frame snapshot at all. |
| Blend chord colors | On | The theme crossfade when switching chords |

- **Every setting in Chord, not only motion,** shows a ↺ button beside its label when it differs from the default; clicking it restores the default.
- **Implementation:** one `motion(name)` helper resolves the OS preference, the user's switch and the spring token to either a spring or *instant*. Components never read settings themselves. Switches take effect immediately, with no restart.
- **Rule:** a new animation ships with its switch, or belongs to one above.

---

## 7. Components

### 7.1 Inventory

| Area | Components |
|---|---|
| Window | `WindowShell`, `TrafficLightInset` (macOS), `TopStrip` (Win/Linux, WCO-aware), `MinimalBar` (`SidebarToggle`, `AddressField`; §3.3), `ReaderButton` (§7.11), `EffectsButton` (§7.15), `ContentFrame` (placeholder + shadow + loading bar), `DevtoolsFrame` (header, edge; §7.16), `AssistantFrame` |
| Sidebar | `SidebarHeader`, `NavButtons`, `UrlPill`, `ChordHeader`, `SortableTree` (wraps @dnd-kit/react), `TabRow`, `FolderRow`, `SplitRow`, `TodayDivider`, `NewTabRow`, `ExtensionsShelf` (`ExtensionButton` with badge, `PuzzleButton`, "Add to Chord" on Web Store pages), `PresentingCard` (§7.13), `NowPlayingCard` (§7.10), `SidebarFooter`, `ChordSwitcher`, `SidebarResizeHandle` |
| Overlays | `CommandBar` (`CommandInput`, `ResultSection`, `ResultRow`, `HintBar`), `PeekCard`, `SplitDropZones`, `FindBar`, `CaptureLayer` (§7.12) |
| Popovers | `HoverPreview` (tab and folder variants), `PermissionPrompt`, `AppLinkCard` (a link that opens an app: the app's icon or its first letter, *Open Zoom?*, *zoom.us wants to open this app.* or *You entered this address.*, Not now · **Open Zoom**; with no app for it, *No app opens this link* and OK), `ExtensionAddCard` (adding an extension, before anything of it runs: its icon, *Add Page Helper to Work?*, *From the Chrome Web Store*, which opens its page there, then *It will be able to:* and the same lines as the update card's, or *It doesn't ask to see your sites or sign-ins*. *to Work* only if that chord alone has those sign-ins. Cancel · Add, always in those places: the filled one is **Add**, or **Cancel** if it asks for a lot. It never takes the keyboard, as it comes a while after your click: it's announced, and F6 goes to it. Esc in it cancels), `ExtensionUpdateCard` (an extension's update that asks for more: its icon, *Note Clipper's update asks for more*, *It keeps working as it is until you choose*, *It won't get updates, including security fixes, until you allow this*, then *It would also be able to:* and only what's new, what's a lot first. Three sites are named, and *and 12 more* opens the rest in place. The extension's own text is in the computer's monospace, never in Chord's words. Update · **Keep the old version**. If Chord has lost what you'd allowed it: *…'s update needs your OK*, *Chord doesn't know what you've allowed it, so it asks about all of it*, and *It can already:* before what would be new. It opens from *Review* alone, in a toast or in Settings → Extensions, with the keyboard on **Keep the old version**; Esc keeps it too. However much is asked, the list scrolls and the buttons stay in the smallest window), `ShareCard` (the share picker: a tab, a window or a screen, §7.13), `EffectsCard` (a site's Effects, §7.15), `DownloadsPopover`, `ExtensionsList` (the puzzle piece's list), `ExtensionPopup` (an extension's own page, sized to it). The popover's cards take no click, Enter or Space for 500 ms after one of them comes, goes or moves (the window resized, Peek, a page's full screen over), and again each time Chord gives them the keyboard, they come back into view, or their window comes to the front, so a click or a key meant for the page or for another card is never an answer; a key that presses is pressed afresh. What only leaves a card (Cancel, its ×, *Not now*, *Keep the old version*), by key or pointer, and Escape always work, though not an Esc still held from before; find and *Effects*, which ask nothing, never wait |
| Feedback | `Toast` + `ToastStack`, `Tooltip`, `LoadingBar`, `Spinner`, `EmptyState`, `SafeBrowsingWarning` (§9), and in the popover the one-time `SafeBrowsingOffer`, the `PasskeyCard` (when a security key holds several passkeys for a site: a fingerprint glyph, *Sign in to [site] with a passkey*, a button per account with the site's display name over its account name, the first one focused, and Cancel; Escape declines), the `DrmNotice` (on a service that needs Widevine: a screen-and-play glyph, *[Service] won’t play in Chord yet*, why in a line, Chord Player first when it's offered (§7.14: its own full-width row, primary), then *Open in [browser]* for up to two other browsers on the computer, the likeliest primary when Chord Player isn't offered; × is Not now, until Chord quits) and the `AuthCard` sign-in box (a site or proxy asking for a username and password: a key, *Sign in to* the origin, the site's realm as a quote, *That username and password didn't work* in `danger` after a failed try, a warning on plain HTTP, two fields, *Remember* (a checkbox, off unless the box was filled from Chord's passwords; never for a proxy or in a private window), *Cancel* · **Sign in**; Escape cancels. A saved sign-in for the origin and realm fills it, the password masked, Sign in focused; several get a chooser of usernames above the fields, like the menu under a field; a locked vault gets an *Unlock passwords* row. A frame of another page adds *Asked by router.test, inside evil.example.* (*…inside another page.* for one with no origin, a file) and isn't filled: the chooser is there even for one, and a click fills. Sign in and the chooser are disabled for the box's first 500 ms; Cancel and Escape aren't. It never signs in by itself. *Remember* changing a saved password says *Password updated for [host]* with Undo; S17 §10), and the `UnlockPasswordsCard` (when something needs Chord's passwords open: a key, **Unlock passwords**, a *Passphrase* field that has the keyboard, *That isn’t the passphrase. Try again.* in `danger` after a wrong one, the *Keep unlocked on this computer* switch with what it gives up under it (only where the computer has a keyring), *Cancel* · **Unlock**; Escape cancels; §8.9), the `PasswordMenu` (under a focused sign-in field, its left edge on the field's, 4 px below or above when there's no room, never over the sidebar: a row per saved account, a tinted initial and the username, the host under it in `fg-muted` when it isn't the page's, the first highlighted; then *Other passwords…* past a hairline; *Unlock passwords* with a lock alone while locked; *This page isn’t secure* on `http`. The page keeps the keyboard: ↓ ↑ Enter Escape are the menu's and never reach it; a click fills too. At least 200 px wide; S17 §9) and the `SavePasswordCard` (after a sign-in that worked, top right, never taking focus: a key, *Save this password for [site]?*, the username to correct, the password as dots with an eye, *Never for this site* · **Save**, ×; updating, *Update the password for [username]?* · **Update**; the very first chooses the passphrase in its place (`PassphraseStep`), then the toast *Saved. It’s in Settings → Passwords.*; × or a minute unused hides it, and a key beside the address brings it back for as long as what was typed is kept (5 minutes from the typing at most, and never past leaving the site); S17 §9) |
| Settings and help | `SettingRow` (label, control, and a ↺ reset button shown only when the value differs from its default), `ShortcutSheet` (the cheat sheet, generated from the shortcut registry) |
| Theme | `ThemePicker` (`ColorWheel`, `SwatchRow`, `PresetRow`, `GrainSlider`, `AppearanceSegmented`, `SurpriseButton`), `ChordIconPicker` |
| Assistant | `AssistantPanel`, `ThreadHeader` (title, provider/model chip, thread menu), `MessageList`, `AssistantMessage` (with `CitationPill`), `ToolActivityRow`, `ApprovalCard`, `Composer` (`ContextChips`, input, send), `AssistantSetup` |
| Pages | `SettingsPage`, `ArchivePage`, `RecentlyDeleted`, `ReaderView` (`ReaderBar`, `TextControls`, `ArticleContent`; §7.11) |
| Primitives (`packages/ui`) | `Button` (primary, secondary, ghost, danger), `IconButton`, `Keycap`, `Toggle`, `Segmented`, `Slider`, `TextField`, `Favicon`, `ChordIcon`, `Menu` (wraps native menus) |

### 7.2 `TabRow`

**Anatomy:** `[favicon 16] [title, one line, ellipsis] [count?] [audio 16?] [close × or ↩ on hover]`. Height 32, padding 0 `space-2`, radius `radius-sm`, gap `space-2`.

| State | Treatment |
|---|---|
| Default | `fg`; title `text-body` |
| Hover | `item-hover` background; close × visible. *(2026-11-09:)* A reload button (`rotate-cw`) just before × (or before the audio slot) reloads that tab without switching to it; Settings → Appearance → *Show a reload button on tabs* turns it off. |
| Active | `item-active-bg` + `shadow-raised`; title `text-label` |
| Focus-visible | 2 px `focus-ring`, inset 2 px |
| Loading | Favicon replaced by a 16 px spinner ring (accent, 1.5 px stroke) |
| Audible / muted | Speaker icon; click toggles mute |
| Popped out (PiP) | PiP glyph (`picture-in-picture`, *Back to the tab*) in place of the speaker; click brings the tab on screen and the video home |
| Unloaded (pinned, not opened yet) | Normal favicon; title `fg-muted` |
| Navigated away (pinned) | Shows the current page's title. Hover shows ↩ *Back to pinned page* in place of ×; ⌘-click on ↩ opens the current page as a Today tab. |
| Sleeping | Favicon at 70% opacity |
| Count (*built 2026-10-25*) | The number the page gives itself (unread messages, the web's app badge), after the title: a 16 px `accent` pill, `text-glyph` in `accent-fg`, "99+" past 99; a 8 px `accent` dot when it gives no number. Screen readers hear it as the row's description ("3 unread"). |
| Crashed | Favicon replaced by `circle-alert` in `warning` |
| Sharing | *(2026-10-24)* Stop sharing (`screen-share` in `danger`) in the slot before ×; click ends the share |
| Being shared | *(2026-10-24)* Stop sharing this tab, the same button, which ends the shares of it; on screen, its frame's edge is tinted (§7.13) |
| Dragging | Scale 1.03, `shadow-lift`, cursor `grabbing` |

**Close on a pinned tab** unloads it; it stays pinned. Tooltip: "Close (stays pinned)".

*As built (2026-10-25), counts:* a page that counts something for you (Telegram, WhatsApp, Slack: the number an installed web app puts on its icon) shows it on its row. A closed folder or split shows its tabs' counts added up, a Favorites tile shows its tab's on its top corner, and the chord switcher puts a dot in a chord's own color on any other chord with one. Chord's own icon (Dock, taskbar, launcher) shows them all added up. A tab showing a count doesn't sleep or go to the archive, so it stays current. Its right-click menu's *Show count on tab* hides a site's (an inbox's unread mail), listed in Settings → General → *Show counts on tabs*, which turns them all off. In Windows High Contrast the pill and dots are in `Highlight`.

*As built (2026-10-24), audible and muted:* the speaker (Lucide `volume-2`, `volume-x` while muted, 14 px in a 24 px hit area) sits in the slot just before × in `fg-muted`, and shows whenever the tab makes sound, muted or not: Chromium goes on reporting a muted tab's sound, so a muted tab that plays shows the crossed-out speaker, and one that stops loses it. Click mutes or unmutes the tab; the keyboard has the row's menu (*Mute tab* / *Unmute tab*), the command bar's actions and Ctrl+M (⌃M on macOS, where ⌘M minimizes; Firefox and Edge use these keys). The row's description says *Playing sound* or *Muted*. Muting is kept with the tab, through sleep and restarts, until you unmute it; in a private window it works and is never saved. A split's tabs, listed under its row, show it too. A popped-out video's PiP glyph, and Stop sharing, take the slot first.

### 7.3 `CommandBar`

- **Size and placement:** width `command-bar-width`; top at 18% of the frame height (min 64 px); radius `radius-lg`; padding `space-2`; `surface-raised` with `shadow-modal`.
- **Two placements:**
  - **Centered** (⌘T, new tab): the size and position above.
  - **Anchored** (⌘L, edit this tab's address): the input sits exactly over the URL pill, or over the minimal bar's address field, showing the full URL selected. *(2026-11-09:)* ⌘L uses the address at the top of the window: the top strip's on Windows and Linux even with the sidebar docked, the pill on macOS docked or while the sidebar peeks. A click edits the address that was clicked. The results panel drops beneath it, at least 480 px wide, extending over the page. Esc restores the address.
- **Input row:** 56 px (centered) or the pill's own height (anchored), `text-input`. Placeholder: "Search or enter address".
- **Results:** rows of 40 px with `radius-sm`.
  - Row anatomy: `[icon or favicon 16] [title] [— domain, fg-muted, text-small] … [chord chip if another chord] [hint]`.
  - The hint shows on the selected row only, e.g. "Switch to tab ↵".
  - They show while they fit between the bar and the window's foot; past that the list scrolls, and ↑ ↓ and Tab keep the chosen row in view (#770).
- **Sections** (`text-micro` headers, 24 px) appear only when two or more kinds are present. Order: Top hit · Tabs · Pinned · History · Archive · Actions · "Search for …".
- **Selection** is the accent at 14% alpha (light) or 22% (dark). The highlight glides between rows (`snappy`) for arrow keys and jumps instantly while typing.
- **Inline autocomplete:** the completed suffix is selected in the input; Tab accepts it.
- **Where a result opens** is chosen by the Enter key: ↵ here · ⌘↵ new background tab · ⇧↵ new window · ⌥↵ split (Phase 2).
- **Search by image** (*built 2026-10-25*): paste an image (a copied screenshot, an image file) or drop one on the field. It shows as a thumbnail chip before the text, with ✕ (Backspace on the empty field also takes it out), the placeholder becomes *Press Enter to search by this image*, and the rows become the image's:
  - **Search [engine] for this image** (`scan-search` icon): your engine's own image search, Google Lens or Bing. An engine that has none (DuckDuckGo, Brave, Kagi, Ecosia) gets Google Lens, named on the row so sending the image there is a choice; Google-free mode gets Bing. ↵ opens it in a new tab (here, when editing an address), ⌘↵ behind.
  - **Ask about this image** (the assistant's icon), when the assistant is set up and on in this chord: the panel opens and the message goes, the image with the words you typed as the question (or *What is in this image?*). With no words typed it's the second row; with words it's the first, as *Ask about this image: [your words]*.
  Nothing leaves Chord before a row is chosen.
- **Narrowing:** `@tabs`, `@pinned`, `@history`, `@archive`, `@chats`, `@chords`, `@actions` filter the results. A site keyword such as `yt` or `gh` followed by Tab switches to searching that site.
- **Ranking** follows Crest's tested scoring (MPL-2.0; ported in M1.4): match position, recency, frecency, open/pinned bonuses, top-hit rules, and learning which result you pick for the same text.
- **`HintBar`:** "↵ Open · ⌘↵ New tab · Tab Complete · Esc Close". It fades out for good after the user has used each hint 3 times, so beginners get guidance and experts get quiet.

### 7.4 `Favicon`

- The real icon renders at 16 px from `chord-favicon://`.
- **Fallback monogram** (no icon, or the fetch failed): a 16 px square, `radius-xs`.
  - Background: `oklch(.70 .11 H)` light, `oklch(.55 .10 H)` dark, where `H = hash(registrable domain) mod 360`, so it's stable per site.
  - Content: the first letter of the registrable domain label, Onest 650 at 10 px, in white or near-black, whichever passes 4.5:1.
- **Internal pages** use Chord glyphs (gear for settings, box for archive).
- Fallbacks never flash: if a real icon loads later, it crossfades in with `fade-fast`.

### 7.5 `Toast`

- Lives in the sidebar above the footer, full sidebar width minus 16 px. In hidden-chrome mode it moves to the frame's bottom-left.
- 40 px tall, `radius-md`, `surface-raised`, `shadow-popover`.
- Anatomy: `[icon] [message text-small] … [Undo — text-label, accent] [⌘Z keycap when the shell has focus]`.
- Announced through a polite live region.
- A click on the toast itself, not one of its buttons, dismisses it, as a notification's does.
- A toast can have a second button, before its main one: a screenshot's **Ask about it**, before **Save**.
- In the sidebar, a message that doesn't fit on one line beside its buttons has the toast's whole width, and the buttons go under it, together, at the end side. A word is broken only if it's longer than the toast. The minimal bar's toast is always one line.
- *As built (M1.6):* the stack is the one live region (each toast is announced once, as it arrives), and each Undo is described by its toast's message. ⌘Z / Ctrl+Z, while the shell has focus and no text field does, presses the newest toast's Undo. Up to three stack as the deck in §6.5: older ones tuck behind the newest, each 6 px higher and 4% smaller, with only their top edge showing. Hovering the stack, or moving focus into it, fans them out upward over the tabs (the sidebar doesn't jump), so every toast's buttons can be reached; every clock pauses while the deck is open. `test/e2e/toasts.spec.ts`.

### 7.6 `HoverPreview`

- 280 px card next to the sidebar, aligned to the hovered row and clamped to the window.
- **Pinned tab:** a 280×175 thumbnail (last capture, JPEG), title (`text-label`), domain (`text-small`, muted), and "Opened 2 h ago" (`text-micro`). A tab never captured shows its favicon on its tint.
- **Folder:** the folder title, then up to 6 rows (favicon and title), then "and 4 more".
- **Timing:** appears after `delay-hover-intent`. While one is visible, moving to another row swaps instantly: content crossfades, position glides (`snappy`). Hidden while dragging, resizing or peeking, and on a click, scroll or key.
- **Off switch:** Settings → Privacy → Show page previews (on by default). Off deletes the pictures.

### 7.7 `ThemePicker`

Opened from chord ⋯ → *Edit theme*, and inline in onboarding.

- **ColorWheel (240 px canvas).**
  - Hue runs around the ring; chroma runs outward from the gray center. It's drawn at the swatches' display lightness in both appearances. In the dark band it was too muddy to pick from. The orbs and the live sidebar show how each appearance draws the tint.
  - Up to 3 handles: 24 px circles with a 2 px white ring and `shadow-raised`.
  - Click an empty spot to move the nearest handle.
  - **+** adds a handle at +40° (analogous).
  - Dragging a handle off the wheel removes it: it shrinks to 0 with `bouncy`.
- **Below the wheel:** the 12 swatches (with names in tooltips), the 6 presets, a **Grain** slider whose track previews the texture, **Light · Dark · Auto**, and **Surprise me** (a dice icon that spins with `playful`).
- **Live:** the real sidebar re-themes on every pointer move. The generator runs in well under 1 ms.
- **Accessible:**
  - Each handle is a focusable 2D control. Arrow keys change hue; Shift+arrows change chroma.
  - `aria-valuetext` names the nearest swatch, e.g. "Close to Coral, vivid".

*As built* (Settings → Appearance's theme editor, `settings/ColorWheel.tsx`, `settings/wheel.ts`):
- **Drawing:** the wheel is drawn with the generator's own band mapping (`mapToBand`), so dark mode's wheel is as deep as dark tints are.
- **Handles:** hue is 0° at the top, growing clockwise. Picked colors are stored at the swatches' display lightness.
- **Removing a color:** let go of a handle 1.25 radii out. Delete or Backspace on a focused handle removes it too.
- **Replaced:** the wheel replaces the hue and vividness sliders. Swatches and grain stay beside it.
- **Surprise me:**
  - It's in the editor and on the themes header.
  - It picks neighbors on the wheel, or now and then a split complement.
  - On the header it re-colors the chord directly, leaving a "Current colors" card to save.
- **Edit colors…:** the chord menu's item opens the editor on the chord's colors, or on its own theme.

**Settings → Appearance** is the theme library. It has three parts:

- **Color scheme:** System, Light or Dark.
  - Each choice is a miniature Chord window drawn by the real generator.
  - System is split on the diagonal.
  - This sets the app's appearance, and web pages' `prefers-color-scheme` follows it. A chord can still keep itself light or dark.
- **Themes:** the presets, then your own, as cards.
  - Each card shows two orbs, the theme as light and as dark mode draw it.
  - Clicking a card applies it to the current chord, and the chord remembers which theme it came from. Editing a theme updates every chord that uses it. Deleting a theme leaves those chords' colors as they are.
  - If a chord's colors match no theme, a **Current colors** card leads, with *Save as a theme*.
  - Hover actions: copy the theme code (portable JSON), and Duplicate (presets) or Edit (your own).
  - *Create theme* and *Import* (paste a code) open an inline panel, never a dialog.
  - Delete lives in the editor and asks a second time in place.
- **Interface:** two sliders, both defaulting to 50%. Neither can push text below 4.5:1.
  - **Contrast:** how strongly dividers, hovers and secondary text stand out.
  - **Window tint:** how much color covers the OS material.

### 7.8 `AssistantPanel`

As built in Phase 2. The assistant chats and reads. It fills a form only when you ask, after you check its values (D16, `FillCard` below). Since S18 M2e it also clicks and types in the tab on screen when your message asks, with its cards in the chat (§7.17, *The assistant acting in your tab*). It never moves, closes or groups your tabs (ARCHITECTURE.md §11).

- **Frame:** a `surface` frame (`radius-frame`, `shadow-frame`), 380 px, right of the page with an 8 px gap. The page's frame narrows to make room.
- **Header (40 px):** the chat's title (click *Rename* to edit it in place), the context meter, a *provider · model* chip ("Claude Code · Default"; with a model on this computer, "Local · gemma4:e4b", so a narrow panel cuts the name and never that it's local; "Ollama · …" for one that isn't surely on this computer, which is never answered by) that opens the model menu (local models under *Local, on this computer · Ollama*, each with its size; the one in use in bold with a check mark, as in Settings), the **Chats** menu (New chat, Rename, Export as Markdown, Delete this chat, recent chats, Turn off in this chord), and close.
- **`ContextMeter`:** a 16 px pie in a 24 px hit area, `fg-subtle` (the `accent` from 80%), filling clockwise from the top as the chat uses the model's context. A pie, not a ring: a partly drawn ring reads as a spinner. Its tooltip and accessible value say "62% of context used. When it fills up, Claude Code compacts the conversation automatically and carries on." ("Under 1%" while some is used but it rounds to 0, as with a 1,000,000-token window.) It's a focusable `meter`. It appears after the first answer, and only when the CLI reports its context window (ARCHITECTURE.md §11.2); it's never estimated.
- **Reading line:** "It can read:" with *What you attach (asks for more)* · *Tabs in this chord* · *All my tabs*, for this chat (the default is set in Settings → Assistant).
- **Messages:** `text-body`, max width 64ch.
  - User messages sit in a soft accent-tinted bubble, with the attached tabs' titles under it; hovering shows **Copy** and, on the last one, **Edit and send again**.
  - Assistant messages are unbubbled for calm reading: a small, safe Markdown subset with no images from the web, and nothing written is ever HTML (`reply-blocks.ts`). Headings, lists (a point's own list and words are in it, and numbers stay as they're written) and code; quotations as in reader view, with a bar at their side; a divider; and tables, which fit the panel if their words allow it and otherwise scroll sideways by themselves: one that does takes the keyboard, named *Table, 6 columns, scrolls sideways*. They're drawn as they're written: what isn't decided yet is text or nothing, so a table shows once the line under its head is there. Every word of an answer shows, whatever its shape. A link shows its full address and opens only when clicked.
  - **Images Codex made** (*built 2026-10-25*) show whole at the reply's width, `radius-sm`, with **Copy** and **Save** (to Downloads) over the top corner on hover or focus. While one is being made, a square placeholder says *Making an image…*. Its alt text is what Codex made it from. Settings → Assistant → *Codex can make images* (on) turns this off.
  - **Claude can't make images.** Asked for one, it says so in a sentence and the reply ends with **Make it with Codex** (a `secondary` button) when Codex is set up and allowed: the chat goes on with Codex (*Switched to Codex*) and the message is asked again. Only on the latest reply.
  - **Citations** are small numbered pills inside the sentence they support. Clicking one switches to the source tab and finds the quote; if the tab is gone, it opens the page scrolled to the quote. A PDF's pill names its page, "1 · p. 3" (its accessible name, "Source 1, page 3: “…”"), and opens the PDF there. A citation that stands in for words of its sentence (after a comma, a colon, or a verb a quote follows: "Gruber called it [1] rather than…"), or that has no words before it in a quotation, shows its quote in place, “in quotation marks”, then its pill, so the sentence still reads; the prompt also asks the assistant to write quoted words itself.
  - **Tabs by name:** the assistant names a tab by its title or site. If it writes the tab's handle anyway ("tab t1"), the panel shows the tab's title there instead, in a soft pill (one line, at most 24 characters before …) that switches to the tab, or opens its page if it's closed.
  - An interrupted reply says *Interrupted* with **Retry**; an error gives the plain cause and the fix.
  - Dividers mark *Continued with a summary* and *Switched to Codex*. A chat that was with a model on this computer is never switched to Claude Code or Codex: picking one starts a new chat, with one line over it, *This chat stayed on this computer, so Claude Code starts a new one.* (*Part of this chat…* when a cloud app had begun it), and *Continue “…”* to go back. A chat's message box is its own: its text, its images and its added tabs stay with it, and a queued message has the images it was sent with. The line stays as the new chat's first divider.
- **`ToolActivityRow`:** a single quiet line ("Read “Article”", "Read 3 tabs · 1 more", "Searched history for 'flights'") that expands to show details.
- **A long task** (*built 2026-11-25*; mocks/assistant-long-turns.html, the owner's OK): what the assistant writes between its steps is an update, a paragraph of its own, in its place between the steps before and after it. Past three updates, the earlier ones fold into **Earlier in this task (N)** (a quiet full-width button, `text-small`, `fg-muted`, a chevron that turns when open; its words are its name, with `aria-expanded`): closed, the folded steps' quiet row under it, and what the page set off or *Stopped: you used the tab* in view under that, never hidden in the line; open, the earlier updates in place, muted, behind a hairline, with their steps between them. While it works the latest two stay in view, with *Working…* under them; once it's done, only its final answer, in full. A card still waiting for you (a read, an act, a fill's values) is never folded away. Replies from before fold nothing, and a turn of three updates or fewer shows each in its place. The updates are kept with the reply (where each starts, and what came just before it), so a chat reopened, or imported, shows the same.
- **`ApprovalCard`** ("Asking permission"): what the assistant wants to read, in plain words ("Read “Pricing”", "See the list of your tabs"), with the target listed.
  - Buttons: **Allow once** (⌘↵ / Ctrl+↵) · **Allow for this chat** · **No** (Esc).
  - *As built (M1.6):* those keys work from the message field too, while a card waits; the question is announced to screen readers.
  - The card never auto-accepts. Once answered it shrinks to a muted line (*Allowed*, *Not allowed*).
- **`FillCard`** (*built 2026-10-25*; D16, ARCHITECTURE.md §11.6): the assistant's values for a form you asked it to fill, in the timeline where it proposed them, on the approval card's surface with its accent ring while it waits. Nothing goes into the page until you press Fill.
  - **Head:** *Fill this form on example.com*, then in `fg-muted`: *Nothing goes into the page until you press Fill, and you send the form yourself.*
  - **One row per field:** a checkbox to keep it (named *Fill “Email”*, on to start), the page's label, and *Required* in `text-micro`, `fg-subtle`, at the row's end. Under it the value, editable, on `item-hover` (`radius-sm`, `text-small`): a text field (a date, time, number, email, phone or address field for those types, never taking more than the page's field does), a text area, a select of the field's choices (a radio group's too), or *Checked · Not checked* for a checkbox. A field left out dims to half.
  - **What Chord left out,** in `fg-muted`: *Left out: Password, Card number and Verification code. Chord never fills passwords, payment details and one-time codes, so fill those yourself.* A page with more fields than the assistant reads at once: *This page has more fields than are read at once: these are the first.*
  - **Fill 5 fields** (the accent pill; its count follows what you keep, and it's off at none; ⌘↵ / Ctrl+↵ inside the card) · **Not now** (quiet, Esc). They stay at the timeline's bottom edge while a long card scrolls under them.
  - **Before Fill can work,** a line in `danger`: *Go back to “Sign up” to fill it.* (another tab is in front; the card waits), or a value the field won't take (*Name is longer than the field takes (20 characters).*).
  - **In the page:** each field outlined in the chord's accent for a moment, the first scrolled into view (at once with reduced motion), and the toast *Filled 5 fields on example.com* · **Undo**.
  - **Ended,** it shrinks to its head and a line in `fg-muted`: *Filled 5 fields.* (and, for a field the others changed as they went in, *Region changed as the other fields went in, so Chord left it alone. Ask again for it.*) · *Filled 5 fields, then undone.* (and *1 field you changed since stayed as you left it.*) · *Not filled.* · or why nothing went in: *The form changed since it was read, so nothing was filled. Ask again.* · *The page moved on since the form was read, so nothing was filled. Ask again.* · *The form isn’t on the page any more, so nothing was filled.* · *The tab is closed, so nothing was filled.* · *This site can’t be read any more, so nothing was filled.* · *What it can read is set to Nothing, so nothing was filled.* · *Newer values are below.* · *The page didn’t answer in time, so Chord can’t say what went in. Check the form.*
  - **Undo after the page moved on:** the toast *Couldn’t undo: the page has moved on*.
  - **Accessibility:** a group named by its head, described by its first line; screen readers hear *The assistant suggests values for 5 fields on example.com. Check them, then Fill or Not now.* Only the card's own keys fill: the message field's ⌘↵ never writes into a page.
  - After a relaunch it's an activity line (*Filled 5 fields in “Sign up”*): Chord never keeps the values.
- **A page that may have text written for an AI** (with a local model only, S21): over the answer, a note on a light `warning` tint with a warning sign, *This page may have text written for an AI, not for you. Check this answer against the page.* and *Show the text*, which opens the passages as the page has them, so a wrong one is seen for what it is. It's Chord's own check and misses most tricks, so nothing on screen says or implies that an answer without the note is safe, and the standing warning (§8.6) says the opposite. It stays with the answer, and screen readers hear it when the answer's done. A step that would list your tabs after a page says *Didn't list your tabs, because it had read a page. Ask about your tabs and it can.*
- **Working:** a dot and *Working… 12s* while a reply streams (with a local model that isn't in memory yet, *Loading qwen3.5:9b (6.6 GB) · 12s. The first answer takes longer.* in its place until it is, said once to screen readers; only when Ollama says so, never a guess); text renders as it arrives, with no typing animation.
- **Follow:** the list follows new text until you scroll up more than 40 px; then a **Jump to latest** pill appears.
- **Composer:**
  - `ContextChips` above the input. The current tab is attached by default as a removable chip (*Reading example.com*; "This tab · example.com" before 2026-10-25), except under *Ask every time*; sites the assistant can never read are never offered. The chip's tooltip says what's sent where, and that removing it means you're asked first.
  - **What it can read** (*built 2026-10-25*), above the messages: one chip saying what the chat does now (*Reads this tab*, *Reads this chord*, *Reads all tabs*, *Asks before reading*). It opens a menu of the four, each with its name and a line on what it allows (Settings' wording), the current one in bold; ↵ opens it on the current one. *(Reworked the same day: a radio group of four short labels didn't fit the panel, and "This chord" was cut off.)* It's the chat's own scope (ARCHITECTURE.md §11.3). With Settings → Assistant → *Nothing*, the chip gives way to **Reads nothing** and **Change in Settings**, which opens Settings → Assistant. No chat can loosen it. There's no chip, no **@**, and no image chips, and the empty chat suggests things that need no page (*Explain this simply*, *Help me write a reply*).
  - **Images** (*built 2026-10-25*): one asked about from the command bar, or a screenshot's **Ask about it**, is a thumbnail chip with ✕ before the tab chips. Up to four; a fifth replaces the oldest. They go with the next message, which may be images alone. The model gets the picture itself: the command bar's at most 1,000 px a side, a screenshot's at most 1,568 (what Claude reads best). A user message shows its images as thumbnails above its words; Edit and send again brings them back with the words.
  - `@` opens a picker of this chord's tabs.
  - **It grows with its text,** wrapped lines included, however the text got there, and shrinks again. From 40% of the panel's height on it scrolls (#719). The chat above stays at its end if it was there, and otherwise doesn't move.
  - **You can make it taller:** drag the line above it. Split view's pill shows on that line while the pointer or the keyboard is there. It's 60% of the panel at most, and less where there's no room: a quarter of the panel stays the chat's, up to 112 px, so a waiting card's answers show, and Send and Stop are always whole (what's queued scrolls first). It's kept as a share of the panel's height for that window until it closes. Double-click puts it back to growing by itself, and so does dragging it down to one line. With the keyboard it's a separator after the chat: ↑ and ↓ (with Shift, further), and Enter for growing by itself.
  - Enter sends; Shift+Enter adds a line; ↑ in an empty composer recalls your last message; Esc stops a reply.
  - **A microphone** beside Send writes down what you say into the box (§7.19).
  - Messages sent while the assistant is answering are **queued** as chips (removable) and go in order.
  - Send turns into **Stop** while a reply streams. Each chat keeps its own draft.
- **States:** *Off* (not shown at all) · *Off in this chord* (a note and **Turn on in this chord**) · *Intro* · *Setup* · *Ready, empty* (three suggestion chips, and *Continue “title”* after 12 hours idle) · *Streaming* · *Needs approval* · *Provider error* (plain cause plus fix, e.g. "Claude Code isn't signed in. Run `claude auth login` in a terminal, then try again.").
- **In the sidebar:** the assistant's icon, small, on tabs it read while the chat is open (*Read by the assistant*).

### 7.9 Split view, Peek, mini window, hidden chrome

| Component | Spec |
|---|---|
| **Split view** | 2–4 panes, each its own rounded frame, separated by 8 px gaps. The focused pane gets a 2 px accent ring in the gap (at full strength: the accent's 3:1 over the tint is what makes it visible; it was 50% before the M1.6 accessibility pass). Dividers are invisible until hovered, then show a 4×32 px pill (`fg` at 30%); the cursor shows the resize direction. Minimum pane width 320 px; double-click a divider to equalize. **In the sidebar** a split is one row: up to 4 favicons in a line plus a joined title ("Docs + Figma"), expandable to show its members. |
| **Peek** | Scrim plus a card up to 88% of the frame (max 1200×900), `radius-lg`, `shadow-modal`, with a 40 px header (domain · *Open in Today* ⌘↵ · *Close* Esc). It enters from scale 0.92 at the click point (`overlay`). Promoting it grows the card into the frame (`smooth`) and the page becomes a Today tab.<br>**Moving and resizing** *(2026-11-21)*: drag the header's empty part to move the card (cursor `grab`, then `grabbing`; it lifts with `shadow-lift` over `shadow-modal` while it moves); the empty part's tooltip says *Drag to move*. Drag any edge or corner to resize it, down to 360 × 240. It always stays wholly inside the window's page area, while dragging and when the window resizes or the sidebar docks or collapses. Double-click the header's empty part to put it back in the center at its default size, on `overlay` (with reduced motion, at once). The buttons and the site's name and title click as before. The next Peek in the window opens where the last was left, at that size, growing from its click as before; each window remembers its own, in memory only, until Chord quits. See §8.5. |
| **Mini window** | A small window (remembers its size; default 900×640) with a 36 px bar showing the domain, **Open in ▾ [chord]**, and close. Neutral tint. Promoting it fades the window out, and the tab lands in the chosen chord's Today with the pin bloom. On Wayland the compositor places the window.<br>**As built:** each link gets its own mini window, cascaded from the middle of the screen. The bar shows a lock or globe with the domain, *Copy link*, and a split button: **Open in [icon] [chord]** moves the page (⌘↵ / Ctrl+Enter), and ▾ picks another chord from a menu, which moves it there at once. Close is the window's own caption control (traffic lights on macOS, the caption buttons on Windows and Linux), as for Chord's other windows. A thin line along the bar's bottom shows loading. Chord launched just to open a link shows only the mini window. ⚠ Not yet: the pin bloom on arrival (the tab just appears at the top of Today), and the fade on Linux (it closes at once). |
| **Auto picture-in-picture** | Leave a tab while its video plays and the video pops out into a floating window over everything, including other apps. Come back and it slides home inline.<br>**The window is Chromium's native PiP window**, the same one Chrome and Dia use. Its controls appear on hover: ↖ *back to tab* (top-left), the site's origin (top-center), ✕ (top-right), play/pause with the site's skip buttons (e.g. −10 / +30), and a progress bar. Chord doesn't restyle or animate this window; the OS and Chromium own it.<br>**In the sidebar** the tab's speaker icon becomes a PiP glyph (Lucide `picture-in-picture-2`). Clicking the glyph brings the video home.<br>**Settings:** *Pop out playing videos when you switch away*, **off by default** since 2026-10-25: a video leaving by itself was jarring, and Now playing in the sidebar pops one out on request. A per-site "Don't pop out" in the site menu is planned.<br>Details and limits: ARCHITECTURE.md §9. |
| **Minimal mode** (sidebar collapsed; the brief's "hidden chrome") | Specified in §3.3. Toggled by the bar's ◧ button, the sidebar's collapse button, the command bar ("Hide sidebar"), or the toggle shortcut. Peek reveal, when Settings → Appearance turns it on (off by default): pointing within 6 px of the left edge for 120 ms, or hovering ◧ for 300 ms. In OS fullscreen the bar itself auto-hides. |

### 7.10 `NowPlayingCard`

*Built 2026-10-24.* Media playing in a tab you aren't looking at, at the bottom of the sidebar, as Arc has it.

- **When:** media you left playing: it was playing when another tab, chord or window took its tab's place (a split's panes on screen count as shown), or you played or paused it from the card. A background tab that starts playing on its own (an autoplaying video in a tab you opened behind) gets the speaker on its row, not the card; media you paused before leaving doesn't come back as a card. Media in another chord shows too, so music started in Work keeps its controls when you switch to Personal. A normal window never shows a private window's media, and a private window shows only its own. The card stays a minute after the media pauses, so it can be played again from there; closing the tab or leaving the page ends it at once, though a tab you left playing that plays again on its next page comes back.
- **Several at once:** the one that started most recently in full; under a hairline (`divider`), up to two more as one-line rows, newest first: favicon and title (the track's when the page says, else the tab's) as a button to the tab, then picture-in-picture for a video, Mute and Play / Pause as icon buttons. Which video is out is yours to choose: Chromium has one picture-in-picture window, so popping out another swaps them, and the one that comes back plays on in its tab. With auto picture-in-picture on, the first video you leave pops out on its own and the next ones stay in, until you choose. More than that: *and 2 more* (`text-micro`, `fg-muted`), which shows the rest.
- **Where:** under the toasts, above the extensions shelf and the footer; the sidebar's width less 16 px. In minimal mode it's there while the sidebar peeks.
- **Anatomy:** 36 px tall when the page says nothing about what it plays, 84 when it does.
  - What plays, from the page's Media Session: the artwork at 40 px (`radius-xs`, concentric with the card), the track in `text-label` and *artist · album* in `text-small`, `fg-muted`, each on one line with an ellipsis. Without artwork, the text alone.
  - The tab: its favicon and title (`text-small`, `fg-muted`), a button that goes to the tab. Then **picture-in-picture** (`picture-in-picture-2`) for a playing video; once it's out, by Chord or by the site's own button, *Back to the tab* (`picture-in-picture`, pressed), which brings the tab on screen with the video back in it, as the PiP window's own button does; **Mute / Unmute** (`volume-2` / `volume-x`); and **Play / Pause**: a 28 px `accent` circle with a filled glyph in `accent-fg`, the card's one accent.
  - Play and Pause show only for a player in the page itself. One in an embedded frame (a video in an article) can be muted from the card, but not paused (ARCHITECTURE.md §9). On sites whose player keeps its own state or plays from outside the page (Twitch, SoundCloud, Bandcamp), they read and press the site's own button, so the site's player agrees (`main/media-sites.ts`; docs/testing/media-sites.md lists the hand checks).
- **Surface:** `item-hover` on the chord's tint, `radius-md`, padding `space-1`: a soft square like a favorite's, in the chord's own colors, light and dark. The buttons are the sidebar's icon buttons. Windows High Contrast adds a `CanvasText` edge.
- **Motion:** it rises 8 px and fades in on `overlay`, and leaves with `fade-fast` and a 4 px drop; with reduced motion, opacity only. It belongs to *Animate the sidebar* (§6.8): off, it just appears. When what it shows changes, it changes in place.
- **Accessibility:** a group named *Now playing*, outside the sidebar's trees, so its buttons are ordinary Tab stops, named for what they do: *Go to tab: [title]*, *Pop out the video*, *Mute tab*, *Pause*; a row's name the title it plays: *Go to tab: [title]*, *Pop out the video: [title]* (or *Back to the tab: [title]*, pressed), *Mute: [title]*, *Pause: [title]*. Going to the tab, or the card leaving with the keyboard in it, hands the keyboard to the sidebar's tab. A new track isn't announced.
- **The OS's own controls** (Windows' media flyout, macOS's Now Playing, Linux's MPRIS) come from Chromium, not this card: ARCHITECTURE.md §9.
- **Chord Player** (§7.14) is on the card as the tab it plays for would be, once something has played in it, until it closes.
  - Its line reads *[tab's title] · Chord Player*.
  - Instead of *Go to tab*, the button is ***Back to the player*** (it brings the player forward; named *Back to the player: [title]*).
  - Mute is the player's own (*Mute Chord Player* / *Unmute Chord Player*), not the tab's.
  - Play and Pause work as for a tab; there's no picture-in-picture button (the player's page has its own).

### 7.11 `ReaderView`

*Built 2026-10-24.* A page's article on its own, in Chord's typography and the chord's colors, without the site's layout, ads or scripts, as Firefox's and Safari's reader views show it. How it works, and why nothing in it can run: ARCHITECTURE.md §9.

- **When it's offered:** while the page on screen reads as an article (Chord asks once it has loaded, and again a few seconds later), a book (`book-open-text`, 16 px) shows beside the address: in the top strip on Windows and Linux and in the minimal bar, or right of the URL pill on macOS with the sidebar docked. It's an icon button named *Reader view*, pressed while reader view shows (`aria-pressed`, the active row's raised surface), with the keys in its tooltip. Also: the tab's menu (*Show in reader view* or *Leave reader view*, bringing the tab to the front), the command bar (*Show reader view*, *Leave reader view*), the View menu, and **F9** (⌘⌥R on macOS), page-first. Asked on a page with no article, a toast says *Chord couldn’t find an article on this page.*
- **Where:** in the frame, in place of the page, with the frame's radius and shadow; each pane of a split can show its own. The page waits behind as it was: Esc, ✕, the button or the keys bring it back, scrolled where you left it. Following a link from it in the tab leaves reader view, as the page goes.
- **Anatomy:**
  - **Bar**, 40 px, staying on top as the article scrolls: the book and the site's name (`text-small`, `fg-muted`) on the chord's tint over `surface`, a hairline under it; on the right *Text and colors* (`a-large-small`) and *Close reader view* (✕; its tooltip names Esc and the keys).
  - **The article**, one column at the line width you chose, centered, `space-10` above and `space-16` below: the title (reading `title`, lines balanced), a line under it with the byline and *8 min read* (`small`, `fg-muted`), then the text in reading `body`, selectable.
  - Headings start at h2 under the title and never skip a level. Links are `accent`, underlined, thicker on hover; they go where the tab's would (Peek from a pinned tab to another site, §8.5; ⌘/Ctrl-click or the middle button, a tab behind). Images fill the column at most (`radius-sm`), captions in `small`, `fg-muted`. Quotes get a 2 px `divider` rule and `fg-muted` text; code is in the computer's monospace on `item-hover`, wrapping; tables are `small` with hairline rows, and a wide one scrolls sideways in a region of its own.
- **Text and colors:** a card under its button (`surface-raised`, `shadow-popover`, `radius-md`, 320 px, `space-3` padding) with four segmented choices on `item-hover`, the chosen one raised: *Text size* (smaller · the size in px · larger, over the six sizes of §4.2), *Font* (Sans: Onest; Serif: the computer's), *Line width* (Narrow, Medium, Wide), and *Colors*, each with a swatch of its page and ink: **Chord** (the chord's own theme, light or dark as the chord is; the default), **Light** and **Dark** (neutral, Graphite), **Sepia** (warm paper and brown ink). A change applies at once, to every reader view, and is remembered (Settings keeps it, from a private window too: it says nothing about what you read). The zoom keys and Ctrl + wheel change the text size as well, as in Safari. Esc or a click elsewhere puts the card away.
- **Contrast:** every theme keeps text, secondary text and links at 4.5:1 or more on its page and focus rings at 3:1 (`createReaderTheme`, tested as the chord themes are).
- **Motion:** none of its own. Reader view comes in once its article is laid out, so no blank frame shows, and goes at once; only its buttons' hover fades remain, which reduced motion removes.
- **Accessibility:** the bar is the page's banner and the article its main landmark, with one h1, the title. Space, Page Down and the arrows scroll it as it opens (it takes the keyboard); F6 counts it as the page. The card's choices are radio groups (one Tab stop each, arrows choose); Esc closes the card, then reader view. An image without a description is decoration (empty `alt`), and a link with nothing to name it isn't one. Printing prints the article alone. Windows High Contrast: the card gets a `CanvasText` edge, a chosen option `Highlight`.
- **Private windows:** the same, in the window's graphite colors with the Chord theme; images come through the window's own sign-ins, and nothing of the article is kept.

### 7.12 `CaptureLayer`: screenshots

*Built 2026-10-24.* The maintainer's Screenboard extension, built in: an element, an area, what's on screen or the whole page, straight to the clipboard.

- **Starting:** ⌘⇧2 / Ctrl+Shift+2 (reserved; Arc's key, clear of macOS's own ⌘⇧3/4/5), *Take a screenshot* in the ⋯ menu, the page's right-click menu and the command bar (and File on macOS). It takes the page in front: the focused pane of a split, Peek's page while it's open, the whole window in fullscreen. With no page there (an error or crash page, a new tab), a toast says so.
- **One mode.** The overlay covers the window; the page stays clear and the rest dims (`scrim`). The pointer over the page is a crosshair.
  - **Hover** outlines the element under it (`focus-ring` width, `accent`, a 12% `accent` fill) with a label above: what it is and its size, "div#box · 200 × 120". **Click** takes the whole element, even where it runs past the screen.
  - **Drag** draws an area (a dashed hairline, 8% fill) with its size; let go to take it. A drag under 4 px is a click.
  - **The bar**, a pill centered at the page's top (`surface-raised`, `shadow-popover`): *Click an element or drag an area* in `fg-muted`, **Visible** (V), **Full page** (F), and ✕ (Esc).
  - **Keys:** ↑ and ↓ step to the element's parent or child, Enter takes it, V and F as above, Esc cancels. The wheel still scrolls the page. A click outside the page cancels.
- **After:** it's on the clipboard at once, as a PNG, and a toast says *Screenshot copied* with **Save**, which puts it in Downloads as "Screenshot 2026-10-24 at 18.32.10.png" and lists it there. ⌘Z never presses Save. Where the assistant may see that page (set up, on in this chord, not a Never site), the toast also has **Ask about it**, which puts it in the assistant's composer and opens the panel.
- **Recent screenshots:** the downloads panel lists them under its downloads, newest first: a thumbnail, the page's title, when and how big, then Ask about it (where the assistant may see that page; the panel steps aside for the assistant's), Copy, Save and Delete, and Clear for all. Up to 50, within 256 MB. Settings → Privacy → *Keep recent screenshots* (on) turns this off, deleting them. A private window's are in memory only, listed only in that window, and gone with it.
- **What can't be pictured:** video under DRM comes out black, as in every browser.
- **Accessibility:** a dialog named *Take a screenshot*, described by its hint, with the keyboard in it; the bar's buttons are ordinary Tab stops; the element under the pointer is announced politely ("div#box, 200 by 120"). Forced colors draw the outline and label in `Highlight`.

### 7.13 Sharing: the picker, presenting mode, and what's shared

*Built 2026-10-24* (ARCHITECTURE.md §9, *Screen sharing* and *Presenting mode*).

- **The picker (`ShareCard`).** A card in the popover at the frame's top-right, like a permission prompt, a little wider (`size-popover-card` plus `space-16`), with `shadow-card`. "Choose what to share with **meet.google.com**", and ✕ (or Esc) to refuse.
  - **A tab · A window · Entire screen**, a segmented row, A tab first and chosen to start with. Tabs are 32 px rows: the site's icon, the title, and the site in `text-small` and `fg-muted`. The asking tab leads, with *This tab* in `text-micro` and `accent` where its site would be. A picked row gets `item-active-bg` and a 2 px `accent` ring inside it. Nothing is picked to start with, so Share is never one click from a page sharing itself; going to screens picks the only screen there is.
  - **Screens and windows** are thumbnails two to a row, named at once; their pictures fill in when they arrive, and "Finding screens…" stands in until the list does.
  - **Sound:** *Share the tab's sound too*, ticked to start with; *Share your computer's sound too* (Windows only), not.
  - **macOS 15 and later, and Wayland:** no segmented row. The tabs, and *Screen or window…* (`monitor-up`, a secondary pill at the start of the buttons), which opens the system's own picker; its tooltip says whose ("Opens macOS's own picker").
  - Cancel · **Share**, the accent pill, once something's picked. Double-clicking a row shares it at once.
- **Presenting mode's indicator (`PresentingCard`).** While the mode is on, a card in the sidebar under the toasts, above Now playing: `presentation` in `danger` (the color that says "live", as Stop sharing's does), *Presenting* in `text-label`, "History, previews and notifications are hidden" in `text-small` and `fg-muted` on one line, and **Turn off**, a quiet text button. The same soft square as Now playing (`item-hover`, `radius-md`, padding `space-1`). It rises 8 px and fades in on `overlay`, and leaves with `fade-fast`; it belongs to *Animate the sidebar* (§6.8), and with reduced motion only fades. It's a group named *Presenting mode*. In the minimal bar, where the card is folded away, a chip stands in: the icon, *Presenting* and ✕ on an `item-hover` pill, named *Turn off presenting mode*. Turned off while a page still shares, it stays off until a share starts again. Windows High Contrast gives both a `CanvasText` edge.
- **The switch,** for when another app (Zoom, Teams) shares Chord's window: the command bar's *Start presenting* / *Stop presenting*, View → *Presenting Mode* on macOS and *Presenting mode* in the ⋯ menu (checked while it's on), and ⌘⇧P / Ctrl+Shift+P (page-first, §14). Settings → General → Sharing → *Hide the sidebar while presenting* (off by default) collapses every docked sidebar while it's on, the usual way, and docks them again after.
- **What's shared, shown.** A shared tab on screen has a 2 px edge in `danger` just outside its frame (or its split pane, inside the focused pane's ring), in the bezel the page's view doesn't reach. A window a page is sharing, as a window or on a shared screen, has a 2 px edge in `danger` all the way round inside it. Beside them, in the sidebar, the sharing tab's row has Stop sharing and the shared tab's has *Stop sharing this tab*. With forced colors the edges are lines in `Highlight`.

### 7.14 Chord Player

*Built 2026-10-25* (ARCHITECTURE.md §9, D4). The streaming services that need Widevine play in Chord Player, a companion app with a window of its own (S14's approach (a) on every OS). It should read as part of Chord: the chord's colors, Chord's type, and always a way back. Its bar takes the interface size (§10), as it opens and when the size changes: taller, with the window's smallest size to match. The service's page and its video are never zoomed.

**The DRM notice's states** (the popover card above; `PlayerAction`). Chord Player is offered first, in a full-width row of its own between the notice's line and the other browsers, which drop to secondary buttons.
- **Install:** **Install Chord Player (about 125 MB)**, the download's size in decimal megabytes; **Update Chord Player (about … MB)** when the installed one is too old for this Chord.
- **Installing:** a 4 px progress bar (`accent` on `item-hover`, `radius-full`) under a line in `text-small`, `fg-muted`, tabular figures: *Downloading Chord Player · 42%*, *Checking the download*, *Unpacking Chord Player · 80%*. A `progressbar` named *Installing Chord Player*, its value text the same line.
- **Ready:** **Open in Chord Player**. Installing ends here too: the page then opens in the player.
- **Opening:** the same button, disabled: *Opening in Chord Player…*.
- **Failed:** why, in `danger`, `text-small` (an `alert`), then **Try again**:
  - *Chord Player didn't download. Check your connection and try again.*
  - *The download didn't match its signature, so Chord didn't install it.*
  - *Chord Player couldn't be unpacked. Check there's room on the disk and try again.*
  - *Chord Player didn't start.*
  - *Chord Player couldn't get Widevine from Google. Check your connection and try again.*
- **The line:** with Chord Player offered, *It needs Widevine, the copy protection streaming services use. Chord Player, a companion app with Widevine, plays it in a window of its own.* On Linux it adds *On Linux, some services play only in lower quality, or not at all.*
- **Never** in Google-free mode or a private window: there the card is as before, with other browsers only.

**The player's window.** Frameless, with a 40 px bar (`size-player-bar`) above the service's page. The bar wears the chord the service came from: its base and tint (as a solid window draws them, light or dark as the chord is), in Chord's type.
- **Left to right:** a 16 px rounded square in `accent` (`radius-xs`), the service's name in `text-label`, then, while Widevine installs on first use, *Getting Widevine ready…* in `text-small`, `fg-muted`.
- **On the right:** **Back to Chord** (an arrow-left and the words; a 28 px pill in `item-hover`, `item-active-bg` on hover, `focus-ring` outline), then the window's controls.
- **Window controls** are the OS's own:
  - macOS: the traffic lights, centered in the bar, 76 px kept for them on the left;
  - Windows and Linux: the caption buttons through the title bar overlay, on a transparent ground so the tint runs under them, with 138 px (Windows) or 120 px (Linux) kept on the right.
  - The bar is the window's drag region; the button isn't.
- **Before Chord sends the chord's colors:** Chord's default theme in the system's appearance. When the chord's colors or the appearance change, the bar follows.
- **Fullscreen** (a video's) covers the bar; leaving brings it back. Picture-in-picture is Chromium's window, as in Chord.
- **Sign-in popups** a service opens are small windows of the player's own (520 × 700), without the bar.
- **On Windows** the window joins Chord's taskbar button. On macOS it's an app of its own in the Dock and Cmd+Tab, named *Chord Player*.
- *Icon:* Chord's, for now; one of its own is a follow-up.

**The tab that stays** (`PlayerState`, in the frame where the page was). *Playing in Chord Player* (`text-heading`), *[host] plays in Chord Player, in a window of its own. This tab stays here.* (`fg-muted`), then **Show the page here** (secondary pill) and **Back to the player** (the `accent` pill), side by side. A `status`, so it's announced once.
- The page waits behind it, hidden; the DRM notice doesn't show over it.
- *Show the page here* shows the page again (to manage the account, say); the notice then offers *Open in Chord Player* again.
- Closing the player, or the tab leaving its service, does the same.
- Only one tab at a time: opening another service's page in the player moves it there.

**In the tab, on Windows** (ARCHITECTURE.md §9, *Playing in the tab*). The page plays where the tab's page would be: no window of its own, no bar. The tab's chord, the sidebar and the strip are around it, as for any tab.
- Its corners are rounded as the frame's are. It moves and resizes with the window, and hides when the tab isn't shown.
- When Chord draws over the tab (the command bar, Peek, a hover preview, an extension's popup, the sidebar sliding over), a still picture of the page stands in for it until it's back.
- While Widevine starts, the frame says *Starting Chord Player…* (`text-label`, `fg-muted`) on `surface`.
- Clicking the video gives it the keyboard; Chord's shortcuts still work from it. Closing the tab, or leaving the service's page, closes the player.
- The notice's line says *plays it right here, in this tab*; Settings says *right in the tab*.

**Settings → General → Chord Player** (after Spelling):
- **Installed:** *Chord Player 0.1.0*, *Plays Netflix, Spotify and the other services that need Widevine, in a window of its own, on castLabs ECS 44.9.3.* An update waiting adds *Version 0.1.1 starts the next time it opens.*
- **Remove** is a link button that asks once more inline: *Remove it and its sign-ins?* (for 5 seconds), then *Removing…*.
- **Not installed, with a release to install:** *Plays Netflix, Spotify and the other services that need Widevine, in a window of its own. The download is about 125 MB.* and an **Install** link button (**Update** when the installed one is too old for this Chord). It installs only: nothing opens.
  - **Installing:** the row's label is the notice's line (*Downloading Chord Player · 42%*, *Checking the download*, *Unpacking Chord Player · 80%*), *You can keep browsing.* under it, and no button. Then the installed row.
  - **Failed:** the notice's sentence for why (*Chord Player didn't download. Check your connection and try again.*, and the others above) with **Try again**.
- **Not installed, nothing to install yet** (Chord is still asking, or found no release): *It installs from the notice on their pages.*
- **Google-free mode:** *Off in Google-free mode, because Widevine, which it plays with, comes from Google.*
- **Where it can't run** (a Flatpak, Linux arm64), nothing shows.
- Settings → Privacy → Google-free mode lists it under *Also changed*.

### 7.15 Effects

*Built 2026-10-25* (ARCHITECTURE.md §9, D13). Your own styles for a site, in place of Arc's Boosts: your CSS, elements you hid, a few presets, and patches the assistant writes when you ask. Each one can be switched off and kept, and a hidden element or a patch from the assistant can be edited. The **Dry/Wet** switch, named for the mix knob on an effects pedal, takes them all off at once (dry) and puts them back (wet), on one site or on every site, over whatever each one's switch says. They stay on this computer.

- **Where they are:**
  - **Beside the address**, while the site in front has Effects: a button with Lucide's `blend` glyph (16 px, `iconButton`), right after reader view's book (§3.2, §3.3). Wet, it has the active row's raised surface (`item-active-bg`, `shadow-raised`); dry, it's plain, its glyph in `fg-subtle`. Its name says which, *Effects: wet* or *Effects: dry*, with the keys in its tooltip. A click opens the card. A site without Effects shows nothing: the page keeps the room.
  - The page's right-click menu (*Effects for this site…*, *Hide an element…*), View on macOS and the ⋯ menu's *Effects* on Windows and Linux, the command bar (*Effects for this site*, *Make this site dry* or *wet*, *Make every site dry* or *wet*, *Hide an element on this page*), and Settings → Effects.
  - **⌘⇧E / Ctrl+Shift+E** (page-first) makes the site in front dry or wet, with a toast that says which: *Dry: example.com shows as it comes*, *Wet: example.com shows your Effects*. On a site without Effects it opens the card.
- **The card (`EffectsCard`)** sits in the popover at the frame's top-right, as the find bar does, so the page stays clickable and every change shows on it as you make it. `size-popover-card` plus `space-10`, `surface-raised`, `shadow-card`, `radius-md`; at most `size-popover-max` (520 px) tall, its head staying put while the rest scrolls inside.
  - **Head:** the glyph in `accent`, *Effects on* **example.com**, then **Dry · Wet**, a segmented pair (the site's own switch, Wet first chosen), and ✕ (Esc).
  - **Every site dry:** a line under the head, *Every site is dry.* in `fg-muted`, and **Make every site wet**, a quiet text button.
  - **A private window:** *Changes here last until this window closes.* in `fg-muted`.
  - **Presets:** three chips that turn on and off (`aria-pressed`; an on chip has the raised surface and a check): *Reading width*, *Dark*, *No sticky bars*. Each one's description is its tooltip: *Keeps lines of text to a comfortable length.*, *Dark colors, for a site that has none.*, *Headers scroll away, and cookie banners stay hidden.*
  - **Each one's switch** *(2026-10-25)*: your CSS, each hidden element and each patch from the assistant has one, as Settings' (`size-switch-*`, `accent` when on). Off keeps it in the card, its name in `fg-muted`, and applies nothing of it; the page follows at once. A switch is its own undo, as a preset's chip is: no toast. Dry · Wet stays over them all.
  - **A row** (a hidden element, a patch from the assistant), on `item-hover`, `radius-sm`: its switch, its name cut short with an ellipsis (all of it in the tooltip), **Edit** (`pencil`, an icon button) and **Remove** (✕), with Undo. Edit opens the row's editor under it, and its first field takes the keyboard; only one is open at a time. Its fields are `text-small` on `surface-raised`, each with a `fg-muted` label above, and apply after a 300 ms pause, as your CSS does. **Done**, a small secondary pill at its end, or Esc closes it, and the keyboard goes back to Edit; Esc closes the card only after.
  - **Hidden:** **Hide an element…** (`mouse-pointer-click`), a secondary pill. The card steps aside for the picker (below) and comes back when it's done. Under it, each element you hid, one row each: its switch (*Hide div#sidebar*), its name in the computer's monospace (*div#sidebar*; the tooltip adds its selector when you renamed it). Remove shows it again for good: *Showing div#sidebar again* · **Undo**. Its editor: **Selector** (monospace), so a selector that matched too much can be narrowed, and **Name**. Under them, in `fg-muted`: *Another hidden element has this selector.* (and it isn't used), *Chord can’t use this selector, so it hides nothing.*, *It’s off, so it hides nothing.*
  - **Your CSS:** its switch (*Use your CSS*) before the label once there's CSS, or while it's off; off, the text in `fg-muted`. A text field in the computer's monospace, `text-small`, six lines tall and growing to fourteen, on `item-hover`, placeholder *body { font-size: 18px }*. What you type applies after a 300 ms pause. When Chord left something out it says so under the field in `fg-muted`, `text-small`: *Left out url() on line 3. Effects never load files.* (or, for what Chord doesn't know, *Left out foo() on line 2, which Chord doesn't know.*).
  - **Asking the assistant**, only where it may read the page (set up, on in this chord, not a Never site, not a private window): a one-line field with the assistant's icon, *Restyle this site…*, Enter sends. While it writes, the field gives way to *Claude Code is writing… 8s* and **Stop**. Each patch the assistant wrote is a row: its switch (*Use “Green headline”*), the assistant's icon in `fg-muted`, its summary (your words when it gave none; the tooltip adds *You asked: …*), Edit and Remove (*Removed “Green headline”* · **Undo**). Its editor: **Name** (its summary; emptied, the row shows your words) and **CSS**, your CSS's field on `surface-raised`, holding the patch as the assistant wrote it, without the `!important` Chord adds. What you type goes through the same checks as your CSS, and what Chord left out shows under the field as it does there; *It’s off, so the page doesn’t show it.* while it's off. When a request gives nothing, why, in one sentence in `danger`, `text-small`; what Chord left out of a new patch, in `fg-muted`.
  - **Foot:** *Remove all Effects on this site*, a quiet text button, with Undo.
- **Hiding an element** uses the screenshot picker's layer (§7.12) in its second mode: the page clear, the rest dimmed, the element under the pointer outlined with its name and size. A click hides it at once, and you can go on clicking. ↑ and ↓ step to the parent or child, Enter hides the outlined one, the wheel scrolls. The bar: *Click what to hide on example.com*, then *2 hidden* once there are any, and **Done** (Esc). Done shows one toast, *Hid 2 elements on example.com* · **Undo**. The element is found again on the site's other pages by a selector Chord makes from it (its id when that's unique, else a short chain of tags and classes).
- **What's kept, and where:** by site (the host, without `www.`), shared by every chord. A private window uses what you saved; what you change there lasts until it closes. Asking the assistant isn't offered there.
- **Accessibility:** a dialog named *Effects on example.com*, which takes the keyboard when it opens; Esc closes it and the keyboard goes back to the page. Dry · Wet is a radio group, the presets toggle buttons, each item's switch a switch named for what it does on (*Use your CSS*, *Hide div#sidebar*, *Use “Green headline”*). The hidden elements and the assistant's patches are lists; each row's Edit (*Edit div#sidebar*, expanded or not) and Remove (*Remove “Green headline”*) say whose they are, so a name cut short is whole for a screen reader. An open editor is a group (*Editing div#sidebar*) with labelled fields. The picker announces each element it hides, politely. With forced colors the card gets a `CanvasText` edge, the chosen chip and Dry · Wet `Highlight`, the item switches an edge and `Highlight` when on, the text fields a `CanvasText` edge.
- **Motion:** the card rises in like the other popover cards (`overlay`); nothing else of it moves but the switches' knobs, as Settings' do (`snappy`).

**Settings → Effects** (after Privacy):
- **Every site:** *Wet · Dry*, a segmented choice, with *Dry shows every site as it comes, and keeps your Effects.*
- **Sites**, newest change first: the site, what it has (*Your CSS · 2 hidden · Dark · 1 from the assistant*, then *· 1 off* when some are switched off), a switch named *Wet* for its own Dry/Wet, and **Remove**, which asks once more in place for 5 seconds (*Remove?* **Remove** · Cancel). It lists sites, not their items: each item's switch and editor are in the site's card.
- **No sites yet:** *Sites you restyle show up here. Open a site's Effects from the page's right-click menu or the command bar.*

### 7.16 Developer tools

*Built 2026-10-25* (ARCHITECTURE.md §9). F12 or Ctrl+Shift+I (⌘⌥I on macOS) opens a tab's DevTools beside its page, as Chrome docks them, and closes them again.

```
╭────────────────────────╮ ╭──────────────────────────╮
│                        │ │ ⌨ Developer tools  ⬓ ⧉ ✕ │ ← Chord's 32 px header
│        web page        ┆ ├──────────────────────────┤
│                        ┆ │ Elements  Console  …     │ ← DevTools' own toolbar
│                        │ │                          │
╰────────────────────────╯ ╰──────────────────────────╯
                          ↑ the edge: drag to resize
```

- **Docked:** on the right of the page (to start with) or at the bottom, inside the page's frame, or its split pane. The page and DevTools are frames of their own (`radius-frame`, `shadow-frame`), 8 px apart. DevTools start 440 px wide on the right or 320 px tall at the bottom, and get no narrower than 280 px or shorter than 160 px; the page keeps at least 200 px. A pane too small for both shares what it has in that proportion.
- **The edge** between them is split view's divider: invisible until hovered, then the 4 × 32 px pill, with a resize cursor. Drag it and the page and DevTools follow live; the arrow keys move it 16 px (64 with Shift); double-click puts the size back to the default. It's a separator named *Resize developer tools*.
- **The header**, 32 px (`size-row`) on `surface`, with a hairline under it: `square-terminal` and *Developer tools* in `text-small`, `fg-muted`, then three 24 px icon buttons: **Dock to the bottom** (`panel-bottom`) or **Dock to the right** (`panel-right`), **Pop out into a window** (`app-window`), and **Close developer tools** (✕, with F12 in its tooltip). DevTools' own toolbar is under it; Chord can't add buttons to that, so its own dock-side menu isn't shown.
- **One setting**, as in Chrome: the side, the width on the right and the height at the bottom apply to every tab's DevTools, and are kept across launches. Whether they're open is each tab's own: switching tabs shows that tab's DevTools, or none.
- **In a window of their own:** *Pop out* moves them, as they are (nothing reloads), into a window with the mini window's 36 px bar: `square-terminal`, *Developer tools* and the site in `fg-muted`, then **Dock in the window** (the side's icon, on an `item-hover` pill), which puts them back beside the page and brings the tab forward. The OS's caption controls close the window, and the DevTools with it. New DevTools open the way you last chose: docked, or in a window. Inside DevTools, ⌘⇧D / Ctrl+Shift+D pops them out and docks them, as in Chrome.
- **Also:** the command bar has *Developer tools* or *Close developer tools*, *Dock developer tools at the bottom* or *on the right*, and *Pop out developer tools* or *Dock developer tools in the window*, for the tab on screen. The page's right-click **Inspect** opens them where they were and picks the element.
- **Split view:** each pane's tab can have its DevTools docked inside its own pane. The focused pane's ring goes round the page's frame.
- **Peek and mini windows:** their page's DevTools open popped out, in a plain window, as before. **Inspect Chord UI** (development builds) stays popped out too.
- **Reader view:** DevTools are the page's (behind the article), as reload and back are; docked, they sit beside the reader view.
- **Fullscreen:** a page in fullscreen covers them, and they're back when it leaves. Chord's own full screen (F11) keeps them docked.
- **Keys and focus:** opening them puts the keyboard in them. F6 counts docked DevTools as a region of their own, after the page. In DevTools, F12 closes them, reload keys reload their page, and Chord's other reserved keys work as from the page beside them; in their own window, ⌘W closes them.
- **Lifetime:** closing the tab closes its DevTools, and so does its page going (a pinned tab unloaded, a move to other sign-ins). A tab with DevTools open doesn't fall asleep, as in Chrome.
- **Motion:** when the frame changes size (the sidebar, the assistant), docked DevTools glide as a picture beside the page's, their header included (ARCHITECTURE.md §5).
- **Accessibility:** DevTools' frame is a region named *Developer tools*, and its buttons are ordinary Tab stops in the shell. Windows High Contrast gives the frame a `CanvasText` edge.

### 7.17 Outside agents

*Built 2026-11-20* (S18 M1; `mocks/agents-s18-m1.html`; ARCHITECTURE.md §11.3); acting on pages, by agents and the assistant, *built 2026-11-22 to 2026-11-25* (S18 M2; `mocks/agents-s18-m2.html`; [S18](docs/decisions/S18-agent-mcp.md)). AI agents you run yourself, like Claude Code, Codex and Antigravity, use Chord through `chord mcp`. They're off until you turn them on in Settings → Agents.

- **The connect card:** an agent's first call asks, in the window you used last, in its popover, centered at the top of the page (in the corner, as other cards, when find or a page's prompt shows with it). With no normal window open, it waits for one. It never takes the keyboard. It has the agents' card body (`AgentCardBody`): ✳ and *Claude Code wants to use Chord* (the name the agent gives) in `text-title`, with ×; *Started by claude.exe in ~/code/app.* in `text-small`, `fg-muted` (*Started in ~/code/app.* until Chord knows who started it; *Started in ~/code/app. Chord can’t tell which program started it.* once it has looked and can't, S18 M2a); what it may do (*Open and read pages in its own Agent chord*, *Read a tab of yours only when you share it*, *Never see your passwords*); then **Deny** (a quiet word), **Allow once** (an outlined pill) and **Always allow** (the filled accent pill). When Chord can't tell which program started it, there's no **Always allow** (an allowance is kept by its program) and **Allow once** is the filled pill; one pressed before Chord knows lets it in once and keeps nothing. × is Deny. As with Chord's other prompts over a page, its buttons ignore clicks for `promptInputDelay` after it first appears (by the card, never again from a redraw), and look it: dimmed and `aria-disabled` meanwhile. There's no verified badge: the name is the agent's own, and the program and folder are only what the OS says.
- **Always allow** keeps the agent with the sign-ins of the window you answered in. Its next connections come in without a card while those sign-ins exist; once no chord uses them, it asks again.
- **The Agent chord:** each agent's tabs are in a section of their own below your chord's, in memory only. While it works on a tab, a 36 px bar over the page says so, with Stop, and the frame has the agents' blue edge. Both stay on, steady, from its first call on the tab until it has been quiet for 45 s (`AGENT_STEADY_MS`, longer than a model's pause to think between moves), you press Stop, you take the tab, or it lets go. Between its actions only the bar's words change: the frame never goes off and on again, and there's no fade (the owner, 2026-11-24). A key you press in its tab pauses it there. Ctrl+. (⌘. on macOS) stops every agent. When it's done, a toast asks *Keep these tabs?* Kept tabs start fresh: the agent's Back and Forward history doesn't come with them.
- **Settings → Agents:** the lead (*Let AI agents you run, like Claude Code, Codex and Antigravity, use Chord. They work in their own tabs and never see your passwords.*), then the switch *Let agents connect* (*Chord asks you each time a new one tries.*). Under it, a note (`text-small`, `fg-muted`): *Your extensions still run in agents' tabs, so a password manager's extension could fill in a page an agent is working on.* (Their content scripts run in every tab of the sign-ins; agents' tabs are kept out of what extensions list as tabs.) **Set up:** one line each for Claude Code and Codex, in the computer's monospace on `surface-raised`, with **Copy**; they run this Chord's own executable. Under them, Antigravity's row (the owner's mock B, 2026-11-21): **Antigravity**, *Adds Chord to Antigravity's MCP servers*, and the filled **Add to Antigravity**. What it did shows under the row: *Added Chord to Antigravity. Refresh or restart its MCP servers to see it.* with **Undo** (then *Antigravity's MCP servers are as they were.*), or why it couldn't (its config isn't valid JSON, is a link to another file, or couldn't be written; Undo finding Chord's entry changed since), each time leaving the file as it was. **Stopped**, only while an agent is stopped: its row reads *Stopped · 2 tabs*, with **Let Codex continue**. **Allowed:** *Chord goes by the name the agent gives. Remove any you don't recognize.* Then a row per agent: the name's first letter on a neutral tile (never a brand's glyph), its name, and *Always allowed · Work's sign-ins · connected now · 2 tabs* (or *· last used yesterday*), with **Remove**. With none: *No agents yet. Copy a line above into your terminal to connect one.*
- **Acting** (M2c, M2d; mocks/agents-s18-m2.html §1, §3, §5): an agent's first action on a site asks, with the connect card's body where the connect card shows: ✳ *Let Codex click and type on shop.example?* in `text-title`, then *It wants to click “Start a return”.* and *It asks before it submits, pays, sends or deletes, and when its pages post data.* in `text-small`, `fg-muted` (Chord's words for what it sees, never the agent's), then **Deny** (a quiet word), **Allow for now** (an outlined pill) and **Always on this site** (the filled pill), offered only to an agent you always allow; without it **Allow for now** is the filled pill. × is Deny. *Allow for now* lasts while the agent stays connected; a no lasts as long. While it acts, its bar says what it's doing: *Codex is clicking “Start a return”* · *is typing in “Search orders”* · *is pressing Enter* · *is choosing “Express” in “Shipping”* · *is pointing at “Menu”* · *is going to shop.example/returns* · *is going back*, each at least 600 ms; with a card up, *Codex is waiting for you*. The element it acts on is outlined in the agents' blue for 1.2 s (shown and gone at once with reduced motion). Settings → Agents lists, under each agent you always allow, *Can click and type on* and its sites (`text-body`), each with **Remove** (named *Remove shop.example for Claude Code*), and *It asks before acting on any other site.*; with none, *Asks before acting on any site.* A risky step (M2d) asks every time, in the same place: ✳ *Place the order on shop.example?* (*Submit this form* · *Place the order* · *Send this* · *Delete this* · *Sign out* · *Create an account* · *Sign in*), *Codex is about to click “Place order · $48.20”.*, then *Goes with it: Shipping, Gift note, Card number* (labels only, up to 6, *and N more*), then **Show me** (a quiet word on the left), **Don't** (an outlined pill) and **Allow** (the filled pill; `danger`'s fill with the surface's text for paying and deleting). × is Don't. When an action sends data (the owner's default, 2026-11-23; mocks/agents-s18-m2.html §2b), the same card asks once for it, after the action: ✳ *Send data to mail.example?* (*Send data to 3 sites?*), *Codex clicked “Mark as read”, and the page is sending something to its site.* (*to another site*, with **Allow** in `danger`'s fill), *Goes to: mail.example*, then **Show me**, **Don't** and **Allow**. Reports a page sends to count visits never ask.
- **Sharing a tab** (M1e): the tab menu's *Share with Codex* (*Share with ▸* and a submenu when several agents are let in), or the command bar's *Share this tab with an agent*, which shares the tab on screen with the agent that called Chord last. On a shared tab they say *Stop sharing with Codex* and *Stop sharing this tab with the agent*. There's no key (⌘⇧K / Ctrl+Shift+K is the password generator's *make another*), and no toast: with no agent let in, or a tab that can't be shared (a Chord page, a site you keep private, an agent's own tab), the entries simply aren't there. Never in a private window. A shared tab shows the agents' blue bar, ✳ *Shared with Codex: it can read this tab*, with **Stop sharing** (the paused bar's outlined pill), the frame's blue edge, and a small ✳ on its sidebar row (named *Shared with Codex*). The agent can only read it (text, your selection, forms' fields, a picture, its problems), never close or change it. Sharing ends when you stop it, close the tab, the tab leaves the site it was shared on, or it moves to other sign-ins (another chord's, its chord getting its own or giving them up, a proxy of its own, sync or an import moving it: the toast that says the sign-ins changed adds *…and are no longer shared with Codex*). Nothing from another site is ever read from it, even mid-read; the agent then hears *The user isn't sharing that tab with you any more.* Undo puts the tab or the sign-ins back, but never shares it again: share it again from the menu.
- **Your hand on an agent's tab** (M2e-1): its tab closes as yours do, with its × or a middle-click; the agent hears *That tab is closed.*, and any card waiting for that tab goes. Reloading it, Back or Forward, or an address typed in it is you taking it over, as a key or a click there is: the agent is paused (its next call hears *The user is using this tab right now.*), what it can point at goes stale, and a step or *Send data* card waiting for that tab goes, with what it held never sent. A page's own reload or timed redirect between its actions doesn't count as yours.
- **A page that redraws itself:** when a page replaces a control between the agent's snapshot and its click, Chord looks for the same control again (its role, name, place and shape) and acts on it. Two that match, or one that changed, and it refuses, so the agent takes another snapshot; it never acts on a different element. A new tab's first snapshot waits until a page that draws itself after loading has drawn something.
- **The assistant acting in your tab** (M2e-2; mocks/agents-s18-m2.html §7). When your message asks, the assistant clicks, types, chooses, presses keys, goes to an address and goes back in the tab that was on screen when you sent it, with the agents' tools and gate. Never in another tab, a split's other pane, Peek, a private window, a chord where it's off, a *Never* site, a Chord page or an agent's tab (*That tab is Claude Code’s. Keep it first to make it yours, then I can act in it.*), and never with *Nothing*. Its cards are inline in the chat, on `ApprovalCard`'s surface:
  - **The site card**, on its first action on a site: *Let the assistant click and type on game.example?* · *It wants to click “Raise”.* · *It asks before anything it does sends data, and before it submits, pays, sends or deletes.* · **Always on this site** (the filled pill) · **Allow for this chat** (outlined) · **No** (a quiet word). Answered: *Allowed to click and type here for this chat*, *… always*, or *Not allowed to act here*.
  - **The risky step**, every time, as for agents: *Place the order on shop.example?* · *The assistant is about to click “Place order · $48.20”.* · *Goes with it: Shipping, Gift note, Medium* (what the submit sends, by name: filled fields, the chosen radio once, checked boxes, selects; never a field left empty, a radio not chosen or a box not checked, never a value, and no label's trailing colon) · **Allow** (`danger`'s fill for paying and deleting) · **Don’t** · **Show me**.
  - **Send data:** *Send data to game.example?* · *The assistant clicked “Raise”, and the page is sending something to its site.* (*After the assistant’s last step, …* when what it holds came after a step that already ended) · *Goes to: game.example* · **Allow** (`danger`'s fill when it goes to another site) · **Allow for this chat** · **Don’t** · **Show me**. *Allow for this chat* covers exactly the sites it names, in that tab, until the chat ends, you take the tab over mid-step, or you remove a site in Settings → Assistant. Answered: *Sent*, *Sent, and allowed for this chat*, *Not sent*, *Not answered, so nothing was sent*.
  - **Leaving the site**, every time, and the only card a navigation to another site shows (going to a page isn't acting on it: that site's own card asks at its first click or keystroke there): *Go to news.example?* · *The assistant wants to open this in your tab:* and the whole address, its query and fragment included, wrapped (no control or bidi characters, at most 2,048). From `https` to plain `http` on the same site counts as leaving. The same card when an address on the site redirects your tab to another site, during the step or in the 1.5 s after it, saying what sent it on: *shop.example/out sends your tab to:* (*A page on shop.example sends your tab to:*; after the step, *After the assistant’s last step, the page is sending your tab to:*). **Allow** · **Don’t**.
  - **A chat that read elsewhere:** once the chat has read another tab, this tab on another site, the list of your tabs, your history or the archive, an image you sent, or has turns from an earlier session (resumed, continued or imported), every `type` asks first: *Type this in “Search”?* · *It read another tab, history or the archive in this chat, so it shows what it types first.* · everything it will type, in quotation marks, in a box that scrolls past about six lines · **Allow** · **Don’t** · **Show me**. And every address it goes to shows the leaving card, the same site's too, since an address can carry data out as a field can. Never remembered.
  - **A download** its click started: *Save invoice.pdf from shop.example?* · *The assistant’s click started a download.* · **Allow** · **Don’t**. The name is made safe to save (no folders, no bidi marks), its middle dropped when it's long. A download the assistant sets off keeps arriving while you're asked, under a name that can't run (`.crdownload`), and is deleted if you say no. It's never paused for the question, shows as pending in the downloads list (no end, nothing to open) until you answer, and takes its own name only after **Allow**. No answer in time, the chat or tab closing, and quitting count as **Don’t**; what a crash leaves is deleted at the next launch.
  - **Keys:** none in a card's first 500 ms, counted from when that card was first shown (never again from a redraw of it or of the panel), its answers dimmed and announced as unavailable meanwhile, so a click in it visibly does nothing rather than being dropped unseen; ⌘↵ / Ctrl+↵ and Esc only once the card has the focus, and the composer's shortcut skips acting cards. **Show me** shows only where there's an element to point at, and screen readers hear it only there. A long address wraps anywhere and scrolls past 14 lines; the buttons wrap rather than clip in the 380 px panel. Answered, each shrinks to its muted line.
- **While the assistant acts:** the agents' blue bar over your tab says what it's doing, *The assistant is clicking “Raise”*, with **Stop**, and the element gets the 1.2 s outline. As for agents, the bar and the frame's edge stay on, steady, from its first step until the turn ends, Stop, you take the tab, or 45 s pass with no next step; between steps the bar reads *The assistant is working in this tab*. Stop, the chat's Stop and Ctrl+. / ⌘. end the turn's acting. **Your hands first:** a key or click of yours in the tab, switching tabs, or closing the panel ends that message's acting, and the chat says what it was: *Stopped: you used the tab (a click: left)* (*(a key: KeyA)*, *(Back)*, *(a reload)*, *(an address you typed)*, *(Stop)*); your next message acts again. A modifier or a lock alone (Alt+Tab's Alt, a Shift held), the pointer moving over the page, a click without a button, a key with no real key, losing the window's focus and answering a card in the panel never stop it; minimizing the window does. Typing in the composer while it acts goes to the composer, every key. The password menu doesn't open on a field it moves the focus to, and doesn't take its Enter.
- **What its click sets off** (for 6 s after each step), each said in the chat as a muted row, Chord's words around the page's (one plain line, at most 120 characters): *The page tried to open a file picker; it wasn’t shown* · *The page showed a dialog (confirm: “…”); it was answered Cancel* (*The page showed an alert (…); it was closed*) · *The page tried to open shop.example/pay in a new tab or window; it wasn’t opened* · *The page tried to open mailto:… in another program; it wasn’t opened* · *The page has unsaved changes, so it stayed* · *The page copied something to your clipboard while the assistant acted; Chord put back what you had* (or *…, and Chord couldn’t put back what you had; check it before you paste*; a change with no copy of the page's own: *Your clipboard changed while the assistant acted, but not by the page itself: a frame inside the page copied something, or you copied something elsewhere. Chord left it as it is; check it before you paste*) · *The page asked to use your clipboard; Chord said no*. A passkey request gets no system prompt; it fails as if you'd cancelled it. Activity rows are one quiet line per step (*Clicked “Raise”*, *Typed in “Search orders”*, *Pressed Enter*, *Chose “Express” in “Shipping”*), folded with the turn's other activity; a run of them says each different step once and counts its repeats (*Looked at “Table 7” (69 times)*), and counts tabs only when they're different tabs. What the assistant writes between its steps is a paragraph each, never run into the sentence before it.
- **Settings → Assistant → Never read** says what the list does and, in its last line, what it doesn't: *A picture of another site's page can still show their images and videos.* A page with a frame from a listed site has no picture at all (#734).
- **Settings → Assistant:** where acting is built, the line under *What it can read* says *Whatever you choose, it never reads private windows, form fields, or the sites below. It clicks and types only as set in Acting on pages.* The panel's first-use note adds, while acting is on: *When you ask, it can also click and type in the tab on screen. It asks before acting on a new site, and you can turn this off in Settings.* (mocks/assistant-acting-copy-s18-m2e2c.html)
- **Settings → Assistant → Acting on pages:** **Click and type on pages** (a switch, on; computer-only; off stops any acting at once; with *Nothing*, shown off and not to be changed, with *Off while it reads nothing: it can’t act on a page it can’t read.*): *When you ask, it clicks, types and presses keys in the tab on screen. It asks before acting on a site, and before anything it does sends data, submits, pays, sends or deletes. Pages can still send some things on their own after it clicks, like live game moves.* Then **Sites it can click and type on**, each with **Remove** (which also ends every chat's *Allow for this chat* answers), and *It asks before acting on any other site.*; with none, *Asks before acting on any site.*
- **What acting can't hold** (the owner, 2026-11-24: act anyway, and say so; Settings' line above says it plainly): what a page sends over a connection it already had open (a WebSocket or WebRTC, such as a game's live moves), a shared worker's requests, what a page sends more than 1.5 s after a step (a card still up holds only what it named), a copy made inside a frame (said, never put back), controls inside frames (no refs there until M2g), and `window.print()`, which stops the page's renderer while the system's print dialog is up: the step's page calls time out (*The page didn’t answer in time.*), nothing is sent while it doesn't answer, and nothing prints without you. A passkey of yours on that page soon after a step can get *A request is already pending* until the page's own timeout ends; reloading the page ends it.
- **Accessibility:** the card is an `alertdialog` named by its title, and since it never takes the keyboard, it's announced politely (*Codex wants to use Chord*) when it appears. Settings' rows are plain text with named buttons (*Copy the line for Claude Code*, *Remove Claude Code*). Text from the agent or the OS on the card is shown plain: no control or bidi characters, and the folder only if it's an absolute path (else *an unknown folder*), its middle dropped past 120 characters.

---

### 7.18 `PageDialogCard`: what a page asks

A page's own `alert`, `confirm` and `prompt` (#240; the owner, 2026-12-03). The page's script waits for the answer, as in every browser; the rest of Chord goes on.

- **The card** is at the top middle of the page that asks, which is dimmed behind it (`scrim`): `size-popover-card` plus `space-6`, `surface-raised`, `shadow-card`. In a small pane or window it takes what there is.
- **The first line is Chord's:** *example.com says* for an `alert`, *example.com asks* for the others. The address is the one of the frame that asks, whole (it wraps, and is never cut: its end says whose it is). A frame with no site of its own: *Part of this page asks*. A page with none (a file): *This page asks*. *The extension Notes asks* for an extension’s page, so its name is never read as a site’s. The name is one line, 75 characters at most.
- **Below are the page's words,** as plain text with their line breaks, up to 2,000 characters. A long message scrolls inside the card, and OK stays in sight.
- **Buttons:** **OK**, the accent pill, with **Cancel** beside it for a question. A `prompt` has a field with the page's suggested answer, selected, to type over.
- **Keys:** Enter is OK, Esc is Cancel (for an `alert`, OK). OK has the keyboard at once, so a screen reader reads the card through, and waits `promptInputDelay` each time the card comes on screen (its tab may have been behind), and its key must be pressed afresh, as in the sign-in box (§7.1): a page can't time its question to land under a click or a key meant for itself. Cancel and Esc work at once. Tab goes round inside the card.
- **The keyboard** goes to the card where the page had it, or where you're typing nowhere else, and back to the page with the answer. The sidebar, the command bar and another pane keep it, and so does anything of Chord's that has it, and an extension's popup: **a page's question never takes the keyboard from it** (#797). Find keeps it too, though it's under the card: until you click the card or press Esc. When something that had it goes (the command bar, a list, the sidebar slid out, a popup, a card), it goes back where you were: never to what has something over it, never to a page that's asking while a box of Chord's that asks for the keyboard is up (the box has it, unless you've left it), and never from where you've typed since (`main/window-keys.ts`).
- **A box that asks for the keyboard** (sign-in, passkey, passwords unlock) has it as you first see it. Once you've gone elsewhere (a press or a key of yours in the page or another pane, the sidebar, F6, something you pick in the command bar), it's **never given it back by itself**, or a page could move your typing into it: you press in it, or F6 to it. That's remembered for that box as long as it's asking, though its tab or pane goes from under it and comes back. A box that comes while one you left is up has the keyboard, and gives it back as it goes. The command bar you dismiss, or an extension's popup you open from it, gives it back. An agent's input, a modifier held alone and the Esc that leaves a full screen aren't going elsewhere. While neither the box you left nor the page that asks under it can have your keys, they wait in the sidebar, and go on to the page's card as soon as that can. A save-password box asks for none, whatever it lies on (#797).
- **A page that keeps asking:** from its second question since you came to it, the card offers *Don’t let this page show more until it reloads*. Ticked, that site’s next ones in this tab are Cancel, unseen, until you load something there yourself. Its own reload doesn’t count, nor does its going away and back.
- **Where:** over a tab, one pane of a split (only that one is dimmed), Peek, a mini window, a popup's own window or an extension's, in its chord's colors.
- **An extension's popup** has its card too (#750). It's often smaller than the card, so it grows to 340 × 280 (at the interface's size) while it asks, from the same corner of its button, and is its own size again half a second after your answer: a double click's second press lands on the popup, not on the page behind it. A bigger one stays as it is. A click elsewhere closes it, card and all, as ever: its question is Cancel. Esc in the card is Cancel and leaves the popup there.
- **What lies on it** (#797): what you open yourself, and any box of Chord's that takes a secret or a yes of yours (sign-in, passkey, unlock, save password), goes over the page's card, and the card waits. Over it: the command bar (over a page that fills the screen too), the extensions and downloads lists, an extension's popup, whether it was there or you open it while the page asks, the sidebar out over the page, and the popover while it holds such a box. While anything is over it, even in part, the card takes no Enter, Esc or click; as it goes the card waits its moment again before OK counts. Under it: the popover's other cards, the menu under a field, and a hover preview, which is hidden while a box lies over a card. The extensions or downloads list that's open as your page asks goes, and the card that takes its place has the keyboard; another pane's card waits under the list, which stays. Find and *Effects* are popover cards and stay under it: find is meant to stay open.
- **A card of Chord's that's covered, even in part,** takes no click and no key, and what's in it is dimmed as a button that waits: a button that shows may ask for what's under the page's words. The card itself stays solid, so nothing of a page shows through its words. Esc still leaves find. Find beside another pane's card keeps its keys. As it comes out, it takes no click for a moment, the menu under a field too. A page that asks again and again keeps them that way while it asks; from its second question the card offers *Don't let this page show more until it reloads*, which ends it, as does leaving the tab.
- **In a small page** the first line stays as the rest scrolls; in a narrow one there's less around the card. The page's words always have three lines, where there are that many.
- **A tab behind** waits. Its row has a dot (§7.2) until you look, as does a closed folder or split it's in, and the card is there when you do. It doesn't sleep meanwhile.
- **Agents' tabs** ask no one (§7.17). Nor does a page while the assistant's own click is setting things off: its question is Cancel, and the chat says so.
- **Leaving a page with unsaved changes** (#144) is Chord's own question, in the same card: *Leave this page?* / *What you changed on example.com may not be saved.*, with **Leave** and **Stay**.
  - **Stay is the accent pill and has the keyboard.** Enter and Esc are both Stay, at once. Leave waits its moment, as OK does, and no key presses it unless you go to it. An Enter still held from the address you typed is no answer.
  - **When:** the address bar, Reload, Back, Forward, a link, a form or the page's own script; closing the tab, its split, Peek, a mini window, a popup, an extension's own window or a private window; Clear, deleting a folder or a chord, or moving a tab to other sign-ins; closing the last window (not on macOS), quitting, and *Restart to update*.
  - **One card for all of them.** *Leave 3 pages?* / *What you changed on a.example, b.example and 1 more may not be saved.* It names two places at most, the page it's over first. An extension's is *in the extension Notes*, so its name is never read as a site's. If you can see none of them, that page comes to the front, in the window you're in if it can show it; a Peek in the way that you've used is asked about first. One with nothing unsaved gives way to the card, and doesn't come back if you stay. If no window is open that can, one opens.
  - **Stay** changes nothing at all: no page goes, the address bar has the page's own address again, and Clear clears nothing. **Leave** does what you were doing.
  - **Never** for a page you haven't clicked or typed in since it loaded (the shortcut that closes it doesn't count), one that says it has nothing unsaved, or one that hangs (it closes after half a second, or a little over a second if it hangs as it's asked). After Stay, a page that goes by itself can't ask again until you use it, and one from a site whose messages you stopped can't at all. What you click there asks as ever.
  - **An extension's popup** is never asked about: it closes as you look away, as in every browser, and what's in it is the extension's to keep.
  - **In a pinned tab,** a link to another site opens in Peek as ever, with nothing to ask: the pinned page stays.
  - **A tab behind** where you chose Stay isn't put to sleep or archived. Any other is, as before, with no question: nobody is there to answer.
- **Motion:** it comes in as other cards do (`overlay`), or at once with reduced motion.
- **Accessibility:** an `alertdialog` named by who asks (or by Chord's question) and described by the message. Where it doesn't take the keyboard, it's announced politely. A message that scrolls is a Tab stop. The row's dot is read as *waiting for your answer*.

### 7.19 Dictation: the message box's microphone

S21 (#695; the owner's yes to the mock on 2026-12-02, and to words as you talk and the two ways on 2026-12-03). What you say goes into the assistant's message box, written down on this computer. Nothing is sent until you send it. In every build from 0.19.0 on (`DICTATION_RELEASED`). A server of your own and a cloud service are later slices, and nothing on screen offers them before they're built.

**The button.** A microphone beside Send (or Stop), whether the box is empty or not. Tooltip *Dictate. Click, or hold Ctrl+Shift+D.* (⌃⇧D on macOS), accessible name *Dictate*. Settings' *Keyboard shortcuts* lists the keys under **Message box**, where they can't be changed. It's there from the start, unless Settings' **Dictate messages** is off. With no speech model yet, a press opens the first-use card. Where the panel has just changed, a press counts after half a second only (`renderer/shared/still.ts`), so nothing is pressed that has just come under your hand. The microphone's counts at once if it was in sight in the same place before the change: you may have waited for it. Private windows have no assistant, so no microphone.

**Held or tapped.** With the keyboard in the message box, hold Ctrl+Shift+D (⌃⇧D) and talk: letting go is done. A tap (under 0.3 s) leaves it listening, and another tap is done. The keys go by their place on the keyboard (the D key). Letting go of any one of them is letting go, and so is the box or the window losing the keyboard while they're held. A press of the button starts it as it goes down. Main takes a start only within a second of a press of yours in that window, which it hears itself; if it didn't hear one (a screen reader's press can send none), the line under the box says so and names the shortcut.

**While it listens,** the box is the sign: it isn't typed in, and the line you drag to make it taller isn't there. What you'd typed stays above, and below it one row:

| State | The row |
|---|---|
| Asking the system | a spinner, *Opening the microphone…*, ✕ |
| Listening | a dot in `danger`, *Listening*, 17 bars in `accent` that move with your voice, the time (*0:07*; *1:36 of 2:00* in the last half minute), ✕ and ✓ |
| Writing it down | a spinner, *Writing it down…*, ✕ |

- ✕ is *Cancel dictation* (tooltip *Cancel (Esc)*). ✓, the accent circle where Send sits, is *Done dictating* (*Done (Enter, or let go of the keys)*).
- It stops by itself after two minutes, and says *Stops by itself in 10 seconds.* under the box before it does.
- With words as you talk, *Words come in a moment.* is under the box until the model is loaded: the first seconds, and again after a minute without dictating.
- Once writing it down has taken eight seconds: *This takes longer than usual. What you said is still here.*
- Where there's little room, what's typed gives way: ✕ and ✓ are always whole. In a box you made taller, it stays as tall.
- The spinner stands still with reduced motion. The bars have no motion of their own: they change as the loudness does, ten times a second. In forced colors the dot and bars are `CanvasText`.

**Words as you talk** (the model that shows them). They go into the box itself, about every second, at the cursor or in place of what's selected, with a space on either side where one is missing. What has shown never changes while you talk. With the other model, the words come when you're done.

**Tidied as it ends** (#811). What you said is tidied once, in English, with either model: *um* and *uh* go, and prices, percentages and web addresses are written as people type them (*$5.95*, *20%*, *example.com/news*). A statement of five words or more with no mark at its end gets a period, if nothing comes after it in the box; never a question mark. Where it isn't sure, it changes nothing: *twenty or thirty dollars* stays. It's done here by rules alone (`packages/core/src/spoken.ts`, whose tests have more of what stays than of what changes), only ever to what you dictated, and it's the same one Undo. What's over with no Done (Chord quits, or dictation is turned off) stays as it showed. Settings' **Tidy up what I say** turns it off.

**How it ends.**

| What you do | What happens |
|---|---|
| ✓, Enter, letting go, the second tap | Done: *Writing it down…* until the last words are in. Nothing is sent |
| Enter again before the last word is in | Nothing. Once it's done, Enter sends, as ever, so a message never goes without its last word |
| ✕ or Esc | Over, and the words that came as you talked are taken out again: the box is as it was |
| Ctrl+. / ⌘. | Done: the microphone closes at once, and what was heard is written down |
| Another chat, a new one, the panel or its window closed | The same, and the words are that chat's unsent text (below) |
| Chord quits, or dictation or the assistant is turned off | Over. Words already in the box stay, and nothing more is written down |
| The window loses the keyboard | The microphone closes, and what was heard is written down. Then *Stopped when you left this window.* is under the box, till you type, press Esc or dictate again |
| The computer locks or sleeps, the microphone is unplugged or muted | The microphone closes, and what was heard is written down |
| Two minutes | Done |

- While it's on, Enter and Esc are dictation's first, whatever else is waiting: they never answer a card in the chat or stop a reply. Held down, they count once.
- **One Undo takes out all that came** in one dictation. (Not for words that arrived while the keyboard was somewhere else in Chord.)
- The words are put in as typing puts them, and saved with that chat at once. They go only to the window, chat and dictation they were said in.

**When its box goes first** (#861). What you said is thrown away only if you say so, with ✕ or Esc. If you close the panel or its window, or open another chat, what's still to come goes at the end of that chat's unsent text, after anything you've typed since, whether you're back by then or not. You can dictate in another chat meanwhile. If it can't be written down it's tried once more by itself, and then a toast says so: *Chord couldn’t write down all you said.* or *There wasn’t enough free memory to write down all you said.* If another model is the one you use by then, it writes only what the box didn't have; a word right at that moment can be missing. If the window itself goes (it crashes, or is closed) with words on their way to its box, they're written too: the box says what it has saved. Not in the instant after Done, Esc or New chat: then the last words can go with the window, or what you cancelled can stay. The first toast also comes if the chat's text has no room for all of it, by what's saved by then: what you typed in the last 0.4 seconds isn't in that, and if it makes the text too long its end is cut with no toast.

**Words offered after.** The engine writes a word or two for some noise with nobody talking. A small speech detector listens too, and words with no speech behind them stay out of the box. One line under it, with a microphone icon: *Not sure you said: “No.”*, or *Maybe heard: “Yeah.”* when that's all there was, and **Put it in**. At most 60 characters show, then …. They're kept two minutes, and go with Esc, typing, sending, a new dictation, another chat, the window, sleep and quitting. A screen reader hears the line and *Put it in?* when it's quiet.

**When it can't.** One line under the box with a warning sign, announced at once, and the way out. What you'd typed stays. The first Esc closes it; typing or sending does too.

| What happened | The line | The button |
|---|---|---|
| The system refuses the microphone | *Chord can’t use your microphone.* and *macOS is set not to let it.* or *Windows is set not to let it.* | **Open Settings** (the system's own); on Linux, **Try again** |
| No microphone | *No microphone found.* | **Try again** |
| Nothing heard | *Nothing heard from “Yeti Nano”. Is it on, and the right one?*, by the name the system has for it (60 characters at most); *Nothing heard. Is the right microphone on?* where it says none, as most Linux systems don't | **Try again** |
| It couldn't be written down | *Chord couldn’t write that down. What you said is still here.* | **Try again** |
| Too little free memory | *There isn’t enough free memory to write that down. What you said is still here: close something, then try again.* | **Try again** |
| Another window is dictating | *You’re already dictating in another window.* | |
| Main didn't hear the press | *That didn’t start it. Hold Ctrl+Shift+D in the message box instead.* | |

*Try again* writes down the sound that was kept, which is up to two minutes' worth, for two minutes; with none kept it starts over.
- **Only what isn't written down yet** is, and it goes on where it ended. With the other model (you've switched since, or got that one) all of it is written down anew, and takes the place of what had come.
- **With no model any more** (it was damaged, so Chord removed it, and the other isn't here) the first-use card opens. The sound is kept while a model is being downloaded, and two minutes more; an hour or so at most. It's in memory alone, also while the screen is locked, and goes when the computer sleeps or Chord quits.

**How long it waits.** For the last of your sound two seconds at most, once you're done; on a busy computer something you say in that time may get into the box too. For a microphone that sends nothing, five seconds: then it's closed, and what was heard is written down. A busy computer is late with both. For the engine: a minute to load, half a minute for each piece, and a minute with no answer once you're done.

**The first time.** The first press opens a card in the panel, *Talk instead of typing*, for the model that suits this computer:

- Words as you talk: *Your words show as you talk, in English. It all happens on this computer: your voice never leaves it, and nothing is kept.* · *It needs a speech model first: a 660 MB download from Hugging Face, once. Your disk needs 1.6 GB free for it. While you dictate it takes about 1 GB of memory, and 1.6 GB for a moment as it starts.* · *By downloading it you accept NVIDIA’s license.* (the last two words a link), and under it, small, the license's own sentence: *Licensed by NVIDIA Corporation under the NVIDIA Open Model License*
- Writes when you stop: *Your words are written down when you stop talking, in English, German, French, Spanish and 21 more European languages. It all happens on this computer: your voice never leaves it, and nothing is kept.* · *It needs a speech model first: a 670 MB download from Hugging Face, once. Your disk needs 1.6 GB free for it. While you dictate it takes about 1.2 GB of memory, and 1.6 GB for a moment as it starts.*
- **The system's first language** is one that neither model writes: *Neither of Chord’s speech models writes Japanese.*
- **Other choices** (opens Settings at Dictation, with the keyboard on the chosen way) · **Not now** · **Download**. Nothing downloads before *Download*.

Then, in the same place:

| State | The card |
|---|---|
| Downloading | *Getting the speech model*, *240 of 670 MB. You can keep browsing.*, **Cancel** |
| Stopped | *The download stopped*, why if Chord knows (*Check your internet connection.*), *Chord has 240 of 670 MB and picks up from there.*, **Remove it** · **Continue** (**Try again** with less than about a megabyte) |
| Checking and preparing it, after the last byte (it can take more than ten seconds) | *Getting the speech model ready*, a progress bar, **Cancel** |
| The model was changed or damaged on disk | *The speech model was damaged, so Chord removed it.*, **Download again** |
| Too little room on the disk | *There isn’t room for the speech model. It needs 2.0 GB.*, with how much it needs then, **Not now** (or **Remove it**) · **Try again** |

**It has come:** the card goes, and in its place, over the box, is *You can talk now: click the microphone, or hold Ctrl+Shift+D.*, also if you'd closed the card. With the other model here already: *Chord uses the model you downloaded now.* The line goes as you type, with Esc, and as you dictate. It's over the box and not under it, so that the microphone stays where it is as you're about to press it. With no message box open in any window it's a toast: *You can talk to the assistant now: there’s a microphone in its message box.* or *Dictation uses the model you downloaded now.*

**While it comes, with its card closed,** a ring round the microphone fills, the Downloads button's own (§3.2), and the tooltip adds *Getting the speech model: 36%.* Once all of it is here the ring is full, with *Getting the speech model ready.*, till it can be used. A press opens the card again if there's no other model, and otherwise starts a dictation with the one that's here.

**It stopped by itself with its card closed:** a line in the same place says so, with the warning sign: *The speech model’s download stopped. Check your internet connection.* and **Continue** (**Try again** with less than about a megabyte), or *There isn’t room for the speech model. It needs 1.6 GB.* and **Try again**. It comes by itself, so it doesn't go as you type: Esc puts it away, and so do its button, the card, and the download going on or being taken away. While you dictate with the other model it waits until you're done. If Chord didn't take the press for yours, it adds *Press it once more.* With the panel closed nothing says it until the microphone is pressed.

- **With too little free memory** the first card says so too, *This computer doesn’t have enough free memory to dictate right now. It needs 1.6 GB.* *Download* still works, as that can pass.
- **The keyboard stays in the message box** as the card opens; Tab, or the microphone once more, goes to it. No press in its first moment counts, nor a key held down. Esc closes it, and the download goes on; the microphone opens it again.

**Which model is suggested** (#862). The one that writes the system's first language, where only one does. Where both do (English), or neither, what suits the computer: words as you talk with four processors or more and 8 GB of memory or more; on a Mac, with 16 GB or more, until an 8 GB one has been measured, and not with an Intel processor. The other one elsewhere. It's what Chord suggests, not a limit. You never choose a model by its name. **One you chose that isn't here yet stops nothing:** until it has come, the other is used, if that's here. With neither, the microphone asks, as the first time. If the one you want was damaged, its card says so once, and then the other is used.

**A computer that falls behind** with words as you talk (three steps running that take longer than they last, one that takes three times as long, or words ten seconds behind for whatever reason, till they've caught up) is told *This computer is too slow to show words as you talk.*, with **Write when I stop instead**. That chooses the other way. If its model isn't here, its card opens in the message box: *It needs its own speech model: a 670 MB download from Hugging Face, once. … Until it’s here, dictation goes on as it is.* Until then words go on showing as you talk, and it isn't said again that the computer is too slow.

**Settings → Assistant → Dictation.** Two rows, a radio group:

| Row | Says |
|---|---|
| **Shows words as you talk** | *English. Better where it’s noisy.* · *660 MB. Takes 1 GB of memory while you dictate, and 1.6 GB for a moment as it starts.* |
| **Writes when you stop** | *English, German, French, Spanish and 21 more European languages. Better for long texts.* · *670 MB. Takes 1.2 GB of memory while you dictate, and 1.6 GB for a moment as it starts.* |

In *About*, a row: *Nemotron Speech Streaming 0.6b: Licensed by NVIDIA Corporation under the NVIDIA Open Model License. Parakeet TDT 0.6b v3 by NVIDIA, CC BY 4.0. Chord uses converted copies.* (NVIDIA's is the license's own sentence.) Under the second row's words, **All 25 languages** shows them by name, and hides them again. Above them a switch, **Dictate messages**, *A microphone in the message box, for up to two minutes at a time. Click it, or use ⌃⇧D: hold it to talk, or tap it to start and stop. Nothing is sent until you send it.* Each row has **Download** or **Remove**, and a download its progress and **Cancel**; before the first model's download its row adds *By downloading it you accept NVIDIA’s license.*, and afterwards it keeps a link, *NVIDIA’s license*. While you dictate, in any window, **Remove** is off, with *You're dictating.* beside it. **Remove** asks in its row, with the keyboard on **Keep it**: *Remove it? Getting it back is a 660 MB download.*, **Keep it** · **Remove it**. Once it's gone, the other way is chosen, if its model is here. While the other model downloads, or you've chosen it and it isn't here, the one you have goes on working, and the other's row says *Used once it’s downloaded. Until then the other one is.*; once it's here it's the one used. Which one you chose stays on this computer: it isn't synced or exported.

Under the two rows, in a card of its own, a switch, on by default: **Tidy up what I say**, *In English: leaves out “um” and “uh”, and writes prices, percentages and web addresses as you’d type them.* It's read as a dictation starts. It's synced and exported with your other settings, as it isn't about the computer.

**Accessibility.** Screen readers hear *Listening* (with *Words come in a moment.* when they do), *Writing it down*, that it takes longer than usual, *Done*, *Stops by itself in 10 seconds.* and *You can talk now.* through the shell's live region. Problem lines are alerts. The box keeps the keyboard throughout. Not tried yet with VoiceOver or Narrator ([docs/testing/dictation.md](docs/testing/dictation.md)).

## 8. Key flows

### 8.1 First run: your first chord in under 60 seconds

The window opens at 1200×800, centered, with the real sidebar on the left showing a placeholder chord in the OS accent hue. Onboarding cards render in the content frame. **Every choice you make shows up in the real sidebar as you make it.** That *is* the tour.

| # | Screen | Target time | Content | Exit |
|---|---|---|---|---|
| 1 | Welcome | 5 s | The mark strikes in (§2). "Hi, I'm Chord." / "A calm, colorful home for everything you do on the web." | **Make your first chord** (↵) |
| 2 | Name it | 10 s | "What's this chord for?" Text field (placeholder *Personal*) plus chips: Personal · Work · School · Side project · Home. Picking a chip fills the name and suggests an icon. The sidebar header types along. | ↵ |
| 3 | Make it yours | 15 s | The inline `ThemePicker`. Swatches first, wheel one click away. The sidebar re-themes live; *Surprise me* is right there. | **Looks good** (↵) → **Chord created** (≈ 30 s in) |
| 4 | Pin favorites *(optional)* | 15 s | "What do you open every day?" A URL field with offline autocomplete from a small built-in list of popular domains (no network). Each one lands in the sidebar with the pin animation. | **Next** · *Skip for now* (Esc) |
| 5 | Open links in Chord? *(optional)* | 5 s | "Links from Mail, Slack, and other apps will open here." Platform-specific outcome copy: on macOS the system asks to confirm; on Windows, "Windows will open Settings — pick Chord under Web browser"; on Linux it's set directly (Flatpak shows instructions). | **Make Chord my default** · *Not now* |
| 6 | Three things to know | 10 s | Three cards with live keycaps: **⌘T** Search or open anything · **⌘1–9** Jump between chords (or swipe the sidebar) · **Drag a tab up** to pin it for good | **Start browsing** → command bar opens: "Where to?" |

*As built (2026-10-24), between 3 and 4:* **Bring your bookmarks?** (optional), when another browser is on the computer: the import card from §8.7, with *Chord created* above its title, *Skip for now* (Esc) and **Import** (↵). It reads the first browser it found as the step comes up. Once the import starts, **Next** (↵) moves on while history keeps coming in, and the toast with Undo arrives in the sidebar when it's done. Whether the step is there is settled before the colors step ends, so the dots never shift under you.

*As built, between 5 and 6:* **Warn you before risky sites?** (Safe Browsing, ARCHITECTURE.md §14.5). An eyebrow with a shield, the title, and Safe Browsing's notice in full: "Chord checks the addresses you visit against Google's lists on this computer. Only when one matches does it send Google a short partial fingerprint of the address, never the address itself. Google sees your IP address when Chord fetches the lists or asks about a match. Protection isn't perfect: a dangerous site can be missed, and a safe one can be flagged by mistake." **Turn on warnings** (↵) · *Not now*. It's a choice, so Esc doesn't skip it. Builds without Google's API key leave the step out.

- *As built:* a brand-new profile starts here. Chrome's `--no-first-run` skips it, and development builds can force it with `CHORD_FIRST_RUN=1` (Playwright adds `--no-first-run` to every Electron app it drives). The page waits hidden behind the cards. Step 5 is left out when Chord is already the default, and in development builds, which can't be.
- Progress shows as a dot per step (6 to 8): filled for required steps, hollow for optional.
- Every optional step can be skipped with Esc.
- The assistant is **not** part of onboarding; it sets itself up the first time you open it (§8.6).

### 8.2 Chord switching

Triggers: two-finger swipe on the sidebar (§6.4) · ⌘/Ctrl+1–9 · clicking the switcher · the command bar ("Go to Work").

1. The sidebar content slides (or follows the fingers), the tint crossfades, and the switcher pill travels.
2. At commit, the page frame shows the target chord's last-active tab, restored or lazily loaded. If that chord has no open tab, an empty state appears with the command bar hint.
3. A screen reader hears: "Work chord, 3 pinned, 7 today."
4. If the target chord uses a different profile, nothing extra happens visually. Sign-ins are simply different, by design.

### 8.3 Command bar

1. ⌘T opens it centered for a new tab; ⌘L opens it anchored on the address, to edit or search in place. Either way it's typeable in under 50 ms.
2. Results paint on the same frame as each keystroke; history and archive join within 16 ms without moving rows above them.
3. ↑/↓ move the selection; Tab completes a URL; ↵ opens (switching to an existing tab if one matches); ⌘↵ forces a new tab; Esc or a click outside closes it.
4. Actions are first-class rows: "New chord", "Pin this tab", "Copy URL", "Clear Today", "Split with…", "Edit theme", "Toggle sidebar", "Ask about this page…" (if enabled).

### 8.4 Split view

1. **Create:**
   - Drag a sidebar row onto the page. Drop zones appear over the frame (left/right halves, top/bottom, or quadrants when 3–4 panes), filled with the accent at 12% and ringed with a 2 px accent at 50%.
   - Or use the command bar: "Split with…" and pick a tab.
2. **On drop:** the frame divides with the snapshot technique (`smooth`). The sidebar row morphs into a `SplitRow`.
3. **Resize** by dragging the gaps. The focused pane follows the cursor or click; ⌘⌥[ / ⌘⌥] (Ctrl+Alt+[ / ]) moves focus. (⌘⌥←/→ is taken by chord switching.)
4. **Close a pane:** the others expand (`smooth`). A split of one dissolves back into a normal tab. Each step can be undone from a toast.
5. Splits are saved as a unit in Pinned or Today (and in folders) and come back exactly as they were. A private window can split too; like everything else there, it's never saved.
6. A split is something you set up on purpose: auto-archive skips its tabs (off screen they can still sleep, like any tab), and Clear leaves it in Today. Pinning or unpinning one of its tabs moves the whole split. To let its tabs go, close them or *Separate tabs* (Undo in a toast).

### 8.5 Peek (from pinned tabs)

A link clicked inside a pinned tab opens in Peek instead of replacing the pinned page. ↵ keeps it (*Open in Today*); Esc dismisses it. Peek's back stack is its own.

**As built:**
- Only links to another site open Peek (`docs.google.com` → `mail.google.com` stays in place). A link you follow, by click or Enter, counts; a page redirecting itself doesn't. ⌘/Ctrl-click still opens a background tab.
- Any tab can open a link in Peek from its right-click menu (*Open link in Peek*). That's how a private window peeks: it has no pinned tabs. Nothing from a private window's Peek is kept.
- Keeping it is ⌘↵ / Ctrl+Enter (plain ↵ belongs to the page). Esc, a click outside the card, or ⌘W closes it; so does switching tabs or chords.
- While Peek is open, find (⌘F), zoom, reload, back, print and copy link act on Peek's page.
- *(2026-11-21)* The card moves by its header's empty part and resizes from any edge or corner (at least 360 × 240, at most the page area), always wholly inside the window's page area. A double-click on the header's empty part puts it back in the center at its default size. The next Peek in that window opens where the last was left; nothing is saved or synced, and each window has its own (§7.9).

**Links from other apps and link routes** (from Crest). A link another app hands Chord opens in a mini window (§7.9), or as a new tab if you choose that in Settings → General. A site can have a **link route** to a chord: its links from other apps go straight there as tabs, and so do addresses you type in the command bar, even from another chord. Chord never makes a route on its own. The second time in a session you move a site's page to the same chord, Chord asks. Moving a tab, the question is a second line on its toast: *Moved to Work* · Undo, then *Always open linear.app here?* · Always. From a mini window it's a toast of its own: *Always open linear.app in Work?* Settings → General → Link routes lists them, and you can change, add or remove one there. A route can be for part of a site, such as `github.com/acme`: those pages go to its chord, and the rest of the site follows its own route, if any.

### 8.6 The assistant: first use

1. The user clicks the assistant's button (its icon) in the top bar or presses ⌘E / Ctrl+E. The panel opens with **Intro**:
   > **Chat about your pages.** Ask about this page and your tabs, using your own Claude Code or Codex app, or a model on this computer. Chord never sees your sign-in, and nothing is sent until you press Send.
2. **Setup** (under the intro, which has just said what can be used, so it adds only *Pick one; you can switch any time.*; shown by itself, it says both) lists what's on this computer:
   - Claude Code: *Installed 2.1.309 · Signed in* with **Use this**, or **Sign in** (opens a terminal running `claude auth login`). *Using your API key* shows when that's what pays.
   - Codex: *Not installed* · **How to install**.
   - On Windows, one installed only inside WSL is named for it: **Claude Code in WSL (Ubuntu)**, with the same line and buttons. While Chord looks there, the line says *Looking in WSL…*. With no WSL, nothing about it shows.
   - A version too old to say whether it's signed in: *Installed 1.0.34 · Needs an update* · **How to update**.
   - Ollama (S21): *Looking…* until it has been asked, never *Not running* before; *Running · 4 models on this computer* with **Use this**; *Not running* · **How to install**; *Running, but it has no models yet* · **Find a model**. In Settings → Assistant it's a row with a switch, or, with nothing to turn on yet, **Check again** and under it **How to install Ollama** or **Find a model**; on, its models are listed under it with their sizes, one chosen, and off or on, what can go wrong: *A model on your computer makes more mistakes than Claude Code or Codex, and a page can get it to say something false. Check what it says before you rely on it or post it, even when Chord shows no warning. It can't fill in forms or click on pages. One bigger than your graphics memory works, but slowly.* The first two sentences are the same in Setup's list and in the notice over a chat (`LOCAL_WARNING`), so nothing suggests that an answer with no note over it is a safe one.
   - **Check again** re-detects. The user picks one and is done; it can be changed any time from the model chip or Settings.
3. **First-use note**, once: "What you attach goes to Claude Code through your own account. It reads only what's attached to your message, unless you let it see more. It never sees what you type into forms." **Got it**. With a local model: "What you attach goes to gemma4:e4b, which runs on this computer.", and at its end the same warning. It's a notice of its own: someone who dismissed the apps' long ago sees it when they first use a local model. The message box and Send stay whole under it in the smallest window (#797): the empty chat's greeting gives way first, then the note's own words, which scroll.
4. **Ready, empty:** "Ask about this page, your tabs, or anything you're working on." Chips: *Summarize this page* · *What should I know before I decide?* · *Compare with my other tabs*.
5. **First answer:** citations link back into the page; tool activity is visible; reading beyond what's attached asks first (by default).
6. **Turning it off:** Settings → Assistant → *Show the assistant* removes the panel, the button and the shortcut. *Turn off in this chord* (Chats menu) does it for one chord.

### 8.7 Import from another browser

*Built 2026-10-24* (ARCHITECTURE.md §9). Two places, one panel (`shared/ImportPanel.tsx`): first run's **Bring your bookmarks?** step (§8.1) and **Settings → Your data → From another browser** (§8.8; until 2026-10-26 its own section, *Import*). Each wraps it in its own title and buttons.

1. **Pick a browser.** A radio group, *Import from*, one row per profile: *Chrome*, or *Chrome · Work* when a browser has several profiles, *Firefox (Flatpak)* for a sandboxed copy. Safari without Full Disk Access is listed with *Needs Full Disk Access* beside it. First run starts on the first browser Chord can read; Settings waits for a pick. While Chord reads: *Reading Chrome…*.
2. **See what it holds,** before anything is imported: one line in `text-label`, *1,204 bookmarks in 18 folders · 34,551 pages of history · 6 open tabs*. For Chrome, Edge and Brave a quieter line under it: *Open tabs stay in Chrome: Chord can't read them reliably.*
3. **Say where it goes.** A card, *Where they go*, one row per group, each with a native select (`radius-sm`, `item-hover`) named *Where Recipes goes*:
   - **The bar's own links** (*12 links of its own*): **Favorites** (to start with), a new chord, a chord you have, or *Don't import*. Favorites takes up to 24; the rest stay together in a folder named after the bar.
   - **Each top-level folder** (*42 bookmarks*): **New chord "Recipes"**, a chord you have, or *Don't import*. A new chord is named after the folder, gets the folder's first letter as its icon and the next preset's colors, and the folder's contents become its Pinned. In a chord you have, the folder lands as one pinned folder at the end of Pinned. Imported folders start closed. The first six folders start as new chords; the rest, the chord you're in.
   - **Other roots' own links** (Other bookmarks, the Bookmarks Menu): a folder in the chord you're in, to start with.
   - **Open tabs** (*6 tabs, into Today*), where the browser's files can be read: a chord's Today, at the top, unloaded until you open them, or *Don't import*.
   - **History** (*34,551 pages, for search in every chord*): a switch, on to start with. It isn't tied to a chord, like the rest of Chord's history.
   The card holds five rows and scrolls past that, so the buttons stay in view. A private window's chord is never offered.
4. **Import.** First run's **Import** is the accent pill (↵); Settings' is a quiet pill. Bookmarks and tabs land in the sidebar in a moment, then history comes in under a 4 px accent bar that fills as it goes: *Adding history: 12,500 of 34,551 pages*. Then *Imported 6 tabs, 1,204 bookmarks and 34,551 pages of history.*, and the window's toast says the same, *from Chrome*, with **Undo**. Settings has **Undo** and **Import more** beside the line too, since it may be covering that window. Undo takes back everything the import added, history included, even while it's still running: *Import undone.*
5. **Always under the panel**, in `text-small`: *Chord never copies passwords, cookies or extensions. Your password manager can bring passwords across, or use the browser's own export.*

When a browser can't be read, the panel says why in plain words, in a soft card with one button:

| Problem | Copy | Button |
|---|---|---|
| Safari without Full Disk Access | Chord needs Full Disk Access to read Safari. In System Settings, open Privacy & Security, then Full Disk Access, turn on Chord, and quit and reopen Chord. | Open System Settings |
| The browser holds its files (Windows) | Chrome is holding its files. Quit Chrome, then try again. | Try again |
| A damaged or unknown file | Chord couldn't read Chrome's files. | Try again |
| Another import still running | Another import is still running. Try again when it's done. | Try again |
| The profile has gone since Chord looked | That browser profile isn't there any more. | — |

With no other browser on the computer, first run leaves the step out, and Settings says *No other browsers found. Chord looks for Chrome, Edge, Brave and Firefox* (*…, Firefox and Safari* on a Mac).

### 8.8 Your data

*Built 2026-10-26: Export, then Import from a Chord file, then Sync* (ARCHITECTURE.md §9, *Your data: export*, *Your data: import* and *Your data: sync*; docs/decisions/S15-your-data.md §8, §12, §13). One section of Settings for your data, in and out: **Your data**, between Extensions and Assistant, in place of *Import* (`ArrowDownUp`). *Take everything in Chord with you in one file, bring in what you had in another browser, or keep your setup the same on each of your computers.* Copy is in italics.

**Export**, a card:
- The row: *Export your data*, with *Everything in Chord in one file you can keep, read, or bring to another computer.* and **Export…**, a quiet pill (`aria-expanded`). It opens the rest under the row, in the same card, divided as its rows are: no dialog.
- *What goes in*: the counts, read when it opens: *6 chords · 214 pinned tabs in 18 folders · 31 Today tabs · 24 Favorites · 3 themes · 12 link routes · Effects for 9 sites · your settings.* (a part that's zero is left out; *Counting…* first).
- Two switches, on to start with each time: *History* (*15,002 pages*, or *No history yet*) and *Assistant chats* (*20 chats, 4 images*, or *No chats yet*). Their switches are named *Include history* and *Include assistant chats* to a screen reader.
- *Encrypt with a passphrase*, a switch Chord remembers (`settings.encryptExports`, off by default). Off, with history or chats included, its row says *Anyone with the file can read it.* On, it says *Chord can’t open the file without it, and can’t get it back for you.*, and two fields open under it, label on the left as Settings' rows are: *Passphrase* and *Again*, password fields. Under them **Suggest one**: five words at random, put in both fields and shown, with *Five words at random. Write them down, or keep them in your password manager.* beside it; typing in either field hides them again. A field's problem shows once you've left it, in `danger` under it, with a hairline in `danger`: *At least 12 characters.* · *The two don’t match.*
- **Choose where to save…**, a quiet pill at the card's foot, opens the system's save dialog at *Chord data 2026-11-30.jsonl* (or *.chorddata* encrypted). Pressed before the passphrase can be used, it shows the fields' problems instead.
- While Chord writes: the 4 px accent bar (§8.7's) and a line under it: *Locking the file with your passphrase…*, *Writing your setup…*, *Writing Today tabs…*, *Writing history: 8,000 of 15,002 pages*, *Writing assistant chats: 3 of 20 chats*. The button waits meanwhile.
- Then *Saved Chord data 2026-11-30.jsonl, 3.8 MB* and **Show in folder** beside **Choose where to save…**. The passphrase fields empty: it isn't kept. Should anything have been too big for a file's line (an image over 32 MB), the line goes on: *1 thing too big for the file (over 32 MB) stayed out.*
- Problems, in §8.7's soft card with one button: *Chord couldn’t save there. Choose another place.* **Choose where to save…** · *Chord couldn’t read your data to write the file. Choose where to save to try again.* **Choose where to save…** · *Chord is still writing your last export. Try again when it’s done.*

**Import**, a card (*built 2026-10-26*):
- *From a Chord file*, a row with *Bring back an export, here or on another computer. Nothing here is removed.* and **Choose a file…**, a quiet pill: the system's open dialog, filtered to *Chord data* (`.jsonl`, `.chorddata`) and *All files*. Chord goes by the file's first line, not its name. Choosing opens the rest under the row, in the same card, divided as its rows are.
- While it reads: *Reading Chord data 2026-11-30.chorddata…* (*Opening …* once a passphrase is given).
- Encrypted: *This file is encrypted. Enter its passphrase.*, a *Passphrase* field (label on the left, as the Export card's), and **Open**, which Return presses too. The field has the focus, and empties once tried.
- The preview, rows of the card:
  - *From*: *From this computer, exported Nov 30, 2026 by Chord 0.5.0.* (or *From another computer*, when the file's device isn't this one). A file names no computer, so neither does this.
  - *What comes in*: *New: 2 chords, 40 pinned tabs, 3 Favorites, Effects for 2 sites. Newer than yours: 5 tabs, 1 theme. Everything else is here already.*, with *The chord Chord started with makes way.* for a new profile, and *Your setup has everything in this file already.* when nothing would change. Effects count only while their switch is on.
  - Switches, each shown only when the file has some: *History* (*3,000 new pages, for search in every chord*, or *15,002 pages, all visited here too. Only visits Chord doesn’t have come in.*), *Assistant chats* (*20 new chats, 4 images. Nothing is sent anywhere until you write in one.*), *Effects* (its sites: *nytimes.com, github.com and 3 more. Chord checks every stylesheet again before it uses it.*), each on to start with; and *Settings from the file*, on for a new profile, off for one with data (*Off: yours stay as they are. 3 changes if you turn it on:*). Under it, small and muted, each change on a line of its own: *Search engine: Google → DuckDuckGo*, *Proxy for every chord: The system’s proxy → No proxy*, *Work’s own proxy: The proxy for every chord → SOCKS5 proxy at 10.0.0.2:1080*. To a screen reader the switches are *Import history*, *Import assistant chats*, *Import Effects* and *Import settings from the file*, the last described by the list.
  - Small print at the card's foot: *Tabs stay unloaded until you open them. Sites you’d allowed to use your camera, microphone or location ask again.*, and when the file has things this Chord doesn't know, *12 items from a newer Chord will be skipped.* When it has more than one import brings: *3 chords and 40 tabs will be left out: one import brings at most 100 new chords, 10,000 tabs and 2,000 folders.*, and *2 folders nested more than 16 deep will come in at the top of their section.*
  - *A new profile* here is only a clearly fresh Chord: first run's chord and tab, nothing else made or changed, no assistant chats, a few pages of history at most. Anything more, and *Settings from the file* starts off and nothing makes way.
  - **Import**, a quiet pill at the foot. Then the 4 px accent bar and a line: *Adding your setup…*, *Adding history: 8,000 of 15,002 pages*, *Adding assistant chats…*; then *Imported 2 chords, 40 tabs, 3 Favorites and 3,000 pages of history.* with **Undo** and **Choose another file…**. The window behind says the same in a toast, with **Undo**. After Undo: *Import undone.*
- Problems, in §8.7's soft card with one button each: *Part of this file is damaged. Chord can bring in what it read: 6 chords, 200 pinned tabs.* **Import what’s readable** (in place of **Import**, under the preview of what was read) · *This file is from a newer Chord. Update Chord to import it.* **Check for updates** (checks, and goes to About, where the answer shows) · *That passphrase doesn’t open this file.* **Try again** · *That isn’t a Chord file.* **Choose another file…** · *Chord couldn’t read that file.* **Choose another file…** · *Another import is still running. Try again when it’s done.*
- *From another browser*, then *What comes across*: §8.7's panel as it was, with its line about what Chord never copies.

**Sync**, a third group (*built 2026-10-26*, ARCHITECTURE.md §9 *Your data: sync*; S15 §8, §13):
- **Off:** a row, *Sync your setup*, with *Chords, pinned tabs, Favorites, themes, settings, link routes and Effects, the same on each of your computers, through a folder you already sync: iCloud Drive, Dropbox, OneDrive or Syncthing. History and Today tabs stay on each computer.* and **Turn on sync…**, a quiet pill: the system's folder picker (the one native dialog sync uses). Under the row, in the same card, divided as its rows are:
  - While the picker is open: *Pick a folder your sync app keeps on every computer. Chord adds a “Chord sync” folder inside.*
  - **A new folder:** *In Dropbox. Choose a passphrase. Everything Chord puts in the folder is encrypted with it, and you’ll type it once on each computer. Lose it and the synced copy can’t be opened; what’s on each computer stays.*, then the Export card's two fields, *Passphrase* and *Again*, with **Suggest one** and its line, the same problems once you've left a field, and **Start syncing**. Meanwhile: *Locking the folder with your passphrase…*
  - **A folder to join:** *Dropbox syncs 2 computers already. Enter your passphrase.*, one *Passphrase* field (it has the focus) and **Join**, which Return presses too. Meanwhile: *Opening the folder and reading your other computers…* A wrong one: *That passphrase doesn’t open this folder.*, in `danger` under the field, which empties. The computers' names come once it opens: they're inside the encryption.
  - **This computer has its own chords** (not a clearly fresh Chord): *This computer has its own chords.* over a radio group as the assistant's reading choices are: **Use the synced setup** (*This computer’s 3 chords go, and its Today tabs move to the synced setup. You can undo this.*) and **Keep both** (*Everything stays, side by side, and goes to your other computers too.*), then **Continue**. The window's toast says *This computer’s 3 chords made way for the synced setup* with **Undo**. A clearly fresh Chord takes the synced setup without asking, and without a toast.
  - Problems, in the soft card with one button: *Sync was set up in this folder from two computers at once. Set it up on one computer first, then join from the others.* **Choose another folder…** · *This folder is from a newer Chord. Update Chord to sync through it.* **Check for updates** · *Chord can’t use this folder. Choose another.* · *Chord couldn’t write to that folder. Choose another.*
- **On:** a row, *Sync*, with *On · Dropbox › Chord sync · Up to date*, or *Last change from Desk, 2 minutes ago*, or *3 changes to write* (*Paused · …* while paused). Under it:
  - **The computers**, a list (*Computers that sync*), a row each: its name over *Linux · Chord 0.5.0 · Synced 2 minutes ago* (*This computer* for this one, *Not seen yet* for one that hasn't written since this one joined). This computer's row has **Rename**, which turns the row into a *Name* field and **Done**; the others have **Remove** (*Remove Desk* to a screen reader). Under the list, small and muted: *Removing a computer stops it syncing; it keeps what it has. To lock out a lost one, change the passphrase too.*
  - Notes, small and muted, when they apply: *Desk’s clock is 2 hours ahead. Its changes may win over newer ones.* · *12 things from another computer went past what sync keeps, and stayed out.* · *2 parts of another computer’s changes went past what sync reads, and stayed out.* · *More than 64 computers sync through this folder. Chord reads 64 of them; remove the ones you don’t use.* · *The sync folder holds files Chord doesn’t recognise, so it stops looking there for computers it doesn’t know yet. Remove them, or start sync again in a new folder.* · *Another computer’s clock is set far ahead, so some changes here can’t sync: “Work”.* (the change shows as the other computers have it) · *Changes from Desk are slow to come: its folder holds files Chord doesn’t recognise.* (a computer this one reads whose folder holds more than a look gets through)
  - **Linux without a keyring:** a row, *Remember the key on this computer*, with a switch, off, and *This computer has no safe place for the key, so Chord asks for the passphrase after each launch. Remembered anyway, any program you run could read it.* On, it says *Kept without a keyring: any program you run could read it, and so could anyone who has this computer.* With a keyring the row isn't there: the key is always kept.
  - At the card's foot: **Pause** (or **Resume**) · **Change passphrase…** · **Turn off**. *Change passphrase…* opens the two fields under *Your other computers pause until you type the new passphrase on each of them.*, with **Cancel** and **Change passphrase**.
  - *Turn off* and *Remove* happen when their Undo runs out (6 s), so Undo has nothing to write: the soft card says *Sync turns off on this computer in a moment. What’s here stays.* (with *3 changes not yet in the folder wait here, and go when you turn sync on again.* when some are) (or *Desk will be removed from sync in a moment.*) with **Undo**, and the window's toast says *Sync turns off on this computer* (or *Desk will be removed from sync*) with **Undo** too. While chord-data can't save what sync applied (a full disk), turning off waits for it, two minutes at most; past that it turns off, and a toast says *Sync is off. 3 changes it brought aren’t saved on this computer yet (its disk is full): Chord keeps them, and saves them once it can.* A disk so full that turning off itself is refused leaves sync on, and the toast says *Sync couldn’t turn off: this computer’s disk is full. Make some room, then try again.* (*Couldn’t remove that computer from sync: …* for Remove; *… Try again from Settings.* when it failed otherwise). Quitting while one waits for its Undo carries it out: quitting is no Undo.
  - Choosing a setup when joining (or the first computer's passphrase) on a full disk says *This computer’s disk is full. Make some room, then try again.* under the choice; choosing again carries on where it stopped.
- **Problems, one at a time**, where the row's card is:
  - *Sync is paused. Enter your passphrase.*, a field and **Unlock** (no key kept on this computer, after a launch);
  - *The passphrase was changed on Desk. Enter the new one to keep syncing.*, a field and **Unlock**; the old one gets *That passphrase doesn’t open this folder.* Desk is named only when it said so in the folder under the old passphrase; otherwise (*Start over* on another computer, or a file someone else put there) *Sync was started again in this folder with a new passphrase. Enter it to keep syncing.*, naming no one, and the toast says *Sync has a new passphrase. Enter it to keep syncing.*;
  - under either, at the card's foot, **Lost it? Start over…**: *Without the passphrase, the synced copy can’t be opened. Starting over puts this computer’s setup in the folder under a new one; your other computers pause until you type it there. What’s on each computer stays.* over the two new-passphrase fields, with **Cancel** and **Start over**;
  - *Chord couldn’t write to the sync folder. It tries again every few minutes; 3 changes wait here.* (it does, later and later);
  - *Chord couldn’t take in changes from the sync folder. It tries again in a few minutes; nothing’s lost meanwhile.* (it does, later and later: what it couldn’t take in is read again);
  - *The sync folder isn’t answering. Is your sync app or network drive working? Chord tries again in a few minutes; 3 changes wait here.* (a minute without an answer from the folder: it tries again, later and later);
  - *Another computer keeps writing to the sync folder as this one, so sync stopped writing here. Your changes wait. Turn sync off and on again on this computer.* **Turn off**;
  - *Chord can’t find the sync folder. Is your sync app running?* **Choose folder…** (it keeps looking meanwhile): the system's folder picker, and a folder that isn't this sync's gets *That isn’t this sync’s folder. Choose the folder your other computers sync through.*;
  - *Another computer has a newer Chord. Update this one to keep syncing.* **Check for updates**;
  - *Sync was set up on two computers at once, and the folder kept the other’s. Turn sync off here, then join it.* **Turn off**;
  - removed: above the *Sync your setup* row, *This computer was removed from sync on Nov 30. What’s here stays.*, and its button says **Turn on again…**.
- **The window:** sync shows nothing in the sidebar. A problem that needs you gets a toast, once a session, with **Sync settings**; a chord another computer deleted makes way for its neighbour: what only this computer has (its Today tabs, and any open tab) moves to the top of that chord’s Today, and a quiet toast, where it was on screen or where its tabs went, says *“Work” was deleted on another computer. Its 3 tabs moved to “Personal”.* (or *“Work” was deleted on another computer* when nothing moved) with **Undo**, which brings the chord back with everything in it, and the tabs back to it. Pinned tabs and folders another computer removed from a chord that stays get a quiet toast too, *“Docs” was removed on another computer* (or *5 pinned tabs and folders were removed on another computer*), with **Undo**, which puts them back where they were. Nothing else from another computer is announced: it just appears, with no Undo.

### 8.9 Passwords

*The vault built 2026-11-15* (ARCHITECTURE.md §9, *Passwords*; docs/decisions/S17-passwords.md §7, §9; the owner's mock, sections 2 and 4). The menu under the field and the save cards come with the detector.

**Unlocking**, a card at the top of the tab like the sign-in box (`UnlockPasswordsCard`, §7.1), when something needs the passwords open: the menu's *Unlock passwords* row, later. Your passwords are locked after Chord starts and after 30 minutes unused, unless you keep them unlocked on this computer.
- A key and **Unlock passwords**; *Passphrase*, label on the left, focused; *Keep unlocked on this computer*, a switch, off unless you turn it on, with *Then other programs you run could read your passwords, on Windows and Linux.* under it. Not shown where the computer has no keyring (Linux without one).
- *Cancel* · **Unlock** (*Unlocking…* while scrypt runs, about half a second). A wrong passphrase: *That isn’t the passphrase. Try again.* in `danger`, the field emptied and focused again, its focus ring around the error’s hairline.

**The passphrase step** (`PassphraseStep`, shared): *Choose a passphrase to lock your passwords. Chord can’t get it back for you.*, then *Passphrase* and *Again*, password fields, and **Suggest one**, as the Export card has them (§8.8): five words, shown, with *Five words at random. Write them down: Chord can’t get them back for you.*; typing hides them. Problems once you've left a field: *At least 12 characters.* · *The two don’t match.* The first save card (later) and Settings use it.

**Settings → Passwords**, after Privacy:
- *Offer to save and fill passwords*, a switch, on, with *In each chord below.* under it. Then, in the same card and indented, one row per chord in the switcher's order: the chord's color as an 8 px dot, its name, and its own switch (named with the chord's name). A chord whose sign-ins have a known password manager's extension shows off, with *Off: Bitwarden is installed here.* in `fg-muted` as the switch's description; turning it on there turns Chord's on in that chord alone. Any other chord can be turned off by hand. With the main switch off, the rows dim (names in `fg-muted`, dots and switches at half) and their switches are disabled. Private windows follow the main switch. *(As built 2026-11-16; it replaced a single line, *Off in Personal, where 1Password is installed.* · **Turn on there too**, which the owner missed while testing.)*
- *Lock after*: *5 minutes unused* · *15* · **30** · *1 hour* · *4 hours* · *Never*, a select.
- *Keep unlocked on this computer*, with the card's line under it. Turning it on asks for the passphrase when it was typed more than 5 minutes ago: *Enter your passphrase to keep your passwords unlocked on this computer.* and **Keep unlocked**. Where there's no keyring, no switch, and *This computer has no keyring, so your passwords lock each time Chord starts.*
- *Passphrase*: none yet, *None yet. You choose one with the first password Chord keeps.* and **Choose…**; open, no line, and **Lock now** and **Change…** (*Current*, then the passphrase step); locked, *Your passwords are locked.* with the field, **Unlock** and *Forgot it?* under it, in the row. *Forgot it?*: *Without the passphrase, Chord can’t open your 12 passwords. Starting over deletes them, and you choose a new passphrase with the next one.* · *Keep them* · **Delete them and start over** in `danger`.
- *Search passwords*, then the list: each sign-in's icon (a monogram), its host over its username, and when it was last used (*Today*, *Yesterday*, *Nov 2*). A row opens, in one tinted block with it, to *Address*, *Username* (**Copy**), *Password* (dots, **Show** · **Copy**), *Note* (*Add a note*), each a field you can change in place; *Change password on the site ↗* (the site's `/.well-known/change-password`, on `https` only) and **Delete** in `danger`. A shown password is a field too: change it there.
- **Show** and **Copy** ask first when the passphrase was typed more than 5 minutes ago: *Enter your passphrase to show it.* (or *to copy it.*) and a field in the row. Copied: *It leaves the clipboard in a minute.* A shown password hides itself after 5 minutes, and as soon as the passwords lock. Changing a row's address asks the same way: *Enter your passphrase to change the address.* · **Change**.
- **Delete** has Undo for the session: *Deleted github.com · ada@acme.dev.* **Undo**, above the list.
- At the foot: *Add a password…* (an address, a username, a password and a note; with no passphrase yet, the passphrase step under them) and *Sites Chord never saves for* (each with **Remove**; none: *None. When Chord offers to save a password, Never for this site puts the site here.*).
- Empty: *No passwords yet. Sign in somewhere and Chord offers to keep it.* Import and Export come in phase 2.

---

## 9. Empty states and copy

| Where | Title | Body | Action |
|---|---|---|---|
| New chord, nothing yet | Fresh chord, fresh start. | Pin the sites you live in. Everything else lands in Today and tidies itself away after 12 hours. | New tab ⌘T |
| Pinned section empty | — | Drag a tab here to keep it. (shown inline in `text-small`, muted) | — |
| Passwords, none saved | — | No passwords yet. Sign in somewhere and Chord offers to keep it. | Add a password… |
| Archive empty | Nothing archived yet. | Tabs you haven't used in a while get tucked in here, so you can always find them again. | — |
| No search results | No matches for "…" | — | Search the web for "…" ↵ · Open "…" as an address |
| Assistant, no chats yet | Ask about this page, your tabs, or anything you're working on. | — | three contextual chips |
| Page crashed | This page stopped working. | It's not you. Reloading usually fixes it. | Reload |
| Offline | You're offline. | Pages you have open will keep working; new ones will load when you're back. | Try again |

**Safe Browsing** (ARCHITECTURE.md §14.5). Google's terms shape the words: a warning never says a site *is* unsafe, only that it *may* be, and that it's on Google's list of *suspected* ones; it links to Google's page about the threat, and credits Google.

| Where | Title | Body | Action |
|---|---|---|---|
| A page on the phishing list | This site may be trying to trick you. | example.com is on Google's list of suspected phishing sites. Sites like this pretend to be someone you trust to get your passwords, card numbers or other details. | **Back to safety** |
| On the malware list | This site may harm your computer. | …on Google's list of sites suspected of spreading malware: software that can steal your information or damage your files. | **Back to safety** |
| On the unwanted-software list | This site may try to install unwanted software. | …on Google's list of sites suspected of offering programs that change your browser or computer without asking. | **Back to safety** |
| A frame on a list | (the title for its list) | "Part of this page comes from ads.example, which is on Google's list of…" | **Back to safety** |
| A held download (downloads panel) | the file's name | This file may be malware. Chord paused it. | **Delete** · *Keep anyway* |

- **The warning page** sits in the content frame where the page would be, like a load error (§7.1 `SafeBrowsingWarning`), on the frame's `surface`, centered, at most 480 px wide. Top to bottom:
  - A 48 px `danger` disc at 14% under a 24 px `shield-alert` in `danger`: the one place the danger color is this large. Status is never color alone: the title says it.
  - The title in `text-heading`, the body in `fg-muted`.
  - *Learn more about phishing* (or malware, or unwanted software): a link to Google's page, in `accent`, opening as a tab beside this one.
  - **Back to safety**: the accent pill, the only filled button. It shows the page you were on before, or closes the tab when there's none.
  - *Details* (a disclosure, closed): "If you trust this site, you can visit it anyway. Chord won't warn you about example.com again until you quit." and a quiet *Visit anyway* pill. Never one click from the main button.
  - *Advisory provided by Google*, in `text-micro`, `fg-subtle`, linked to Google's advisory. Always shown.
- **The held download** in the downloads panel: the row's file icon becomes `shield-alert` in `danger`; the line under the name says what's suspected; **Delete** is the accent pill and *Keep anyway* a text button; *Learn more…* and *Advisory provided by Google* sit under them in `text-micro`. The panel opens on it by itself, in the window the download came from.
- **Settings → Privacy → Safe Browsing:** one row, *Warn before suspected phishing and malware*, with the notice as its description (so it's read beside the switch, before it's on), and under it, once on, how Google's lists are doing ("999,877 entries on this computer, updated 3 minutes ago."). In Google-free mode the row says it's off and why; in a build without the key, that it isn't in this build. A note under the group: "Safe Browsing by Google." No ↺: a new profile turns it on in first run, so there's no single default to go back to.
- **The one-time offer**, for profiles from before Safe Browsing: a card in the popover at the frame's top-right, like a permission prompt, with a shield, *Warn you before risky sites?*, the notice, and *Not now* · **Turn on**. Either answer is final; Settings can change it.

**Ad and tracker blocking** (ARCHITECTURE.md §9). On by default, so it asks nothing first; it says what the lists' host sees where you'd look for it, beside the switch.
- **Settings → Privacy → Ads and trackers** (as built 2026-10-24), after Google-free mode: *Block ads and trackers*, with the notice as its description ("Chord checks what pages load against EasyList and EasyPrivacy, two public lists it keeps on this computer…") and ↺ once it's off. Under it, while on: *The lists* ("EasyList from Oct 24, 2026 and EasyPrivacy from Oct 24, 2026, checked for updates 3 hours ago."), then *Don't block on*, a field taking a site's name or any address on it, and the sites it's off for, one row each with an ✕ that blocks there again. A note under the group credits the EasyList authors and says private windows are filtered too.
- **A page's right-click menu**, at the end of its page section: *Block ads on this site*, a checkmark item, checked while blocking applies there. Unchecking it reloads the site's pages on screen once the change is in, with ads, and a toast offers Undo. Left out when blocking is off or the page isn't a web page. In a private window, turning a site off lasts as long as the window.
- **A site** is its registrable domain, subdomains included: turning it off on `cooking.nytimes.com` turns it off on `nytimes.com`.

**Proxies** (ARCHITECTURE.md §9; *built 2026-10-25*). The system's proxy until you choose another, for every chord at once; a chord can have one of its own, which needs sign-ins of its own, and Chord says so before it does anything.
- **Settings → Privacy → Proxy**, after Safe Browsing: one card of choices, each a row with a line under its name and ✓ on the one in use (*In use* to a screen reader):
  - *Use the system’s proxy*: "Your computer’s network settings decide, as they do for other apps." The default.
  - *No proxy*: "Pages connect to sites directly."
  - *A proxy server*: "HTTP, HTTPS or SOCKS5, at an address you give."
  - *An automatic configuration file*: "A PAC file that picks the proxy for each address."
- **Choosing is two steps:** the choice, then a button at the card's foot that says what happens (*Use this proxy*, *Use the system’s proxy*, *Connect directly*), shown only while the choice differs from what's in use. Arrow keys move through the choices without changing anything: a change closes every connection open the old way. ↺ on the group's title goes back to the system's.
- **A proxy server** opens its fields under the choices, label on the left, as Settings' rows are:
  - *Type*: HTTP · HTTPS · SOCKS5 (segmented). Under it, what that means: for HTTP, "If the proxy asks for a password, Chord asks you over the page and forgets it when you quit."; for SOCKS5, "The proxy looks up sites’ names too, so they don’t go to your network’s DNS. Chord can’t sign in to a SOCKS5 proxy that needs a password."
  - *Server*: the address, a colon, and the port (its placeholder the type's usual one: 8080, 443, 1080). A whole address typed or pasted in the first box (`socks5://10.0.0.2:1080`) goes to the fields it belongs in when you leave it.
  - *Don't use it for*: addresses separated by commas, with "Separate addresses with commas. <local> covers names without a dot, like intranet."
  - Each field is checked as you type: its problem replaces the note under it, in `danger`, read with the field, and the field gets a hairline in `danger`. "Just the address, without http:// or socks5://. Choose the type above." · "Put the port in the box beside it." · "Just the address. Chord never keeps a proxy’s password: if the proxy asks for one, Chord asks you." · "Chord connects to SOCKS proxies with SOCKS5, so the proxy looks up the sites’ names. Choose SOCKS5 above." · "A port is a whole number from 1 to 65535." · "Chord can’t read “x”. Use names like *.example.com, addresses like 10.0.0.0/8, or <local>." The button stays disabled until everything can be used.
- **An automatic configuration file**: *File address*, with "If Chord can’t load the file, pages wait until it can. They never go out without it."
- **Under the card:** "Every chord without a proxy of its own uses it, and so do private windows and Chord’s own requests: update checks, ad-blocking lists, Safe Browsing and search suggestions. A change applies at once, and connections open the old way are closed."
- **Each chord**, the group after it: a row per chord, its icon and name over *Same as all chords* or *Its own: SOCKS5 proxy at 10.0.0.2:1080*, and *Its own…* (or *Change…*; *Done* while open) opening its editor under the row, on `item-hover`: the same choices, with *Same as all chords* first, its line saying what that is now.
  - **A chord that shares sign-ins** is told before the button, above it: "Work shares sign-ins with your other chords. A proxy of its own needs sign-ins of its own: Work will be signed out of every site, and its tabs will reload. Your other chords stay signed in." The button says it too: *Keep sign-ins separate and use this proxy* (or *…and connect directly*). Nothing changes until it's pressed; then the window offers Undo, which puts back both.
  - *Same as all chords* on a chord with its own: "Work keeps its own sign-ins." over *Use the proxy for all chords*.
  - Under the group: "A chord’s own proxy comes with its own sign-ins: Chord sets proxies by sign-ins, and the same cookies through another proxy would tell sites it’s you anyway."
  - **A chord with its own proxy on another computer, and none here** (sync says which chords have one, never the proxy itself): under its row, in `fg-muted`, "Work has its own proxy on Desk, not on this one." With several computers: "…on Desk and Laptop…" (or "Desk, Laptop and Mini"); a computer with no name: "…on another computer…". It browses here as every chord does, and its *Its own…* button is described by it. (#592)
- **Elsewhere:**
  - The chord's right-click menu, after *Keep sign-ins separate*: *Proxy* ▸ *Same as all chords* · *Its own…* (radio items; checked, *Its own: HTTP proxy at proxy.example:8080…*). *Same as all chords* applies at once, with Undo; *Its own…* opens its editor in Settings.
  - The command bar: *Proxy for this chord…* does the same.
  - Settings → General → Sign-ins: *Keeps its own sign-ins and proxy.* Turning that switch off shares the proxy for all chords again, and the toast says so.
  - The sidebar: a chord with its own proxy has a 12 px `network` glyph in `fg-subtle` after its name in the chord header (*Uses its own proxy*), beside the key for its own sign-ins.
- **Private windows** use the proxy for every chord; they have none of their own.
- **A proxy that asks for a password** gets the sign-in box over the tab (§7.1 `AuthCard`: *The proxy 10.0.0.2:3128 needs you to sign in*), once for each set of sign-ins (yours, a chord's own, a private window), until you quit. Chord keeps nothing.
- **A proxy that fails** never lets the page out without it. The frame explains, with *Proxy settings* (the quiet button, opening this chord's proxy in Settings) beside *Try again*:

| Error | Title | Body |
|---|---|---|
| `ERR_PROXY_CONNECTION_FAILED` | Can’t reach the proxy. | Chord sends this page through a proxy, and the proxy isn’t answering. Check that it’s running, or change it in Proxy settings. |
| `ERR_TUNNEL_CONNECTION_FAILED`, the SOCKS ones | The proxy couldn’t reach example.com. | The proxy answered, but couldn’t connect to the site. The site may be down, or the proxy may not allow it. |
| `ERR_NO_SUPPORTED_PROXIES` | Chord can’t use this proxy. | It isn’t a kind of proxy Chord can connect to. Check it in Proxy settings. |
| `ERR_MANDATORY_PROXY_CONFIGURATION_FAILED`, the PAC ones | Can’t load the proxy’s configuration file. | Chord finds its proxy in a file it couldn’t load, so it didn’t open the page without one. Check the file’s address in Proxy settings. |
| `ERR_PROXY_CERTIFICATE_INVALID` | The proxy’s certificate isn’t valid. | Someone could be reading or changing what goes through it, so Chord didn’t connect. (*Go back*, not *Try again*) |
| `ERR_PROXY_AUTH_REQUESTED`, `ERR_PROXY_AUTH_UNSUPPORTED` | The proxy needs you to sign in. | Try again, and sign in when the proxy asks. · It asks for a kind of sign-in Chord can’t do. Try another proxy, or ask whoever runs it. |

**Toast copy:**
- "Tab closed · Undo"
- "Archived 4 tabs · Undo"
- "Deleted folder 'Reading' · Undo"
- "Deleted 'Work' chord · Undo"
- "Moved to Personal (sign-ins differ, so it reloaded) · Undo"
- "Not blocking ads on nytimes.com · Undo" · "Blocking ads on nytimes.com again · Undo"
- "Moved to Work (sign-ins differ, so it reloaded and is no longer shared) · Undo" (for a tab shared with an agent, or being presented; it shows in presenting mode only for the latter, §7.13) · "Stopped sharing “Slides”: it moved to other sign-ins, so it loaded again" (shows in presenting mode too)
- "“Work” keeps its own sign-ins now. Its tabs reloaded, signed out, and are no longer shared with Codex. · Undo" (the clause only when a share with an agent ended; the same for a proxy of its own, sync's "made way" and an import's toast)
- "Filled 5 fields on example.com · Undo" (the assistant's fill card, §7.8)
- "“Work” keeps its own sign-ins and proxy now. Its tabs reloaded, signed out. · Undo" · "“Work” uses its own proxy now. · Undo" · "“Work” uses the proxy for all chords again. · Undo" · "“Work” shares sign-ins with your other chords again, and their proxy. · Undo" (Proxies, above)

Empty states get a small abstract illustration in the chord's own colors (three soft shapes echoing the mark), animated once with `gentle`. They never look like stock art.

---

## 10. Accessibility

- **Keyboard:**
  - F6 cycles regions: sidebar → page → assistant → top strip.
  - The sidebar is an ARIA `tree`: arrows move, → / ← expand and collapse, ↵ activates, ⌘⌫ closes.
  - The Space key picks up a row for keyboard drag-and-drop; arrows move it, Space drops it, Esc cancels.
  - The command bar is a `combobox` controlling a `listbox`.
- **Focus:** always visible on keyboard focus. The ring is 2 px in the OS accent with a 2 px offset (inset inside rows so it isn't clipped).
- **Contrast:**
  - Guaranteed by the theme generator (§5.2): ≥ 4.5:1 for all text, ≥ 3:1 for UI glyphs and focus.
  - Status is never shown by color alone (icon or text too).
- **Screen readers:**
  - Live region announcements for toasts, chord switches, and the assistant's answers ("The assistant finished answering.").
  - Every icon button is labeled.
- **System settings respected:**
  - Reduce motion (§6.6).
  - Reduce transparency: solid sidebar.
  - Windows High Contrast / `forced-colors`: tints off, system colors on.
  - Text scaling via Chord's zoom setting (shell UI 90–150%).
- **Targets:** at least 24×24 px (WCAG 2.2 AA); sidebar rows are 32 px tall.

*As built (M1.6, the accessibility pass):*

- **F6 / ⇧F6** go sidebar → page → (its docked developer tools, §7.16) → (find bar or permission prompt) → assistant → top strip. Main knows which view has the keyboard; the shell picks the next region it shows and asks main to focus the page, the popover or itself (`focus:region`, `focus:move`). Coming back to a region lands where you left it; the first time, on the tab on screen, the assistant's message field, or the address. The command bar and Peek are modal: F6 stays out. **Cards that don't ask for the keyboard** (a password save card, a permission prompt, an agent's card) never take it on their own: on macOS, where AppKit can make a view just shown, or the popover as the window comes back to the front, the first responder, Chord gives the keyboard back to where it was (#200, #201). F6, or a click, is the way into one; the cards that ask for it (the sign-in box, passkey, the passwords unlock) and find take it themselves. Not yet checked with VoiceOver on a real Mac (#251).
- **The sidebar** is two ARIA trees, Pinned and Today. Each row is a `treeitem` named by its title, with level, position and size (rows are drawn flat, indented by depth). Each tree is one Tab stop: the row last focused, else the tab on screen. Arrows, Home and End move; → / ← open, enter and close folders and splits; ↵ opens; Space picks a row up; Delete or ⌘⌫ closes. Picking up, moving and dropping are announced. A row's own buttons (×, ↩, Stop sharing, the speaker, a split's chevron) are for the pointer; the keyboard has Delete and the row's menu (Shift+F10 or the menu key), which now also offers Stop sharing (*Stop sharing this tab* on a shared tab's row), Back to pinned page and Mute tab. A row's description says when its tab is playing sound or muted.
- **Now playing** (§7.10) is a group outside the trees, with ordinary buttons: one Tab stop each, named for what they do. So is presenting mode's card (§7.13), *Presenting mode*, with Turn off.
- **Composite widgets share one pattern** (`shared/a11y.ts`): radio groups, the chord switcher (tabs: ← → switch chords) and the assistant's scope are one Tab stop, and arrow keys move and choose. Menus (the assistant's model and Chats menus, Attach a tab) open on their first item, take ↑ ↓ Home End, and close on Esc or Tab with the keyboard back on their button. Popovers, pickers and in-place editors give the keyboard back to where it came from when they close.
- **The command bar** is a modal dialog: a `combobox` (expanded while it has results) owning the `listbox` "Results", with the active option followed by `aria-activedescendant`. Esc gives the keyboard back where it came from (the sidebar row, or the page). Split with…, Separate split tabs and the pane moves are among its actions. The downloads and extensions panels take the keyboard when they open.
- **Settings:** every row's description is read with its control; every ↺ is named for its setting ("Reset Search suggestions to default") and, once used, hands the keyboard to the setting it reset.
- **The assistant** says "The assistant finished answering." once a reply is done, rather than reading it as it streams: the conversation is a `log` with `aria-live="off"` and `aria-busy` while it streams. Opening the panel (⌘E too) puts the keyboard on its first step; closing it gives it back.
- **Announcements** go through one polite live region in the shell: chord switches ("Work chord, 3 pinned, 7 today"), the assistant, onboarding steps and keyboard moves in the sidebar.
- **Windows High Contrast** (`forced-colors: active`): tints and grain are off; what's chosen (the tab on screen, the current chord, a checked option, a switch that's on, the selected command bar result) is `Highlight` with `HighlightText`; focus is a ring in `CanvasText` just outside the control; the focused split pane is ringed in `Highlight`; floating surfaces get a `CanvasText` edge. Color swatches, orbs and the wheel's handles keep their colors, since colors are what they show.
- **Interface size** (Settings → Appearance → Interface: 90, 100, 110, 125 or 150%) zooms every view of Chord's own UI: the sidebar and bars, the command bar, Peek's card, the assistant, Settings, and the mini window's bar. Pages keep their own zoom (⌘= / ⌘−), and extension popups keep their size, opening from their button wherever it now is. Main works in the shell's CSS pixels and converts to window pixels only where it places a native view (`toWindowRect`), so each page sits exactly on the frame the shell draws, at every size. The caption buttons keep their native size, in a strip as tall as Chord's at that size; on macOS the traffic lights stay centered in the header. Every open window follows a change at once, and the size is kept across restarts. `test/e2e/interface-size.spec.ts`; captures at 100, 125 and 150% from `scripts/dev/qa-ui-scale.mjs`.
- **The browser window's smallest height** grows with it (480 at 100%, 720 at 150%), up to the screen, so the sidebar keeps room for its tabs; a window shorter than that grows when the size changes. Its smallest width stays 720, so two windows still sit side by side. `test/e2e/small-window.spec.ts`. In a window that small, what's wider than the page uses the window instead: a card hanging from the page moves back inside it, Peek's card and the command bar come over the sidebar, and the extensions list stays within the sides (`test/e2e/small-window-cards.spec.ts`).
- **A mini window's smallest width** grows with it (420 at 100%), up to the screen. Its bar keeps the site's name: a long chord name beside *Open in* gives way first, with an ellipsis (`test/e2e/small-window-mini.spec.ts`).
- **Settings at any size:** its window grows and shrinks with the interface size, up to the screen, as it opens and while it's open, and so does its smallest size; a size you gave it is kept in proportion. Inside, the layout goes by the room there is, never by a list of sizes. A row never squeezes its text: a control that doesn't fit beside at least `size-setting-text` of it goes under it, and a long row of choices wraps. The page list takes at most `share-settings-nav` of a narrow window; in a short one its rows close up, then it scrolls. `test/e2e/settings-layout.spec.ts` measures every page at 150%.
- **Reduce transparency** is read from `nativeTheme.prefersReducedTransparency`, at launch and whenever it changes: the window drops Mica or vibrancy for a solid background, and the theme composites over a solid base (§5.2 step 4).
- **Tests:** `test/e2e/a11y.spec.ts` runs axe on every surface in light and dark across the capture matrix's themes, and computes contrast from the theme tokens where axe can't see through the tint; it also checks the screen-reader structure (aria snapshots), forced colors (with captures), reduced motion both ways and reduced transparency. `test/e2e/keyboard.spec.ts` walks every key flow in §8 with real focus.

---

## 11. Platform adaptations

| | macOS | Windows | Linux |
|---|---|---|---|
| Window controls | Traffic lights in the sidebar header | Native caption buttons (WCO) in a 40 px strip, with Snap Layouts | WCO in a 40 px strip; button side and icons follow the desktop's settings |
| Material | Vibrancy (`sidebar`) under the tint | Mica on Windows 11 22H2+; solid on 10 or if Mica misbehaves | Solid tint + grain |
| Modifier and keycaps | ⌘ ⌥ ⇧ ⌃ glyphs | Ctrl+Shift+T text | Ctrl+Shift+T text |
| Minimal bar (§3.3) | Traffic lights · ◧ · nav · address · assistant | ◧ · nav · address · assistant · caption buttons | Same as Windows; if the desktop puts caption buttons on the left, they lead the bar |
| App menu | Native menu bar | ≡ button opening a native menu | ≡ button opening a native menu |
| Context menus | Native | Native | Native |
| `radius-frame` | 12 | 8 | 12 |
| Accent | OS accent → focus ring and the first chord | same | same (Electron 39+) |
| Scrollbars | Overlay | Thin, auto-hiding in the sidebar; native in pages | Thin, auto-hiding in the sidebar; native in pages |
| Swipe between chords | Trackpad, phases from Chromium | Precision touchpad (end-on-idle fallback) | libinput (end-on-idle fallback) |

---

## 12. Design QA

Every UI change gets the following before it reaches you:

1. **Capture matrix (CI artifacts).** {macOS, Windows, Linux X11, Linux Wayland} × {light, dark} × {Graphite, Coral, Aurora} for every touched surface. It also covers onboarding steps, empty states, the command bar open, and a toast.
2. **Self-review against this doc.** I check each capture for:
   - Tokens only (lint-enforced).
   - The 4 px grid (overlay on).
   - The type scale.
   - Contrast (generator plus spot-check).
   - Focus visibility.
   - Platform conventions (§11).
   - Principle tests (§1).

   Issues get fixed before you see anything.
3. **Motion check.**
   - New or changed interactions get a trace test: no Long Animation Frames over budget.
   - A screen recording, checked frame by frame on the Windows 144 Hz display.
   - macOS feel (vibrancy, trackpad, ProMotion) goes on your by-hand checklist, because there's no local Mac.
4. **Per-platform by-hand checklist** in each update to you, listing only what differs by OS.

---

## 13. Open design questions

1. ~~**Assistant shortcut**~~ **Decided in Phase 2:** ⌘E / Ctrl+E, **page-first**. Google Docs and other editors that use it keep it; everywhere else it toggles the assistant. It can be changed in Settings → Keyboard shortcuts.
2. **Sidebar toggle shortcut.** Proposed in §14: ⌘S / Ctrl+S, page-first (Google Docs and other editors keep their own ⌘S), with Save page on ⌘⇧S. Also: *peek on hover* in minimal mode, with a switch (off by default since 2026-10-25).
3. **Favorites row.** Arc's favicon grid sits above the chord and is shared across chords. It isn't in the brief. Add it as a later-phase item, or leave it out?
4. **Top strip on Windows/Linux.** Show the page title next to the domain, or only the domain (calmer)? I lean domain only, with the title on hover.
5. **Default grain.** Decided 2026-10-22: 0.2, with a soft fractal tile (the first per-pixel tile read as static).
6. **Density.** Ship a *Compact* option (28 px rows) in v1, or later?
7. **Sounds.** None by default. Agreed?

---

## 14. Keyboard shortcuts

Hotkeys are a first-class feature. Every action in Chord is reachable from the keyboard, and the common ones work without thinking.

### 14.1 Rules

1. **Chrome muscle memory first.** If Chrome has a shortcut for something Chord does, Chord uses the same keys.
2. **Two kinds of shortcut:**
   - **Reserved (R):** Chord always gets the key, even while a page has focus. These are the keys Chrome also refuses to give pages (new and close tab or window, tab switching), plus Chord's core keys (⌘L, ⌘1–9).
   - **Page-first (P):** the page sees the key first. If it uses it (Google Docs' ⌘S, a web editor's ⌘D), Chord stays out of the way. If not, Chord acts.
3. **Hands off keys web apps depend on.** Chord never *reserves* ⌘K, ⌘E, ⌘B, ⌘I, ⌘U, ⌘↵ or ⌘/. A page-first binding is allowed only where Chrome already has one, like Ctrl+U for view source on Windows/Linux, and the page still wins.
4. **Discoverable.** Every action is in the command bar with its keycaps shown. The full cheat sheet is one shortcut away.
   - **In a window that isn't a browser window** (Settings, a mini window, developer tools of their own, an extension's window) nothing acts on a page that isn't in front (#840): *Close tab* and *Close window* close that window, zoom is its own page's (Settings zooms itself, until it's closed), full screen is its own, a window with a page goes back, reloads, copies its address, prints and inspects that page, and the app's own (new tab and window, Settings, history, presenting mode, stopping agents, quit) work as ever; a new tab and History open in a normal browser window, made if there's none. Anything else is that window's key (`main/other-windows.ts`). The same goes with no window of Chord's in front (macOS with every window minimized or closed, a folder or print dialog): only the app's own. An extension's window and a page's own popup have Chord's reserved keys too, and a private page's zoom there is never saved.
5. **One registry.** `packages/core/src/shortcuts.ts` defines each shortcut once: id, macOS keys, Windows/Linux keys, kind, action. It generates the macOS menu bar, the reserved-key interceptor, keycaps, the cheat sheet, and the tables below. A test fails on any duplicate per platform.
6. **Every key is yours to change** (Settings → Keyboard shortcuts):
   - **Editing:** click a keycap to record a new one ("Press keys…"), or **+** to add another (up to four per action). Esc cancels, and Delete removes that key. ↺ puts one action back, and **Reset all** asks a second time in place.
   - **Conflicts are settled in the row.** "⌘K is used by *Search tabs*" offers **Use it here**, which moves the key, or Cancel. Never a dialog.
   - **Refused, with the reason in one plain sentence:**
     - a key with no ⌘/⌃/⌥ (Ctrl/Alt elsewhere), unless it's F1–F24;
     - what the OS keeps for itself: Spotlight's ⌘Space, ⌘Tab, Force Quit, Alt+Tab, Ctrl+Alt+Delete, Windows and Super key combinations, and the rest in `bindings.ts`;
     - text editing's ⌘C/V/X/A/Z (and Ctrl+Y off macOS).
   - **What changing keeps:** the action's kind (reserved or page-first) and its place in menus. Only the keys change, and they apply at once everywhere: the router, the menus, every keycap and tooltip, the command bar and onboarding.

### 14.2 The map (Phase 1 unless marked)

**Address and search**

| Action | macOS | Windows & Linux | Kind |
|---|---|---|---|
| Edit the address or search, in place | ⌘L | Ctrl+L · Alt+D | R |
| New tab (centered command bar) | ⌘T | Ctrl+T | R |
| Copy page address | ⌘⇧C | Ctrl+Shift+C | P |
| Copy as Markdown link | ⌘⌥⇧C | Ctrl+Alt+Shift+C | P |

**Navigate**

| Action | macOS | Windows & Linux | Kind |
|---|---|---|---|
| Back | ⌘[ · ⌘← | Alt+← | P |
| Forward | ⌘] · ⌘→ | Alt+→ | P |
| Reload | ⌘R | Ctrl+R · F5 | R |
| Reload, skipping the cache | ⌘⇧R | Ctrl+Shift+R · Ctrl+F5 | R |
| Stop loading | Esc | Esc | P |

**Tabs**

| Action | macOS | Windows & Linux | Kind |
|---|---|---|---|
| Close tab (a pinned tab unloads and stays pinned) | ⌘W | Ctrl+W · Ctrl+F4 | R |
| Reopen closed tab | ⌘⇧T | Ctrl+Shift+T | R |
| Recent tabs: hold ⌃ / Ctrl, press Tab to cycle | ⌃Tab · ⌃⇧Tab | Ctrl+Tab · Ctrl+Shift+Tab | R |
| Next / previous tab in the sidebar | ⌘⌥↓ · ⌘⌥↑ | Ctrl+PageDown · Ctrl+PageUp | R |
| Move tab down / up in the sidebar | ⌘⌥⇧↓ · ⌘⌥⇧↑ | Ctrl+Shift+PageDown · Ctrl+Shift+PageUp | R |
| Pin / unpin tab | ⌘D | Ctrl+D | P |
| Mute / unmute tab | ⌃M | Ctrl+M | P |

**Chords**

| Action | macOS | Windows & Linux | Kind |
|---|---|---|---|
| Go to chord 1–9 | ⌘1 … ⌘9 | Ctrl+1 … Ctrl+9 | R |
| Next / previous chord | ⌘⌥→ · ⌘⌥← | Ctrl+Alt+→ · Ctrl+Alt+← | R |

**Window and view**

| Action | macOS | Windows & Linux | Kind |
|---|---|---|---|
| New window | ⌘N | Ctrl+N | R |
| New private window | ⌘⇧N | Ctrl+Shift+N | R |
| Close window | ⌘⇧W | Ctrl+Shift+W | R |
| Show / hide the sidebar (minimal mode) | ⌘S | Ctrl+S | P |
| Presenting mode, on or off (§7.13; 2026-10-24) | ⌘⇧P | Ctrl+Shift+P | P |
| Find in page | ⌘F | Ctrl+F | P |
| Show / hide reader view (§7.11) | ⌘⌥R | F9 | P |
| Effects on this site: dry or wet (§7.15; 2026-10-25) | ⌘⇧E | Ctrl+Shift+E | P |
| Find next / previous | ⌘G · ⌘⇧G | F3 · Shift+F3 | P |
| Zoom in / out / actual size | ⌘= · ⌘− · ⌘0 | Ctrl+= · Ctrl+− · Ctrl+0 | P |
| Full screen | ⌃⌘F | F11 | R |
| Move focus: sidebar → page → address (→ assistant) | F6 · ⇧F6 | F6 · Shift+F6 | R |
| Print | ⌘P | Ctrl+P | P |
| Take a screenshot (§7.12) | ⌘⇧2 | Ctrl+Shift+2 | R |
| Save page as | ⌘⇧S | Ctrl+Shift+S | P |

**Chord's own pages and tools**

| Action | macOS | Windows & Linux | Kind |
|---|---|---|---|
| Settings | ⌘, | Ctrl+, | P |
| History and archive | ⌘Y | Ctrl+H | P |
| Downloads | ⌘⇧J | Ctrl+J | P |
| Keyboard shortcuts | ⌘⌥/ | Ctrl+Alt+/ | P |
| Developer tools | ⌘⌥I | F12 · Ctrl+Shift+I | R |
| View page source | ⌘⌥U | Ctrl+U | P |
| Quit | ⌘Q | Ctrl+Shift+Q (Linux); Alt+F4 closes the window (Windows) | R |

**Later phases**

| Action | macOS | Windows & Linux | Phase |
|---|---|---|---|
| Show / hide the assistant (page-first) | ⌘E | Ctrl+E | 2 |
| Focus the pane left / right in a split | ⌘⌥[ · ⌘⌥] | Ctrl+Alt+[ · Ctrl+Alt+] | 2 |
| Split with… (the command bar picks what opens beside the current tab) | ⇧⌘\ | Ctrl+Shift+\ | 2 |
| Separate split tabs | (menus and the command bar) | (menus and the command bar) | 2 |
| Peek: keep as a tab · close | ⌘↵ · Esc | Ctrl+↵ · Esc | 3 |
| Mini window: move into a chord | ⌘↵ | Ctrl+↵ | 3 |

### 14.3 Inside surfaces

- **Command bar:**
  - ↑ ↓ move; ↵ opens (switching to the tab if it's already open).
  - ⌘↵ opens in a new background tab, ⇧↵ in a new window, ⌥↵ in a split (Phase 2).
  - Tab accepts the inline completion, or after a site keyword (`yt`, `gh`, …) switches to searching that site.
  - `@tabs`, `@pinned`, `@history`, `@archive`, `@chats`, `@chords` and `@actions` narrow results.
  - ⇧⌫ / Shift+Delete removes the selected history suggestion (Chrome's key).
  - ⌘C / Ctrl+C with no text selected copies the selected result's address.
  - Esc closes; in ⌘L mode it also restores the address.
- **The assistant's message box** (§7.19): hold ⌃⇧D / Ctrl+Shift+D to dictate, or tap it to start and again to stop. While it listens, Enter is done and Esc cancels. This key isn't in the shortcut registry yet, so Settings → Keyboard shortcuts can't change it (§14.1).
- **Developer tools** (§7.16): ⌘⇧D / Ctrl+Shift+D pops them out or docks them; F12 (⌘⌥I) closes them; ⌘R / Ctrl+R reloads their page.
- **Sidebar** (focused via F6 or a click):
  - ↑ ↓ move; ← → fold and unfold folders.
  - ↵ opens; F2 renames; ⌘⌫ / Delete closes.
  - The Space key picks up a row, arrows move it, Space drops it, Esc cancels.
- **Mouse:**
  - Middle-click a tab row to close it; a pinned tab unloads.
  - ⌘-click / Ctrl+click or middle-click a link to open it in Today in the background; add ⇧ to switch to it.
  - ⇧-click a link to open it in a new window.
  - Mouse back and forward buttons navigate.

### 14.4 Known trade-offs

- **⌘1–9 switches chords**, as the brief asks, so Chrome's "go to tab N" isn't available.
- **Ctrl+Tab cycles recent tabs** (Arc's behavior) rather than Chrome's next-in-order. Next-in-order is on Ctrl+PageDown, and a setting can swap them.
- **Copy page address takes Ctrl+Shift+C**, which Chrome uses to inspect elements on Windows and Linux. In Chord, open DevTools (F12) first; its element picker answers to Ctrl+Shift+C there.
- **On GNOME, Ctrl+Alt+←/→ switches workspaces** before Chord sees it. Use Ctrl+1–9, the trackpad swipe, or give Next/Previous chord other keys in Settings → Keyboard shortcuts.
- **Page-first keys depend on the page.** In Google Docs, ⌘S does Docs' thing, not the sidebar. That is deliberate: web apps keep working, and the command bar and View menu always reach the same action.
