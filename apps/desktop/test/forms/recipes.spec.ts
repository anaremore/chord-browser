/**
 * Providers' recipes (S17, phase 3D; packages/core/src/password-recipes.ts), the agent in Playwright's own headless
 * Chromium with a fake bridge, as agent.spec.ts runs it, on pages served at the providers' hosts. The pages are Chord's
 * own minimal markup, shaped as each provider's step is, with the ids and names its recipe needs: nothing of theirs.
 *
 * - **Each step:** Google's identifier and password steps (their Next outside the form, which the click rule never sees),
 *   Microsoft's, Okta's and Auth0's: the fields' roles, and Next's candidate with what was typed.
 * - **Only adds:** the same markup on a host without a recipe (and one that only ends like a provider's) gets the generic
 *   detector's reading; a recipe's submit that reads as a show-password toggle, is pressed, or sits in the password's
 *   own wrapper is still never a submit; a recipe never turns a sign-up into a sign-in.
 * - **Frames first:** a sandboxed frame at the provider's host is never used, and another site's frame of it neither; an
 *   unsandboxed same-origin one is, with its recipe.
 */
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { bundleAgent } from '../../src/passwords/build';

let script = '';
let recorder = '';
/** The pages served, by URL without its query. */
let pages: Record<string, string> = {};
test.beforeAll(async () => {
  script = await bundleAgent({ entry: join(import.meta.dirname, 'agent-entry.ts'), minify: false });
  recorder = await bundleAgent({ entry: join(import.meta.dirname, 'sandbox-recorder.ts'), minify: true });
});
test.beforeEach(async ({ context }) => {
  pages = {};
  await context.addInitScript({ content: recorder });
  await context.route('**/*', (route) => {
    const url = new URL(route.request().url());
    const body = pages[`${url.origin}${url.pathname}`];
    return body === undefined ? route.abort() : route.fulfill({ status: 200, contentType: 'text/html; charset=utf-8', body });
  });
});

type Message = [string, Record<string, unknown>];
interface AgentTest {
  start(): void;
  messages(): Message[];
  clear(): void;
}
const html = (body: string) => `<!doctype html><html><head><meta charset="utf-8"><title>Sign in</title></head><body style="margin:0">${body}</body></html>`;
const api = (page: Page) => ({
  clear: () => page.evaluate(() => (globalThis as unknown as { chordAgentTest: AgentTest }).chordAgentTest.clear()),
  of: async (channel: string) => (await page.evaluate(() => (globalThis as unknown as { chordAgentTest: AgentTest }).chordAgentTest.messages())).filter(([c]) => c === channel).map(([, p]) => p),
  settle: () => page.evaluate(() => new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 150))))),
});
/** A page at `url` (and any others, by URL), with the agent started on it. */
async function open(page: Page, url: string, body: string, more: Record<string, string> = {}) {
  pages = { [url]: html(body), ...Object.fromEntries(Object.entries(more).map(([k, v]) => [k, html(v)])) };
  await page.goto(url);
  await page.addScriptTag({ content: script });
  await page.evaluate(() => (globalThis as unknown as { chordAgentTest: AgentTest }).chordAgentTest.start());
  const a = api(page);
  await a.settle();
  return a;
}
/**
 * What a step's submit sent: a sign-in's `candidate` (a field left after typing sends a `blur` one, not a submit), or a
 * first step's `step` (its username, for the password step after it).
 */
const submits = async (a: ReturnType<typeof api>) => [...(await a.of('step')), ...(await a.of('candidate')).filter((c) => c['signal'] !== 'blur')];

// Shaped as Google's steps are: the form holds the fields; Next is a button in its own wrapper, after the form.
const GOOGLE_IDENTIFIER =
  '<form id="f" onsubmit="return false"><input id="identifierId" type="email" name="identifier" aria-label="Email or phone"></form>' +
  '<div id="identifierNext"><div><button type="button"><span>Next</span></button></div></div>';
const GOOGLE_PASSWORD =
  '<form id="f" onsubmit="return false"><input type="email" name="identifier" value="ada@example.com" hidden>' +
  '<div><input type="password" name="Passwd" aria-label="Enter your password"></div><label><input type="checkbox" id="show"> Show password</label></form>' +
  '<div id="passwordNext"><div><button type="button"><span>Next</span></button></div></div>';
