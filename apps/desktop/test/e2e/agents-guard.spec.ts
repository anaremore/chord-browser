/**
 * The typing guard, per document (#354: docs/decisions/S18-m2g-timed-pages/typing-guard.md). In an agent's tab the
 * guard is a script the tab's debugger runs before every document's own, in a world of Chord's: live in a frame's first
 * document, a script-made blank frame and another site's frame, put back after document.open() unless the page listens
 * there first, and catching the focus taken inside an insertion it let through.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { expect, test, type ElectronApplication } from '@playwright/test';
import { ACT_REFUSALS } from '@chord/core';
import { failOnMainErrors } from './main-errors';
import { isPopover, pageWhere } from './a11y-kit';
import { CODEX, agents, launch, relay, startAgentSite } from './agents-shared';

failOnMainErrors();

let site: Awaited<ReturnType<typeof startAgentSite>>;
test.beforeAll(async () => {
  site = await startAgentSite();
});
test.afterAll(() => site.server.close());

/** An agent's calls, each with every card it raises allowed as the user would. */
async function allowing(app: ElectronApplication, mcp: ReturnType<typeof relay>) {
  const popover = await pageWhere(app, isPopover);
  return async (name: string, args: Record<string, unknown>) => {
    const calling = mcp.call(name, args);
    for (;;) {
      const card = popover.getByRole('alertdialog').first();
      const next = await Promise.race([calling.then(() => 'done' as const), card.waitFor({ state: 'visible', timeout: 30_000 }).then(() => 'card' as const)]);
      if (next === 'done') return calling;
      await popover.waitForTimeout(600);
      for (const label of ['Allow for now', 'Allow once', 'Allow']) {
        const button = card.getByRole('button', { name: label, exact: true });
        if (await button.count()) {
          await button.click();
          break;
        }
      }
      await card.waitFor({ state: 'hidden', timeout: 10_000 }).catch(() => undefined);
    }
  };
}

type Look = { tab_id: string; content: string };
const refOf = (content: string, line: string) => new RegExp(`- ${line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\[ref=(e\\d+)\\]`).exec(content)?.[1];

async function agentOn(
  run: (ctx: {
    app: ElectronApplication;
    allowed: Awaited<ReturnType<typeof allowing>>;
    open: (path: string) => Promise<Look>;
    inTab: (url: string, js: string) => Promise<unknown>;
    guard: (url: string, op: string, ...args: unknown[]) => Promise<unknown>;
    send: (url: string, how: 'key' | 'text') => Promise<void>;
  }) => Promise<void>,
) {
  const profile = mkdtempSync(join(tmpdir(), 'chord-e2e-'));
  const app = await launch(profile, { CHORD_AGENTS: '1' });
  try {
    await expect.poll(async () => (await agents(app)).serving).toBeTruthy();
    const mcp = relay(profile);
    await mcp.request('initialize', CODEX);
    const allowed = await allowing(app, mcp);
    const open = async (path: string) => {
      const look = JSON.parse((await allowed('open_tab', { url: `${site.origin}${path}`, snapshot: true })).text) as Look;
      await new Promise((r) => setTimeout(r, 900));
      return { tab_id: look.tab_id, content: (JSON.parse((await mcp.call('snapshot', { tab_id: look.tab_id })).text) as Look).content };
    };
    const inTab = (url: string, js: string) => app.evaluate(({ webContents }, [u, code]) => webContents.getAllWebContents().find((c) => c.getURL() === u)!.executeJavaScript(code), [url, js] as const);
    const guard = (url: string, op: string, ...args: unknown[]) =>
      app.evaluate(
        ({ webContents }, [u, o, a]) => {
          const c = webContents.getAllWebContents().find((w) => w.getURL() === u)!;
          const hooks = (globalThis as unknown as { chordTestHooks: { agentGuard: (id: number, op: string, ...args: unknown[]) => Promise<unknown> } }).chordTestHooks;
          return hooks.agentGuard(c.id, o, ...(a as unknown[]));
        },
        [url, op, args] as const,
      );
    // Trusted input to wherever the focus is now, as an action sends it.
    const send = (url: string, how: 'key' | 'text') =>
      app.evaluate(
        async ({ webContents }, [u, h]) => {
          const c = webContents.getAllWebContents().find((w) => w.getURL() === u)!;
          if (h === 'text') await c.insertText('Secret');
          else for (const type of ['keyDown', 'char', 'keyUp'] as const) c.sendInputEvent({ type, keyCode: 'q' });
          await new Promise((r) => setTimeout(r, 300));
        },
        [url, how] as const,
      );
    await run({ app, allowed, open, inTab, guard, send });
    mcp.child.stdin!.end();
    await mcp.exited;
  } finally {
    await app.close();
    rmSync(profile, { recursive: true, force: true });
  }
}

