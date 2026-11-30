/**
 * The password detector on real sites' forms, in Playwright's own Chromium, headless: no
 * Electron, no window (S17 §13, layer 2).
 *
 * - **DuckDuckGo's corpus** (corpus.ts: pinned, hash-checked, cached, never in the repo).
 *   Each file is loaded as DuckDuckGo's own harness loads it (body > div > the snapshot,
 *   under its index's title), with the page's scripts blocked and every other request
 *   aborted. The agent's scan and classifier run in the page, and score.ts scores each
 *   labelled field. **baseline.json** lists every field wrong today. A field that was right and
 *   is now wrong fails, and so does one that's newly right, until the baseline is taken again
 *   (`CHORD_FORMS_UPDATE=1 pnpm --filter @chord/desktop test:forms`). So the number only
 *   ratchets up; the totals are printed on every run.
 * - **Chord's own fixtures** (fixtures/*.html): one pattern each, every field marked with the
 *   role it must get (`data-chord-expect`), the form's kind in `<meta name="chord-kind">`.
 *   All must pass.
 * - **Submit signals** on the corpus: every element a person could click (buttons, links,
 *   short-worded elements) is run through the agent's click rule (`submittedBy`) and checked
 *   against DuckDuckGo's `data-manual-submit` labels. **submit-baseline.json** holds the number
 *   of false signals (a click counted as a sign-in's submit on something that isn't one) and of
 *   labelled submits found: the first may not rise, the second may not fall.
 * - **The component twin** (#66): each page again, with every credential field and button moved into an open root of
 *   its own, then again with each field's parent box in one instead (round 1 of #516), measured on the same elements by
 *   the same click rule (the component path included). Per element, a false signal on a twin must be one on the light
 *   page too, but for those listed in submit-twin-exceptions.json (a list that may only shrink); each twin's false
 *   signals stay at most the light baseline's, and the labelled submits each finds (`twinFound`, `twinBoxFound`) may
 *   not fall.
 *
 * Writes test-results/forms/ (the score, and the scan's records for tuning in Node).
 */
import { mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { bundleAgent } from '../../src/passwords/build';
import { CORPUS_COMMIT, ensureCorpus } from './corpus';
import type { PageResult, SubmitSignals, TwinSignals } from './page';
import { compareBaseline, scoreCorpus, type CorpusBaseline, type ScoredFile } from './score';

const here = import.meta.dirname;
const BASELINE = join(here, 'baseline.json');
/** The click listener's submit signals on the corpus, against DuckDuckGo's `data-manual-submit`: false ones may not rise, found ones may not fall. */
const SUBMIT_BASELINE = join(here, 'submit-baseline.json');
/** The twin's false signals the light page doesn't give (`file: index tag "words"`): a list that may only shrink. */
const TWIN_EXCEPTIONS = join(here, 'submit-twin-exceptions.json');
/**
 * The exceptions list's size when it was taken: it may not grow past this. Its one entry (round 1 of #516): the
 * combats.com sign-in's own `<input type=submit value=" Sign In ">`, which the corpus doesn't label as a submit; with
 * the field's box a component the path reads its value, where main's six levels end inside the page's tables.
 */
const TWIN_EXCEPTIONS_MAX = 1;
const RESULTS = resolve(here, '..', '..', 'test-results', 'forms');
const ORIGIN = 'http://forms.test';
/** At least this share of files must be wholly right, whatever the baseline says (M0: about 81%). */
const FLOOR = 0.8;

let script = '';
let current = '';
test.beforeAll(async () => {
  script = await bundleAgent({ entry: join(here, 'page.ts'), minify: false });
});
test.beforeEach(async ({ context }) => {
  await context.route('**/*', (route) => {
    if (route.request().url().startsWith(`${ORIGIN}/`)) {
      return route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', headers: { 'content-security-policy': "script-src 'none'" }, body: current });
    }
    return route.abort();
  });
});

async function scanPage(page: Page, html: string, path: string): Promise<PageResult> {
  current = html;
  await page.goto(`${ORIGIN}/${encodeURIComponent(path)}`, { waitUntil: 'domcontentloaded' });
  // Evaluated over CDP, which the page's CSP doesn't cover; its own scripts never run.
  return (await page.evaluate(`${script}\n;globalThis.chordFormsScan()`)) as PageResult;
}

const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;');

test("DuckDuckGo's corpus, held to the baseline", async ({ page }) => {
  test.setTimeout(10 * 60_000);
  await page.setViewportSize({ width: 1280, height: 900 });
  const { formsDir, index } = await ensureCorpus((line) => console.log(`[forms] ${line}`));
  const files: ScoredFile[] = [];
  const signals = { candidates: 0, labelled: 0, found: 0, falseSignals: 0, examples: [] as string[], foundIn: {} as Record<string, number> };
  const twin = { found: 0, falseSignals: 0, beyondLight: [] as string[] };
  const twinBox = { found: 0, falseSignals: 0, beyondLight: [] as string[] };
  const records: Record<string, PageResult['records']> = {};
  for (const entry of index) {
    const body = readFileSync(join(formsDir, entry.html), 'utf8');
    const html = `<!doctype html><html><head><meta charset="utf-8"><title>${escape(entry.title ?? '__test__')}</title></head><body>${entry.hasExtraWrappers === false ? body : `<div>${body}</div>`}</body></html>`;
    const result = await scanPage(page, html, entry.html);
    const s = (await page.evaluate(`${script}
;globalThis.chordSubmitSignals()`)) as SubmitSignals;
    signals.candidates += s.candidates;
    signals.labelled += s.labelled;
    signals.found += s.found;
    if (s.found) signals.foundIn[entry.html] = s.found;
    signals.falseSignals += s.falseSignals;
    signals.examples.push(...s.examples.map((x) => `${entry.html}: ${x}`));
    // After the light page is measured: the twin moves its fields and buttons.
    const t = (await page.evaluate(`${script}
;globalThis.chordTwinSignals()`)) as TwinSignals;
    twin.found += t.found;
    twin.falseSignals += t.falseSignals;
    twin.beyondLight.push(...t.beyondLight.map((x) => `${entry.html}: ${x}`));
    // Again from the light page, each field's box a component this time (round 1 of #516).
    if (s.candidates) {
      await scanPage(page, html, entry.html);
      await page.evaluate(`${script}
;globalThis.chordSubmitSignals()`);
      const b = (await page.evaluate(`${script}
;globalThis.chordTwinSignals('box')`)) as TwinSignals;
      twinBox.found += b.found;
      twinBox.falseSignals += b.falseSignals;
      twinBox.beyondLight.push(...b.beyondLight.map((x) => `${entry.html}: box ${x}`));
    }
    files.push({
      html: entry.html,
      fields: result.fields.filter((f) => f.index >= 0).map((f) => ({ index: f.index, label: f.label!, field: f.field, role: f.role })),
      missing: result.missing,
    });
    records[entry.html] = result.records;
  }
  const score = scoreCorpus(files);
  mkdirSync(RESULTS, { recursive: true });
  writeFileSync(join(RESULTS, 'score.json'), JSON.stringify(score, null, 2));
  writeFileSync(join(RESULTS, 'records.json'), JSON.stringify(records));
  writeFileSync(join(RESULTS, 'submit-signals.json'), JSON.stringify(signals, null, 2));
  writeFileSync(join(RESULTS, 'twin-signals.json'), JSON.stringify({ field: twin, box: twinBox }, null, 2));
  console.log(`[forms] component twin: ${twin.found} labelled submits found; ${twin.falseSignals} false, ${twin.beyondLight.length} beyond the light page's`);
  console.log(`[forms] component twin, boxes: ${twinBox.found} labelled submits found; ${twinBox.falseSignals} false, ${twinBox.beyondLight.length} beyond the light page's`);
  console.log(
    `[forms] submit signals: ${signals.found} of ${signals.labelled} labelled submits found; ` +
      `${signals.falseSignals} false of ${signals.candidates} clickable elements (${((100 * signals.falseSignals) / Math.max(1, signals.candidates)).toFixed(2)}%)`,
  );
  const pct = (n: number) => `${((100 * n) / score.scoredFiles).toFixed(1)}%`;
  console.log(
    `[forms] ${score.rightFiles} of ${score.scoredFiles} files right (${pct(score.rightFiles)}); ` +
      `${score.rightFilesStrict} (${pct(score.rightFilesStrict)}) counting "username OR emailAddress" as username only; ` +
      `${score.wrongFields} of ${score.fields} labelled fields wrong`,
  );
  if (process.env['CHORD_FORMS_UPDATE']) {
    const baseline: CorpusBaseline = { corpus: `duckduckgo/duckduckgo-autofill@${CORPUS_COMMIT}`, rightFiles: score.rightFiles, scoredFiles: score.scoredFiles, failures: score.failures };
    writeFileSync(BASELINE, `${JSON.stringify(baseline, null, 2)}\n`);
    console.log(`[forms] baseline written: ${BASELINE}`);
    writeFileSync(SUBMIT_BASELINE, `${JSON.stringify({ candidates: signals.candidates, found: signals.found, falseSignals: signals.falseSignals, twinFound: twin.found, twinBoxFound: twinBox.found }, null, 2)}
`);
  }
  const held = JSON.parse(readFileSync(SUBMIT_BASELINE, 'utf8')) as { found: number; falseSignals: number; twinFound: number; twinBoxFound: number };
  expect(signals.falseSignals, 'false submit signals (submit-signals.json lists some)').toBeLessThanOrEqual(held.falseSignals);
  expect(signals.found, 'labelled submits found').toBeGreaterThanOrEqual(held.found);
  const exceptions = JSON.parse(readFileSync(TWIN_EXCEPTIONS, 'utf8')) as string[];
  expect(exceptions.length, 'the twin’s exceptions may only shrink').toBeLessThanOrEqual(TWIN_EXCEPTIONS_MAX);
  const beyond = [...twin.beyondLight, ...twinBox.beyondLight];
  expect(
    beyond.filter((x) => !exceptions.includes(x)),
    'twin false signals the light page doesn’t give (twin-signals.json)',
  ).toEqual([]);
  expect(
    exceptions.filter((x) => !beyond.includes(x)),
    'exceptions no longer seen: take them out',
  ).toEqual([]);
  expect(twin.falseSignals, 'the twin’s false signals').toBeLessThanOrEqual(held.falseSignals);
  expect(twin.found, 'labelled submits the twin finds').toBeGreaterThanOrEqual(held.twinFound);
  expect(twinBox.falseSignals, 'the box twin’s false signals').toBeLessThanOrEqual(held.falseSignals);
  expect(twinBox.found, 'labelled submits the box twin finds').toBeGreaterThanOrEqual(held.twinBoxFound);
  const baseline = JSON.parse(readFileSync(BASELINE, 'utf8')) as CorpusBaseline;
  const { regressed, fixed } = compareBaseline(score, baseline);
  expect(regressed, 'fields that were right and are now wrong').toEqual([]);
  expect(fixed, 'fields newly right: take the baseline again (CHORD_FORMS_UPDATE=1)').toEqual([]);
  expect(score.rightFiles / score.scoredFiles).toBeGreaterThanOrEqual(FLOOR);
});

test("Chord's own fixtures, every field right", async ({ page }) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const dir = join(here, 'fixtures');
  const problems: string[] = [];
  const names = readdirSync(dir).filter((n) => n.endsWith('.html'));
  expect(names.length).toBeGreaterThan(0);
  for (const name of names) {
    const html = readFileSync(join(dir, name), 'utf8');
    const result = await scanPage(page, html, name);
    // A field with an expectation must have been scanned at all (one in a shadow root too), or its expectation says nothing.
    for (const u of result.unscanned) if (!u.endsWith(': none')) problems.push(`${name}: ${u} wasn't scanned`);
    for (const f of result.fields) {
      if (f.expect === null) continue;
      const want = f.expect === 'none' ? null : f.expect;
      if (f.role !== want) problems.push(`${name}: ${f.field} is ${f.role ?? 'none'}, wanted ${want ?? 'none'}`);
    }
    const kind = /<meta name="chord-kind" content="([^"]+)">/.exec(html)?.[1];
    if (kind && !result.kinds.includes(kind as never)) problems.push(`${name}: kinds ${JSON.stringify(result.kinds)}, wanted ${kind}`);
  }
  expect(problems).toEqual([]);
});