const GOOGLE = 'https://accounts.google.com/v3/signin/identifier';

test('Google’s identifier step: Next, outside the form, submits the first step: its email goes to main', async ({ page }) => {
  const a = await open(page, GOOGLE, GOOGLE_IDENTIFIER);
  await page.locator('#identifierId').click();
  await a.settle();
  expect((await a.of('focus')).at(-1)).toMatchObject({ kind: 'username-only', role: 'username' });
  await page.locator('#identifierId').fill('ada@example.com');
  await a.clear();
  // On Next's inner span, as a person clicks it.
  await page.locator('#identifierNext span').click();
  await a.settle();
  const c = await submits(a);
  expect(c).toHaveLength(1);
  expect(c[0]).toEqual({ formId: expect.any(String), signal: 'button', username: 'ada@example.com' });
});

test('two identifier steps side by side, each with its own Next (#71): a click on the second’s Next submits the second, never the first', async ({ page }) => {
  const widget = (id: string) =>
    `<section id="${id}"><form onsubmit="return false"><input type="email" name="identifier" aria-label="Email or phone"></form>` +
    '<div id="identifierNext"><div><button type="button"><span>Next</span></button></div></div></section>';
  const a = await open(page, GOOGLE, widget('one') + widget('two'));
  await page.locator('#one input').fill('ada@example.com');
  await page.locator('#two input').fill('bea@example.com');
  await a.clear();
  await page.locator('#two #identifierNext span').click();
  await a.settle();
  expect(await submits(a)).toEqual([{ formId: expect.any(String), signal: 'button', username: 'bea@example.com' }]);
  await a.clear();
  await page.locator('#one #identifierNext span').click();
  await a.settle();
  expect(await submits(a)).toEqual([{ formId: expect.any(String), signal: 'button', username: 'ada@example.com' }]);
});

/** A host element `id` whose open root holds `inner`, made by the page's own script. */
const inRoot = (id: string, inner: string) =>
  `<x-signin id="${id}"></x-signin><script>document.getElementById(${JSON.stringify(id)}).attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify(inner)};</script>`;
const NEXT = '<div id="identifierNext"><div><button type="button"><span>Next</span></button></div></div>';
const IDENTIFIER_FORM = '<form onsubmit="return false"><input type="email" name="identifier" aria-label="Email or phone"></form>';

for (const [what, body, click] of [
  ['its field in a component’s open root, Next outside it', inRoot('w', IDENTIFIER_FORM) + NEXT, '#identifierNext span'],
  ['the whole step, Next too, in a component’s open root', inRoot('w', IDENTIFIER_FORM + NEXT), '#w #identifierNext span'],
  ['its form and Next side by side in a component’s open root', inRoot('w', `<div>${IDENTIFIER_FORM}</div><div>${NEXT}</div>`), '#w #identifierNext span'],
] as const) {
  test(`one identifier step, ${what} (#439, Fable’s B1): Next submits it, as on main`, async ({ page }) => {
    const a = await open(page, GOOGLE, body);
    await page.locator('#w input').fill('ada@example.com');
    await a.clear();
    await page.locator(click).click();
    await a.settle();
    expect(await submits(a)).toEqual([{ formId: expect.any(String), signal: 'button', username: 'ada@example.com' }]);
  });
}

/** `levels` `display: contents` wrappers inside `#id`, built by the page's script, then `inner` at the bottom. */
const deepIn = (id: string, levels: number, inner: string) =>
  `<script>{ let el = document.getElementById(${JSON.stringify(id)}); for (let i = 0; i < ${levels}; i++) { const d = document.createElement('div'); d.style.display = 'contents'; el = el.appendChild(d); } el.innerHTML = ${JSON.stringify(inner)}; }</script>`;

test('one identifier step under 1,100 wrappers, deeper than the nearness walk climbs (#441, Fable’s nit on #439): a lone form is submitted, as on main, never measured', async ({ page }) => {
  const a = await open(page, GOOGLE, `<div id="deep"></div>${NEXT}${deepIn('deep', 1100, IDENTIFIER_FORM)}`);
  await page.locator('input[aria-label="Email or phone"]').fill('ada@example.com');
  await a.clear();
  await page.locator('#identifierNext span').click();
  await a.settle();
  expect(await submits(a)).toEqual([{ formId: expect.any(String), signal: 'button', username: 'ada@example.com' }]);
});