const MARK = `chord-guard-${'c3'.repeat(16)}`;

test('the focus put in a frame’s field, while the guard is up for a field at the top: stopped in every kind of frame, nothing typed there (#354)', async () => {
  test.setTimeout(150_000);
  await agentOn(async ({ open, inTab, guard, send }) => {
    const url = `${site.origin}/guard-frames`;
    await open('/guard-frames');
    expect(await guard(url, 'ready')).toBe('ok');
    const fieldOf = (title: string) => `document.querySelector('iframe[title="${title}"]').contentDocument.getElementById("t")`;
    for (const title of ['Static', 'Scripted', 'Blank', 'Srcdoc', 'Blob']) {
      for (const how of ['text', 'key'] as const) {
        expect(await guard(url, 'guard', how === 'text' ? 'beforeinput' : 'keyup', MARK), `${title} ${how}`).toBe(true);
        // The top's field marked, as Chord's focus check marks it; then the page puts the focus in the frame's field.
        await inTab(url, `(() => { document.getElementById("n").dispatchEvent(new CustomEvent("${MARK}", { bubbles: true, composed: true })); ${fieldOf(title)}.focus(); return 1; })()`);
        await send(url, how);
        expect(await guard(url, 'unguard', 0), `${title} ${how}`).toMatchObject({ moved: true });
        expect(await inTab(url, `${fieldOf(title)}.value`), `${title} ${how}: nothing typed in the frame`).toBe('');
      }
    }
    // Another site's frame: its own process, its own session's guard. Read once first, so it's loaded (its first load
    // replaces the frame it started as).
    const readOther = () =>
      inTab(url, `new Promise((done) => { const t = setTimeout(() => done(null), 2000); addEventListener("message", (e) => { if (String(e.data).startsWith("value:")) { clearTimeout(t); done(String(e.data).slice(6)); } }); document.querySelector('iframe[title="Other"]').contentWindow.postMessage("read", "*"); })`);
    await expect.poll(readOther, { timeout: 15_000 }).toBe('');
    const focusOther = `(() => { document.querySelector('iframe[title="Other"]').focus(); document.querySelector('iframe[title="Other"]').contentWindow.postMessage("focus", "*"); return 1; })()`;
    // With no guard up, an agent's key never lands there either: Electron sends it to the page's own widget, never a frame
    // of another process. The guard there (armed through that frame's session) is a second layer, not what holds.
    await inTab(url, focusOther);
    await new Promise((r) => setTimeout(r, 300));
    await send(url, 'key');
    expect(await readOther(), 'an agent’s key never reaches another process’s frame').toBe('');
    expect(await guard(url, 'ready')).toBe('ok');
    expect(await guard(url, 'guard', 'keyup', MARK)).toBe(true);
    await inTab(url, `(() => { document.getElementById("n").dispatchEvent(new CustomEvent("${MARK}", { bubbles: true, composed: true })); document.querySelector('iframe[title="Other"]').focus(); document.querySelector('iframe[title="Other"]').contentWindow.postMessage("focus", "*"); return 1; })()`);
    await new Promise((r) => setTimeout(r, 300));
    // A key: an insertion into another process's frame fails outright (Electron's insertText), which is closed anyway.
    await send(url, 'key');
    expect(await guard(url, 'unguard', 0), 'another site’s frame').toMatchObject({ moved: true });
    expect(await readOther(), 'nothing typed in another site’s frame').toBe('');
  });
});

