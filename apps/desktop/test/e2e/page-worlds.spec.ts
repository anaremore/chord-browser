/**
 * #511: Chord reads a page's document from its own isolated worlds, where a page's named elements never stand in for
 * the document's properties (`<img name="querySelectorAll">`, `<form name="body">`…). In the page's own world they do
 * ([LegacyOverrideBuiltIns]), so a script of Chord's moved there would read the page's element instead: this guard
 * fails then. The page's own world is read too, to show the page does shadow them there.
 *
 * The worlds: 999 (the preload's; tabs.ts' picture-in-picture check), 1007 (auto picture-in-picture), 1008 (media),
 * 4400 (agents and the assistant).
 */
import { expect, test } from '@playwright/test';
import { launch, pageWhere, startSite, type Site } from './a11y-kit';
import { failOnMainErrors } from './main-errors';

failOnMainErrors();

const WORLDS = [999, 1007, 1008, 4400];
const NAMES = ['querySelectorAll', 'querySelector', 'pictureInPictureElement', 'exitPictureInPicture', 'body', 'getElementById', 'documentElement', 'activeElement'];
const KINDS = ['img', 'form', 'embed', 'iframe', 'object'] as const;

/** One named element of the kind for each name. */
const named = (kind: (typeof KINDS)[number]) =>
  NAMES.map((n) =>
    kind === 'img'
      ? `<img name="${n}" alt="">`
      : kind === 'form'
        ? `<form name="${n}"></form>`
        : kind === 'embed'
          ? `<embed name="${n}" type="text/plain">`
          : kind === 'iframe'
            ? `<iframe name="${n}" width="1" height="1"></iframe>`
            : `<object name="${n}" data="data:text/plain,x" width="1" height="1"></object>`,
  ).join('');

/** What each name reads as: the document's own (a function, null, the real body and html), or the page's element. */
const READ = `JSON.stringify(${JSON.stringify(NAMES)}.map((n) => { const v = document[n]; return v === null ? 'null' : typeof v === 'function' ? 'function' : v && v.tagName ? v.tagName : typeof v; }))`;
const OWN = ['function', 'function', 'null', 'function', 'BODY', 'function', 'HTML', 'BODY'];

let site: Site;
test.beforeAll(async () => {
  site = await startSite(Object.fromEntries(KINDS.map((k) => [`/${k}`, `<title>Named ${k}</title><p>Named</p>${named(k)}`])));
});
test.afterAll(() => site.server.close());

test('Chord’s isolated worlds read a page’s document as its own, whatever the page names its elements (#511)', async () => {
  const app = await launch({ CHORD_HOME_URL: `${site.origin}/img` });
  try {
    const page = await pageWhere(app, (u) => u.startsWith(`${site.origin}/`));
    const read: Record<string, string> = {};
    for (const kind of KINDS) {
      const url = `${site.origin}/${kind}`;
      if (page.url() !== url) await page.goto(url);
      await page.waitForLoadState('load');
      // The page's own world: its elements stand in for each name (so the page does shadow them).
      const own = JSON.parse(await page.evaluate(READ)) as string[];
      expect(own.filter((v, i) => v === OWN[i]), `${kind}: the page's own world sees its elements`).toEqual([]);
      for (const world of WORLDS) {
        read[`${kind} in ${world}`] = (await app.evaluate(
          ({ webContents }, [u, w, code]) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.executeJavaScriptInIsolatedWorld(w as number, [{ code: code as string }]),
          [url, world, READ] as const,
        )) as string;
      }
    }
    // Every world, every kind: the document's own.
    expect(Object.entries(read).filter(([, v]) => v !== JSON.stringify(OWN))).toEqual([]);
  } finally {
    await app.close();
  }
});