test('the nearest form deeper than the walk climbs, a farther one shallow (#441, Fable’s limit on #439): none, never the farther one', async ({ page }) => {
  const a = await open(page, GOOGLE, `<div id="w"><div id="deep"></div>${NEXT}</div><section id="far">${IDENTIFIER_FORM}</section>${deepIn('deep', 1100, IDENTIFIER_FORM)}`);
  await page.locator('#w input').fill('ada@example.com');
  await page.locator('#far input').fill('bea@example.com');
  await a.clear();
  await page.locator('#w #identifierNext span').click();
  await a.settle();
  expect(await submits(a)).toEqual([]);
});

test('Okta’s password step, its username carried hidden, its password not the recipe’s, a shown identifier step beside it (#441, Fable’s nit on #439): its own Next submits it', async ({ page }) => {
  const a = await open(
    page,
    'https://example.okta.com/signin',
    '<section id="pw"><form onsubmit="return false"><input name="identifier" value="ada@example.com" hidden><input type="password" name="pw" aria-label="Password"></form>' +
      '<div id="okta-signin-submit" role="button" tabindex="0">Verify</div></section>' +
      '<section id="other"><form onsubmit="return false"><input name="identifier" aria-label="Username"></form></section>',
  );
  await page.locator('#pw input[name="pw"]').fill('secret pass');
  // The other step typed in too: the wrong form, not nothing, is what a miss would give (#446, Fable's nit).
  await page.locator('#other input[name="identifier"]').fill('bea@example.com');
  await a.clear();
  await page.locator('#okta-signin-submit').click();
  await a.settle();
  const c = await submits(a);
  expect(c).toHaveLength(1);
  expect(c[0]).toMatchObject({ signal: 'button', kind: 'sign-in', values: { username: 'ada@example.com', password: 'secret pass' } });
});

test('Okta’s password step with a hidden first password before the shown one you typed in, a typed identifier step beside it (#446, Fable’s N1): its own Verify submits it', async ({ page }) => {
  const a = await open(
    page,
    'https://example.okta.com/signin',
    '<section id="pw"><form onsubmit="return false"><input name="identifier" value="ada@example.com" hidden><input type="password" name="old" hidden><input type="password" name="pw" aria-label="Password"></form>' +
      '<div id="okta-signin-submit" role="button" tabindex="0">Verify</div></section>' +
      '<section id="other"><form onsubmit="return false"><input name="identifier" aria-label="Username"></form></section>',
  );
  await page.locator('#pw input[name="pw"]').fill('secret pass');
  await page.locator('#other input[name="identifier"]').fill('bea@example.com');
  await a.clear();
  await page.locator('#okta-signin-submit').click();
  await a.settle();
  const c = await submits(a);
  expect(c).toHaveLength(1);
  expect(c[0]).toMatchObject({ signal: 'button', kind: 'sign-in', values: { username: 'ada@example.com', password: 'secret pass' } });
});

const LATER_STEP = '<form onsubmit="return false"><input type="email" name="identifier" value="zed@example.com" hidden><input type="password" name="pw" aria-label="Password"></form>';
for (const [what, body] of [
  ['off screen (left: -9999px)', `<section>${IDENTIFIER_FORM}<div style="position:absolute;left:-9999px">${LATER_STEP}</div>${NEXT}</section>`],
  [
    'in the next slide of a carousel that clips it',
    `<section><div style="overflow:hidden;width:300px"><div style="display:flex;width:600px"><div style="width:300px;flex:none">${IDENTIFIER_FORM}</div><div style="width:300px;flex:none">${LATER_STEP}</div></div></div>${NEXT}</section>`,
  ],
] as const) {
  test(`Google’s identifier step, the password step’s form beside it ${what}, its password not the recipe’s, untouched (#446, Opus’s S1): Next submits the identifier step`, async ({ page }) => {
    const a = await open(page, GOOGLE, body);
    await page.locator('input[aria-label="Email or phone"]').fill('ada@example.com');
    await a.clear();
    await page.locator('#identifierNext span').click();
    await a.settle();
    expect(await submits(a)).toEqual([{ formId: expect.any(String), signal: 'button', username: 'ada@example.com' }]);
  });
}