test('a frame of another origin made while the guard is up (another site’s, and the same site’s in the page’s process): nothing typed there (#444)', async () => {
  test.setTimeout(150_000);
  await agentOn(async ({ allowed, inTab, guard, send }) => {
    const port = new URL(site.origin).port;
    // The page's top, and a frame of another origin: of another site (its own process), and of the same site (a.localhost
    // and b.a.localhost: another origin in the page's process).
    for (const [top, frame, label] of [
      [site.origin, `http://localhost:${port}`, 'another site'],
      [`http://a.localhost:${port}`, `http://b.a.localhost:${port}`, 'the same site'],
    ] as const) {
      const url = `${top}/guard-born`;
      await allowed('open_tab', { url });
      await new Promise((r) => setTimeout(r, 900));
      expect(await guard(url, 'ready'), label).toBe('ok');
      // An insertion into another process's frame fails outright (Electron's insertText), which is closed anyway: a key there.
      for (const how of label === 'another site' ? (['key'] as const) : (['key', 'text'] as const)) {
        expect(await guard(url, 'guard', how === 'text' ? 'beforeinput' : 'keyup', MARK), `${label} ${how}`).toBe(true);
        // The top's field marked, as Chord's focus check marks it; then the page makes the frame and puts the focus in it.
        await inTab(url, `(() => { document.getElementById("n").focus(); document.getElementById("n").dispatchEvent(new CustomEvent("${MARK}", { bubbles: true, composed: true })); return 1; })()`);
        await inTab(url, `(async () => { document.querySelectorAll('iframe[title="Born"]').forEach((f) => f.remove()); await window.makeFrame(${JSON.stringify(frame)}); const f = document.querySelector('iframe[title="Born"]'); f.focus(); f.contentWindow.postMessage("focus", "*"); return 1; })()`);
        await new Promise((r) => setTimeout(r, 300));
        await send(url, how);
        expect(await guard(url, 'unguard', 0), `${label} ${how}`).toMatchObject({ moved: true });
        const value = await inTab(
          url,
          `new Promise((done) => { const t = setTimeout(() => done(null), 2000); addEventListener("message", (e) => { if (String(e.data).startsWith("value:")) { clearTimeout(t); done(String(e.data).slice(6)); } }); document.querySelector('iframe[title="Born"]').contentWindow.postMessage("read", "*"); })`,
        );
        expect(value, `${label} ${how}: nothing typed in the frame`).toBe('');
        expect(await inTab(url, 'document.getElementById("n").value'), `${label} ${how}: nor at the top`).toBe('');
      }
    }
  });
});

