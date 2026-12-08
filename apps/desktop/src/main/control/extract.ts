/**
 * Reading a page for the assistant (ARCHITECTURE.md §11.4). Runs in Chord's own
 * isolated world, so page scripts can't see or tamper with it, and returns
 * the page's visible text as light Markdown. Never included: form-field
 * values (input, textarea, select: passwords, card numbers and one-time codes
 * among them), what the user is typing in a focused editable region, scripts,
 * hidden subtrees, and media. Page text is still untrusted; core's
 * cleanPageText and pageResult take it from here.
 *
 * The extractor is plain JavaScript source rather than a function's
 * toString(): bundling may rename or wrap functions in ways the page can't run.
 */
import { DOM_LIB } from './dom-safe';
import type { WebContents } from 'electron';
import { pageCall } from '../page-call';
import { pixelSize } from '../pixel-size';

/** Chord's isolated world for the assistant's reads (extension popups' sizer uses 4321). */
export const ASSISTANT_WORLD = 4400;

export interface PageRead {
  title: string;
  url: string;
  contentType: string;
  text: string;
  selection: string;
}

/**
 * The page's shown text, as read_tab reads it: one walk, for the whole page (EXTRACT_SCRIPT) and for one part of it by its
 * container ref (S18 M2g-2, #207: snapshot.ts' boxTextScript), so a part's read is never more than the page's (tested
 * both ways). Hidden is what CSS hides (display, visibility, opacity), and `hidden`; off screen isn't.
 * `strict` (a part by its ref) leaves out more, never less: `inert` subtrees, an editing host's contents, and an ARIA
 * text field's (TEXT_TYPED) whatever its tag, on top of fields' values, which neither ever reads. (The page read keeps
 * `inert` text as it always has: a modal's backdrop inerts the article a summary is asked of: round 1 of #260.)
 */
// DOM_LIB comes first from the script that has it (EXTRACT_SCRIPT's own; the snapshot's in FORM_LIB): sent once (#472).
export const TEXT_LIB = String.raw`
  const TEXT_SKIP = new Set(['SCRIPT','STYLE','NOSCRIPT','TEMPLATE','INPUT','TEXTAREA','SELECT','OPTION','DATALIST','BUTTON','SVG','CANVAS','IFRAME','OBJECT','EMBED','VIDEO','AUDIO','PICTURE','HEAD','LINK','META']);
  const TEXT_BLOCK = /^(P|DIV|SECTION|ARTICLE|MAIN|HEADER|FOOTER|ASIDE|NAV|UL|OL|LI|TABLE|THEAD|TBODY|TR|BLOCKQUOTE|PRE|FIGURE|FIGCAPTION|H[1-6]|DL|DT|DD|FORM|FIELDSET|BR|HR|DETAILS|SUMMARY)$/;
  const TEXT_MAX = 400000;
  // Something typed in, by its ARIA role, whatever its tag (round 1 of #260: one set). snapshot.ts' TYPED is narrower on
  // purpose: a combobox's options are walked there, and named by its words.
  const TEXT_TYPED = new Set(['textbox', 'searchbox', 'combobox', 'spinbutton']);
  const textRole = (el) => String(domAttr(el, 'role') || '').trim().split(/\s+/)[0].toLowerCase();
  // Hidden is what CSS hides, not what's off screen: a section that skips rendering until it's scrolled to,
  // and a long page's top once you've scrolled past it, are still the page's text.
  const textVisible = (el) => {
    if (domHidden(el)) return false;
    if (typeof DOM_CHECK_VISIBILITY === 'function' && !domCheckVisible(el, { opacityProperty: true, visibilityProperty: true })) {
      // display: contents has no box of its own, so it never counts as visible; its children do (Substack wraps whole pages
      // in one). Only if it isn't hidden itself (round 1 of #260): its visibility and opacity still count.
      const style = getComputedStyle(el);
      return style.display === 'contents' && style.visibility !== 'hidden' && style.visibility !== 'collapse' && Number(style.opacity) !== 0;
    }
    const r = domRect(el);
    if (r.right >= -500 && r.bottom >= -5000) return true;
    // Far off to the left or top: hidden only if it was put there (text moved off screen), not scrolled there.
    const position = getComputedStyle(el).position;
    return position !== 'absolute' && position !== 'fixed';
  };
  // Whether a part can be read on its own by its ref, never more than the page read gives (#207; rounds 1 and 2 of
  // #260): itself and every ancestor, out through shadow hosts, one the strict walk would enter. Shown (an off-screen
  // wrapper, a hidden one shown by CSS, isn't), not a tag it skips (a button), not an ARIA text field, not inert; an
  // editor is said as one. Null if it can; else 'stale' or 'editor'. The snapshot gives no ref to a part it refuses
  // (round 2 of #260: never a ref whose read is always refused), and the read checks it again.
  const partBlocked = (el) => {
    for (let n = el; n; n = domParentEl(n) || (domParent(n) && domParent(n).host) || null) {
      if (domEditable(n)) return 'editor';
      if (TEXT_SKIP.has(n.tagName) || TEXT_TYPED.has(textRole(n)) || domHas(n, 'inert') || !textVisible(n)) return 'stale';
    }
    return null;
  };
  const readText = (root, strict) => {
    const out = [];
    let total = 0;
    const focused = document.activeElement;
    const walk = (node) => {
      for (const child of Array.from(domKids(node))) {
        if (total > TEXT_MAX) return;
        if (domType(child) === 3) {
          const t = (child.nodeValue || '').replace(/\s+/g, ' ');
          if (t.trim()) { out.push(t); total += t.length; }
          continue;
        }
        if (domType(child) !== 1) continue;
        const tag = child.tagName;
        if (tag === 'IMG') {
          const alt = (domAttr(child, 'alt') || '').trim().slice(0, 120);
          if (alt) out.push(' ' + alt + ' ');
          continue;
        }
        if (TEXT_SKIP.has(tag)) continue;
        if (domEditable(child) && (strict || (focused && domContains(child, focused)))) continue;
        if (strict && (domHas(child, 'inert') || TEXT_TYPED.has(textRole(child)))) continue;
        if (!textVisible(child)) continue;
        const block = TEXT_BLOCK.test(tag);
        if (block) out.push('\n');
        if (/^H[1-6]$/.test(tag)) out.push('#'.repeat(Number(tag[1])) + ' ');
        if (tag === 'LI') out.push('- ');
        if (domShadow(child)) walk(domShadow(child));
        walk(child);
        if (tag === 'TD' || tag === 'TH') out.push(' | ');
        if (block) out.push('\n');
      }
    };
    // A part that is a shadow host reads its shadow root first, as the walk does every host inside it (round 1 of #260).
    if (domShadow(root)) walk(domShadow(root));
    walk(root);
    return out.join('').replace(/[ \t]+\n/g, '\n').replace(/\n[ \t]+/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  };
`;