test('two identifier steps slotted into one component, each Next beside its slot (#441, Fable’s limit on #439): each Next submits its own', async ({ page }) => {
  // Slot b's form has a field named assignedSlot: a plain read of the form's own would get that field, never its slot (#446,
  // Fable's S2: read through the prototype).
  const step = (slot: string) =>
    `<form slot="${slot}" onsubmit="return false"><input type="email" name="identifier" aria-label="Email or phone ${slot}">${slot === 'b' ? '<input type="hidden" name="assignedSlot">' : ''}</form>`;
  const root = `<div id="a"><slot name="a"></slot>${NEXT}</div><div id="b"><slot name="b"></slot>${NEXT}</div>`;
  const a = await open(
    page,
    GOOGLE,
    `<x-signin id="w">${step('a')}${step('b')}</x-signin><script>document.getElementById('w').attachShadow({ mode: 'open' }).innerHTML = ${JSON.stringify(root)};</script>`,
  );
  await page.locator('input[aria-label="Email or phone a"]').fill('ada@example.com');
  await page.locator('input[aria-label="Email or phone b"]').fill('bea@example.com');
  await a.clear();
  await page.locator('#w #b #identifierNext span').click();
  await a.settle();
  expect(await submits(a)).toEqual([{ formId: expect.any(String), signal: 'button', username: 'bea@example.com' }]);
  await a.clear();
  await page.locator('#w #a #identifierNext span').click();
  await a.settle();
  expect(await submits(a)).toEqual([{ formId: expect.any(String), signal: 'button', username: 'ada@example.com' }]);
});

test('Google’s password step with Passwd in a component’s open root (#439, Fable’s B1): Next submits it with the carried email, as on main', async ({ page }) => {
  const a = await open(
    page,
    'https://accounts.google.com/v3/signin/challenge/pwd',
    inRoot('w', '<form onsubmit="return false"><input type="email" name="identifier" value="ada@example.com" hidden><input type="password" name="Passwd" aria-label="Enter your password"></form>') +
      '<div id="passwordNext"><div><button type="button"><span>Next</span></button></div></div>',
  );
  await page.locator('#w input[name="Passwd"]').fill('secret pass');
  await a.clear();
  await page.locator('#passwordNext button').click();
  await a.settle();
  const c = await submits(a);
  expect(c).toHaveLength(1);
  expect(c[0]).toMatchObject({ signal: 'button', kind: 'sign-in', values: { username: 'ada@example.com', password: 'secret pass' } });
});

test('two identifier steps, each in its own component’s root with its own Next beside it (#439, Opus’s B1): each Next submits its own', async ({ page }) => {
  const a = await open(page, GOOGLE, `<section id="s1">${inRoot('one', IDENTIFIER_FORM)}${NEXT}</section><section id="s2">${inRoot('two', IDENTIFIER_FORM)}${NEXT}</section>`);
  await page.locator('#one input').fill('ada@example.com');
  await page.locator('#two input').fill('bea@example.com');
  await a.clear();
  await page.locator('#s2 #identifierNext span').click();
  await a.settle();
  expect(await submits(a)).toEqual([{ formId: expect.any(String), signal: 'button', username: 'bea@example.com' }]);
  await a.clear();
  await page.locator('#s1 #identifierNext span').click();
  await a.settle();
  expect(await submits(a)).toEqual([{ formId: expect.any(String), signal: 'button', username: 'ada@example.com' }]);
});

test('Google’s identifier step with the password step’s form already in the page, hidden (#439, Fable’s S1): Next submits the shown one', async ({ page }) => {
  const a = await open(
    page,
    GOOGLE,
    IDENTIFIER_FORM + '<form style="display:none" onsubmit="return false"><input type="email" name="identifier" value="old@example.com" hidden><input type="password" name="Passwd"></form>' + NEXT,
  );
  await page.locator('input[aria-label="Email or phone"]').fill('ada@example.com');
  await a.clear();
  await page.locator('#identifierNext span').click();
  await a.settle();
  expect(await submits(a)).toEqual([{ formId: expect.any(String), signal: 'button', username: 'ada@example.com' }]);
});