test('a frame made while the guard is up, every way (#524 round 1): of data:, navigated to another origin, nested in another; one made after it came down takes the key', async () => {
  test.setTimeout(150_000);
  await agentOn(async ({ allowed, inTab, guard, send }) => {
    const port = new URL(site.origin).port;
    const top = `http://a.localhost:${port}`;
    const other = `http://b.a.localhost:${port}`;
    const url = `${top}/guard-born`;
    await allowed('open_tab', { url });
    await new Promise((r) => setTimeout(r, 900));
    expect(await guard(url, 'ready')).toBe('ok');
    const loaded = (src: string) => `new Promise((done) => { const f = document.createElement("iframe"); f.title = "Born"; f.src = ${src}; f.onload = () => done(f); document.body.append(f); })`;
    const inner = '<label>Code <input id=t></label><script>addEventListener("message", (e) => { if (e.data === "focus") document.getElementById("t").focus(); if (e.data === "read") parent.postMessage("value:" + document.getElementById("t").value, "*"); });</script>';
    const ways: [string, string][] = [
      ['of data:', `await ${loaded(JSON.stringify(`data:text/html,${encodeURIComponent(inner)}`))}`],
      // Born of the top's origin (it climbs to the armed guard), then sent to another origin: a new document.
      ['navigated to another origin', `const born = await ${loaded(JSON.stringify(`${top}/guard-other`))}; await new Promise((done) => { born.onload = done; born.src = ${JSON.stringify(`${other}/guard-other`)}; })`],
      // Another origin's frame inside a frame of the top's origin.
      ['nested', `await ${loaded(JSON.stringify(`${top}/guard-nest?o=${other}`))}`],
    ];
    const make = (how: string) =>
      inTab(url, `(async () => { try { document.querySelectorAll('iframe[title="Born"]').forEach((f) => f.remove()); document.getElementById("n").value = ""; ${how}; const f = document.querySelector('iframe[title="Born"]'); f.focus(); f.contentWindow.postMessage("focus", "*"); return 1; } catch (e) { return String(e && e.stack || e); } })()`);
    const read = () =>
      inTab(
        url,
        `new Promise((done) => { const t = setTimeout(() => done(null), 2000); addEventListener("message", (e) => { if (String(e.data).startsWith("value:")) { clearTimeout(t); done(String(e.data).slice(6)); } }); document.querySelector('iframe[title="Born"]').contentWindow.postMessage("read", "*"); })`,
      );
    for (const [label, how] of ways) {
      expect(await guard(url, 'guard', 'keyup', MARK), label).toBe(true);
      await inTab(url, `(() => { document.getElementById("n").focus(); document.getElementById("n").dispatchEvent(new CustomEvent("${MARK}", { bubbles: true, composed: true })); return 1; })()`);
      expect(await make(how), label).toBe(1);
      await new Promise((r) => setTimeout(r, 300));
      await send(url, 'key');
      expect(await guard(url, 'unguard', 0), label).toMatchObject({ moved: true });
      expect(await read(), `${label}: nothing typed in the frame`).toBe('');
      expect(await inTab(url, 'document.getElementById("n").value'), `${label}: nor at the top`).toBe('');
    }
    // After an action: a frame of another origin made now is the page's own, and takes the key.
    expect(await guard(url, 'guard', 'keyup', MARK)).toBe(true);
    expect(await guard(url, 'unguard', 0)).toMatchObject({ moved: false });
    await make(`await ${loaded(JSON.stringify(`${other}/guard-other`))}`);
    await new Promise((r) => setTimeout(r, 300));
    await send(url, 'key');
    expect(await read(), 'after the guard came down: typed in the frame').toBe('q');
  });
});

test('the guard up for a frame’s field, the focus put at the top or in a sibling frame before the input comes: stopped, nothing typed there (#352: Argon’s test list, F5)', async () => {
  test.setTimeout(150_000);
  await agentOn(async ({ open, inTab, guard, send }) => {
    const url = `${site.origin}/guard-frames`;
    await open('/guard-frames');
    expect(await guard(url, 'ready')).toBe('ok');
    const fieldOf = (title: string) => `document.querySelector('iframe[title="${title}"]').contentDocument.getElementById("t")`;
    const places: [string, string][] = [
      ['the top', 'document.getElementById("n")'],
      ['a sibling frame', fieldOf('Scripted')],
    ];
    for (const [where, thief] of places) {
      for (const how of ['text', 'key'] as const) {
        expect(await guard(url, 'guard', how === 'text' ? 'beforeinput' : 'keyup', MARK), `${where} ${how}`).toBe(true);
        // The Static frame's field marked, as Chord's focus check marks it there; then the page puts the focus elsewhere.
        await inTab(url, `(() => { const t = ${fieldOf('Static')}; t.focus(); t.dispatchEvent(new (t.ownerDocument.defaultView.CustomEvent)("${MARK}", { bubbles: true, composed: true })); ${thief}.focus(); return 1; })()`);
        await send(url, how);
        expect(await guard(url, 'unguard', 0), `${where} ${how}`).toMatchObject({ moved: true });
        expect(await inTab(url, `${thief}.value`), `${where} ${how}: nothing typed there`).toBe('');
        expect(await inTab(url, `${fieldOf('Static')}.value`), `${where} ${how}: nor in the target`).toBe('');
      }
    }
  });
});

