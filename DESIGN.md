# Chord — Design

Status: **draft for review** · Last updated 2026-12-05 · Companion: [ARCHITECTURE.md](ARCHITECTURE.md)

This document is the bar every UI change is reviewed against. Values here become code in `packages/tokens`. Components never hardcode a color, size, radius, duration, or spring. If something you need isn't here, add a token, don't hardcode it.

Exact values live in code, not here: `packages/tokens/src/` (`scale.ts`, `reader.ts`, `css.ts`, `theme.ts`, `motion.ts`, `color.ts`) is the source of truth for every token, spring and palette value.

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

**Mark.** Three rounded notes of different lengths, stacked and stepped like a chord on a staff and like tabs in a sidebar. Each note is one *Dusk* hue (Lilac, Rose, Coral), and each overlaps the one above through a cutout in the body's color. They sit on a pale body that runs from lilac-white to peach, so the colors carry the icon at any size. The sources are SVGs in `apps/desktop/build/` (ARCHITECTURE.md §15.1). The welcome card (§8.1) draws the same notes from the same numbers (`apps/desktop/src/renderer/shell/Onboarding.tsx`, `Mark`), with the cutouts in the card's color. It must not resemble Arc's arch, and it uses no Arc color pairings. Still to do: a monochrome version for menus and tray, and an Icon Composer `.icon` with layered glass for macOS 26.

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

- **Sidebar:** default 248 px, resizable 200–400. It snaps to 248 with a gentle detent when you drag within 8 px of it. It sits directly on the window material (vibrancy, Mica, or solid) with the chord tint over it.
- **Content frame:** a 4 px bezel (`frame-inset`) from the window edges, as thin as it can be while the rounded corners still read. Its radius is the platform `radius-frame` token, with `shadow-frame` and a 1 px hairline. The shell draws the shadow and hairline; the web view sits inside.
- **Top strip (Windows and Linux only):** 40 px, needed for native caption buttons via Window Controls Overlay (and Snap Layouts on Windows 11). It is not wasted space: it shows site identity and page actions, and it's the window drag region. On Linux the caption buttons can be on the left; the sidebar header makes room.
- **Back, Forward and Reload on Windows and Linux:** at the sidebar header's right edge, beside the top strip's address. Settings → Appearance → *Keep Back, Forward and Reload beside the address* (on by default; `settings.navButtonsByAddress`) puts them beside ◧ instead. macOS always has them at the header's end.
- **Assistant panel (when open):** a second frame to the right of the content frame. Default 380 px, range 320–560, separated by an 8 px gap. It is a calm neutral surface, not tinted: chat is for reading.

### 3.2 Sidebar, top to bottom

| Row | Height | Contents |
|---|---|---|
| Header | 40 | macOS: traffic lights (≈ 68 px reserved) then back, forward, reload. Windows/Linux: app menu ≡ (native menu) then back, forward, reload. |
| URL pill | 36 | Site-info icon + registrable domain (full URL on hover). Click or ⌘L edits the address **in place** (§7.3). Hover reveals copy link and page actions. Reader view's button (§7.11) and Effects' button (§7.15) sit beside it when they apply. |
| Chord header | 28 | Chord icon (16) + name (`text-label`). Hover shows the ⋯ menu (Edit theme, Rename, Keep sign-ins separate, Delete). |
| Pinned | 32 / row | Pinned tabs and folders, nestable; indent 12 px per level, visually capped at 4 levels. Grows with its rows up to about half the chord's pane (`share-pinned-max`), then scrolls on its own; its lower edge fades over `size-pinned-fade`. Today keeps the rest. |
| Favorites | 40 + 8 | Tiles in a wrapping grid, each a site's icon on an `item-hover` square (`radius-md`). The tile for the tab you're on is raised. A tile switches to this chord's tab on that site, or opens it in Today. Drag a tab onto the row to add it; right-click to remove. A Favorite is one chord's own or in every chord. |
| Today divider | 24 | Hairline + "Clear" (`text-micro`), shown on hover or focus; archives all Today tabs. |
| New tab | 32 | "+ New tab", muted. Same as ⌘T. |
| Today | 32 / row | New tabs arrive at the top. |
| (flex) | — | Toasts stack here, above the footer. |
| Presenting | 44 | Only while presenting mode is on, with Turn off (§7.13). |
| Now playing | 36 or 84, + 28 a row | Only for media you left playing in a tab the window isn't showing (§7.10). |
| Extensions shelf | 32 | Only when the chord has extensions: pinned extensions' buttons, then the puzzle piece, which lists every extension. Hidden when Settings puts extension buttons in the title bar. |
| Footer | 44 | Archive · Downloads on the left; chord switcher in the center (icons 20 px; active one in a pill; scrolls with fade edges past ~6); + New chord on the right. |

### 3.3 Sidebar collapsed: minimal mode

Every sidebar feature folds away. What remains is one 40 px bar with the basics, like Dia, so the browser all but disappears.

| Element (left → right) | Behavior |
|---|---|
| Sidebar toggle ◧ | Click or the toggle shortcut (§14) docks the sidebar again. Hovering the toggle for 300 ms, or pointing at the left window edge, *peeks* the sidebar over the page without docking it. Settings → Appearance → *Show the sidebar when you point at the window's edge* turns both on. Off by default: then only a click or the shortcut brings the sidebar back. |
| Back · Forward · Reload | As in the sidebar header. Unavailable buttons sit at 40% opacity rather than disappearing, so nothing shifts. |
| Address field | `domain / title`: domain in `fg`, the slash and title in `fg-muted`, one line, truncated at the end. Click or ⌘L and the field grows into the command bar in place, with the URL selected. |
| Speaker | Only while the tab on screen makes sound. Click mutes or unmutes the tab. |
| Presenting | Only while presenting mode is on: a chip that turns it off (§7.13). |
| Reader view · Effects | Only while the page reads as an article, or the site has Effects. Their buttons sit after the address. |
| Drag region | Everything not interactive drags the window. Double-click follows the platform. |
| Downloads | Present only while a download is active or just finished. |
| Extension actions | Only the puzzle piece. With Settings → Extensions → "Show extension buttons: In the title bar", pinned buttons sit here too. |
| Assistant | The assistant's icon (two speech bubbles, `◫` in the diagrams) and nothing else, when the assistant is on. The same icon marks the assistant everywhere. ✦ stays Chord's own mark and the first chord's icon. |
| Window controls | Windows/Linux caption buttons (WCO). On macOS the traffic lights sit at the far left instead. |

- **The peek is the sidebar itself.** It slides in over the page exactly where it sits when docked, full height, with its header row and URL pill, and `shadow-popover` along its edge. It never docks on hover, which would resize the page whenever the pointer brushed the edge; clicking its ◧ docks it.
- **The bar carries the chord's tint and grain**, so you always know which chord you're in without one extra element. Horizontal swipes on the bar switch chords exactly as on the sidebar.
- **Nothing becomes unreachable when collapsed:**
  - Tabs, pinned tabs, chords, the archive, and actions are all in the command bar (⌘T).
  - Chords also respond to ⌘1–9 and to swiping the bar. Ctrl+Tab cycles recently used tabs.
  - Undo toasts appear at the frame's bottom-left.
- **The content frame keeps its 4 px bezel and rounded corners.** It's the one piece of identity that never folds away.
- In OS fullscreen the bar slides away too and returns when you point at the top edge.
- Collapsed or docked is remembered per window.

### 3.4 More windows, and private windows

- **⌘N** opens a window on the chord you're in. A tab shows in one window at a time: clicking one that another window is showing brings it to you.
- **⌘⇧N** opens a private window. It has a single chord of its own, named "Private" and marked with an eye-off glyph where the chord's icon goes. Its colors are quiet graphite, always dark, whatever the color scheme.
  - Its switcher shows only that chord. There's no New chord, no Archive button, no Pinned section, and no extensions shelf.
  - Its empty state says: "This window is private. Chord won't remember the sites you visit in this window. Files you download are kept."
  - Closing it forgets everything at once, with no confirmation.

---

## 4. Tokens

### 4.1 Architecture and enforcement

```
packages/tokens/src/scale.ts     raw scales (spacing, radii, neutral ramp, type sizes)
packages/tokens/src/reader.ts    reading scale for reader view (§7.11)
packages/tokens/src/motion.ts    springs, fades and timing (§6)
packages/tokens/src/theme.ts     createChordTheme(): user input → semantic color roles (§5)
packages/tokens/src/color.ts     OKLCH helpers and the contrast checks
packages/tokens/src/css.ts       emits custom properties (:root, [data-platform], [data-appearance])
packages/tokens/src/index.ts     typed exports for JS-driven motion and canvas drawing
```

- **Three tiers.** *Primitives* are never used in components. *Semantic* roles are what components use (`color.sidebar.fg`, `radius.row`, `motion.overlay`). *Component* tokens exist only when a component genuinely needs its own knob.
- **Styling** is CSS Modules plus custom properties. No runtime CSS-in-JS on hot paths.
- **Lint** (`stylelint.config.js`, built on `stylelint-config-standard`):
  - `color-no-hex` and `color-named: never`.
  - `function-disallowed-list`: `rgb`, `rgba`, `hsl`, `hsla`, `hwb`, `lab`, `lch`, `oklab`, `oklch`, `color`.
  - `unit-disallowed-list`: `px`, `ms`, `s`.
  - These are overridden only in `packages/tokens/**/*.css`. Components may use only tokens.
- A custom lint rule `chord/no-raw-motion` (not written yet) would reject numeric literals in Motion `transition` props; they must come from `motion.*` tokens.
- Debug builds have a **4 px grid overlay** toggle (⌘⌥G).

### 4.2 Typography

**Typeface: Onest** (SIL OFL, variable weight 100–900, tabular figures). It's warm without being childish, reads well at the 12–13 px sizes the sidebar lives at, covers Latin and Cyrillic, and doesn't carry another product's identity. Bundled as one variable `woff2`, preloaded. Page titles in other scripts fall back to the system UI font.

Type tokens run from `text-micro` (keycaps, badges, footer labels) up to `text-display` (first-run welcome only). The sizes, line heights, weights and tracking are in `packages/tokens/src/scale.ts`. Counts and times use `font-variant-numeric: tabular-nums`.

**Reading scale** (reader view, §7.11; `packages/tokens/src/reader.ts`): six body sizes, from 15 to 28 px, with line widths in ems of the body (narrow, medium, wide). Fonts: Onest, or the computer's reading serif, so no second typeface ships; code in the computer's monospace.

### 4.3 Spacing and sizing (4 px grid)

Spacing tokens `space-1` … `space-16` follow the 4 px grid. Size tokens (`size-row`, `size-header`, `size-hit-min`, `sidebar-width`, `assistant-width`, `frame-inset`, `strip-height`, `command-bar-width`, `preview-width`) are in `scale.ts`.

Only borders and focus rings may be off-grid (1 px and 2 px). Text is vertically centered in rows by layout, never by off-grid padding.

### 4.4 Radius, elevation, layers

**Radius:** `radius-xs` · `radius-sm` · `radius-md` · `radius-lg` · `radius-full`.
- **Concentric rule:** an inner radius equals the outer radius minus the padding, with a minimum of 4. Example: command bar 16 with 8 padding gives rows of 8.
- **`radius-frame` per platform:** macOS 12 · Windows 8 · Linux 12.

**Elevation tokens** (values in `scale.ts`):

| Token | Used by |
|---|---|
| `shadow-raised` | active tab pill, keycaps |
| `shadow-frame` | content frame, assistant panel, split panes |
| `shadow-lift` | a row being dragged |
| `shadow-popover` | hover previews, toasts, the sidebar peek |
| `shadow-card` | the popover's cards (find, permissions, sign-in, screen sharing, Effects); the card's view is sized to it with `space-3` around, since a bigger view would take the page's clicks |
| `shadow-modal` | command bar, Peek |