test('Okta’s identifier step with a hidden second form and a div submit outside both (#439, Fable’s S1): it submits the shown one', async ({ page }) => {
  const a = await open(
    page,
    'https://example.okta.com/signin',
    '<form onsubmit="return false"><input name="identifier" aria-label="Username"></form>' +
      '<form style="display:none" onsubmit="return false"><input id="okta-signin-username" name="username" aria-label="Username"><input id="okta-signin-password" name="password" type="password" aria-label="Password"></form>' +
      '<div id="okta-signin-submit" role="button" tabindex="0">Next</div>',
  );
  await page.locator('input[name="identifier"]').first().fill('ada@example.com');
  await a.clear();
  await page.locator('#okta-signin-submit').click();
  await a.settle();
  expect(await submits(a)).toEqual([{ formId: expect.any(String), signal: 'button', username: 'ada@example.com' }]);
});

test('two identifier steps that share one Next, neither nearer (#71): nothing is submitted, rather than a guess', async ({ page }) => {
  const field = (id: string) => `<form id="${id}" onsubmit="return false"><input type="email" name="identifier" aria-label="Email or phone"></form>`;
  const a = await open(page, GOOGLE, field('one') + field('two') + '<div id="identifierNext"><div><button type="button"><span>Next</span></button></div></div>');
  await page.locator('#one input').fill('ada@example.com');
  await page.locator('#two input').fill('bea@example.com');
  await a.clear();
  await page.locator('#identifierNext span').click();
  await a.settle();
  expect(await submits(a)).toEqual([]);
});

test('Google’s password step: the password’s role, and Next submits it with the carried email', async ({ page }) => {
  const a = await open(page, 'https://accounts.google.com/v3/signin/challenge/pwd', GOOGLE_PASSWORD);
  await page.locator('input[name="Passwd"]').click();
  await a.settle();
  expect((await a.of('focus')).at(-1)).toMatchObject({ kind: 'sign-in', role: 'current-password' });
  await page.locator('input[name="Passwd"]').fill('secret pass');
  await a.clear();
  // The page's own show-password checkbox is never a submit.
  await page.locator('#show').click();
  await a.settle();
  expect(await submits(a)).toEqual([]);
  await page.locator('#passwordNext button').click();
  await a.settle();
  const c = await submits(a);
  expect(c).toHaveLength(1);
  expect(c[0]).toMatchObject({ signal: 'button', kind: 'sign-in', values: { username: 'ada@example.com', password: 'secret pass' } });
});

test('the same markup on a host without a recipe, or one that only ends like Google’s: Next is not a submit', async ({ page }) => {
  // Over http, the provider's host gets no recipe either: its pages are https (review round 1 of #70).
  for (const url of ['https://sign-in.example/identifier', 'https://accounts.google.com.example/identifier', 'https://notaccounts.google.com/identifier', 'http://accounts.google.com/identifier']) {
    const a = await open(page, url, GOOGLE_IDENTIFIER);
    await page.locator('#identifierId').fill('ada@example.com');
    await a.clear();
    await page.locator('#identifierNext button').click();
    await a.settle();
    expect(await submits(a), url).toEqual([]);
  }
});

test('a recipe’s submit that reads as a toggle, is pressed, or is the password’s own eye: never a submit', async ({ page }) => {
  // Google's selector on a show-password button (its words), and on a pressed one.
  for (const button of ['<button type="button" aria-label="Show password">o</button>', '<button type="button" aria-pressed="false">Next</button>']) {
    const a = await open(
      page,
      'https://accounts.google.com/v3/signin/challenge/pwd',
      '<form id="f" onsubmit="return false"><input type="email" name="identifier" value="ada@example.com" hidden><input type="password" name="Passwd" aria-label="Password"></form>' +
        `<div id="passwordNext">${button}</div>`,
    );
    await page.locator('input[name="Passwd"]').fill('secret pass');
    await a.clear();
    await page.locator('#passwordNext button').click();
    await a.settle();
    expect(await submits(a), button).toEqual([]);
  }
  // Microsoft's selector on the eye in the password's own wrapper.
  const a = await open(
    page,
    'https://login.live.com/ppsecure/post.srf',
    '<form id="f" onsubmit="return false"><input type="email" name="loginfmt" aria-label="Email"><span><input type="password" name="passwd" aria-label="Password"><button type="button" id="idSIButton9">o</button></span></form>',
  );
  await page.locator('input[name="passwd"]').fill('secret pass');
  await a.clear();
  await page.locator('#idSIButton9').click();
  await a.settle();
  expect(await submits(a)).toEqual([]);
});