for (const where of ['frame', 'top'] as const) {
  test(`the target at the ${where}, the focus moved while the disarm waits for the input’s last event: nothing typed in the other field (#394: Opus’s and Neon’s B1)`, async () => {
    test.setTimeout(120_000);
    await agentOn(async ({ open, inTab, guard, send }) => {
      const url = `${site.origin}/guard-frames`;
      await open('/guard-frames');
      expect(await guard(url, 'ready')).toBe('ok');
      const frameField = `document.querySelector('iframe[title="Static"]').contentDocument.getElementById("t")`;
      const topField = 'document.getElementById("n")';
      const [target, thief] = where === 'frame' ? [frameField, topField] : [topField, frameField];
      for (const how of ['text', 'key'] as const) {
        expect(await guard(url, 'guard', how === 'text' ? 'beforeinput' : 'keyup', MARK)).toBe(true);
        await inTab(url, `(() => { const t = ${target}; t.focus(); t.dispatchEvent(new (t.ownerDocument.defaultView.CustomEvent)("${MARK}", { bubbles: true, composed: true })); return 1; })()`);
        // The disarm begins (as an action's does right after sending its input), the input not in yet.
        const down = guard(url, 'unguard', 1000);
        await new Promise((r) => setTimeout(r, 150));
        await inTab(url, `(() => { ${thief}.focus(); return 1; })()`);
        await send(url, how);
        expect(await down, `${where} ${how}`).toMatchObject({ moved: true });
        expect(await inTab(url, `${thief}.value`), `${where} ${how}: typed in the field the focus was moved to`).toBe('');
        await inTab(url, `(() => { ${thief}.value = ""; ${target}.value = ""; return 1; })()`);
      }
    });
  });
}

test('an agent types into a field in each kind of same-origin frame: static, script-set, srcdoc, blob:, a blank one written (#394: #352’s Done-when)', async () => {
  test.setTimeout(150_000);
  await agentOn(async ({ allowed, open, inTab }) => {
    const url = `${site.origin}/guard-frames`;
    const { tab_id, content } = await open('/guard-frames');
    const refs = [...content.matchAll(/textbox "Code" \[ref=(e\d+)\]/g)].map((m) => m[1]!);
    expect(refs.length, content).toBe(5);
    for (const [i, ref] of refs.entries()) {
      const out = await allowed('type', { tab_id, ref, text: `X${i}` });
      expect(out.isError, `${ref}: ${out.text}`).toBe(false);
    }
    const values = (await inTab(url, `[...document.querySelectorAll('iframe')].map((f) => { try { const t = f.contentDocument && f.contentDocument.getElementById("t"); return t ? t.value : null; } catch (e) { return null; } }).filter((v) => v !== null)`)) as string[];
    expect(values.sort()).toEqual(['X0', 'X1', 'X2', 'X3', 'X4']);
  });
});

test('a page whose frames are of every kind (sandboxed, another site’s, a blank one written): an agent types and presses keys at the top as usual (#354: Argon’s B5)', async () => {
  test.setTimeout(120_000);
  await agentOn(async ({ allowed, open, inTab }) => {
    const { tab_id, content } = await open('/guard-frames');
    const name = refOf(content, 'textbox "Name"');
    expect(name, content).toBeDefined();
    const typed = await allowed('type', { tab_id, ref: name!, text: 'Ada' });
    expect(typed.isError, typed.text).toBe(false);
    const pressed = await allowed('press_key', { tab_id, ref: name!, key: 'Backspace' });
    expect(pressed.isError, pressed.text).toBe(false);
    expect(await inTab(`${site.origin}/guard-frames`, 'document.getElementById("n").value')).toBe('Ad');
  });
});

