/**
 * Static scales (DESIGN.md §4): spacing, sizes, radii, type, elevation, layers.
 * Values are CSS pixels unless noted.
 */

export type Platform = 'darwin' | 'win32' | 'linux';

/** 4 px grid. */
export const space = {
  0: 0,
  1: 4,
  2: 8,
  3: 12,
  4: 16,
  5: 20,
  6: 24,
  8: 32,
  10: 40,
  12: 48,
  16: 64,
} as const;

export const size = {
  row: 32,
  iconButton: 28,
  header: 40,
  hitMin: 24,
  iconSm: 12,
  icon: 16,
  iconLg: 20,
  favicon: 16,
  chordIcon: 20,
  urlPill: 36,
  chordHeader: 28,
  divider: 24,
  footer: 44,
  sidebarWidth: 248,
  sidebarMin: 200,
  sidebarMax: 400,
  assistantWidth: 380,
  assistantMin: 320,
  assistantMax: 560,
  /** The bezel around the content frame: as thin as possible while the rounded corners still read. */
  frameInset: 4,
  /** The Windows/Linux top strip and the minimal-mode bar. */
  strip: 40,
  commandBarMin: 480,
  /** The command bar input row (centered placement) and its result rows. */
  inputRow: 56,
  resultRow: 40,
  commandBarMax: 680,
  previewWidth: 280,
  /** The Now playing card's artwork (DESIGN.md §7.10). */
  artwork: 40,
  /** Popover cards over the page: the find bar, permission prompts. */
  popoverCard: 320,
  /** The menu under a sign-in field (S17 §9): at least this wide, at most a popover card. */
  passwordMenu: 200,
  /** The tallest a popover card grows (the Effects card, DESIGN.md §7.15) before it scrolls inside. */
  popoverMax: 520,
  /** Pinned at its tallest (`share.pinnedMax`): its lower edge fades out over this while there's more below (DESIGN.md §6.7). */
  pinnedFade: 14,
  /** A mini window (DESIGN.md §7.9): its bar, and its size until you resize one. */
  miniBar: 36,
  /** The least room a mini window's bar keeps for the site's name: the rest gives way first (DESIGN.md §10). */
  miniSite: 112,
  /** An outside agent's bar over its tab (S18), as core's AGENT_BAR_HEIGHT: main lowers the page by it. And its tab's dot in the sidebar. */
  agentBar: 36,
  agentDot: 6,
  miniWidth: 900,
  miniHeight: 640,
  /** Chord Player's bar (DESIGN.md §7.14): the service, Back to Chord, the window's controls. */
  playerBar: 40,
  /** Settings window: section list, readable content column, and its controls. */
  settingsNav: 200,
  settingsContent: 600,
  /** The archive page's reading column. */
  archiveContent: 720,
  settingRow: 52,
  /** The least room a row's text keeps beside its control; with less, the control goes under it (DESIGN.md §10). */
  settingText: 112,
  switchWidth: 36,
  switchHeight: 20,
  switchKnob: 16,
  swatch: 24,
  /** Settings → Appearance: a theme's light and dark orbs, the narrowest theme card, and the color-scheme previews. */
  orb: 40,
  themeCard: 144,
  /** The theme editor's color wheel (DESIGN.md §7.7). */
  colorWheel: 240,
  schemePreview: 104,
  /** Settings → Appearance → the theme editor's sliders. */
  sliderWidth: 200,
  hairline: 1,
  focusRing: 2,
} as const;

/** Parts of a container, as fractions of it (CSS: `--share-*`, a percentage). */
export const share = {
  /** Settings' page list takes at most this much of a window too narrow for its own width (DESIGN.md §10). */
  settingsNav: 0.32,
  /** Pinned grows to at most about this much of the chord's pane (down to whole rows), then scrolls on its own; Today keeps the rest (DESIGN.md §6.7). */
  pinnedMax: 0.5,
} as const;

export const radius = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  full: 9999,
} as const;

/** The content frame follows each platform's window corners. */
export const frameRadius: Record<Platform, number> = {
  darwin: 12,
  win32: 8,
  linux: 12,
};

export interface TypeStyle {
  size: number;
  line: number;
  weight: number;
  /** em */
  tracking: number;
}

export const type = {
  /** Monogram letters inside 16 px fallback favicons. */
  glyph: { size: 10, line: 12, weight: 650, tracking: 0 },
  micro: { size: 11, line: 16, weight: 500, tracking: 0.01 },
  small: { size: 12, line: 16, weight: 450, tracking: 0 },
  body: { size: 13, line: 20, weight: 450, tracking: 0 },
  label: { size: 13, line: 20, weight: 600, tracking: 0 },
  title: { size: 15, line: 20, weight: 600, tracking: -0.005 },
  input: { size: 18, line: 24, weight: 450, tracking: -0.01 },
  heading: { size: 24, line: 32, weight: 600, tracking: -0.015 },
  display: { size: 36, line: 44, weight: 650, tracking: -0.02 },
} as const satisfies Record<string, TypeStyle>;

export const fontFamily = `'Onest', system-ui, -apple-system, 'Segoe UI', sans-serif`;
/** The computer's own monospace, for code you write (Effects' CSS, DESIGN.md §7.15). */
export const fontMono = `ui-monospace, 'SF Mono', 'Cascadia Mono', Consolas, 'DejaVu Sans Mono', monospace`;

export const shadow = {
  light: {
    raised: '0 1px 2px oklch(0 0 0 / 0.08), 0 0 0 1px oklch(0 0 0 / 0.04)',
    frame: '0 0 0 1px oklch(0 0 0 / 0.06), 0 2px 6px oklch(0 0 0 / 0.06), 0 12px 32px -12px oklch(0 0 0 / 0.16)',
    lift: '0 8px 20px -6px oklch(0 0 0 / 0.22)',
    popover: '0 12px 32px -8px oklch(0 0 0 / 0.22), 0 0 0 1px oklch(0 0 0 / 0.06)',
    // A card in a view sized to it (the popover's): it ends inside the view's space-3 padding, so the view's edge never cuts it.
    card: '0 4px 10px -3px oklch(0 0 0 / 0.24), 0 0 0 1px oklch(0 0 0 / 0.06)',
    modal: '0 24px 64px -16px oklch(0 0 0 / 0.32), 0 0 0 1px oklch(0 0 0 / 0.06)',
  },
  dark: {
    raised: '0 1px 2px oklch(0 0 0 / 0.4), inset 0 0 0 1px oklch(1 0 0 / 0.06)',
    frame: '0 0 0 1px oklch(1 0 0 / 0.07), 0 12px 32px -12px oklch(0 0 0 / 0.6)',
    lift: '0 8px 20px -6px oklch(0 0 0 / 0.6)',
    popover: '0 12px 32px -8px oklch(0 0 0 / 0.6), 0 0 0 1px oklch(1 0 0 / 0.08)',
    card: '0 4px 10px -3px oklch(0 0 0 / 0.6), 0 0 0 1px oklch(1 0 0 / 0.08)',
    modal: '0 24px 64px -16px oklch(0 0 0 / 0.7), 0 0 0 1px oklch(1 0 0 / 0.08)',
  },
} as const;

export const zIndex = {
  base: 0,
  raised: 1,
  sticky: 10,
  drag: 20,
  popover: 30,
  toast: 40,
  modal: 50,
} as const;