export const EXTRACT_SCRIPT = String.raw`(() => {
  ${DOM_LIB}
  ${TEXT_LIB}
  const focused = document.activeElement;
  const text = readText(document.body || document.documentElement, false);
  const inField = focused && /^(INPUT|TEXTAREA|SELECT)$/.test(focused.tagName);
  const selection = inField ? '' : String(window.getSelection() || '').slice(0, 20000);
  return { title: document.title, url: location.href, contentType: document.contentType, text, selection };
})()`;

/** How long a page may take to be read or pictured for the assistant: a long page is slow, a hung one never answers. */
const READ_MS = 8000;

export async function readPage(contents: WebContents): Promise<PageRead | null> {
  if (contents.isDestroyed()) return null;
  // A long page takes a moment to read; a hung one is unreadable, not a turn that never ends.
  const result = (await pageCall(contents.executeJavaScriptInIsolatedWorld(ASSISTANT_WORLD, [{ code: EXTRACT_SCRIPT }]), null, READ_MS)) as PageRead | null;
  return result && typeof result.text === 'string' ? result : null;
}

/** A tab's visible area as a PNG, at most 1280 px wide (tab_screenshot). */
/** How long a picture that came back one color waits before it's taken again. */
const BLANK_RETRY_MS = 300;

/** Whether a picture is one color all over (sampled: every 97th pixel), or empty. */
function oneColor(image: Electron.NativeImage): boolean {
  const px = image.toBitmap();
  if (px.length < 4) return true;
  for (let i = 0; i < px.length; i += 4 * 97) if (px[i] !== px[0] || px[i + 1] !== px[1] || px[i + 2] !== px[2]) return false;
  return true;
}

/** What a picture costs a model, near enough: a token for each 750 pixels (Claude's rule; others' are close). */
export const imageTokens = (width: number, height: number): number => Math.ceil((width * height) / 750);

/** Its size goes with it: the result's cost is counted by its pixels (M2g-1's eval), never its base64. */
export async function screenshot(contents: WebContents): Promise<{ data: string; mimeType: string; width: number; height: number } | null> {
  if (contents.isDestroyed()) return null;
  try {
    let image = await pageCall(contents.capturePage(), null, READ_MS);
    // One color all over (black: a tab not drawn yet, its first frame still to come; the owner, 2026-11-24): taken once
    // more a moment later.
    if (image && oneColor(image)) {
      await new Promise((r) => setTimeout(r, BLANK_RETRY_MS));
      if (contents.isDestroyed()) return null;
      image = await pageCall(contents.capturePage(), null, READ_MS);
    }
    if (!image) return null;
    // Counted in the PNG's pixels: on Electron 46, getSize() is in DIPs, while resize() and the PNG are in pixels (#220).
    if (pixelSize(image).width > 1280) image = image.resize({ width: 1280 });
    const { width, height } = pixelSize(image);
    return { data: image.toPNG().toString('base64'), mimeType: 'image/png', width, height };
  } catch {
    return null;
  }
}