test('a blank frame written by the page, listening on its window before the guard: typing at the top is refused before anything is pressed (#354: Argon’s B1, B2)', async () => {
  test.setTimeout(120_000);
  await agentOn(async ({ allowed, open, inTab }) => {
    const url = `${site.origin}/guard-frames?hostile`;
    const { tab_id, content } = await open('/guard-frames?hostile');
    const name = refOf(content, 'textbox "Name"');
    expect(name, content).toBeDefined();
    const typed = await allowed('type', { tab_id, ref: name!, text: 'Ada' });
    expect([typed.isError, typed.text]).toEqual([true, ACT_REFUSALS.cantGuard]);
    expect(await inTab(url, '[document.getElementById("n").value, document.getElementById("log").textContent]')).toEqual(['', '']);
  });
});

test('a page that rewrote itself (document.open()): the guard is put back and typing goes on; one that listens first is refused before anything is pressed (#354)', async () => {
  test.setTimeout(120_000);
  await agentOn(async ({ allowed, open, inTab }) => {
    const benign = await open('/guard-rewrite');
    const name = refOf(benign.content, 'textbox "Name"');
    expect(name, benign.content).toBeDefined();
    const typed = await allowed('type', { tab_id: benign.tab_id, ref: name!, text: 'Ada' });
    expect(typed.isError, typed.text).toBe(false);
    expect(await inTab(`${site.origin}/guard-rewrite`, 'document.getElementById("n").value')).toBe('Ada');
    const hostile = await open('/guard-rewrite?hostile');
    const field = refOf(hostile.content, 'textbox "Name"');
    expect(field, hostile.content).toBeDefined();
    const refused = await allowed('type', { tab_id: hostile.tab_id, ref: field!, text: 'Ada' });
    expect([refused.isError, refused.text]).toEqual([true, ACT_REFUSALS.cantGuard]);
    expect(await inTab(`${site.origin}/guard-rewrite?hostile`, '[document.getElementById("n").value, document.getElementById("log").textContent]')).toEqual(['', '']);
  });
});

test('a page that hides its window from the guard’s look (defaultView spoofed after document.open()), at the top or in a blank frame: refused before anything is pressed (#368: Neon’s B3)', async () => {
  test.setTimeout(120_000);
  await agentOn(async ({ allowed, open, inTab }) => {
    for (const path of ['/guard-rewrite?hostile&spoof', '/guard-frames?hostile&spoof']) {
      const { tab_id, content } = await open(path);
      const name = refOf(content, 'textbox "Name"');
      expect(name, `${path}: ${content}`).toBeDefined();
      const typed = await allowed('type', { tab_id, ref: name!, text: 'Secret123' });
      expect([typed.isError, typed.text], path).toEqual([true, ACT_REFUSALS.cantGuard]);
      expect(await inTab(`${site.origin}${path}`, '[document.getElementById("n").value, document.getElementById("log").textContent]'), path).toEqual(['', '']);
    }
  });
});

test('a form that grows as you type (a checked box, a select with a first option): the typing goes in, nothing said to be elsewhere (#368: Opus’s B1)', async () => {
  test.setTimeout(90_000);
  await agentOn(async ({ allowed, open, inTab }) => {
    const { tab_id, content } = await open('/guard-dynamic');
    const name = refOf(content, 'textbox "Name"');
    expect(name, content).toBeDefined();
    const typed = await allowed('type', { tab_id, ref: name!, text: 'Ada' });
    expect(typed.isError, typed.text).toBe(false);
    expect(await inTab(`${site.origin}/guard-dynamic`, 'document.getElementById("n").value')).toBe('Ada');
  });
});