for (const [order, eyeFirst] of [
  ['the eye’s form first', true],
  ['the plain form first (#439, Opus’s S2: main submitted the plain one)', false],
] as const) test(`the eye in one sign-in’s password wrapper, another sign-in beside it, ${order} (#71): never a submit of the other, the farther one`, async ({ page }) => {
  const eye = '<form id="one" onsubmit="return false"><input type="email" name="loginfmt" aria-label="Email"><span><input type="password" name="passwd" aria-label="Password"><button type="button" id="idSIButton9">o</button></span></form>';
  const plain = '<form id="two" onsubmit="return false"><input type="email" name="loginfmt" aria-label="Email"><input type="password" name="passwd" aria-label="Password"></form>';
  const a = await open(page, 'https://login.live.com/ppsecure/post.srf', eyeFirst ? eye + plain : plain + eye);
  await page.locator('#one input[name="passwd"]').fill('secret pass');
  await page.locator('#two input[name="loginfmt"]').fill('bea@example.com');
  await page.locator('#two input[name="passwd"]').fill('other pass');
  await a.clear();
  await page.locator('#idSIButton9').click();
  await a.settle();
  expect(await submits(a)).toEqual([]);
});

test('a recipe’s password you couldn’t type in now: the recipe adds nothing to the generic reading (review round 1 of #70)', async ({ page }) => {
  /** The kinds the page's forms report says, at a host. */
  const kindsAt = async (url: string, body: string) => {
    const a = await open(page, url, body);
    await page.locator('input[name="q"]').click();
    await a.settle();
    return {
      forms: (await a.of('forms')).flatMap((m) => (m['forms'] as { kind: string }[]).map((f) => f.kind)),
      focus: (await a.of('focus')).map((f) => f['kind']),
    };
  };
  const search = '<input type="search" name="q" aria-label="Search">';
  // Read only, beside a search box: no sign-in at all (round 0's recipe made it one).
  const readOnly = `<form id="f" onsubmit="return false">${search}<input type="password" name="Passwd" readonly></form>`;
  const at = await kindsAt('https://accounts.google.com/search', readOnly);
  expect(at.forms).not.toContain('sign-in');
  expect(at.focus).not.toContain('sign-in');
  // Hidden, or shown as nothing: what the generic detector reads, and no more (its report holds a hidden step's form).
  for (const pw of ['<input type="password" name="Passwd" style="display:none">', '<input type="password" name="Passwd" hidden>', '<input type="password" name="Passwd" style="opacity:0;position:absolute">']) {
    const body = `<form id="f" onsubmit="return false">${search}${pw}</form>`;
    expect(await kindsAt('https://accounts.google.com/search', body), pw).toEqual(await kindsAt('https://sign-in.example/search', body));
  }
});

test('a recipe never makes a sign-up a sign-in: a new password and its confirmation keep their roles', async ({ page }) => {
  const a = await open(
    page,
    'https://dev-ada.us.auth0.com/u/signup/password',
    '<form id="f" onsubmit="return false"><h1>Create your account</h1><input id="username" name="username" type="email" aria-label="Email" autocomplete="username">' +
      '<input id="password" name="password" type="password" aria-label="Password" autocomplete="new-password"><input id="confirm" name="confirm" type="password" aria-label="Confirm password" autocomplete="new-password">' +
      '<button type="submit" name="action" value="default">Continue</button></form>',
  );
  await page.locator('#password').click();
  await a.settle();
  expect((await a.of('focus')).at(-1)).toMatchObject({ kind: 'sign-up', role: 'new-password' });
});

