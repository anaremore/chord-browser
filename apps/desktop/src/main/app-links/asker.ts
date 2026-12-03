/**
 * Who asked for a link to open another program (#712; S22's checklist, section B). Never as Electron's request says: after a
 * redirect it names the page before it, and a limited frame by its address. It comes from the navigation events right before
 * the request (measured, evidence.md), which have the frame that started it and every redirect on the way.
 */

/** A navigation that ended at such a link. Origins as the browser process has them (`WebFrameMain.origin`). */
export interface Navigation {
  /** The document that started it (`initiator`), never the frame that goes; null: gone, or Chord's own load. */
  by: string | null;
  /** The document at the top of the tab it's in. */
  page: string;
  /** The frames between the two, if it's in a frame. */
  above: readonly string[];
  /** The tab's main frame is what goes. */
  main: boolean;
  /** The addresses it went through before the link, in order: the one asked for, then each redirect's. Empty with none. */
  through: readonly string[];
}

export interface Asker {
  /** The site to name: whose document, or whose redirect, sent the person to the link. */
  origin: string;
  /** `https:` (or this computer) all the way. Otherwise anyone on the network could be asking: only with a click, shown with `http://`. */
  secure: boolean;
  /** Whether *Always* may be used or offered: the same origin all the way and in every frame around it, and secure. */
  mayRemember: boolean;
}

/** An address's or an origin's origin, if it's a website's; null for an opaque one, a file, an extension's. */
function websiteOf(address: string | null): string | null {
  if (!address || !URL.canParse(address)) return null;
  const { protocol, origin } = new URL(address);
  return protocol === 'https:' || protocol === 'http:' ? origin : null;
}

function isSecure(origin: string): boolean {
  const { protocol, hostname } = new URL(origin);
  return protocol === 'https:' || hostname === 'localhost' || hostname.endsWith('.localhost') || hostname === '127.0.0.1' || hostname === '[::1]';
}

/** Whose the link is, or null for one that's refused: not the page's own, or nobody's that can be named. */
export function askerOf({ by, page, above, main, through }: Navigation): Asker | null {
  const origin = websiteOf(by);
  // Another site's frame, another tab, a limited frame, a page that isn't the web's, or none: whose click it was can't be known.
  if (!origin || origin !== websiteOf(page)) return null;
  const hops = through.map(websiteOf);
  if (hops.some((hop) => hop === null)) return null;
  // A frame on its way to another site: that site's frame.
  if (!main && hops.some((hop) => hop !== origin)) return null;
  const all = [origin, ...(hops as string[])];
  const secure = all.every(isSecure);
  // Not in another site's frame either, though that's on this site's page: it chose what to show in it.
  return { origin: all.at(-1)!, secure, mayRemember: secure && all.every((one) => one === origin) && above.every((one) => websiteOf(one) === origin) };
}