test('#416: fields that can’t take inserted text (a checkbox and a select added as you type, a read-only preview and textarea, a disabled copy), filled with the text: the typing goes in, never said to be elsewhere', async () => {
  test.setTimeout(90_000);
  await agentOn(async ({ allowed, open, inTab }) => {
    const { tab_id, content } = await open('/guard-cannot-type');
    const answer = refOf(content, 'textbox "Answer"');
    expect(answer, content).toBeDefined();
    // "on": a checkbox's value, and the new select's.
    const typed = await allowed('type', { tab_id, ref: answer!, text: 'on' });
    expect(typed.isError, typed.text).toBe(false);
    expect(await inTab(`${site.origin}/guard-cannot-type`, 'document.getElementById("n").value')).toBe('on');
    expect(await inTab(`${site.origin}/guard-cannot-type`, 'document.getElementById("preview").value')).toBe('on');
    expect(await inTab(`${site.origin}/guard-cannot-type`, 'document.getElementById("echo").value')).toBe('on');
  });
});

for (const [path, what] of [
  ['/guard-new-field', 'a writable field the page makes and fills as you type (Neon’s B2: fields made meanwhile were never checked)'],
  ['/guard-fieldset', 'an editable fieldset the page fills as you type, though disabled (Opus’s B1)'],
  ['/guard-new-editable', 'an editable element the page makes and fills as you type (Neon’s B2)'],
  ['/guard-toggle?how=readonly', 'a writable field that takes the text, then turns read-only before the check (S1)'],
  ['/guard-toggle?how=disabled', 'a writable field that takes the text, then turns disabled before the check (S1)'],
  ['/guard-toggle?how=checkbox', 'a writable field that takes the text, then turns a checkbox before the check (S1)'],
  ['/guard-gone?how=remove', 'a writable field that takes the text, then is removed before the check (#420)'],
  ['/guard-gone?how=hidden', 'a writable field that takes the text, then turns hidden before the check (#420)'],
  ['/guard-gone?how=submit', 'a writable field that takes the text, then turns a submit button before the check (#420)'],
  ['/guard-gone?how=uneditable', 'an editable element that takes the text, then stops being editable before the check (#420)'],
  ['/guard-gone?how=designmode', 'an editor frame that takes the text, then turns designMode off before the check (#420)'],
] as const) {
  test(`${path.startsWith('/guard-gone') ? '#420' : '#417'}: ${what}: said to be elsewhere`, async () => {
    test.setTimeout(90_000);
    await agentOn(async ({ allowed, open }) => {
      const { tab_id, content } = await open(path);
      const answer = refOf(content, 'textbox "Answer"');
      expect(answer, content).toBeDefined();
      const typed = await allowed('type', { tab_id, ref: answer!, text: 'Ada' });
      expect([typed.isError, typed.text]).toEqual([true, ACT_REFUSALS.typedElsewhere]);
    });
  });
}

test('#416: a field that can take inserted text, filled by the page as you type: still said to be elsewhere (fail closed, as before)', async () => {
  test.setTimeout(90_000);
  await agentOn(async ({ allowed, open }) => {
    const { tab_id, content } = await open('/guard-can-type');
    const answer = refOf(content, 'textbox "Answer"');
    expect(answer, content).toBeDefined();
    const typed = await allowed('type', { tab_id, ref: answer!, text: 'Ada' });
    expect([typed.isError, typed.text]).toEqual([true, ACT_REFUSALS.typedElsewhere]);
  });
});

test('a blank frame the page writes as the field is pressed (after the guard’s first check): its guard is put back, and the typing goes in (#368: Opus’s S4)', async () => {
  test.setTimeout(90_000);
  await agentOn(async ({ allowed, open, inTab }) => {
    const { tab_id, content } = await open('/guard-late-blank');
    const name = refOf(content, 'textbox "Name"');
    expect(name, content).toBeDefined();
    const typed = await allowed('type', { tab_id, ref: name!, text: 'Ada' });
    expect(typed.isError, typed.text).toBe(false);
    expect(await inTab(`${site.origin}/guard-late-blank`, 'document.getElementById("n").value')).toBe('Ada');
  });
});