**Layers (inside one view):** `z-base` 0 · `z-raised` 1 · `z-sticky` 10 · `z-drag` 20 · `z-popover` 30 · `z-toast` 40 · `z-modal` 50. Stacking *across* views (shell, tabs, popover, overlay) is set in ARCHITECTURE.md §5, not by z-index.

### 4.5 Neutrals and roles

The neutral ramp is OKLCH with a whisper of the chord hue, so grays harmonize with each theme (values in `packages/tokens/src/color.ts`).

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

A chord theme is 1–3 color stops (chosen on a wheel or from swatches), a grain amount from 0 to 1 (default 0.2), and an appearance: light, dark, or auto (follows the OS).

**Curated swatches**, each defined at display lightness L 0.72: Coral, Tangerine, Honey, Moss, Mint, Lagoon, Sky, Periwinkle, Lilac, Orchid, Rose, and Graphite.

**Gradient presets:** *Dusk* (Lilac → Coral; Chord's signature) · *Sea Glass* (Mint → Sky) · *Citrus* (Honey → Tangerine) · *Aurora* (Mint → Periwinkle → Orchid) · *Ember* (Rose → Tangerine) · *Fog* (Graphite → Periwinkle).

**First chord default:** the OS accent color's hue, available on all three platforms. Chord ships the *Dusk* preset as a fallback if the accent can't be read.

**New chords** take the first gradient preset and icon that no other chord uses yet. The icons are ✦ ♪ ♫ ♩ ♬ ◆ ● ▲ ★. The new chord opens empty, with its name selected so typing renames it. In the switcher, each chord's icon wears that chord's own accent.

**Custom icons:** click the icon in the chord header (or right-click a chord → *Change icon…*). The picker drops down inside the sidebar with a field for any emoji or letter, 24 symbols and 24 emoji. Only the first character counts, and letters are capitalized.

### 5.2 `createChordTheme()` — a pure, tested function

1. **Resolve the appearance.** `auto` follows `nativeTheme`.
2. **Map stops into the appearance's band** so any pick looks calm. Light and dark bands cap chroma and set a lightness band (constants in `packages/tokens/src/theme.ts`).
3. **Geometry:** 1 stop is a flat tint; 2 stops are a linear 160° gradient; 3 stops are a linear 160° base plus a soft radial of stop 2.
4. **Material composition.** The tint group sits over the OS material at a set alpha. With no material (Linux, Windows 10, *Reduce transparency*), it composites over neutral 50 (light) or 900 (dark) and becomes opaque.
5. **Text colors:** `fg` and `fg-muted` are derived from the mean hue of the tint.
6. **Contrast guard.**
   - Sample the composited gradient at 9 points, assuming worst-case material.
   - `fg`, `fg-muted` and `fg-subtle` must each reach **≥ 4.5:1** at every sample, and on each surface they sit on, including hover fills.
   - If not, move the tint lightness away from the text in small steps, then reduce chroma.
   - Unit tests run this over 10,000 random inputs.
7. **Accent.** The most chromatic stop, moved to a set lightness. It must reach ≥ 4.5:1 as text (Undo in a toast, links) and ≥ 3:1 over every sample of the tint. It's used for the selected command bar row, loading progress, the assistant's send button, and split focus rings.
   - **Focus ring:** the OS accent (or the chord's accent when the OS has none), adjusted until it reaches ≥ 3:1 against the tint, both surfaces, hover fills and the active row's pill. It's the theme's `--color-focus-ring`.
   - **Fallback favicons** (§7.4): when neither white nor ink reaches 4.5:1 on a site's square, the square moves away from the letter until it does.
8. **Interaction roles:** `item-hover` is `fg` at a low alpha; `item-active-bg` is a light fill with `shadow-raised` (light) or a faint inset hairline (dark); `divider` is `fg` at about 10%.
9. **Grain.** A pre-rendered 256 px tile of soft fractal value-noise at low contrast (deterministic, from `scripts/generate-grain.mjs`; no runtime `feTurbulence`), applied with `soft-light` inside the isolated tint group so it never blends with the desktop. Per-pixel static reads as dirt, not paper.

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

Spring tokens are Motion `{type: 'spring', stiffness, damping, mass}` values with mass 1, in `packages/tokens/src/motion.ts`. Their overshoot, t90 and settle times were simulated numerically.

| Token | Used for |
|---|---|
| `press` | press-down scale (0.97), toggles, checkbox ticks |
| `snappy` | active-tab pill glide, folder chevron, hover-card reposition, sidebar slide-in (hidden mode) |
| `overlay` | command bar, Peek, toasts, assistant panel enter |
| `smooth` | list reflow, reorder make-room, folder expand/collapse, split resize settle |
| `bouncy` | **arrivals**: a drop settling, pin landing, new chord icon, archive "gulp" |
| `release` | gesture release (chord swipe, sidebar resize); seeded with gesture velocity |
| `gentle` | theme crossfade, scrims, empty-state illustrations |
| `playful` | **decorative only**: logo strike, onboarding flourishes, "Surprise me" dice. Never on functional UI. |

The tokens package also emits each spring as a CSS `linear()` easing plus duration, so simple hover and press transitions get spring feel with zero JavaScript.

### 6.3 Fades and timing

Fade and delay tokens (`fade-fast`, `fade-base`, `fade-slow`, `delay-hover-intent`, `delay-tooltip`, `delay-spring-load`, `toast-duration`) live in `packages/tokens/src/motion.ts`. Toasts stay for 6 s and pause on hover or focus.

The command bar scrim is a dark overlay at low alpha. Electron views can't blur another view's pixels by default, so the command bar surface stays opaque unless a spike shows background blur works over a tab view. No fake blur.

### 6.4 Chord swipe (follows the trackpad 1:1)

| Phase | Behavior |
|---|---|
| **Engage** | Two-finger horizontal scroll over the sidebar once the motion is mostly horizontal and past a small threshold (axis lock). Vertical list scrolling is unaffected. |
| **Track** | The chord's content panel moves exactly with the fingers, following the OS natural-scroll direction. The neighbor chord slides in beside it. Tint crossfade progress is the offset as a share of the sidebar width. |
| **Edges** | Rubber band at the first and last chord, so the panel resists and settles back. |
| **Release** | Commit if the drag passed halfway or the flick was fast toward the neighbor; otherwise spring back. Uses the `release` spring seeded with the gesture's velocity. |
| **Content** | The page swaps to the target chord's active tab **at the moment of commit**, in one frame. Pages never slide; they are too heavy to move per frame (§6.1 rule 4). |
| **Interrupt** | A new swipe during the settle catches the panel where it is. Velocity carries over, so it never jumps back to zero. |
| **Keyboard / click** | ⌘1–9 or a switcher click plays the same transition from rest. Jumping more than one chord does not slide past the in-between ones: it crossfades with a short drift. |

- **Momentum:** input that arrives after a release is ignored until it pauses, or the OS reports a new gesture.
- **Flick back:** a release past half the width that is flicked back faster than the threshold springs back instead of committing.
- **Mouse wheel:** a tilt or Shift+wheel switches one chord per notch. Repeats while held are ignored.

### 6.5 Choreography of the key moments

| Moment | Motion (distinct for each, so close ≠ archive ≠ pin) |
|---|---|
| **Hover a row** | Background fades in (`fade-fast`); the close × fades in at the right. |
| **Activate a tab** | The active pill *glides* from the old row to the new one (shared `layoutId`, `snappy`). If the rows are far apart, or in different sections, it crossfades instead. |
| **Close** | Row content drifts 8 px left and fades; the row's height collapses (`smooth`); rows below close the gap. |
| **Archive** (auto or Clear) | The row shrinks and fades. A favicon ghost arcs toward the footer's Archive button (`bouncy`), and the Archive button does a small gulp. For more than one tab, ghosts stagger 12 ms each, up to 6. |
| **Pin** | The row lifts (`shadow-lift`), travels into its pinned slot, and lands with `bouncy` (a small overshoot). The pinned section blooms with a brief accent tint. |
| **Drag pick-up** | Scale 1.03 plus `shadow-lift` (`snappy`). Other rows make room live (`smooth`). Hovering a closed folder for 600 ms opens it. |
| **Drop** | The row settles into its slot with `bouncy`, and the shadow fades. Cancel (Esc) flies it home with `smooth`. |
| **Folder open/close** | Chevron rotates 90° (`snappy`). Children reveal via height (`smooth`) with a short stagger. |
| **Toast** | Enters by sliding up and fading in (`overlay`); leaves with `fade-fast`. Up to 3 stack like a deck. |
| **Command bar** | Scrim fades in (`fade-base`). The panel scales up from slightly small and rises into place (`overlay`). On Enter it fades out while navigation starts. |
| **New chord** | The switcher icon pops in (`bouncy`), the sidebar slides to the new chord, and the empty-state art blooms in (`gentle`). |
| **Collapse sidebar** | The sidebar slides out to the left (`snappy`). The page frame widens using the snapshot technique (`smooth`). Docking reverses every piece. |
| **Sidebar peek** (collapsed) | The sidebar slides in *over* the page with `shadow-popover` and slides away shortly after the pointer leaves. The page doesn't move. While a tab, a folder or a favorite is dragged it stays. As it goes, the keyboard is back where it was, unless you pressed or typed elsewhere since. |
| **Edit the address (⌘L)** | The URL pill (or, in minimal mode, the bar's address field) becomes the input where it sits; its text and position stay put while the results grow down beneath it (`overlay`). |
| **Assistant panel** | The panel slides in from the right with `overlay`. The page's frame narrows through the snapshot technique. Closing slides it out in `fade-base` while the frame widens. A panel already open when the window opens is just there. |

### 6.6 Reduced motion

`MotionConfig reducedMotion="user"` is set at the root. Motion's default is `"never"`, so this has to be explicit. When the OS asks for reduced motion, Motion disables transform and layout animations and keeps opacity and color. On top of that:

| Normally | With reduced motion |
|---|---|
| Spatial springs (pill glide, reorder, pin flight, archive arc) | Instant position change plus a short highlight fade on the destination |
| Chord swipe | Still tracks the fingers 1:1. On release it crossfades instead of springing. Keyboard switches crossfade. |
| Command bar, Peek, toasts | Opacity only, `fade-base` |
| Theme crossfade | Short opacity fade |
| `playful` and `bouncy` flourishes | Off |
| Loading spinner | A static loading dot that pulses opacity slowly (no rotation) |

### 6.7 Performance rules

- Keep under 50 nodes animating at once. Layout animations are skipped for rows outside the viewport.
- The Today and Pinned lists virtualize beyond 150 rows; reorder animations apply only to mounted rows.
- `will-change: transform` is set only during an animation, never at rest.
- Every interaction in §6.5 has a scripted trace test. Long Animation Frames over 8 ms (120 Hz) or 16 ms (60 Hz) fail locally on reference hardware.
- Input never waits for motion: a field is focused and typeable on the first frame of its entrance animation.
- **One render a frame.** Updates from main render the shell once a frame however many arrive in it, and a key or click first renders whatever is waiting (ARCHITECTURE.md §6.2).
- **Web content moves at most twice per frame-size change** (out of sight at its new size, then into place), never per frame; the perf spec counts it.

### 6.8 Motion settings

Speed beats animation. Settings → Motion lets people switch off each larger animation. Switched off means **instant** (no animation is created at all), not shortened.

| Setting | Default | Covers |
|---|---|---|
| Follow system motion settings | On | Everything in §6.6 |
| Animate into the command bar | On | The ⌘L address morph and the ⌘T panel entrance |
| Slide between chords | On | The chord switch. A trackpad swipe still follows your fingers; release just snaps. |
| Animate tab moves | On | Pin flight, archive arc, reorder make-room, drop settle, close collapse |
| Animate the sidebar | On | Collapse and dock, peek slide-in, folder open and close, the assistant's panel, and the Now playing card. Off, these take no frame snapshot at all. |
| Blend chord colors | On | The theme crossfade when switching chords |

- **Every setting in Chord, not only motion,** shows a ↺ button beside its label when it differs from the default; clicking it restores the default.
- **Implementation:** one `motion(name)` helper resolves the OS preference, the user's switch and the spring token to either a spring or *instant*. Components never read settings themselves. Switches take effect immediately, with no restart.
- **Rule:** a new animation ships with its switch, or belongs to one above.

---

## 7. Components

### 7.1 Inventory

| Area | Components |
|---|---|
| Window | `WindowShell`, `TrafficLightInset` (macOS), `TopStrip` (Win/Linux), `MinimalBar`, `ReaderButton` (§7.11), `EffectsButton` (§7.15), `ContentFrame`, `DevtoolsFrame` (§7.16), `AssistantFrame` |
| Sidebar | `SidebarHeader`, `NavButtons`, `UrlPill`, `ChordHeader`, `SortableTree`, `TabRow`, `FolderRow`, `SplitRow`, `TodayDivider`, `NewTabRow`, `ExtensionsShelf`, `PresentingCard` (§7.13), `NowPlayingCard` (§7.10), `SidebarFooter`, `ChordSwitcher`, `SidebarResizeHandle` |
| Overlays | `CommandBar` (`CommandInput`, `ResultSection`, `ResultRow`, `HintBar`), `PeekCard`, `SplitDropZones`, `FindBar`, `CaptureLayer` (§7.12) |
| Popovers | `HoverPreview`, `PermissionPrompt`, `AppLinkCard`, `ExtensionAddCard`, `ExtensionUpdateCard`, `ShareCard` (§7.13), `EffectsCard` (§7.15), `DownloadsPopover`, `ExtensionsList`, `ExtensionPopup`, `AuthCard`, `PasskeyCard`, `DrmNotice` (§7.14), `SafeBrowsingOffer`, `UnlockPasswordsCard`, `PasswordMenu`, `SavePasswordCard`, `PageDialogCard` (§7.18) |
| Feedback | `Toast` + `ToastStack`, `Tooltip`, `LoadingBar`, `Spinner`, `EmptyState`, `SafeBrowsingWarning` (§9) |
| Settings and help | `SettingRow` (label, control, and a ↺ reset shown only when the value differs from its default), `ShortcutSheet` (generated from the shortcut registry) |
| Theme | `ThemePicker` (`ColorWheel`, `SwatchRow`, `PresetRow`, `GrainSlider`, `AppearanceSegmented`, `SurpriseButton`), `ChordIconPicker` |
| Assistant | `AssistantPanel`, `ThreadHeader`, `MessageList`, `AssistantMessage` (with `CitationPill`), `ToolActivityRow`, `ApprovalCard`, `FillCard`, `Composer` (`ContextChips`, input, send), `AssistantSetup` |
| Pages | `SettingsPage`, `ArchivePage`, `RecentlyDeleted`, `ReaderView` (`ReaderBar`, `TextControls`, `ArticleContent`) |
| Primitives (shared UI) | `Button` (primary, secondary, ghost, danger), `IconButton`, `Keycap`, `Toggle`, `Segmented`, `Slider`, `TextField`, `Favicon`, `ChordIcon`, `Menu` (wraps native menus) |

**Popover rule.** Popover cards take no click, Enter or Space for 500 ms after one of them comes, goes or moves (the window resized, Peek, a page's full screen over), and again each time Chord gives them the keyboard, they come back into view, or their window comes to the front (#797). So a click or key meant for the page or another card is never an answer, and a key must be pressed afresh. What only leaves a card (Cancel, ×, *Not now*, *Keep the old version*) and Escape always work, though not an Esc still held from before. Find and *Effects* ask nothing and never wait.

### 7.2 `TabRow`

**Anatomy:** `[favicon 16] [title, one line, ellipsis] [count?] [audio 16?] [close × or ↩ on hover]`. Height 32, padding 0 `space-2`, radius `radius-sm`.

| State | Treatment |
|---|---|
| Default | `fg`; title `text-body` |
| Hover | `item-hover` background; close × visible. A reload button (`rotate-cw`) sits before × and reloads that tab without switching to it. Settings → Appearance can turn it off. |
| Active | `item-active-bg` + `shadow-raised`; title `text-label` |
| Focus-visible | 2 px `focus-ring`, inset 2 px |
| Loading | Favicon replaced by a 16 px spinner ring (accent) |
| Audible / muted | Speaker icon; click toggles mute |
| Popped out (PiP) | PiP glyph in place of the speaker; click brings the video home |
| Unloaded (pinned, not opened yet) | Normal favicon; title `fg-muted` |
| Navigated away (pinned) | Shows the current page's title. Hover shows ↩ *Back to pinned page* in place of ×; ⌘-click on ↩ opens the current page as a Today tab. |
| Sleeping | Favicon at 70% opacity |
| Count | The number the page gives itself (unread messages, the app badge): a 16 px `accent` pill, "99+" past 99; an 8 px dot when it gives no number. Screen readers hear it as "3 unread". |
| Crashed | Favicon replaced by `circle-alert` in `warning` |
| Sharing · Being shared | Stop sharing (`screen-share` in `danger`) in the slot before ×; click ends the share (§7.13) |
| Dragging | Scale 1.03, `shadow-lift`, cursor `grabbing` |

**Close on a pinned tab** unloads it; it stays pinned. Tooltip: "Close (stays pinned)".

**Audio.** The speaker shows whenever the tab makes sound, muted or not. Muting is kept with the tab, through sleep and restarts, until you unmute it; in a private window it works and is never saved. The row's description says *Playing sound* or *Muted*.

**Counts** roll up: a closed folder or split shows its tabs' counts added up, and Chord's own icon shows them all added up. A tab showing a count doesn't sleep. Its menu's *Show count on tab* hides one site's count.

### 7.3 `CommandBar`

- **Size and placement:** width `command-bar-width`; top at 18% of the frame height (min 64 px); radius `radius-lg`; `surface-raised` with `shadow-modal`.
- **Two placements:**
  - **Centered** (⌘T, new tab).
  - **Anchored** (⌘L, edit this tab's address): the input sits exactly over the URL pill, or over the minimal bar's address field, with the full URL selected. The results panel drops beneath it, at least 480 px wide, extending over the page. Esc restores the address.
- **Input row:** 56 px (centered) or the pill's own height (anchored), `text-input`. Placeholder: "Search or enter address".
- **Results:** rows of 40 px with `radius-sm`: `[icon or favicon 16] [title] [— domain, fg-muted, text-small] … [chord chip if another chord] [hint]`. The hint shows on the selected row only. Past the window's foot the list scrolls, and ↑ ↓ and Tab keep the chosen row in view.
- **Sections** (`text-micro` headers) appear only when two or more kinds are present. Order: Top hit · Tabs · Pinned · History · Archive · Actions · "Search for …".
- **Selection** is the accent at a low alpha. The highlight glides between rows for arrow keys and jumps instantly while typing.
- **Inline autocomplete:** the completed suffix is selected; Tab accepts it.
- **Where a result opens** is chosen by the Enter key: ↵ here · ⌘↵ new background tab · ⇧↵ new window · ⌥↵ split.
- **Search by image:** paste an image or drop one on the field. It shows as a thumbnail chip before the text, and the rows become the image's:
  - **Search for this image** with the engine's own image search. An engine that has none gets a default one, named on the row, so sending the image there is a choice.
  - **Ask about this image**, when the assistant is set up and on in this chord: the panel opens and the message goes with the image.
  - Nothing leaves Chord before a row is chosen.
- **Narrowing:** `@tabs`, `@pinned`, `@history`, `@archive`, `@chats`, `@chords`, `@actions` filter the results. A site keyword such as `yt` followed by Tab switches to searching that site.
- **Ranking** follows Crest's tested scoring (MPL-2.0): match position, recency, frecency, open/pinned bonuses, top-hit rules, and learning which result you pick for the same text.
- **`HintBar`** fades out for good after the user has used each hint 3 times.

### 7.4 `Favicon`

- The real icon renders at 16 px.
- **Fallback monogram** (no icon, or the fetch failed): a 16 px square, `radius-xs`, with a background hashed from the registrable domain so it's stable per site, and the domain's first letter in white or near-black, whichever passes 4.5:1.
- **Internal pages** use Chord glyphs (gear for settings, box for archive).
- Fallbacks never flash: if a real icon loads later, it crossfades in.

### 7.5 `Toast`

- Lives in the sidebar above the footer, full sidebar width minus 16 px. In hidden-chrome mode it moves to the frame's bottom-left.
- 40 px tall, `radius-md`, `surface-raised`, `shadow-popover`.
- Anatomy: `[icon] [message text-small] … [Undo — text-label, accent] [⌘Z keycap when the shell has focus]`.
- Announced through a polite live region. A click on the toast itself, not one of its buttons, dismisses it.
- A toast can have a second button before its main one (a screenshot's **Ask about it**, before **Save**).
- ⌘Z / Ctrl+Z, while the shell has focus and no text field does, presses the newest toast's Undo. Up to three stack as a deck; hovering or focusing the stack fans them out, and every clock pauses while the deck is open.

### 7.6 `HoverPreview`

- 280 px card next to the sidebar, aligned to the hovered row and clamped to the window.
- **Pinned tab:** a 280×175 thumbnail (last capture), title, domain, and when it was opened. A tab never captured shows its favicon on its tint.
- **Folder:** the folder title, then up to 6 rows and "and N more".
- **Timing:** appears after `delay-hover-intent`. While one is visible, moving to another row swaps instantly. Hidden while dragging, resizing or peeking, and on a click, scroll or key.
- **Off switch:** Settings → Privacy → Show page previews (on by default). Off deletes the pictures.

### 7.7 `ThemePicker`

Opened from chord ⋯ → *Edit theme*, and inline in onboarding.

- **ColorWheel.** Hue runs around the ring; chroma runs outward from the gray center. It's drawn with the generator's own band mapping in both appearances. Up to 3 handles, each a 24 px circle with a white ring. Click an empty spot to move the nearest handle. **+** adds a handle at an analogous hue. Dragging a handle off the wheel removes it.
- **Below the wheel:** the 12 swatches, the 6 presets, a **Grain** slider, **Light · Dark · Auto**, and **Surprise me**.
- **Live:** the real sidebar re-themes on every pointer move.
- **Accessible:** each handle is a focusable 2D control. Arrow keys change hue; Shift+arrows change chroma. `aria-valuetext` names the nearest swatch.
- **Surprise me** picks neighbors on the wheel, or now and then a split complement. From the themes header it re-colors the chord directly, leaving a "Current colors" card to save.

**Settings → Appearance** is the theme library:

- **Color scheme:** System, Light or Dark. Each choice is a miniature Chord window drawn by the real generator. This sets the app's appearance, and web pages' `prefers-color-scheme` follows it. A chord can still keep itself light or dark.
- **Themes:** the presets, then your own, as cards with two orbs (light and dark). Clicking a card applies it to the current chord, and the chord remembers which theme it came from. Editing a theme updates every chord that uses it. Deleting a theme leaves those chords' colors as they are. If a chord's colors match no theme, a **Current colors** card leads, with *Save as a theme*. *Create theme* and *Import* open an inline panel, never a dialog. Delete asks a second time in place.
- **Interface:** two sliders, both defaulting to 50%. Neither can push text below 4.5:1. **Contrast** sets how strongly dividers, hovers and secondary text stand out; **Window tint** sets how much color covers the OS material.

### 7.8 `AssistantPanel`

The assistant chats and reads. It fills a form only when you ask, after you check its values (`FillCard` below). Since S18 M2e it also clicks and types in the tab on screen when your message asks, with its cards in the chat (§7.17). It never moves, closes or groups your tabs (ARCHITECTURE.md §11).

- **Frame:** a `surface` frame (`radius-frame`, `shadow-frame`), 380 px, right of the page with an 8 px gap. The page's frame narrows to make room.
- **Header (40 px):** the chat's title (click *Rename* to edit it in place), the `ContextMeter`, a *provider · model* chip that opens the model menu, the **Chats** menu (New chat, Rename, Export as Markdown, Delete this chat, recent chats, Turn off in this chord), and close. With a model on this computer, the chip says "Local" and the model name, so a narrow panel cuts the name and never that it's local.
- **`ContextMeter`:** a 16 px pie (not a ring: a partly drawn ring reads as a spinner) that fills as the chat uses the model's context. It appears only when the CLI reports its context window; it's never estimated.
- **Reading line:** "It can read:" with *What you attach (asks for more)* · *Tabs in this chord* · *All my tabs*, for this chat (the default is set in Settings → Assistant).
- **Messages:** `text-body`, max width 64ch.
  - User messages sit in a soft accent-tinted bubble, with the attached tabs' titles under it; hovering shows **Copy** and, on the last one, **Edit and send again**.
  - Assistant messages are unbubbled for calm reading: a small, safe Markdown subset with no images from the web, and nothing written is ever HTML. Tables fit the panel or scroll sideways by themselves. Every word of an answer shows. A link shows its full address and opens only when clicked.
  - Images the assistant makes show whole at the reply's width, with **Copy** and **Save** on hover.
  - **Claude can't make images.** Asked for one, it says so and the reply offers **Make it with Codex** when Codex is set up and allowed. Only on the latest reply.
  - **Citations** are small numbered pills inside the sentence they support. Clicking one switches to the source tab and finds the quote; if the tab is gone, it opens the page at the quote.
  - **Tabs by name:** the assistant names a tab by its title or site. If it writes a tab's handle anyway, the panel shows the tab's title in a soft pill that switches to the tab.
  - An interrupted reply says *Interrupted* with **Retry**; an error gives the plain cause and the fix.
  - Dividers mark *Continued with a summary* and *Switched to Codex*. A chat that was with a model on this computer is never switched to a cloud app: picking one starts a new chat, with one line saying so.
- **A long task:** the assistant's updates between steps are paragraphs of their own. Past three updates, the earlier ones fold into **Earlier in this task (N)**, a quiet full-width button with `aria-expanded`. A card still waiting for you is never folded away.
- **`ToolActivityRow`:** a single quiet line ("Read “Article”", "Searched history for 'flights'") that expands to show details.
- **`ApprovalCard`** ("Asking permission"): what the assistant wants to read, in plain words, with the target listed.
  - Buttons: **Allow once** (⌘↵ / Ctrl+↵) · **Allow for this chat** · **No** (Esc).
  - **The card never auto-accepts.** Once answered it shrinks to a muted line (*Allowed*, *Not allowed*).
- **`FillCard`** (D16): the assistant's values for a form you asked it to fill, shown in the timeline where it proposed them. **Nothing goes into the page until you press Fill.**
  - One row per field, with a checkbox to keep it and the value, editable. A field left out dims.
  - **Chord never fills passwords, payment details and one-time codes.** Those are listed as left out, so you fill them yourself.
  - **Fill** (accent pill; its count follows what you keep) · **Not now** (Esc).
  - In the page, each field is outlined in the chord's accent for a moment, and a toast *Filled 5 fields on example.com* · **Undo** appears.
  - Ended, it shrinks to a line that says what went in or why nothing did. After a relaunch Chord never keeps the values.
  - Only the card's own keys fill: the message field's ⌘↵ never writes into a page.
- **A page that may have text written for an AI** (with a local model only): over the answer, a note on a `warning` tint: *This page may have text written for an AI, not for you. Check this answer against the page.* It's Chord's own check and misses most tricks, so nothing on screen says an answer without the note is safe.
- **Working:** a dot and *Working… 12s* while a reply streams. Text renders as it arrives, with no typing animation.
- **Follow:** the list follows new text until you scroll up; then a **Jump to latest** pill appears.
- **Composer:**
  - `ContextChips` above the input. The current tab is attached by default as a removable chip (*Reading example.com*), except under *Ask every time*. Sites the assistant can never read are never offered.
  - **What it can read**, above the messages: one chip saying what the chat does now (*Reads this tab*, *Reads this chord*, *Reads all tabs*, *Asks before reading*). It's the chat's own scope; no chat can loosen the Settings limit.
  - **Images:** up to four per message, shown as thumbnails.
  - `@` opens a picker of this chord's tabs.
  - It grows with its text, and scrolls past 40% of the panel's height. The line above it can be dragged to make it taller.
  - Enter sends; Shift+Enter adds a line; ↑ in an empty composer recalls your last message; Esc stops a reply.
  - **A microphone** beside Send writes down what you say into the box (§7.19).
  - Messages sent while the assistant is answering are **queued** as removable chips and go in order, each once the reply before it is done. Only a reply that's done sends the next: after one that failed, or was cut off by something else (another app or model, another chat, acting or *Nothing* changed, models on this computer or the assistant turned off), they stay waiting: **Retry** on that reply asks it again and they follow; **Send** with the box empty sends the first of them; a message you type goes behind them, and the first goes. **Stop** empties the queue; pressed while a message is still on its way, no app is given it, and it's in the chat with Retry. Quitting Chord sends none: their words are in that chat's box next time (not their images or added tabs).
  - Send turns into **Stop** while a reply streams. Each chat keeps its own draft.
- **States:** *Off* (not shown at all) · *Off in this chord* (a note and **Turn on in this chord**) · *Intro* · *Setup* · *Ready, empty* · *Streaming* · *Needs approval* · *Provider error* (plain cause plus fix, e.g. "Claude Code isn't signed in. Run `claude auth login` in a terminal, then try again.").
- **Setup and first use:** the intro says what can be used and that nothing is sent until you press Send. Setup lists what's on this computer (Claude Code, Codex, Ollama, and WSL on Windows) with a **Use this**, **Sign in** or **How to install** button for each. The first-use note says what you attach goes to the chosen model and never sees what you type into forms. The assistant is not part of onboarding; it sets itself up the first time you open it (§8.6).
- **In the sidebar:** the assistant's icon, small, on tabs it read while the chat is open (*Read by the assistant*).

### 7.9 Split view, Peek, mini window, hidden chrome

| Component | Spec |
|---|---|
| **Split view** | 2–4 panes, each its own rounded frame, separated by 8 px gaps. The focused pane gets a 2 px accent ring in the gap, at full strength. Dividers are invisible until hovered, then show a 4×32 px pill; the cursor shows the resize direction. Minimum pane width 320 px; double-click a divider to equalize. In the sidebar a split is one row: up to 4 favicons plus a joined title, expandable to show its members. |
| **Peek** | Scrim plus a card up to 88% of the frame (max 1200×900), `radius-lg`, `shadow-modal`, with a 40 px header (domain · *Open in Today* ⌘↵ · *Close* Esc). It enters from scale 0.92 at the click point (`overlay`). **Move** by dragging the header's empty part. **Resize** from any edge or corner, down to 360 × 240. It always stays wholly inside the window's page area, including when the window resizes or the sidebar docks. Double-click the header to recenter at the default size. Each window remembers its own Peek size until Chord quits (§8.5). |
| **Mini window** | A small window (default 900×640) with a 36 px bar showing the domain, **Open in [chord]**, and a ▾ to pick another chord, plus Copy link. Neutral tint. Promoting it moves the tab into the chosen chord's Today. Close is the window's own caption control. A thin line along the bar shows loading. |
| **Auto picture-in-picture** | Leave a tab while its video plays and the video pops out into Chromium's native floating window, over everything. Come back and it slides home inline. Chord doesn't restyle or animate that window; the OS and Chromium own it. In the sidebar the tab's speaker becomes a PiP glyph; clicking it brings the video home. **Off by default**: a video leaving by itself was jarring, and Now playing pops one out on request. |
| **Minimal mode** (sidebar collapsed) | Specified in §3.3. Toggled by the bar's ◧ button, the sidebar's collapse button, the command bar ("Hide sidebar"), or the toggle shortcut. Peek reveal, when on: pointing at the left edge, or hovering ◧. In OS fullscreen the bar auto-hides. |

### 7.10 `NowPlayingCard`

Media playing in a tab you aren't looking at, at the bottom of the sidebar.

- **When:** media you left playing, when another tab, chord or window took its tab's place, or media you played or paused from the card. A background tab that starts playing on its own gets the speaker on its row, not the card. Media in another chord shows too. A normal window never shows a private window's media. The card stays a minute after the media pauses. Closing the tab or leaving the page ends it at once.
- **Several at once:** the most recent one in full; under a hairline, up to two more as one-line rows. Then *and N more* (`text-micro`, `fg-muted`).
- **Anatomy:** 36 px tall when the page says nothing about what it plays, 84 when it does (artwork at 40 px, track in `text-label`, artist · album in `text-small`). Then the tab's favicon and title as a button to the tab, **picture-in-picture** for a playing video, **Mute / Unmute**, and **Play / Pause** as a 28 px `accent` circle, the card's one accent.
- **Play and Pause** show only for a player in the page itself. On sites whose player keeps its own state (streaming and audio sites), they press the site's own button, so the site's player agrees.
- **Motion:** it rises 8 px and fades in on `overlay`, and leaves with `fade-fast`. With *Animate the sidebar* off, it just appears.
- **Accessibility:** a group named *Now playing*, outside the sidebar's trees, with ordinary Tab stops named for what they do (*Go to tab: [title]*, *Pause: [title]*). A new track isn't announced.
- **Chord Player** (§7.14) appears on the card as the tab it plays for would, with *Back to the player* in place of *Go to tab*.

### 7.11 `ReaderView`

A page's article on its own, in Chord's typography and the chord's colors, without the site's layout, ads or scripts. Nothing in it can run.

- **When it's offered:** while the page reads as an article, a book icon shows beside the address, pressed while reader view shows. Also: the tab's menu, the command bar, the View menu, and **F9** (⌘⌥R on macOS). On a page with no article, a toast says so.
- **Where:** in the frame, in place of the page. The page waits behind as it was: Esc, ✕, the button or the keys bring it back, scrolled where you left it. Following a link from it leaves reader view.
- **Anatomy:** a 40 px bar staying on top (the site's name, *Text and colors*, *Close reader view*), then the article in one centered column at the line width you chose: title, byline, then the text, selectable. Links are `accent` and go where the tab's would.
- **Text and colors:** a card with four choices: *Text size*, *Font* (Sans or the computer's serif), *Line width* (Narrow, Medium, Wide), and *Colors* (**Chord**, the default, or **Light**, **Dark**, **Sepia**). Changes apply at once to every reader view and are remembered, including from a private window.
- **Contrast:** every theme keeps text and links at 4.5:1 or more on its page, and focus rings at 3:1.
- **Accessibility:** the bar is the page's banner and the article its main landmark, with one h1. The card's choices are radio groups. Printing prints the article alone.
- **Private windows:** the same, in the window's graphite colors; nothing of the article is kept.

### 7.12 `CaptureLayer`: screenshots

An element, an area, what's on screen or the whole page, straight to the clipboard.

- **Starting:** ⌘⇧2 / Ctrl+Shift+2, *Take a screenshot* in the ⋯ menu, the page's right-click menu, and the command bar. It takes the page in front. With no page there, a toast says so.
- **Modes.** The overlay covers the window; the page stays clear and the rest dims (`scrim`).
  - **Hover** outlines the element under the pointer with its name and size. **Click** takes the whole element.
  - **Drag** draws an area; let go to take it. A drag under 4 px is a click.
  - **The bar**, a pill at the page's top: the hint, **Visible** (V), **Full page** (F), and ✕ (Esc).
  - **Keys:** ↑ and ↓ step to the element's parent or child, Enter takes it. Esc cancels. The wheel still scrolls the page.
- **After:** it's on the clipboard at once as a PNG, and a toast says *Screenshot copied* with **Save** (into Downloads). Where the assistant may see that page, the toast also has **Ask about it**. ⌘Z never presses Save.
- **Recent screenshots** are listed in the downloads panel, newest first: a thumbnail, the title, then Ask about it, Copy, Save and Delete. Up to 50, within 256 MB. Settings → Privacy → *Keep recent screenshots* turns this off, deleting them. A private window's are in memory only.
- **What can't be pictured:** video under DRM comes out black, as in every browser.
- **Accessibility:** a dialog named *Take a screenshot*. The element under the pointer is announced politely. Forced colors draw the outline in `Highlight`.

### 7.13 Sharing: the picker, presenting mode, and what's shared

- **The picker (`ShareCard`).** A card in the popover at the frame's top-right, like a permission prompt, with `shadow-card`: "Choose what to share with [site]", and ✕ (or Esc) to refuse.
  - **A tab · A window · Entire screen**, a segmented row, A tab first. Nothing is picked to start with, so Share is never one click from a page sharing itself.
  - Screens and windows are thumbnails, two to a row.
  - **Sound:** *Share the tab's sound too*, ticked to start with. *Share your computer's sound too* appears on Windows only, unticked.
  - **macOS 15 and later, and Wayland:** *Screen or window…* opens the system's own picker.
  - Cancel · **Share**, once something's picked. Double-clicking a row shares it at once.
- **Presenting mode's indicator (`PresentingCard`).** While on, a card in the sidebar above Now playing: `presentation` in `danger`, *Presenting*, "History, previews and notifications are hidden", and **Turn off**. In the minimal bar, a chip stands in for it.
- **The switch,** for when another app shares Chord's window: the command bar's *Start presenting* / *Stop presenting*, View or the ⋯ menu, and ⌘⇧P / Ctrl+Shift+P. Settings → General → Sharing → *Hide the sidebar while presenting* (off by default) collapses every docked sidebar while it's on.
- **What's shared, shown.** A shared tab has a 2 px edge in `danger` just outside its frame. A window a page is sharing has a 2 px `danger` edge all the way round. The sidebar row shows Stop sharing. With forced colors the edges are `Highlight` lines.

### 7.14 Chord Player

The streaming services that need Widevine play in Chord Player, a companion app with a window of its own. It should read as part of Chord: the chord's colors, Chord's type, and always a way back. The service's page and its video are never zoomed.

**The DRM notice** (`DrmNotice`, in the popover). Chord Player is offered first, as a full-width primary row; other browsers on the computer are secondary buttons.
- **Install** (about 125 MB, or **Update** when the installed one is too old for this Chord). While installing, a 4 px progress bar and a line with the state (*Downloading*, *Checking the download*, *Unpacking*).
- **Ready:** **Open in Chord Player**. **Failed:** why, in `danger`, then **Try again**. Every failure names one step and a fix (connection, signature, disk space, start, Widevine download).
- **Never** in Google-free mode or a private window: there the card lists other browsers only.

**The player's window.** Frameless, with a 40 px bar above the service's page, wearing the chord it came from. Left: a 16 px accent square and the service's name. Right: **Back to Chord** (a pill), then the OS's own window controls. The bar is the window's drag region; the button isn't. Fullscreen covers the bar; leaving brings it back.

**The tab that stays.** The page's frame says *Playing in Chord Player* and *[host] plays in Chord Player, in a window of its own. This tab stays here.*, with **Show the page here** and **Back to the player**. Only one tab at a time: opening another service in the player moves it there.

**In the tab, on Windows.** The page plays where the tab's page would be: no window of its own, no bar. The frame says *Starting Chord Player…* while Widevine starts. Closing the tab, or leaving the service's page, closes the player.

**Settings → General → Chord Player:** the installed version and what it plays; **Remove** asks once more in place (*Remove it and its sign-ins?*); or the install row with a size note. Google-free mode shows it as off, and why. Where it can't run (a Flatpak, Linux arm64), nothing shows.

### 7.15 Effects

Your own styles for a site, in place of Arc's Boosts: your CSS, elements you hid, a few presets, and patches the assistant writes when you ask. Each one can be switched off and kept. The **Dry/Wet** switch, named for the mix knob on an effects pedal, takes them all off (dry) and puts them back (wet), on one site or on every site. They stay on this computer.

- **Where they are:**
  - **Beside the address**, while the site in front has Effects: a button with Lucide's `blend` glyph. Wet, it has the active row's raised surface; dry, it's plain. A site without Effects shows nothing.
  - The page's right-click menu, View or the ⋯ menu, the command bar, and Settings → Effects.
  - **⌘⇧E / Ctrl+Shift+E** makes the site in front dry or wet, with a toast that says which.
- **The card (`EffectsCard`)** sits in the popover at the frame's top-right, so the page stays clickable and every change shows as you make it.
  - **Head:** *Effects on* **example.com**, then **Dry · Wet**, and ✕ (Esc).
  - **Presets:** three toggle chips: *Reading width*, *Dark*, *No sticky bars*. Each has its description as a tooltip.
  - **Each item has its own switch.** Off keeps it in the card and applies nothing. A switch is its own undo: no toast.
  - **Hidden elements:** **Hide an element…** opens the picker (below). Each hidden element is a row with its switch, its selector, Edit and Remove (with Undo). Its editor holds the **Selector**, so a selector that matched too much can be narrowed, and a **Name**.
  - **Your CSS:** a monospace field that applies after a 300 ms pause. What Chord left out is said under the field: *Effects never load files.*
  - **Asking the assistant** (only where it may read the page): a one-line field, *Restyle this site…*. Each patch it writes is a row with its own switch, its summary, Edit and Remove.
  - **Foot:** *Remove all Effects on this site*, with Undo.
- **Hiding an element** uses the screenshot picker (§7.12) in its second mode: the page clear, the element under the pointer outlined. A click hides it at once; ↑ ↓ step to the parent or child; **Done** (Esc) shows one toast with Undo.
- **What's kept, and where:** by site (the host, without `www.`), shared by every chord. A private window uses what you saved; what you change there lasts until it closes. Asking the assistant isn't offered there.
- **Accessibility:** a dialog named *Effects on example.com*, which takes the keyboard when it opens. Each item's switch is named for what it does on. Forced colors give the card a `CanvasText` edge.
- **Settings → Effects:** *Wet · Dry* for every site, then a list of sites with what each has, a switch for its own Dry/Wet, and **Remove** (asks once more in place).

### 7.16 Developer tools

F12 or Ctrl+Shift+I (⌘⌥I on macOS) opens a tab's DevTools beside its page, as Chrome docks them, and closes them again.

- **Docked:** on the right of the page (to start with) or at the bottom, inside the page's frame or split pane. DevTools start 440 px wide or 320 px tall, and the page keeps at least 200 px.
- **The edge** between them is split view's divider. The arrow keys move it 16 px (64 with Shift); double-click restores the default. It's a separator named *Resize developer tools*.
- **The header**, 32 px: *Developer tools*, then **Dock to the bottom** or **Dock to the right**, **Pop out into a window**, and **Close developer tools** (F12 in its tooltip). DevTools' own toolbar sits under it.
- **One setting** for the side and size, kept across launches. Whether they're open is each tab's own.
- **In a window of their own:** *Pop out* moves them, as they are, into a window with a 36 px bar and **Dock in the window**.
- **Peek and mini windows:** their DevTools open popped out.
- **Fullscreen:** a page in fullscreen covers them. Chord's own full screen keeps them docked.
- **Keys and focus:** opening them puts the keyboard in them. F6 counts docked DevTools as a region after the page. In their own window, ⌘W closes them.
- **Lifetime:** closing the tab closes its DevTools. A tab with DevTools open doesn't fall asleep.
- **Accessibility:** DevTools' frame is a region named *Developer tools*. Windows High Contrast gives the frame a `CanvasText` edge.

### 7.17 Outside agents

AI agents you run yourself, like Claude Code, Codex and Antigravity, use Chord through `chord mcp`. They're off until you turn them on in Settings → Agents. Agents act in their own tabs and never see your passwords (S18; `docs/decisions/S18-agent-mcp.md`).

- **The connect card:** an agent's first call asks, in the window you used last, in its popover, centered at the top of the page. It never takes the keyboard. It names the agent and its program and folder (as the OS reports them), lists what it may do (*Open and read pages in its own Agent chord*, *Read a tab of yours only when you share it*, *Never see your passwords*), and offers **Deny**, **Allow once** and **Always allow**. There's no verified badge: the name is the agent's own. When Chord can't tell which program started it, there's no **Always allow**.
- **Always allow** keeps the agent with the sign-ins of the window you answered in, until no chord uses them.
- **The Agent chord:** each agent's tabs are in a section of their own below your chord's, in memory only. While an agent works on a tab, a bar over the page says so, with **Stop**, and the frame has the agents' blue edge. Both stay on, steady, from its first call until it has been quiet for 45 s, you press Stop, you take the tab, or it lets go. The frame never flashes between actions. **Ctrl+.** (⌘. on macOS) stops every agent. When it's done, a toast asks *Keep these tabs?*. Kept tabs start fresh.
- **Settings → Agents:** the lead, the switch *Let agents connect*, a note that your extensions still run in agents' tabs, the one-line setup commands for Claude Code and Codex (each with **Copy**), an *Add to Antigravity* row for Antigravity's MCP servers (with Undo; a failure leaves the file as it was), and a row per connected agent with **Remove**. With none: *No agents yet. Copy a line above into your terminal to connect one.*
- **Acting on pages** (S18 M2): an agent's first action on a site asks with the same card body: *Let [agent] click and type on [site]?*, then **Deny**, **Allow for now**, and **Always on this site** (offered only to an agent you always allow).
  - While it acts, the bar says what it's doing (*is clicking “Start a return”*, *is typing in “Search orders”*), and the element it acts on is outlined for 1.2 s.
  - **A risky step** (paying, submitting, sending, deleting, signing in or out, creating an account) asks every time: *Place the order on shop.example?* with the fields it will send by name, then **Show me**, **Don't** and **Allow**. Paying and deleting use `danger`'s fill.
  - **Send data:** when an action sends data to a site, the card asks once after the action. Reports a page sends to count visits never ask.
  - Settings → Agents lists each agent's allowed sites with **Remove**, and *It asks before acting on any other site.*
- **Sharing a tab** (M1e): the tab menu's *Share with [agent]*, or the command bar's *Share this tab with an agent*. The agent can only read a shared tab: text, the selection, forms' fields, a picture. It never closes or changes it. Sharing ends when you stop it, close the tab, or the tab moves to other sign-ins. Nothing from another site is ever read from it. Never in a private window.
- **Your hand on an agent's tab:** closing the tab works as yours does; the agent hears *That tab is closed.* A reload, Back, Forward or an address typed there is you taking the tab over: the agent is paused until you leave it. A page's own reload or redirect doesn't count.
- **A page that redraws itself:** when a control is replaced between the agent's snapshot and its click, Chord looks for the same control again. If two match, or it changed, Chord refuses, so the agent takes another snapshot. It never acts on a different element.
- **The assistant acting in your tab** (M2e): when your message asks, the assistant clicks, types and presses keys in the tab that was on screen when you sent it. Never in another tab, a split's other pane, Peek, a private window, a chord where it's off, a *Never* site, a Chord page or an agent's tab. Its cards are inline in the chat:
  - **The site card:** *Let the assistant click and type on game.example?*, with **Always on this site**, **Allow for this chat** and **No**.
  - **The risky step**, every time, as for agents, with **Allow**, **Don’t** and **Show me**.
  - **Send data**, with **Allow for this chat** covering exactly the sites it names, in that tab, until the chat ends.
  - **Leaving the site**, every time: *Go to news.example?* with the whole address shown. The same card appears when a redirect sends your tab to another site.
  - **A chat that read elsewhere:** once the chat has read another tab, your history or the archive, every `type` asks first, showing what it will type. Never remembered.
  - **A download** its click started asks first (*Save invoice.pdf from shop.example?*). It arrives under a name that can't run and is deleted if you say no.
  - **Keys:** no card accepts a key in its first 500 ms, and its answers are dimmed meanwhile, so a click in it visibly does nothing rather than being dropped unseen.
- **While the assistant acts:** the blue bar says what it's doing, with **Stop**. **Your hands first:** a key or click of yours in the tab, switching tabs, or closing the panel ends that message's acting, and the chat says what it was (*Stopped: you used the tab (a click: left)*). Your next message acts again.
- **What a click sets off** is said in the chat as a muted row for 6 s, in Chord's words: a file picker was not shown, a dialog was answered Cancel, a new tab was not opened, the clipboard was put back.
- **What acting can't hold** (said in Settings, and acted anyway): what a page sends over a connection it already had open (a live game's moves), a copy made inside a frame, controls inside frames, and `window.print()`, which pauses the page until the system's print dialog closes.
- **Settings → Assistant → Never read** lists sites the assistant never reads. Its last line says what it doesn't cover: *A picture of another site's page can still show their images and videos.*
- **Settings → Assistant → Acting on pages:** the switch **Click and type on pages** (on by default; computer-only), *When you ask, it clicks, types and presses keys in the tab on screen. It asks before acting on a site, and before anything it does sends data, submits, pays, sends or deletes.*, then the list of sites it may act on, each with **Remove**.
- **Accessibility:** the card is an `alertdialog` named by its title, announced politely when it appears. Text from the agent or the OS is shown plain, with control and bidi characters removed.

### 7.18 `PageDialogCard`: what a page asks

A page's own `alert`, `confirm` and `prompt`. The page's script waits for the answer, as in every browser; the rest of Chord goes on.

- **The card** sits at the top middle of the page that asks, which is dimmed behind it. The first line is Chord's: *example.com says* for an `alert`, *example.com asks* for the others. An extension's page says *The extension Notes asks*, so its name is never read as a site's. Below are the page's words as plain text, up to 2,000 characters; a long message scrolls and OK stays in sight.
- **Buttons:** **OK**, with **Cancel** for a question. A `prompt` has a field with the page's suggested answer, selected.
- **Keys:** Enter is OK, Esc is Cancel (for an `alert`, OK). **OK waits `promptInputDelay` each time the card comes on screen**, and its key must be pressed afresh, so a page can't time its question to land under a click or key meant for itself. Cancel and Esc work at once.
- **The keyboard** goes to the card where the page had it, and back to the page with the answer. **A page's question never takes the keyboard** from the sidebar, the command bar, another pane, anything of Chord's, or an extension's popup (#797). When something that had it goes, it goes back where you were: never to what has something over it, and never from where you've typed since (`main/window-keys.ts`).
- **A box that asks for the keyboard** (sign-in, passkey, passwords unlock) has it as you first see it. Once you've gone elsewhere, it's never given it back by itself, so a page can't move your typing into it: press in it, or F6 to it.
- **What lies on it:** what you open yourself (the command bar, the extensions and downloads lists, an extension's popup, the sidebar out over the page) and any box of Chord's that takes a secret or a yes goes over the card, and the card waits. While anything covers it, even in part, it takes no click or key and its buttons are dimmed; as it comes out, it waits its moment again.
- **A page that keeps asking:** from its second question, the card offers *Don’t let this page show more until it reloads*. Ticked, that site's next ones in this tab are Cancel, unseen, until you load something there yourself.
- **Where:** over a tab, one pane of a split, Peek, a mini window, or an extension's popup. An extension's popup grows to fit the card while it asks, then returns to its size half a second after your answer.
- **A tab behind** waits. Its row has a dot until you look, and the card is there when you do. Agents' tabs ask no one.
- **Leaving a page with unsaved changes** is Chord's own question in the same card: *Leave this page?* / *What you changed on example.com may not be saved.*, with **Leave** and **Stay**.
  - **Stay is the accent pill and has the keyboard.** Enter and Esc are both Stay, at once. Leave waits its moment, as OK does, and no key presses it unless you go to it. An Enter still held from the address you typed is no answer.
  - **When:** the address bar, Reload, Back, Forward, a link, a form or the page's own script; closing a tab, split, Peek, mini window, popup or private window; Clear, deleting a folder or chord, or moving a tab to other sign-ins; closing the last window, quitting, and *Restart to update*.
  - **One card for all of them.** *Leave 3 pages?* names two places at most. If you can see none of them, that page comes to the front.
  - **Stay** changes nothing at all. **Leave** does what you were doing.
  - **Never** for a page you haven't clicked or typed in since it loaded, one that says it has nothing unsaved, or one that hangs.
  - **An extension's popup** is never asked about: it closes as you look away.
- **Motion:** it comes in as other cards do, or at once with reduced motion.
- **Accessibility:** an `alertdialog` named by who asks and described by the message. Where it doesn't take the keyboard, it's announced politely.

### 7.19 Dictation: the message box's microphone

What you say goes into the assistant's message box, written down on this computer. **Nothing is sent until you send it.** The speech models run on this computer, and nothing downloads until you press **Download** (Settings → Assistant → Dictation).

**The button.** A microphone beside Send (or Stop). Tooltip *Dictate. Click, or hold Ctrl+Shift+D.* (⌃⇧D on macOS), accessible name *Dictate*. Settings' *Keyboard shortcuts* lists the keys under **Message box**, where they can't be changed. With no speech model yet, a press opens the first-use card. Private windows have no assistant, so no microphone.

**Held or tapped.** Hold Ctrl+Shift+D and talk: letting go is done. A tap (under 0.3 s) leaves it listening, and another tap is done. The keys go by their place on the keyboard. Losing the keyboard while they're held is letting go.

**While it listens, the box is the sign.** The words aren't typed into the box while you hold the microphone, and the line you drag to make it taller is gone. A row below what you'd typed shows the state:
- *Opening the microphone…* with ✕, while the system is asked.
- *Listening*, with a dot in `danger`, bars in `accent` that move with your voice, the time, and ✕ and ✓.
- *Writing it down…* with ✕.

✕ is *Cancel dictation*; ✓ is *Done dictating*. It stops by itself after two minutes, and says so ten seconds before.

**Words as you talk** (one of the two models): words go into the box itself, about every second, at the cursor. What has shown never changes while you talk. With the other model, the words come when you're done.

**Tidied as it ends.** What you said is tidied once, in English: *um* and *uh* go, and prices, percentages and web addresses are written as people type them. A statement of five words or more with no mark at its end gets a period, if nothing comes after it. Where it isn't sure, it changes nothing. It's the same change Undo takes out. Settings' **Tidy up what I say** turns it off.

**How it ends.**

| What you do | What happens |
|---|---|
| ✓, Enter, letting go, the second tap | Done: *Writing it down…* until the last words are in. Nothing is sent. |
| Enter again before the last word is in | Nothing. Once it's done, Enter sends, as ever, so a message never goes without its last word. |
| ✕ or Esc | Over, and the words that came as you talked are taken out again: the box is as it was. |
| Ctrl+. / ⌘. | Done: the microphone closes at once, and what was heard is written down. |
| Another chat, a new one, or the panel closed | The same, and the words go to that chat's unsent text. |
| Chord quits, or dictation is turned off | Over. Words already in the box stay. |
| The window loses the keyboard | The microphone closes, and what was heard is written down. *Stopped when you left this window.* shows under the box. |
| The computer locks or sleeps, or the microphone is unplugged | The microphone closes, and what was heard is written down. |

- While it's on, Enter and Esc are dictation's first: they never answer a card in the chat or stop a reply.
- **One Undo takes out all that came** in one dictation.
- The words are saved with that chat at once. They go only to the window, chat and dictation they were said in.

**Words offered after.** A small speech detector keeps words with no speech behind them out of the box. Where it isn't sure, one line appears under the box: *Not sure you said: “No.”* with **Put it in**. It's kept for two minutes.

**When it can't.** One line under the box with a warning sign, announced at once, with the way out (**Open Settings**, **Try again**). What you'd typed stays. The cases are: the system refuses the microphone, no microphone is found, nothing is heard, the words can't be written down, memory is low, another window is dictating, or the press wasn't received.

**The first time.** The first press opens a card in the panel, *Talk instead of typing*, offering the model that suits this computer: words as you talk, or writing when you stop (in English and 21 more European languages). Each card says what the model is, its download size, the disk room and memory it needs, and that your voice never leaves this computer. A model's license is shown at its download. **Download** is the only thing that starts a download. **Not now** and **Other choices** are the other exits. The card then shows download progress, stopped or damaged states, and *You can talk now* once the model is here.

**Which model is suggested** depends on the system language (the one that writes it, where only one does), then on the computer's power. It's a suggestion, not a limit. You never choose a model by its name.

**Settings → Assistant → Dictation:** two rows, a radio group, each with its size and memory, and **Download** or **Remove**. Under them, **Tidy up what I say**.

**Accessibility.** Screen readers hear *Listening*, *Writing it down*, *Done*, and *You can talk now* through the shell's live region. Problem lines are alerts. The box keeps the keyboard throughout.

---

## 8. Key flows

### 8.1 First run: your first chord in under 60 seconds

The window opens at 1200×800 with the real sidebar on the left showing a placeholder chord in the OS accent hue. Onboarding cards render in the content frame. **Every choice you make shows up in the real sidebar as you make it.** That *is* the tour.

| # | Screen | Content | Exit |
|---|---|---|---|
| 1 | Welcome | The mark strikes in (§2). "Hi, I'm Chord." | **Make your first chord** (↵) |
| 2 | Name it | "What's this chord for?" with chips (Personal · Work · School · Side project · Home). Picking a chip fills the name and suggests an icon. | ↵ |
| 3 | Make it yours | The inline `ThemePicker`. Swatches first, wheel one click away. | **Looks good** (↵) |
| 4 | Pin favorites *(optional)* | A URL field with offline autocomplete from a small built-in list. | **Next** · *Skip for now* (Esc) |
| 5 | Open links in Chord? *(optional)* | Platform-specific: macOS asks to confirm; Windows opens Settings; Linux sets it directly (Flatpak shows instructions). Left out when Chord is already the default. | **Make Chord my default** · *Not now* |
| 6 | Three things to know | Three cards with live keycaps: ⌘T, ⌘1–9, drag a tab up to pin it. | **Start browsing** → command bar opens |

- *Between 3 and 4:* **Bring your bookmarks?** (optional, §8.7), when another browser is on the computer.
- *Between 5 and 6:* **Warn you before risky sites?** (Safe Browsing, §9). It's a choice, so Esc doesn't skip it. Builds without Google's API key leave the step out.
- The steps are a dot each: filled for required steps, hollow for optional. Every optional step can be skipped with Esc.
- A brand-new profile starts here. Development builds can force it with `CHORD_FIRST_RUN=1`.
- The assistant is **not** part of onboarding; it sets itself up the first time you open it (§8.6).

### 8.2 Chord switching

Triggers: two-finger swipe on the sidebar (§6.4) · ⌘/Ctrl+1–9 · clicking the switcher · the command bar ("Go to Work").

1. The sidebar content slides (or follows the fingers), the tint crossfades, and the switcher pill travels.
2. At commit, the page frame shows the target chord's last-active tab. If that chord has no open tab, an empty state appears with the command bar hint.
3. A screen reader hears: "Work chord, 3 pinned, 7 today."
4. Sign-ins are per chord, by design: a chord with its own profile is simply signed in differently.

### 8.3 Command bar

1. ⌘T opens it centered for a new tab; ⌘L opens it anchored on the address. Either way it's typeable at once.
2. Results paint on the same frame as each keystroke; history and archive join without moving rows above them.
3. ↑/↓ move the selection; Tab completes a URL; ↵ opens (switching to an existing tab if one matches); ⌘↵ forces a new tab; Esc or a click outside closes it.
4. Actions are first-class rows: "New chord", "Pin this tab", "Copy URL", "Clear Today", "Split with…", "Edit theme", "Toggle sidebar", "Ask about this page…" (if enabled).

### 8.4 Split view

1. **Create:** drag a sidebar row onto the page. Drop zones appear over the frame (halves, or quadrants for 3–4 panes). Or use the command bar: "Split with…" and pick a tab.
2. **On drop:** the frame divides (`smooth`). The sidebar row becomes a `SplitRow`.
3. **Resize** by dragging the gaps. ⌘⌥[ / ⌘⌥] (Ctrl+Alt+[ / ]) moves focus between panes.
4. **Close a pane:** the others expand. A split of one dissolves back into a normal tab. Each step can be undone from a toast.
5. Splits are saved as a unit in Pinned, Today or a folder, and come back exactly as they were.
6. Auto-archive skips a split's tabs, and Clear leaves them in Today. Pinning one of its tabs moves the whole split. To let a tab go, close it or use *Separate tabs* (Undo in a toast).

### 8.5 Peek (from pinned tabs)

A link clicked inside a pinned tab opens in Peek instead of replacing the pinned page. ↵ (⌘↵ / Ctrl+Enter) keeps it as a tab (*Open in Today*); Esc dismisses it. Peek's back stack is its own.

- Only links to another site open Peek. A link you follow counts; a page redirecting itself doesn't. ⌘/Ctrl-click still opens a background tab.
- Any tab can open a link in Peek from its right-click menu. Nothing from a private window's Peek is kept.
- While Peek is open, find, zoom, reload, back, print and copy link act on Peek's page.
- The card moves and resizes as §7.9 says, and each window remembers its own Peek size.

**Links from other apps and link routes.** A link another app hands Chord opens in a mini window (§7.9), or as a new tab if you choose that in Settings → General. A site can have a **link route** to a chord: its links from other apps go there as tabs, and so do addresses you type in the command bar. Chord never makes a route on its own; the second time you move a site's page to the same chord, it asks. Routes can cover part of a site, such as `example.com/team`, and are listed in Settings → General → Link routes.

### 8.6 The assistant: first use

1. The user clicks the assistant's icon or presses ⌘E / Ctrl+E. The panel opens with **Intro**:
   > **Chat about your pages.** Ask about this page and your tabs, using your own Claude Code or Codex app, or a model on this computer. Chord never sees your sign-in, and nothing is sent until you press Send.
2. **Setup** lists what's on this computer (§7.8). Each option has one button once checked. Claude Code and Codex say *Looking…* (or *Looking in WSL…* on Windows), with no button, until they've been looked for—never *Not installed* before. Choosing one is done, and it can be changed any time from the model chip or Settings. Local models (Ollama) are checked only once asked, and never shown as *Not running* before that.
   - With a local model, Settings → Assistant shows its warning: a model on your computer makes more mistakes than the cloud apps, and a page can get it to say something false. Check what it says before you rely on it, even when Chord shows no warning. It can't fill in forms or click on pages.
3. **First-use note**, once: "What you attach goes to Claude Code through your own account. It reads only what's attached to your message, unless you let it see more. It never sees what you type into forms." **Got it**. With a local model, the same note names the model and runs on this computer. In the smallest window the message box and Send stay whole under it: the greeting gives way first, then the note's words, which scroll (#797).
4. **Ready, empty:** "Ask about this page, your tabs, or anything you're working on." Chips: *Summarize this page* · *What should I know before I decide?* · *Compare with my other tabs*.
5. **First answer:** citations link back into the page; tool activity is visible; reading beyond what's attached asks first (by default).
6. **Turning it off:** Settings → Assistant → *Show the assistant* removes the panel, the button and the shortcut. *Turn off in this chord* (Chats menu) does it for one chord.

### 8.7 Import from another browser

Two places, one panel (`apps/desktop/src/renderer/shared/ImportPanel.tsx`): first run's **Bring your bookmarks?** step (§8.1) and **Settings → Your data → From another browser** (§8.8).

1. **Pick a browser.** A radio group, one row per profile. A browser that needs a permission to be read says so beside it. First run starts on the first browser Chord can read.
2. **See what it holds,** before anything is imported: bookmarks, folders, history pages and open tabs. Chromium-family browsers note that open tabs stay in the browser.
3. **Say where it goes.** One row per group, each with a select:
   - **The bar's own links:** Favorites, a new chord, a chord you have, or *Don't import*.
   - **Each top-level folder:** a new chord named after the folder, a chord you have, or *Don't import*. A new chord's Pinned is the folder's contents. The first six folders start as new chords.
   - **Open tabs:** a chord's Today, unloaded until you open them, or *Don't import*.
   - **History:** a switch, on to start with. It isn't tied to a chord.
   - A private window's chord is never offered.
4. **Import.** History comes in under a progress bar. Then the summary, with **Undo**, which takes back everything the import added, even while it's still running.
5. **Always under the panel:** *Chord never copies passwords, cookies or extensions. Your password manager can bring passwords across, or use the browser's own export.*

When a browser can't be read, the panel says why in plain words, in a soft card with one button (for example, *Chord needs Full Disk Access to read Safari.* with **Open System Settings**; *Chrome is holding its files. Quit Chrome, then try again.* with **Try again**). With no other browser on the computer, first run leaves the step out.

### 8.8 Your data

Settings → Your data, between Extensions and Assistant: *Take everything in Chord with you in one file, bring in what you had in another browser, or keep your setup the same on each of your computers.* The full flow, copy and file format are in `docs/decisions/S15-your-data.md`.

- **Export.** Everything in Chord in one file. The card shows what goes in, with switches for *History* and *Assistant chats*, both on to start with. *Encrypt with a passphrase* is **off by default**. With history or chats included and no passphrase, the card says anyone with the file can read it. A passphrase needs at least 12 characters, and Chord can't get it back for you. Passwords are never copied into the export.
- **Import.** *From a Chord file* shows a preview before anything changes: what's new, what's already here, and what's left out. Nothing here is removed, and settings from the file come in only when you turn them on. Tabs stay unloaded until you open them. A file from a newer Chord says so and waits for an update.
- **From another browser:** §8.7.
- **Sync** (optional) keeps chords, pinned tabs, Favorites, themes, settings, link routes and Effects the same on each of your computers, through a folder your cloud drive or sync app already keeps on each computer. Everything Chord writes there is encrypted with a passphrase you choose. History and Today tabs stay on each computer. Sync shows nothing in the sidebar; a problem that needs you gets one toast per session. Removed chords are undoable for a while.
- **Never copied:** passwords, cookies and extensions are never part of an export, an import or sync.

### 8.9 Passwords

The vault (`docs/decisions/S17-passwords.md`) keeps sign-ins on this computer and locks them behind a passphrase you choose. Chord can't get the passphrase back for you.

- **Locking.** Passwords are locked after Chord starts and after **30 minutes** unused, unless you keep them unlocked on this computer. Unlocking is a card at the top of the tab, like the sign-in box (§7.1). A wrong passphrase says so and empties the field.
- **Reveal and copy** ask for the passphrase again when it was typed more than **5 minutes** ago. A copied password leaves the clipboard after **1 minute**. A shown password hides itself after 5 minutes, and as soon as the passwords lock.
- **Settings → Passwords:**
  - *Offer to save and fill passwords*, with a switch for each chord. A chord whose sign-ins have a password manager's extension installed shows off, with the reason.
  - *Lock after*: 5 minutes, 15, 30 (the default), 1 hour, 4 hours, or Never.
  - The passphrase: *Choose…* the first time, then *Lock now* and *Change…*. If it's forgotten, *Delete them and start over* is the only way in, and it deletes the passwords.
  - The list: a row per sign-in, opening to address, username, password, note, and *Change password on the site* (on `https` only). Delete has Undo for the session.
  - *Sites Chord never saves for*, each with **Remove**.
- **Save and fill.** After a sign-in that worked, a **Save** card appears top right and never takes focus. The password menu appears under a focused sign-in field and never over the sidebar. Chord fills only what you choose from its menu, and never signs in by itself.
- With no passwords yet: *No passwords yet. Sign in somewhere and Chord offers to keep it.*

---

## 9. Empty states and copy

| Where | Title | Body | Action |
|---|---|---|---|
| New chord, nothing yet | Fresh chord, fresh start. | Pin the sites you live in. Everything else lands in Today and tidies itself away after 12 hours. | New tab ⌘T |
| Pinned section empty | — | Drag a tab here to keep it. | — |
| Archive empty | Nothing archived yet. | Tabs you haven't used in a while get tucked in here, so you can always find them again. | — |
| No search results | No matches for "…" | — | Search the web for "…" ↵ · Open "…" as an address |
| Assistant, no chats yet | Ask about this page, your tabs, or anything you're working on. | — | three contextual chips |
| Page crashed | This page stopped working. | It's not you. Reloading usually fixes it. | Reload |
| Offline | You're offline. | Pages you have open will keep working; new ones will load when you're back. | Try again |

Empty states get a small abstract illustration in the chord's own colors, animated once with `gentle`. They never look like stock art.

**Safe Browsing** (ARCHITECTURE.md §14.5). Google's terms shape the words: a warning never says a site *is* unsafe, only that it *may* be, and that it's on Google's list of *suspected* ones. It links to Google's page about the threat, and credits Google.

| Where | Title | Action |
|---|---|---|
| A page on the phishing list | This site may be trying to trick you. | **Back to safety** |
| On the malware list | This site may harm your computer. | **Back to safety** |
| On the unwanted-software list | This site may try to install unwanted software. | **Back to safety** |
| A frame on a list | The title for its list, with "Part of this page comes from [host], which is on Google's list of…" | **Back to safety** |
| A held download (downloads panel) | The file's name. "This file may be malware. Chord paused it." | **Delete** · *Keep anyway* |

- **The warning page** sits in the content frame where the page would be, on `surface`, centered, at most 480 px wide. A 48 px `danger` disc holds a `shield-alert` icon (status is never color alone: the title says it). *Learn more about* the threat links to Google's page. **Back to safety** is the only filled button. *Details* (closed) says you can visit the site anyway, with *Visit anyway* as a quiet pill, never one click from the main button. *Advisory provided by Google* is always shown.
- **Settings → Privacy → Safe Browsing:** one row, *Warn before suspected phishing and malware*, with the notice as its description. Off in Google-free mode, and absent from builds without the key.
- **The one-time offer**, for profiles from before Safe Browsing: a popover card, *Warn you before risky sites?*, with *Not now* · **Turn on**. Either answer is final.

**Ad and tracker blocking** (ARCHITECTURE.md §9). On by default. Settings → Privacy → Ads and trackers says what the lists are and when they were updated, and lists *Don't block on* sites. Private windows are filtered too. A page's right-click menu offers *Block ads on this site*, with Undo.

**Proxies** (ARCHITECTURE.md §9). The system's proxy until you choose another, for every chord at once. A chord can have one of its own, which needs sign-ins of its own, and Chord says so before it does anything.
- **Settings → Privacy → Proxy** offers four choices: *Use the system's proxy* (the default), *No proxy*, *A proxy server* (HTTP, HTTPS or SOCKS5, with an address and an optional list of addresses that skip it), and *An automatic configuration file*. Choosing is two steps: the choice, then a button that says what happens. Each field is checked as you type.
- **Chord never keeps a proxy's password.** If a proxy asks for one, the sign-in box asks you, once for each set of sign-ins, until you quit.
- **A chord that shares sign-ins** is told before its own proxy is set: it will be signed out of every site, and its tabs will reload. Nothing changes until the button is pressed, and Undo puts both back.
- **A proxy that fails never lets the page out without it.** The frame explains why, with *Proxy settings* beside *Try again*:

| Error | Title | Body |
|---|---|---|
| The proxy isn't answering | Can’t reach the proxy. | Chord sends this page through a proxy, and the proxy isn’t answering. Check that it’s running, or change it in Proxy settings. |
| The proxy can't reach the site | The proxy couldn’t reach example.com. | The proxy answered, but couldn’t connect to the site. The site may be down, or the proxy may not allow it. |
| A kind Chord can't use | Chord can’t use this proxy. | It isn’t a kind of proxy Chord can connect to. Check it in Proxy settings. |
| Its configuration file won't load | Can’t load the proxy’s configuration file. | Chord finds its proxy in a file it couldn’t load, so it didn’t open the page without one. |
| Its certificate isn't valid | The proxy’s certificate isn’t valid. | Someone could be reading or changing what goes through it, so Chord didn’t connect. |
| It needs a sign-in | The proxy needs you to sign in. | Try again, and sign in when the proxy asks. |

**Undo-toast rule.** Every destructive or moving action gets an Undo toast, with the message saying what happened. Examples:
- "Tab closed · Undo"
- "Archived 4 tabs · Undo"
- "Deleted 'Work' chord · Undo"
- "Moved to Personal (sign-ins differ, so it reloaded) · Undo"
- "Filled 5 fields on example.com · Undo" (§7.8)
- "“Work” uses its own proxy now. · Undo"

---

## 10. Accessibility

- **Keyboard:**
  - F6 cycles regions: sidebar → page → (developer tools) → find bar or prompt → assistant → top strip. Coming back to a region lands where you left it.
  - The sidebar is two ARIA trees, Pinned and Today. Arrows move, → / ← open and close folders, ↵ opens, Space picks a row up for keyboard drag-and-drop (arrows move it, Space drops it, Esc cancels), and Delete or ⌘⌫ closes it.
  - The command bar is a modal `combobox` controlling a `listbox`. Esc gives the keyboard back where it came from.
  - Radio groups, the chord switcher and the assistant's scope are one Tab stop each, and arrow keys move and choose. Menus open on their first item and close on Esc or Tab with the keyboard back on their button.
- **Focus:** always visible on keyboard focus. The ring is 2 px in the OS accent with a 2 px offset (inset inside rows so it isn't clipped).
- **Cards that don't ask for the keyboard** (a password save card, a permission prompt, an agent's card) never take it on their own. F6, or a click, is the way into one.
- **Contrast:**
  - Guaranteed by the theme generator (§5.2): ≥ 4.5:1 for all text, ≥ 3:1 for UI glyphs and focus.
  - Status is never shown by color alone (icon or text too).
- **Screen readers:**
  - Live region announcements for toasts, chord switches, and the assistant's answers ("The assistant finished answering."). The assistant's log doesn't read each token as it streams.
  - Every icon button is labeled. Settings rows are read with their control, and every ↺ is named for its setting.
  - Dictation and sharing states are announced once, not as they change.
- **System settings respected:**
  - Reduce motion (§6.6).
  - Reduce transparency: solid sidebar and window, read from the OS at launch and whenever it changes.
  - Windows High Contrast / `forced-colors`: tints and grain off; what's chosen is `Highlight` with `HighlightText`; focus is a `CanvasText` ring just outside the control. Color swatches, orbs and the wheel's handles keep their colors, since colors are what they show.
  - Text scaling via Chord's interface size (Settings → Appearance → Interface: 90–150%). It zooms every view of Chord's own UI. Pages keep their own zoom. The window's smallest size grows with the interface size, so the sidebar keeps room for its tabs.
- **Targets:** at least 24×24 px (WCAG 2.2 AA); sidebar rows are 32 px tall.
- **Tests:** `apps/desktop/test/e2e/a11y.spec.ts` runs axe on every surface in light and dark, checks screen-reader structure, forced colors, reduced motion and reduced transparency.
- **Not yet checked** with VoiceOver on a real Mac or with Narrator.

---

## 11. Platform adaptations

| | macOS | Windows | Linux |
|---|---|---|---|
| Window controls | Traffic lights in the sidebar header | Native caption buttons (WCO) in a 40 px strip, with Snap Layouts | WCO in a 40 px strip; button side and icons follow the desktop's settings |
| Material | Vibrancy (`sidebar`) under the tint | Mica on Windows 11 22H2+; solid on 10 or if Mica misbehaves | Solid tint + grain |
| Modifier and keycaps | ⌘ ⌥ ⇧ ⌃ glyphs | Ctrl+Shift+T text | Ctrl+Shift+T text |
| Minimal bar (§3.3) | Traffic lights · ◧ · nav · address · assistant | ◧ · nav · address · assistant · caption buttons | Same as Windows; if the desktop puts caption buttons on the left, they lead the bar |
| App menu | Native menu bar | ≡ button opening a native menu | ≡ button opening a native menu |
| `radius-frame` | 12 | 8 | 12 |
| Accent | OS accent → focus ring and the first chord | same | same |
| Scrollbars | Overlay | Thin, auto-hiding in the sidebar; native in pages | Thin, auto-hiding in the sidebar; native in pages |
| Swipe between chords | Trackpad, phases from Chromium | Precision touchpad (end-on-idle fallback) | libinput (end-on-idle fallback) |

---

## 12. Design QA

Every UI change gets the following before it reaches you:

1. **Capture matrix (CI artifacts).** {macOS, Windows, Linux X11, Linux Wayland} × {light, dark} × {Graphite, Coral, Aurora} for every touched surface, including onboarding steps, empty states, the command bar open, and a toast.
2. **Self-review against this doc.** Each capture is checked for: tokens only (lint-enforced), the 4 px grid, the type scale, contrast, focus visibility, platform conventions (§11), and the principle tests (§1). Issues get fixed before you see anything.
3. **Motion check.** New or changed interactions get a trace test: no Long Animation Frames over budget. A screen recording is checked frame by frame on the Windows 144 Hz display. macOS feel (vibrancy, trackpad, ProMotion) goes on the by-hand checklist, because there's no local Mac.
4. **Per-platform by-hand checklist** in each update, listing only what differs by OS.

---

## 13. Open design questions

1. ~~**Assistant shortcut**~~ **Decided in Phase 2:** ⌘E / Ctrl+E, **page-first**. Editors that use it keep it; everywhere else it toggles the assistant.
2. **Sidebar toggle shortcut.** Proposed in §14: ⌘S / Ctrl+S, page-first, with Save page on ⌘⇧S. Also: *peek on hover* in minimal mode, with a switch (off by default).
3. **Favorites row placement.** Should a Favorites grid sit above the chord and be shared across chords, or stay per chord (as built)?
4. **Top strip on Windows/Linux.** Show the page title next to the domain, or only the domain? Leaning domain only, with the title on hover.
5. **Default grain.** Decided 2026-10-22: 0.2, with a soft fractal tile.
6. **Density.** Ship a *Compact* option (28 px rows) in v1, or later?
7. **Sounds.** None by default. Agreed?

---

## 14. Keyboard shortcuts

Hotkeys are a first-class feature. Every action in Chord is reachable from the keyboard, and the common ones work without thinking.

### 14.1 Rules

1. **Chrome muscle memory first.** If Chrome has a shortcut for something Chord does, Chord uses the same keys.
2. **Two kinds of shortcut:**
   - **Reserved (R):** Chord always gets the key, even while a page has focus. These are the keys Chrome also refuses to give pages (new and close tab or window, tab switching), plus Chord's core keys (⌘L, ⌘1–9).
   - **Page-first (P):** the page sees the key first. If it uses it (a web editor's ⌘S, a web app's ⌘D), Chord stays out of the way. If not, Chord acts.
3. **Hands off keys web apps depend on.** Chord never *reserves* ⌘K, ⌘E, ⌘B, ⌘I, ⌘U, ⌘↵ or ⌘/. A page-first binding is allowed only where Chrome already has one, and the page still wins.
4. **Discoverable.** Every action is in the command bar with its keycaps shown. The full cheat sheet is one shortcut away.
   - **In a window that isn't a browser window** (Settings, a mini window, developer tools of their own, an extension's window), nothing acts on a page that isn't in front. *Close tab* and *Close window* close that window; a window with a page goes back, reloads, copies its address, prints and inspects that page; the app's own keys (new tab and window, Settings, history, presenting mode, stopping agents, quit) work as ever. Anything else is that window's key.
5. **One registry.** `packages/core/src/shortcuts.ts` defines each shortcut once: id, macOS keys, Windows/Linux keys, kind, action. It generates the macOS menu bar, the reserved-key interceptor, keycaps, the cheat sheet, and the tables below. A test fails on any duplicate per platform.
6. **Every key is yours to change** (Settings → Keyboard shortcuts):
   - **Editing:** click a keycap to record a new one, or **+** to add another (up to four per action). Esc cancels, and Delete removes that key. ↺ puts one action back, and **Reset all** asks a second time in place.
   - **Conflicts are settled in the row.** "⌘K is used by *Search tabs*" offers **Use it here**, which moves the key, or Cancel. Never a dialog.
   - **Refused, with the reason in one plain sentence:**
     - a key with no ⌘/⌃/⌥ (Ctrl/Alt elsewhere), unless it's F1–F24;
     - what the OS keeps for itself: Spotlight's ⌘Space, ⌘Tab, Force Quit, Alt+Tab, Ctrl+Alt+Delete, Windows and Super key combinations, and the rest in `packages/core/src/bindings.ts`;
     - text editing's ⌘C/V/X/A/Z (and Ctrl+Y off macOS).
   - **What changing keeps:** the action's kind (reserved or page-first) and its place in menus. Only the keys change, and they apply at once everywhere.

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
| Presenting mode, on or off (§7.13) | ⌘⇧P | Ctrl+Shift+P | P |
| Find in page | ⌘F | Ctrl+F | P |
| Show / hide reader view (§7.11) | ⌘⌥R | F9 | P |
| Effects on this site: dry or wet (§7.15) | ⌘⇧E | Ctrl+Shift+E | P |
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
  - ⌘↵ opens in a new background tab, ⇧↵ in a new window, ⌥↵ in a split.
  - Tab accepts the inline completion, or after a site keyword switches to searching that site.
  - `@tabs`, `@pinned`, `@history`, `@archive`, `@chats`, `@chords` and `@actions` narrow results.
  - ⇧⌫ / Shift+Delete removes the selected history suggestion.
  - ⌘C / Ctrl+C with no text selected copies the selected result's address.
  - Esc closes; in ⌘L mode it also restores the address.
- **The assistant's message box** (§7.19): hold ⌃⇧D / Ctrl+Shift+D to dictate, or tap it to start and again to stop. While it listens, Enter is done and Esc cancels. This key isn't in the shortcut registry yet, so Settings can't change it.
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
- **Page-first keys depend on the page.** In a web editor, ⌘S does the editor's thing, not the sidebar's. That is deliberate: web apps keep working, and the command bar and View menu always reach the same action.