test('Microsoft’s, Okta’s and Auth0’s steps: their fields’ roles, and one candidate for Next', async ({ page }) => {
  const steps = [
    {
      url: 'https://login.microsoftonline.com/common/oauth2/v2.0/authorize',
      body: '<form id="f" onsubmit="return false"><input type="email" name="loginfmt" aria-label="Email, phone, or Skype"><input type="submit" id="idSIButton9" value="Next"></form>',
      field: 'input[name="loginfmt"]',
      next: '#idSIButton9',
      want: { kind: 'username-only', role: 'username' },
    },
    {
      url: 'https://login.live.com/ppsecure/post.srf',
      body: '<form id="f" onsubmit="return false"><input type="email" name="loginfmt" value="ada@example.com" hidden><input type="password" name="passwd" aria-label="Password"><input type="submit" id="idSIButton9" value="Sign in"></form>',
      field: 'input[name="passwd"]',
      next: '#idSIButton9',
      want: { kind: 'sign-in', role: 'current-password' },
    },
    {
      url: 'https://ada.okta.com/signin',
      body: '<form id="f" onsubmit="return false"><input id="okta-signin-username" name="username" aria-label="Username"><input id="okta-signin-password" name="password" type="password" aria-label="Password"><input type="submit" id="okta-signin-submit" value="Sign in"></form>',
      field: '#okta-signin-password',
      next: '#okta-signin-submit',
      want: { kind: 'sign-in', role: 'current-password' },
    },
    {
      url: 'https://ada.okta.com/oauth2/default/v1/authorize',
      body: '<form id="f" onsubmit="return false"><input name="identifier" aria-label="Username"><input type="submit" value="Next"></form>',
      field: 'input[name="identifier"]',
      next: 'input[type="submit"]',
      want: { kind: 'username-only', role: 'username' },
    },
    {
      url: 'https://dev-ada.us.auth0.com/u/login/identifier',
      body: '<form id="f" onsubmit="return false"><input id="username" name="username" type="text" aria-label="Email address"><button type="submit" name="action" value="default">Continue</button></form>',
      field: '#username',
      next: 'button[name="action"]',
      want: { kind: 'username-only', role: 'username' },
    },
  ];
  for (const s of steps) {
    const a = await open(page, s.url, s.body);
    await page.locator(s.field).click();
    await a.settle();
    expect((await a.of('focus')).at(-1), s.url).toMatchObject(s.want);
    await page.locator(s.field).fill(s.want.role === 'username' ? 'ada@example.com' : 'secret pass');
    await a.clear();
    await page.locator(s.next).click();
    await a.settle();
    expect(await submits(a), s.url).toHaveLength(1);
  }
});

const frame = (src: string, extra = '') => `<iframe id="fr" src="${src}" ${extra} style="width:400px;height:300px"></iframe>`;

test('frames first: a sandboxed frame at Google’s host, and another site’s frame of it, are never used; a same-origin one is', async ({ page }) => {
  const login = 'https://accounts.google.com/v3/signin/identifier';
  for (const [top, extra] of [
    ['https://accounts.google.com/', 'sandbox="allow-same-origin allow-scripts allow-forms"'],
    ['https://sign-in.example/', ''],
  ] as const) {
    const a = await open(page, top, frame(login, extra), { [login]: GOOGLE_IDENTIFIER });
    const fr = page.frameLocator('#fr');
    await fr.locator('#identifierId').click();
    await fr.locator('#identifierId').fill('ada@example.com');
    await fr.locator('#identifierNext button').click();
    await a.settle();
    expect(await a.of('focus'), top + extra).toEqual([]);
    expect(await a.of('candidate'), top + extra).toEqual([]);
  }
  // The control: unsandboxed, same origin, its recipe applies in the frame.
  const a = await open(page, 'https://accounts.google.com/', frame(login), { [login]: GOOGLE_IDENTIFIER });
  const fr = page.frameLocator('#fr');
  await fr.locator('#identifierId').fill('ada@example.com');
  await a.clear();
  await fr.locator('#identifierNext button').click();
  await a.settle();
  expect(await submits(a)).toEqual([{ formId: expect.any(String), signal: 'button', username: 'ada@example.com' }]);
});