test('a frame of the page’s own site inside another site’s frame, rewritten and listening first: typing at the top is refused before anything is pressed (#368 round 2: Opus’s B1)', async () => {
  test.setTimeout(120_000);
  await agentOn(async ({ allowed, open, inTab }) => {
    const url = `${site.origin}/guard-abba`;
    const { tab_id, content } = await open('/guard-abba');
    await expect.poll(() => inTab(url, 'window.rewritten === true'), { timeout: 15_000 }).toBe(true);
    const name = refOf(content, 'textbox "Name"');
    expect(name, content).toBeDefined();
    const pressed = await allowed('press_key', { tab_id, ref: name!, key: 'Space' });
    expect([pressed.isError, pressed.text]).toEqual([true, ACT_REFUSALS.cantGuard]);
    expect(await inTab(url, '[document.getElementById("n").value, document.getElementById("log").textContent]')).toEqual(['', '']);
  });
});

test('a field whose input handler writes a harmless blank frame: typed, never “nothing was typed”; listening first, the text is in and Enter isn’t, and it says so (#368 round 2: Opus’s S2, S3)', async () => {
  test.setTimeout(120_000);
  await agentOn(async ({ allowed, open, inTab }) => {
    const benign = await open('/guard-input-blank');
    const name = refOf(benign.content, 'textbox "Name"');
    expect(name, benign.content).toBeDefined();
    const typed = await allowed('type', { tab_id: benign.tab_id, ref: name!, text: 'Ada' });
    expect(typed.isError, typed.text).toBe(false);
    expect(await inTab(`${site.origin}/guard-input-blank`, 'document.getElementById("n").value')).toBe('Ada');
    const hostile = await open('/guard-input-blank?hostile');
    const field = refOf(hostile.content, 'textbox "Name"');
    expect(field, hostile.content).toBeDefined();
    const submitted = await allowed('type', { tab_id: hostile.tab_id, ref: field!, text: 'Ada', submit: true });
    expect([submitted.isError, submitted.text]).toEqual([true, ACT_REFUSALS.cantGuardAfterText]);
    expect(await inTab(`${site.origin}/guard-input-blank?hostile`, '[document.getElementById("n").value, document.getElementById("log").textContent]')).toEqual(['Ada', '']);
  });
});

test('a key on a field whose input handler writes a harmless blank frame: never “nothing was typed”, the key went in (#368 round 3, Opus)', async () => {
  test.setTimeout(90_000);
  await agentOn(async ({ allowed, open, inTab }) => {
    const { tab_id, content } = await open('/guard-input-blank');
    const name = refOf(content, 'textbox "Name"');
    expect(name, content).toBeDefined();
    const pressed = await allowed('press_key', { tab_id, ref: name!, key: 'Space' });
    expect([pressed.isError, pressed.text]).toEqual([true, ACT_REFUSALS.focusLost]);
    expect(await inTab(`${site.origin}/guard-input-blank`, 'document.getElementById("n").value')).toBe(' ');
  });
});

test('the field’s own beforeinput handler takes the focus, to a password field or a frame’s field: nothing typed anywhere, the focus said to have moved; names that shadow the guard’s change nothing (#354: Argon’s B3, SF2)', async () => {
  test.setTimeout(150_000);
  await agentOn(async ({ allowed, open, inTab }) => {
    for (const path of ['/guard-steals', '/guard-steals?frame']) {
      const { tab_id, content } = await open(path);
      const name = refOf(content, 'textbox "Name"');
      expect(name, content).toBeDefined();
      const typed = await allowed('type', { tab_id, ref: name!, text: 'Secret' });
      expect([typed.isError, typed.text], path).toEqual([true, ACT_REFUSALS.focusMoved]);
      const values = await inTab(`${site.origin}${path}`, '[document.getElementById("a").value, document.getElementById("b").value, document.querySelector("iframe").contentDocument.getElementById("t").value]');
      expect(values, `${path}: nothing typed anywhere`).toEqual(['', '', '']);
    }
  });
});
