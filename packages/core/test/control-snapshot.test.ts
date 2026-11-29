import { describe, expect, it } from 'vitest';
import {
  agentToolList,
  agentTools,
  agentToolsVersion,
  ASSISTANT_READ_MAX,
  ASSISTANT_TOOLS,
  assistantTools,
  cleanSnapshotRead,
  ElementRefs,
  FIND_MAX,
  FIND_NEAREST,
  refsInRange,
  snapshotDiffShown,
  snapshotRange,
  isActionTool,
  isNeverOffered,
  SNAPSHOT_KEPT,
  snapshotDiff,
  snapshotLines,
  ROWS_COLLAPSE,
  ROWS_SHOWN,
  readNeedsApproval,
  SNAPSHOT_MAX_REFS,
  SNAPSHOT_SCAN,
  snapshotKeys,
  snapshotNote,
  snapshotOutline,
  snapshotResult,
  type SnapshotNode,
  type SnapshotRead,
} from '../src';

describe('Element refs (S18 M2b): per tab, never reused, good only from the latest snapshot of the same page', () => {
  it('issues e1… in order, one per element, and resolves each to its key on that page', () => {
    const refs = new ElementRefs();
    const issued = refs.issue('p1', 'tokA', [4, 7, 4, 9]);
    expect([...issued]).toEqual([
      [4, 'e1'],
      [7, 'e2'],
      [9, 'e3'],
    ]);
    expect(refs.resolve('e2', 'p1')).toEqual({ ok: true, token: 'tokA', key: 7 });
  });

  it('an earlier snapshot’s refs are stale once the agent takes another, never another element; numbers go on', () => {
    const refs = new ElementRefs();
    refs.issue('p1', 'tokA', [0, 1]);
    const second = refs.issue('p1', 'tokB', [0, 1]);
    expect([...second.values()]).toEqual(['e3', 'e4']);
    // [ref, the page it's asked on, what it resolves to]
    const table: [unknown, string, ReturnType<ElementRefs['resolve']>][] = [
      ['e1', 'p1', { ok: false, why: 'stale' }],
      ['e2', 'p1', { ok: false, why: 'stale' }],
      ['e3', 'p1', { ok: true, token: 'tokB', key: 0 }],
      // The page moved on: every ref is stale.
      ['e3', 'p2', { ok: false, why: 'stale' }],
      // Never made, or not a ref at all.
      ['e5', 'p1', { ok: false, why: 'unknown' }],
      ['e0', 'p1', { ok: false, why: 'unknown' }],
      ['E3', 'p1', { ok: false, why: 'unknown' }],
      ['e3 ', 'p1', { ok: false, why: 'unknown' }],
      ['a1', 'p1', { ok: false, why: 'unknown' }],
      [3, 'p1', { ok: false, why: 'unknown' }],
      [null, 'p1', { ok: false, why: 'unknown' }],
      ['e99999999999', 'p1', { ok: false, why: 'unknown' }],
    ];
    for (const [ref, page, want] of table) expect(refs.resolve(ref, page), `${String(ref)} on ${page}`).toEqual(want);
  });

  it('refs issued against no page (it moved on during the read) are never good; forget makes all stale', () => {
    const refs = new ElementRefs();
    refs.issue('', 'tok', [0]);
    expect(refs.resolve('e1', '')).toEqual({ ok: false, why: 'stale' });
    refs.issue('p1', 'tok2', [0]);
    refs.forget();
    expect(refs.resolve('e2', 'p1')).toEqual({ ok: false, why: 'stale' });
  });

  it('keeps the latest outline for its later ranges, only while it’s that page’s and its refs are the latest', () => {
    const refs = new ElementRefs();
    const outline = { pageId: 'p1', retrievedAt: 1, url: 'https://x.example/', title: 'X', text: '- link "A" [ref=e1]', refs: 1 };
    refs.issue('p1', 't', [0]);
    refs.remember(outline);
    expect(refs.outline('p1')).toBe(outline);
    expect(refs.outline('p2')).toBeNull();
    expect(refs.outline('')).toBeNull();
    // A page that moved on during the read: its outline is never served again.
    refs.issue('', 't2', [0]);
    refs.remember({ ...outline, pageId: '' });
    expect(refs.outline('')).toBeNull();
    refs.issue('p1', 't3', [0]);
    refs.remember(outline);
    refs.forget();
    expect(refs.outline('p1')).toBeNull();
  });

  it('each tab counts its own', () => {
    const a = new ElementRefs();
    const b = new ElementRefs();
    a.issue('p1', 't', [0, 1]);
    expect([...b.issue('p9', 't', [0]).values()]).toEqual(['e1']);
  });
});

const field = (over: Partial<NonNullable<SnapshotNode['field']>> = {}) => ({ type: 'text', autocomplete: '', name: '', id: '', label: '', placeholder: '', ...over });

describe('The outline', () => {
  const read: SnapshotRead = {
    url: 'https://shop.example/orders',
    title: 'Your orders',
    cut: {},
    nodes: [
      { depth: 0, role: 'banner', name: '' },
      { depth: 1, role: 'link', name: 'Home', key: 0 },
      { depth: 1, role: 'searchbox', name: 'Search orders', key: 1, states: ['filled'], field: field({ type: 'search' }) },
      { depth: 0, role: 'main', name: '' },
      { depth: 1, role: 'heading', name: 'Your orders', level: 1 },
      { depth: 1, role: 'text', name: 'Returns are free within 30 days.' },
      { depth: 1, role: 'button', name: 'Start a return', key: 2 },
      { depth: 1, role: 'checkbox', name: 'Gift receipt', key: 3, states: ['checked', 'required'] },
      { depth: 1, role: 'combobox', name: 'Shipping', key: 4, choice: 'Express' },
      // Never a ref, whatever the page says: a password, a one-time code, a card number.
      { depth: 1, role: 'textbox', name: 'Password', key: 5, states: ['empty'], field: field({ type: 'password' }) },
      { depth: 1, role: 'textbox', name: 'Code', key: 6, states: ['filled'], field: field({ autocomplete: 'one-time-code' }) },
      { depth: 1, role: 'textbox', name: 'Card number', key: 7, field: field({ autocomplete: 'cc-number' }) },
      // A page's odd role, state or name: kept to what an outline can say.
      { depth: 1, role: 'Button<script>', name: 'Odd', key: 8, states: ['focused', 'disabled', 'x]'] },
      { depth: 1, role: 'text', name: '' },
      { depth: 1, role: 'link', name: 'Tag\u{E0041}s\u200Bhidden', key: 9 },
      // Review 1 of #104: a rich-text field described as one (a card number in a contenteditable), and a select whose
      // choice is a card's expiry month: no ref, no choice.
      { depth: 1, role: 'textbox', name: 'Card number', key: 10, states: ['filled'], field: field({ label: 'Card number' }) },
      { depth: 1, role: 'combobox', name: 'Expires', key: 11, choice: '07', field: field({ type: 'select-one', autocomplete: 'cc-exp-month' }) },
    ],
  };
  const table = new ElementRefs();
  const refs = table.issue('p1', 't', snapshotKeys(read));

  it('is Playwright MCP’s indented form, refs only on what may be acted on, states never values', () => {
    const { text, refs: count } = snapshotOutline(read, refs);
    expect(text.split('\n')).toEqual([
      '- banner',
      '  - link "Home" [ref=e1]',
      '  - searchbox "Search orders" [ref=e2] [filled]',
      '- main',
      '  - heading "Your orders" [level=1]',
      '  - text: "Returns are free within 30 days."',
      '  - button "Start a return" [ref=e3]',
      '  - checkbox "Gift receipt" [ref=e4] [checked] [required]',
      '  - combobox "Shipping" [ref=e5] [choice="Express"]',
      '  - textbox "Password" [password: the user signs in]',
      '  - textbox "Code" [one-time code: the user types it]',
      '  - textbox "Card number" [payment detail: the user fills it]',
      '  - generic "Odd" [ref=e6] [disabled]',
      '  - link "Tagshidden" [ref=e7]',
      '  - textbox "Card number" [payment detail: the user fills it]',
      '  - combobox "Expires" [payment detail: the user fills it]',
    ]);
    expect(count).toBe(7);
    // A sensitive field never gets a ref at all: none to show, none to guess (the agents.spec journey found e17 used up).
    expect(snapshotKeys(read)).toEqual([0, 1, 2, 3, 4, 8, 9]);
    expect([...refs.values()]).toEqual(['e1', 'e2', 'e3', 'e4', 'e5', 'e6', 'e7']);
    expect(table.resolve('e8', 'p1')).toEqual({ ok: false, why: 'unknown' });
  });

  it('cuts long names, and says what a cut snapshot left out', () => {
    const long = snapshotOutline({ ...read, nodes: [{ depth: 0, role: 'text', name: 'x'.repeat(500) }] }, new Map());
    expect(long.text).toBe(`- text: "${'x'.repeat(119)}…"`);
    expect(snapshotNote({})).toBeUndefined();
    expect(snapshotNote({ time: true })).toBe('The page is too big to read whole in one snapshot: this is its start.');
    expect(snapshotNote({ elements: true, refs: true })).toBe(`The page is too big to read whole in one snapshot: this is its start. Only the first ${SNAPSHOT_MAX_REFS} elements that can be acted on have refs.`);
  });
});

describe('The result', () => {
  const outline = Array.from({ length: 4000 }, (_, i) => `- link "Item ${i}" [ref=e${i + 1}]`).join('\n');

  it('is untrusted JSON with provenance and ranges that start and end at a line', () => {
    const first = JSON.parse(snapshotResult({ ref: 'a1', url: 'https://shop.example/x?q=1', title: 'Shop', outline, refs: 4000, retrievedAt: 0, pageId: 'p3', note: 'Cut.' })) as Record<string, unknown> & { range: { start: number; end: number; total: number }; content: string };
    expect(first).toMatchObject({ source: 'web_snapshot', tab_id: 'a1', page_id: 'p3', origin: 'https://shop.example', trust: 'untrusted', refs: 4000, note: 'Cut.' });
    expect(first.range.start).toBe(0);
    expect(first.range.end).toBeLessThanOrEqual(ASSISTANT_READ_MAX);
    expect(first.content.endsWith('\n')).toBe(true);
    // Asked to go on from the middle of a line: it starts at that line.
    const next = JSON.parse(snapshotResult({ ref: 'a1', url: 'x', title: '', outline, refs: 4000, retrievedAt: 0, start: first.range.end + 5 })) as { range: { start: number }; content: string; origin: string };
    expect(next.range.start).toBe(first.range.end);
    expect(next.content.startsWith('- link')).toBe(true);
    expect(next.origin).toBe('');
    // At or past the end: empty, never the last line again.
    for (const start of [outline.length, outline.length + 50]) {
      const past = JSON.parse(snapshotResult({ ref: 'a1', url: 'x', title: '', outline, refs: 4000, retrievedAt: 0, start })) as { range: { start: number; end: number }; content: string };
      expect(past).toMatchObject({ range: { start: outline.length, end: outline.length }, content: '' });
    }
  });
});

describe('The page script’s answer, cleaned', () => {
  it('keeps nodes as they can be, and keys once each, at most SNAPSHOT_MAX_REFS', () => {
    const nodes = [
      { depth: 0, role: 'link', name: 'A', key: 0 },
      { depth: 0, role: 'link', name: 'B', key: 0 },
      { depth: 0, role: 'link', name: 'C', key: -1 },
      { depth: 0, role: 'link', name: 'D', key: 1.5 },
      { depth: 'x', role: 'link' },
      { role: 'link' },
      null,
      { depth: 1, role: 'textbox', name: 5, key: 2, states: ['filled', 3], field: { type: 'password', label: 7 } },
      ...Array.from({ length: SNAPSHOT_MAX_REFS + 5 }, (_, i) => ({ depth: 0, role: 'button', name: '', key: 10 + i })),
    ];
    const read = cleanSnapshotRead({ url: 'https://x.example/', title: 9, nodes, cut: { time: true, refs: 'yes' } })!;
    expect(read.title).toBe('');
    expect(read.cut).toEqual({ time: true });
    expect(read.nodes.slice(0, 5)).toEqual([
      { depth: 0, role: 'link', name: 'A', key: 0 },
      { depth: 0, role: 'link', name: 'B' },
      { depth: 0, role: 'link', name: 'C' },
      { depth: 0, role: 'link', name: 'D' },
      { depth: 1, role: 'textbox', name: '', key: 2, states: ['filled'], field: { type: 'password', autocomplete: '', name: '', id: '', label: '', placeholder: '' } },
    ]);
    expect(read.nodes.filter((n) => n.key !== undefined)).toHaveLength(SNAPSHOT_MAX_REFS);
    // No more nodes than the script ever looks at, whatever an answer holds (review 1 of #104).
    const flood = cleanSnapshotRead({ url: 'https://x.example/', nodes: Array.from({ length: SNAPSHOT_SCAN * 3 }, () => ({ depth: 0, role: 'text', name: 'x' })) })!;
    expect(flood.nodes).toHaveLength(SNAPSHOT_SCAN);
    for (const bad of [null, 'x', {}, { url: 1, nodes: [] }, { url: 'x', nodes: 'no' }]) expect(cleanSnapshotRead(bad)).toBeNull();
  });
});

describe('Which builds and front doors offer snapshot', () => {
  it('only a build with M2: the assistant’s and outside agents’ lists, and their fingerprint', () => {
    expect(assistantTools(false)).toBe(ASSISTANT_TOOLS);
    expect(assistantTools(true).map((t) => t.name)).toContain('snapshot');
    expect(agentTools(false).map((t) => t.name)).not.toContain('snapshot');
    expect(agentToolList(true).find((t) => t.name === 'snapshot')).toMatchObject({ annotations: { readOnlyHint: true, openWorldHint: true }, inputSchema: { required: ['tab_id'] } });
    expect(agentToolsVersion(agentToolList(true))).not.toBe(agentToolsVersion(agentToolList(false)));
    expect(isActionTool('snapshot')).toBe(true);
    expect(isActionTool('read_tab')).toBe(false);
    expect(isNeverOffered('snapshot')).toBe(false);
    // wait_for is outside agents' alone (Neon's round 1 of M2g-1, B-4): never the assistant's, acting or not.
    expect(assistantTools(true, true).map((t) => t.name)).not.toContain('wait_for');
    expect(assistantTools(true, false).map((t) => t.name)).not.toContain('wait_for');
    expect(agentTools(true).map((t) => t.name)).toContain('wait_for');
  });

  it('asks like read_tab: under This chord, for a tab in another chord', () => {
    expect(readNeedsApproval({ scope: 'chord', attached: false, sameChord: false, tool: 'snapshot', granted: false })).toBe(true);
    expect(readNeedsApproval({ scope: 'chord', attached: false, sameChord: true, tool: 'snapshot', granted: false })).toBe(false);
  });
});

describe('the outline, for as few tokens (the owner, 2026-11-24)', () => {
  /** A list of `rows` rows, each a link, a note and a button; every link and button with a key. */
  const list = (rows: number) => {
    const nodes: SnapshotRead['nodes'] = [{ depth: 0, role: 'main', name: '' }, { depth: 1, role: 'heading', name: 'Rows', level: 1 }, { depth: 1, role: 'list', name: '' }];
    let key = 0;
    for (let i = 0; i < rows; i++) {
      nodes.push({ depth: 2, role: 'listitem', name: '' }, { depth: 3, role: 'link', name: `Row ${i}`, key: key++ }, { depth: 3, role: 'text', name: `Note ${i}` }, { depth: 3, role: 'button', name: `Act ${i}`, key: key++ });
    }
    nodes.push({ depth: 1, role: 'button', name: 'Load more', key });
    return { url: 'https://rows.test/', title: 'Rows', nodes, cut: {} } as SnapshotRead;
  };
  const refsOf = (read: SnapshotRead) => new ElementRefs().issue('p1', 't', snapshotKeys(read));

  it('a run of more than ROWS_COLLAPSE rows alike shows its first ROWS_SHOWN, says how many more, and goes on after it', () => {
    const read = list(300);
    const outline = snapshotOutline(read, refsOf(read));
    const lines = outline.text.split('\n');
    expect(lines.filter((l) => l.trim().startsWith('- listitem'))).toHaveLength(ROWS_SHOWN);
    expect(lines).toContain('    - … 295 more listitem like these (call snapshot with find to see one by its name)');
    // What follows the run is there, with its ref.
    expect(outline.text).toMatch(/- button "Load more" \[ref=e\d+\]$/);
    expect(outline.collapsed).toBe(295);
    // A short list is whole.
    const short = list(ROWS_COLLAPSE);
    expect(snapshotOutline(short, refsOf(short)).text.split('\n').filter((l) => l.trim().startsWith('- listitem'))).toHaveLength(ROWS_COLLAPSE);
  });

  it('a row whose state differs (a checked one, a disabled one) is never hidden in a run of rows alike (round 1 of #145)', () => {
    const read = list(300);
    // Row 200's button is checked: its own row, shown, so the agent sees it.
    const at = read.nodes.findIndex((n) => n.name === 'Act 200');
    read.nodes[at] = { ...read.nodes[at]!, states: ['checked'] };
    const text = snapshotOutline(read, refsOf(read)).text;
    expect(text).toContain('button "Act 200"');
  });

  it('find: only what has the text in its name (any case), with what it’s in, and its ref good', () => {
    const read = list(300);
    const issued = refsOf(read);
    const outline = snapshotOutline(read, issued, { find: 'act 150' });
    expect(outline.text).toBe(['- main', '  - list', '    - listitem', `      - button "Act 150" [ref=${issued.get(301)}]`].join('\n'));
    expect(outline.refs).toBe(1);
  });
});

describe('the outline without the page’s text: snapshot’s text: false (S18 M2g-2 slice 3b, #205)', () => {
  const read = (nodes: SnapshotRead['nodes']): SnapshotRead => ({ url: 'https://pages.test/', title: 'Page', nodes, cut: {} });
  const prose = (depth: number, n: number) => Array.from({ length: n }, (_, i) => ({ depth, role: 'text', name: `Paragraph ${i}: ${'words of the page '.repeat(10)}` }));
  // [the page, its nodes]
  const pages: [string, SnapshotRead][] = [
    ['an article: headings, a region, a link in its text', read([{ depth: 0, role: 'main', name: '' }, { depth: 1, role: 'heading', name: 'The story', level: 1 }, ...prose(1, 3), { depth: 1, role: 'region', name: 'Aside' }, { depth: 2, role: 'heading', name: 'More', level: 2 }, ...prose(2, 2), { depth: 2, role: 'link', name: 'Read on', key: 0, sid: 1 }])],
    ['a form: fields, a password field, a button, a hint', read([{ depth: 0, role: 'form', name: 'Sign up' }, { depth: 1, role: 'textbox', name: 'Email', key: 0, sid: 1, field: field({ type: 'email', label: 'Email' }) }, { depth: 1, role: 'text', name: 'We never share it.' }, { depth: 1, role: 'textbox', name: 'Password', key: 1, sid: 2, field: field({ type: 'password', label: 'Password' }) }, { depth: 1, role: 'button', name: 'Create account', key: 2, sid: 3 }])],
    ['a list of 300 rows, each with a note', read([{ depth: 0, role: 'list', name: '' }, ...Array.from({ length: 300 }, (_, i) => [{ depth: 1, role: 'listitem', name: '' }, { depth: 2, role: 'link', name: `Row ${i}`, key: i, sid: i + 1 }, { depth: 2, role: 'text', name: `Note ${i}` }]).flat()])],
    ['twenty paragraphs in a row, then a button', read([{ depth: 0, role: 'main', name: '' }, ...prose(1, 20), { depth: 1, role: 'button', name: 'Next', key: 0, sid: 1 }])],
    ['nothing but text', read(prose(0, 4))],
    // The 50-section page as the page script gives it: a heading and its paragraph, side by side, fifty times. Without
    // the text, the headings are never a run of rows alike to collapse.
    ['fifty sections, a heading and its paragraph each', read([{ depth: 0, role: 'main', name: '' }, { depth: 1, role: 'heading', name: 'Fifty sections', level: 1 }, ...Array.from({ length: 50 }, (_, i) => [{ depth: 1, role: 'heading', name: `Section ${i + 1}`, level: 2 }, ...prose(1, 1)]).flat()])],
  ];
  /** The full outline's lines less its text runs (and a run of them said in one line). */
  const lessText = (text: string) => text.split('\n').filter((l) => !/^\s*- text:/.test(l) && !/^\s*- … \d+ more lines like these/.test(l)).join('\n');

  it.each(pages)('%s: every line of the full outline but its text, with the same refs', (_page, page) => {
    const refs = new ElementRefs().issue('p1', 't', snapshotKeys(page), new Map(page.nodes.filter((n) => n.key !== undefined).map((n) => [n.key!, n.sid!])));
    const full = snapshotOutline(page, refs);
    const outline = snapshotOutline(page, refs, { text: false });
    expect(outline.text).toBe(lessText(full.text));
    expect(outline.text).not.toMatch(/- text:/);
    expect(outline.refs).toBe(full.refs);
  });

  it('ElementRefs keeps an outline without text in its own slot: only for its page, never a baseline, gone with the page or a full snapshot (round 2 of #247, Fable’s S2 d)', () => {
    const outline = (pageId: string) => ({ pageId, retrievedAt: 1, url: 'https://pages.test/', title: 'Page', text: '- button "Go" [ref=e1]', refs: 1, lines: new Map([['s1', '- button "Go"']]) });
    const refs = new ElementRefs();
    refs.issue('p1', 't1', [0], new Map([[0, 1]]));
    refs.rememberTextless(outline('p1'));
    // Its page only, and never with lines (no baseline).
    expect(refs.textlessOutline('p1')).toMatchObject({ text: '- button "Go" [ref=e1]' });
    expect(refs.textlessOutline('p1')!.lines).toBeUndefined();
    expect(refs.textlessOutline('p2')).toBeNull();
    // The current guard: refs of another page now, so the slot isn't this page's latest.
    refs.issue('p2', 't2', [0], new Map([[0, 1]]));
    expect(refs.textlessOutline('p1')).toBeNull();
    // A full snapshot clears it.
    refs.issue('p2', 't3', [0], new Map([[0, 1]]));
    refs.rememberTextless(outline('p2'));
    refs.remember(outline('p2'));
    expect(refs.textlessOutline('p2')).toBeNull();
    // forget() clears it.
    refs.rememberTextless(outline('p2'));
    refs.forget();
    // (Its current put back, so the slot's own clearing is what's tested, not the current guard.)
    (refs as unknown as { current: unknown }).current = { pageId: 'p2', token: 't3', keys: new Map(), pinned: true };
    expect(refs.textlessOutline('p2')).toBeNull();
    // The refs reset (numbers run out on a new page) clears it.
    const full = new ElementRefs();
    full.issue('p3', 't4', [0], new Map([[0, 1]]));
    full.rememberTextless(outline('p3'));
    (full as unknown as { next: number }).next = 999_999_000;
    full.issue('p4', 't5', [0, 1], new Map([[0, 1], [1, 2]]));
    (full as unknown as { current: unknown }).current = { pageId: 'p3', token: 't4', keys: new Map(), pinned: true };
    expect(full.textlessOutline('p3')).toBeNull();
    // Issues are counted (a diff gives way to any meanwhile).
    expect(full.issues).toBe(2);
  });

  it('a password field keeps its line and no ref; find looks only at what it shows', () => {
    const [, form] = pages[1]!;
    const refs = new ElementRefs().issue('p1', 't', snapshotKeys(form));
    expect(snapshotOutline(form, refs, { text: false }).text).toContain('- textbox "Password" [password: the user signs in]');
    // A text run's words aren't found; an element's are.
    expect(snapshotOutline(form, refs, { text: false, find: 'never share' }).text).toBe('');
    expect(snapshotOutline(form, refs, { text: false, find: 'create' }).text).toMatch(/^- form "Sign up"\n {2}- button "Create account" \[ref=e\d+\]$/);
  });
});

describe('parts of a page by their container refs (S18 M2g-2, #207)', () => {
  const page = (rows = 3): SnapshotRead => ({
    url: 'https://pages.test/',
    title: 'Page',
    nodes: [
      { depth: 0, role: 'main', name: '', sid: 1, box: 0 },
      { depth: 1, role: 'region', name: 'Orders', sid: 2, box: 1 },
      { depth: 2, role: 'button', name: 'Cancel', key: 0, sid: 3 },
      { depth: 1, role: 'list', name: '', sid: 4 },
      ...Array.from({ length: rows }, (_, i) => [{ depth: 2, role: 'listitem', name: '', sid: 100 + 2 * i }, { depth: 3, role: 'article', name: `Story ${i}`, sid: 101 + 2 * i, box: 2 + i }]).flat(),
    ],
    cut: {},
  });
  const boxSids = (read: SnapshotRead) => new Map(read.nodes.filter((n) => n.box !== undefined).map((n) => [n.box!, n.sid!]));
  /** A page's refs as a snapshot issues them: its elements', then its parts'. */
  const issued = (read: SnapshotRead, refs = new ElementRefs(), pageId = 'p1') => {
    const keys = refs.issue(pageId, 't', snapshotKeys(read), new Map(read.nodes.filter((n) => n.key !== undefined).map((n) => [n.key!, n.sid!])));
    return { refs, keys, boxes: refs.boxRefsFor(pageId, boxSids(read)) };
  };

  it('a c ref on each container line shown, numbered as element refs are; none without the scope’s parts, and never on an element', () => {
    const read = page();
    const { keys, boxes } = issued(read);
    const outline = snapshotOutline(read, keys, { boxes });
    expect(outline.text).toContain('- main [ref=c1]');
    expect(outline.text).toContain('  - region "Orders" [ref=c2]');
    expect(outline.text).toMatch(/- button "Cancel" \[ref=e3\]$/m);
    expect([...outline.boxes!.keys()]).toEqual(['c1', 'c2', 'c101', 'c103', 'c105']);
    // Without the scope's parts: no c refs at all.
    const plain = snapshotOutline(read, keys);
    expect(plain.text).not.toMatch(/ref=c/);
    expect(plain.boxes).toBeUndefined();
  });

  it('another page’s parts never take a ref the tab had: a c ref from the page before never names one of this page (round 1 of #260)', () => {
    const read = page();
    const first = issued(read);
    // The tab goes to another document; its page's own ids start over, the same numbers.
    const second = issued(read, first.refs, 'p2');
    const before = new Set(first.boxes.values());
    for (const ref of second.boxes.values()) expect(before.has(ref), ref).toBe(false);
    // Nor an element ref's number of the page before.
    for (const ref of second.boxes.values()) expect([...first.keys.values()]).not.toContain(`e${ref.slice(1)}`);
  });

  it('only the lines shown give c refs: a collapsed run’s parts, and those a find doesn’t show, aren’t in the table', () => {
    const read = page(20);
    const { keys, boxes } = issued(read);
    const outline = snapshotOutline(read, keys, { boxes });
    // Five rows of twenty shown: their five articles' refs, never the fifteen collapsed.
    expect([...outline.boxes!.keys()].filter((r) => Number(r.slice(1)) > 100)).toHaveLength(5);
    expect(outline.boxes!.has('c139')).toBe(false);
    const found = snapshotOutline(read, keys, { boxes, find: 'Story 19' });
    expect([...found.boxes!.keys()]).toEqual(['c1', 'c139']);
  });

  it('the page script’s box is kept only with a page id, once, as a whole number', () => {
    const clean = cleanSnapshotRead({ url: 'https://pages.test/', title: '', cut: {}, nodes: [{ depth: 0, role: 'region', name: 'A', sid: 5, box: 0 }, { depth: 0, role: 'region', name: 'B', sid: 6, box: 0 }, { depth: 0, role: 'region', name: 'C', box: 1 }, { depth: 0, role: 'region', name: 'D', sid: 7, box: 1.5 }] })!;
    expect(clean.nodes.map((n) => n.box)).toEqual([0, undefined, undefined, undefined]);
  });

  it('ElementRefs keeps them in their own table: never an element ref, gone with the page, a stale ref for another page', () => {
    const refs = new ElementRefs();
    refs.issue('p1', 't1', [0], new Map([[0, 3]]));
    refs.issueBoxes('p1', 't1', new Map([['c2', { box: 1 }]]));
    expect(refs.resolveBox('c2', 'p1')).toEqual({ ok: true, token: 't1', box: 1 });
    // Another page now: stale; a ref never shown, or not a c ref: unknown.
    expect(refs.resolveBox('c2', 'p2')).toEqual({ ok: false, why: 'stale' });
    expect(refs.resolveBox('c9', 'p1')).toEqual({ ok: false, why: 'unknown' });
    expect(refs.resolveBox('e3', 'p1')).toEqual({ ok: false, why: 'unknown' });
    // Never an element's: a c ref isn't one, and the element's stays its own.
    expect(refs.resolve('c2', 'p1')).toEqual({ ok: false, why: 'unknown' });
    expect(refs.resolve('e3', 'p1')).toMatchObject({ ok: true, key: 0 });
    // A later outline's replace them; forget() takes them.
    refs.issueBoxes('p1', 't2', new Map([['c4', { box: 0 }]]));
    expect(refs.resolveBox('c2', 'p1')).toEqual({ ok: false, why: 'unknown' });
    refs.forget();
    expect(refs.resolveBox('c4', 'p1')).toEqual({ ok: false, why: 'unknown' });
  });
});

describe('find, flat: up to 20 matches with their items, the nearest names when none (S18 M2g-2, #208)', () => {
  /** 300 orders, each a row "Order N" with View and Cancel; then a Help link. */
  const orders = (n = 300): SnapshotRead => ({
    url: 'https://shop.test/',
    title: 'Orders',
    nodes: [
      { depth: 0, role: 'table', name: 'Orders' },
      ...Array.from({ length: n }, (_, i) => [
        { depth: 1, role: 'row', name: `Order ${i + 1}`, sid: 1000 + 3 * i },
        { depth: 2, role: 'button', name: 'View', key: 2 * i, sid: 1001 + 3 * i },
        { depth: 2, role: 'button', name: 'Cancel', key: 2 * i + 1, sid: 1002 + 3 * i },
      ]).flat(),
      { depth: 0, role: 'link', name: 'Help with returns', key: 2 * n, sid: 9000 },
    ],
    cut: {},
  });
  const keyed = (read: SnapshotRead) => new ElementRefs().issue('p1', 't', snapshotKeys(read), new Map(read.nodes.filter((n) => n.key !== undefined).map((n) => [n.key!, n.sid!])));

  it('a broad find: 20 lines, each flat with the item it’s in, then how many more and how to narrow it', () => {
    const read = orders();
    const out = snapshotOutline(read, keyed(read), { find: 'Cancel', flat: true });
    const lines = out.text.split('\n');
    expect(out.matched).toBe(300);
    expect(lines).toHaveLength(FIND_MAX + 1);
    expect(lines[0]).toMatch(/^- button "Cancel" \[ref=e\d+\] \(in row "Order 1"\)$/);
    expect(lines.slice(0, FIND_MAX).every((l) => !l.startsWith('  '))).toBe(true);
    expect(lines[FIND_MAX]).toBe('- … 280 more matches: make find narrower (an item’s words help: Cancel 150)');
    expect(out.refs).toBe(FIND_MAX);
  });

  it('a frame is where a find stops looking for the item: a button in a frame is “in iframe”, never the region outside it (#320’s NN2)', () => {
    const read = { url: 'https://shop.test/', title: 'Shop', nodes: [
      { depth: 0, role: 'region', name: 'Account' },
      { depth: 1, role: 'iframe', name: 'Payment' },
      { depth: 2, role: 'button', name: 'Pay now', key: 0 },
    ] } as unknown as Parameters<typeof snapshotOutline>[0];
    const out = snapshotOutline(read, keyed(read), { find: 'Pay now', flat: true });
    // The frame first, then the item it's in (#351, Fable's S2): never the region alone.
    expect(out.text).toMatch(/^- button "Pay now" \[ref=e\d+\] \(in iframe "Payment", in region "Account"\)$/);
  });

  it('a button in a frame is found by its frame’s item’s words, and twin frames in two items are told apart (#351: Fable’s S2)', () => {
    const read = { url: 'https://shop.test/', title: 'Shop', nodes: [
      { depth: 0, role: 'list', name: '' },
      { depth: 1, role: 'listitem', name: 'Linen shirt' },
      { depth: 2, role: 'iframe', name: 'Buy box' },
      { depth: 3, role: 'button', name: 'Buy', key: 0 },
      { depth: 1, role: 'listitem', name: 'Wool coat' },
      { depth: 2, role: 'iframe', name: 'Buy box' },
      { depth: 3, role: 'button', name: 'Buy', key: 1 },
    ] } as unknown as Parameters<typeof snapshotOutline>[0];
    const shirt = snapshotOutline(read, keyed(read), { find: 'Buy shirt', flat: true });
    // The shirt's button, with its ref (the frame's own line matches too: its name has Buy); never the coat's.
    expect(shirt.text).toMatch(/^- button "Buy" \[ref=e\d+\] \(in iframe "Buy box", in listitem "Linen shirt"\)$/m);
    expect(shirt.text).not.toContain('Wool coat');
    const both = snapshotOutline(read, keyed(read), { find: 'Buy', flat: true }).text.split('\n').filter((l) => l.startsWith('- button'));
    expect(both).toEqual([expect.stringContaining('in listitem "Linen shirt"'), expect.stringContaining('in listitem "Wool coat"')]);
  });

  it('a button in a frame with no name says it’s in a frame (#351: Fable’s S2)', () => {
    const read = { url: 'https://shop.test/', title: 'Shop', nodes: [
      { depth: 0, role: 'iframe', name: '' },
      { depth: 1, role: 'button', name: 'Claim', key: 0 },
    ] } as unknown as Parameters<typeof snapshotOutline>[0];
    const out = snapshotOutline(read, keyed(read), { find: 'Claim', flat: true });
    expect(out.text).toMatch(/^- button "Claim" \[ref=e\d+\] \(in a frame\)$/);
  });

  it('an item’s words narrow it: every word in the name or its item’s', () => {
    const read = orders();
    const out = snapshotOutline(read, keyed(read), { find: 'Cancel 150', flat: true });
    expect(out.text).toMatch(/^- button "Cancel" \[ref=e\d+\] \(in row "Order 150"\)$/);
    expect(out.matched).toBe(1);
    // The item alone finds it and what's in it.
    const row = snapshotOutline(read, keyed(read), { find: 'order 150', flat: true });
    expect(row.text.split('\n')).toEqual([expect.stringMatching(/^- row "Order 150"$/), expect.stringMatching(/^- button "View" .*\(in row "Order 150"\)$/), expect.stringMatching(/^- button "Cancel" .*\(in row "Order 150"\)$/)]);
  });

  it('nothing matches: the nearest names by words in common, stop-words left out, at most 5; none near, nothing', () => {
    const read = orders(3);
    const near = snapshotOutline(read, keyed(read), { find: 'the returns policy', flat: true });
    expect(near).toMatchObject({ matched: 0, nearest: true });
    expect(near.text).toMatch(/^- link "Help with returns" \[ref=e\d+\]$/);
    // Only stop-words in common: nothing near.
    const none = snapshotOutline(read, keyed(read), { find: 'the of with', flat: true });
    expect(none).toMatchObject({ text: '', matched: 0 });
    expect(none.nearest).toBeUndefined();
    // At most FIND_NEAREST.
    const many = snapshotOutline(orders(20), keyed(orders(20)), { find: 'order refund', flat: true });
    expect(many.text.split('\n')).toHaveLength(FIND_NEAREST);
  });

  it('without the page’s text, a text run never matches', () => {
    const read: SnapshotRead = { url: 'https://p.test/', title: '', cut: {}, nodes: [{ depth: 0, role: 'text', name: 'Cancel anytime' }, { depth: 0, role: 'button', name: 'Cancel', key: 0, sid: 1 }] };
    const out = snapshotOutline(read, keyed(read), { find: 'cancel', flat: true, text: false });
    expect(out.text).toMatch(/^- button "Cancel" \[ref=e\d+\]$/);
    expect(out.matched).toBe(1);
  });
});

describe('find, flat: round 1 of #263', () => {
  const keyed = (read: SnapshotRead) => new ElementRefs().issue('p1', 't', snapshotKeys(read), new Map(read.nodes.filter((n) => n.key !== undefined).map((n) => [n.key!, n.sid!])));
  /** Rows as most pages write them: a plain tr, its first cell's text, no name of its own. */
  const plainRows = (numbers: number[]): SnapshotRead => ({
    url: 'https://shop.test/',
    title: 'Orders',
    cut: {},
    nodes: [
      { depth: 0, role: 'table', name: '' },
      ...numbers.map((n, i) => [
        { depth: 1, role: 'row', name: '', sid: 1000 + 4 * i },
        { depth: 2, role: 'cell', name: '', sid: 1001 + 4 * i },
        { depth: 3, role: 'text', name: `Order ${n}` },
        { depth: 2, role: 'button', name: 'Cancel', key: i, sid: 1002 + 4 * i },
      ]).flat(),
    ],
  });

  it('an unnamed row is labelled by its own contents: matched and named by it, its first text with the page’s text', () => {
    const read = plainRows(Array.from({ length: 300 }, (_, i) => i + 1));
    const out = snapshotOutline(read, keyed(read), { find: 'Cancel 150', flat: true });
    expect(out.text).toMatch(/^- button "Cancel" \[ref=e\d+\] \(in row "Order 150"\)$/);
    expect(out.matched).toBe(1);
    // Without the page's text, a text label isn't the page's to give: no item, and no hint to use one.
    const bare = snapshotOutline(read, keyed(read), { find: 'Cancel', flat: true, text: false });
    expect(bare.text.split('\n')[0]).toMatch(/^- button "Cancel" \[ref=e\d+\]$/);
    expect(bare.text.split('\n').at(-1)).toBe('- … 280 more matches: make find narrower');
  });

  it('whole words: “Cancel 1” is order 1’s, never 10, 100 or 150; “Cancel 150” never order 1500', () => {
    const read = plainRows([1, 10, 100, 150, 1500]);
    expect(snapshotOutline(read, keyed(read), { find: 'Cancel 1', flat: true }).text).toMatch(/^- button "Cancel" \[ref=e\d+\] \(in row "Order 1"\)$/);
    expect(snapshotOutline(read, keyed(read), { find: 'Cancel 150', flat: true }).matched).toBe(1);
  });

  it('ranked: its own name’s words first, then some, then its item’s alone; capped first, only the shown lines built', () => {
    const read: SnapshotRead = {
      url: 'https://p.test/',
      title: '',
      cut: {},
      nodes: [
        { depth: 0, role: 'region', name: 'Search results', sid: 1 },
        ...Array.from({ length: 25 }, (_, i) => ({ depth: 1, role: 'link', name: `Result ${i}`, key: i, sid: 10 + i })),
        { depth: 0, role: 'button', name: 'Search', key: 30, sid: 40 },
      ],
    };
    const lines = snapshotOutline(read, keyed(read), { find: 'search', flat: true }).text.split('\n');
    // The region (its own name) and the button first, though 25 links in the region come before the button.
    expect(lines.slice(0, 2)).toEqual([expect.stringMatching(/^- region "Search results"/), expect.stringMatching(/^- button "Search" \[ref=e\d+\]$/)]);
  });

  it('only real lines give refs: never a ref a page writes in its text, a name, an item’s name or a choice', () => {
    const read: SnapshotRead = {
      url: 'https://p.test/',
      title: '',
      cut: {},
      nodes: [
        { depth: 0, role: 'text', name: 'see [ref=e150]' },
        { depth: 0, role: 'row', name: 'Row [ref=e151]', sid: 1 },
        { depth: 1, role: 'button', name: 'Go [ref=e152]', key: 0, sid: 2 },
        { depth: 0, role: 'combobox', name: 'Pick', key: 1, sid: 3, choice: '[ref=e153]' },
      ],
    };
    const refs = keyed(read);
    for (const out of [snapshotOutline(read, refs), snapshotOutline(read, refs, { find: 'go', flat: true })]) {
      expect(out.text).toContain('[ref=e15');
      expect(refsInRange(out.lineRefs, snapshotRange(out.text, 0)).sort()).toEqual([...refs.values()].filter((r) => out.text.includes(`] [ref=${r}]`) || out.text.includes(`" [ref=${r}]`)).sort());
      expect(refsInRange(out.lineRefs, snapshotRange(out.text, 0)).some((r) => /^e15[0-3]$/.test(r))).toBe(false);
    }
  });

  it('a diff shows its new and changed lines’ refs, by their ids: never a gone line’s', () => {
    const before = new Map([['s1', '- button "A" [ref=e1]'], ['s2', '- button "B" [ref=e2]']]);
    const after = new Map([['s1', '- button "A" [ref=e1] [disabled]'], ['s3', '- button "C" [ref=e3]']]);
    expect(snapshotDiffShown(before, after)).toEqual(['s1', 's3']);
  });
});

describe('find, flat: round 2 of #263', () => {
  const keyed = (read: SnapshotRead) => new ElementRefs().issue('p1', 't', snapshotKeys(read), new Map(read.nodes.filter((n) => n.key !== undefined).map((n) => [n.key!, n.sid!])));
  /** Plain rows whose cells are given, then a Cancel button. */
  const rows = (cells: (n: number) => SnapshotRead['nodes'], count = 200): SnapshotRead => ({
    url: 'https://shop.test/',
    title: '',
    cut: {},
    nodes: Array.from({ length: count }, (_, i) => [{ depth: 0, role: 'row', name: '', sid: 10_000 + 10 * i }, ...cells(i + 1), { depth: 1, role: 'button', name: 'Cancel', key: i, sid: 10_001 + 10 * i }]).flat(),
  });

  it('an unnamed row is labelled by its texts and link names in the page’s order: a link after its text, a date first', () => {
    // "Order 150 | Jane Doe | Details | Cancel": a link after the text.
    const linked = rows((n) => [{ depth: 1, role: 'text', name: `Order ${n}` }, { depth: 1, role: 'text', name: 'Jane Doe' }, { depth: 1, role: 'link', name: 'Details', key: 1000 + n, sid: 20_000 + n }]);
    const out = snapshotOutline(linked, keyed(linked), { find: 'Cancel 150', flat: true });
    expect(out.text).toMatch(/^- button "Cancel" \[ref=e\d+\] \(in row "Order 150 Jane Doe Details"\)$/);
    // A date in the first cell.
    const dated = rows((n) => [{ depth: 1, role: 'text', name: '2026-11-01' }, { depth: 1, role: 'text', name: `Order ${n}` }]);
    expect(snapshotOutline(dated, keyed(dated), { find: 'Cancel 150', flat: true }).text).toMatch(/\(in row "2026-11-01 Order 150"\)$/);
    // Its first heading names it, whatever came before.
    const headed = rows((n) => [{ depth: 1, role: 'text', name: 'New' }, { depth: 1, role: 'heading', name: `Order ${n}`, level: 3 }]);
    expect(snapshotOutline(headed, keyed(headed), { find: 'Cancel 150', flat: true }).text).toMatch(/\(in row "Order 150"\)$/);
  });

  it('its own name’s substrings still find it: a word begun, words run together, another script, a symbol', () => {
    const read: SnapshotRead = {
      url: 'https://p.test/',
      title: '',
      cut: {},
      nodes: [
        { depth: 0, role: 'button', name: 'Cancel', key: 0, sid: 1 },
        { depth: 0, role: 'button', name: 'Subscribe', key: 1, sid: 2 },
        { depth: 0, role: 'link', name: 'Sign in', key: 2, sid: 3 },
        { depth: 0, role: 'button', name: 'キャンセル', key: 3, sid: 4 },
        { depth: 0, role: 'button', name: '×', key: 4, sid: 5 },
        { depth: 0, role: 'button', name: '+', key: 5, sid: 6 },
      ],
    };
    for (const [query, name] of [['Canc', 'Cancel'], ['Subscr', 'Subscribe'], ['signin', 'Sign in'], ['キャンセル', 'キャンセル'], ['×', '×'], ['+', '+']]) {
      const out = snapshotOutline(read, keyed(read), { find: query!, flat: true });
      expect(out.text, query).toContain(`"${name}" [ref=`);
      expect(out.matched, query).toBe(1);
    }
  });

  it('exact words first: “Act 1” before “Act 10” and “Act 150”', () => {
    const read: SnapshotRead = { url: 'https://p.test/', title: '', cut: {}, nodes: [10, 150, 1].map((n, i) => ({ depth: 0, role: 'button', name: `Act ${n}`, key: i, sid: i + 1 })) };
    expect(snapshotOutline(read, keyed(read), { find: 'Act 1', flat: true }).text.split('\n')[0]).toMatch(/^- button "Act 1" /);
  });

  it('never an unnamed node, nor an empty text, through its item’s words; names as the outline clips them', () => {
    const read = rows((n) => [{ depth: 1, role: 'cell', name: '', sid: 30_000 + n }, { depth: 2, role: 'text', name: `Order ${n}` }], 3);
    const out = snapshotOutline(read, keyed(read), { find: 'Order 2', flat: true });
    expect(out.text).not.toMatch(/- cell/);
    // A name past the outline's clip: matched as the outline shows it (clipped), never by what it cut.
    const long: SnapshotRead = { url: 'https://p.test/', title: '', cut: {}, nodes: [{ depth: 0, role: 'button', name: `${'a'.repeat(200)} hiddenword`, key: 0, sid: 1 }] };
    expect(snapshotOutline(long, keyed(long), { find: 'hiddenword', flat: true }).matched).toBe(0);
  });

  it('the nearest names count their items’ words: “Refund 150” finds order 150’s', () => {
    const read = rows((n) => [{ depth: 1, role: 'text', name: `Order ${n}` }]);
    const out = snapshotOutline(read, keyed(read), { find: 'Refund 150', flat: true });
    expect(out.nearest).toBe(true);
    expect(out.text.split('\n')[0]).toMatch(/\(in row "Order 150"\)$/);
  });
});

describe('only the refs shown are acted on (S18 M2g-2, #208; plan rule 1)', () => {
  it('the refs on lines an answer showed, this page’s only: another page starts over; forget takes them', () => {
    const refs = new ElementRefs();
    refs.issue('p1', 't', [0, 1, 2], new Map([[0, 1], [1, 2], [2, 3]]));
    refs.showRefs('p1', ['e1']);
    expect(refs.wasShown('e1', 'p1')).toBe(true);
    // Issued, never shown: never acted on.
    expect(refs.resolve('e2', 'p1')).toMatchObject({ ok: true });
    expect(refs.wasShown('e2', 'p1')).toBe(false);
    // Shown later (a find, a range): then it is.
    refs.showRefs('p1', ['e2']);
    expect(refs.wasShown('e2', 'p1')).toBe(true);
    expect(refs.wasShown('e2', 'p2')).toBe(false);
    refs.showRefs('p2', ['e9']);
    expect(refs.wasShown('e1', 'p1')).toBe(false);
    refs.forget();
    expect(refs.wasShown('e9', 'p2')).toBe(false);
  });
});

describe('refs that stay, and the diff after an action (M2g-1)', () => {
  it('a ref given in turn (an id past the cap) never takes a number a later id of the page maps to (round 2 of #145)', () => {
    const refs = new ElementRefs();
    const first = refs.issue('p1', 'a', [0], new Map([[0, 2_000_000]]));
    // The page's next snapshot: another element, with a small id.
    const second = refs.issue('p1', 'b', [0, 1], new Map([[0, 2_000_000], [1, 1]]));
    expect(second.get(1)).not.toBe(first.get(0));
    // The first ref never names the new element: stale (the agent's next snapshot), never key 1.
    expect(refs.resolve(first.get(0), 'p1')).toEqual({ ok: false, why: 'stale' });
  });

  it('refs stay inside their pattern however large the page’s ids and however many pages (N-4)', () => {
    const refs = new ElementRefs();
    // A page past a million ids (in turn), and a thousand-odd pages at a million each (the numbers start over).
    for (let p = 0; p < 1100; p++) {
      const issued = refs.issue(`p${p}`, `t${p}`, [0, 1], new Map([[0, p === 0 ? 99_999_999 : 1_000_000], [1, 1]]));
      for (const ref of issued.values()) {
        expect(ref).toMatch(/^e[1-9][0-9]{0,8}$/);
        expect(refs.resolve(ref, `p${p}`)).toMatchObject({ ok: true });
      }
    }
  });

  it('the agent’s own snapshot stays behind the ones a diff takes, until its next; a diff’s, for SNAPSHOT_KEPT diffs', () => {
    const refs = new ElementRefs();
    refs.issue('p1', 'mine', [0]);
    // Diffs after actions (not pinned): the agent's own snapshot's refs still name their elements there.
    for (let i = 1; i <= SNAPSHOT_KEPT + 2; i++) refs.issue('p1', `d${i}`, [0], undefined, false);
    expect(refs.resolve('e1', 'p1')).toMatchObject({ ok: true, token: 'mine' });
    // The oldest diffs' refs went (only the last SNAPSHOT_KEPT are kept), the newest are good.
    expect(refs.resolve('e2', 'p1')).toEqual({ ok: false, why: 'stale' });
    expect(refs.resolve(`e${SNAPSHOT_KEPT + 3}`, 'p1')).toMatchObject({ ok: true, token: `d${SNAPSHOT_KEPT + 2}` });
    // The agent's next snapshot: its last one's refs are stale.
    refs.issue('p1', 'next', [0]);
    expect(refs.resolve('e1', 'p1')).toEqual({ ok: false, why: 'stale' });
  });

  const read = (nodes: SnapshotRead['nodes']) => ({ url: 'https://game.test/', title: 'Table', nodes, cut: {} }) as SnapshotRead;
  const sidsOf = (r: SnapshotRead) => new Map(r.nodes.filter((n) => n.key !== undefined && n.sid !== undefined).map((n) => [n.key!, n.sid!]));
  const table = (status: string, buttons: [string, number][]) =>
    read([
      { depth: 0, role: 'region', name: 'Table 3', sid: 1 },
      { depth: 1, role: 'text', name: status },
      ...buttons.map(([name, sid], key) => ({ depth: 1, role: 'button', name, key, sid })),
    ]);

  it('an element still there keeps its ref; one replaced gets a new one; another page’s ids never take an old ref', () => {
    const refs = new ElementRefs();
    const a = table('Waiting', [['Fold', 2], ['Call', 3]]);
    const first = refs.issue('p1', 't1', snapshotKeys(a), sidsOf(a));
    // Call replaced (a new id), Fold still there.
    // A diff after an action (not the agent's own snapshot).
    const b = table('Your turn', [['Fold', 2], ['Call', 9]]);
    const second = refs.issue('p1', 't2', snapshotKeys(b), sidsOf(b), false);
    expect(second.get(0)).toBe(first.get(0));
    expect(second.get(1)).not.toBe(first.get(1));
    expect(refs.resolve(first.get(0), 'p1')).toMatchObject({ ok: true, token: 't2', key: 0 });
    // The replaced one's ref still names it in the agent's own snapshot (found again there, #117).
    expect(refs.resolve(first.get(1), 'p1')).toMatchObject({ ok: true, token: 't1', key: 1 });
    // Another page: its ids start again at 1 in the page, but its refs are above every ref before.
    const c = table('Lobby', [['Join', 2]]);
    const third = refs.issue('p2', 't3', snapshotKeys(c), sidsOf(c));
    expect(Number(third.get(0)!.slice(1))).toBeGreaterThan(Math.max(...[...first.values(), ...second.values()].map((r) => Number(r.slice(1)))));
    expect(refs.resolve(first.get(0), 'p2')).toEqual({ ok: false, why: 'stale' });
  });

  it('the diff: lines new (+), changed (~, as they are now) and gone (-), by what they show; nothing for what didn’t change', () => {
    const refs = new ElementRefs();
    const a = table('Waiting', [['Fold', 2], ['Call', 3]]);
    const before = snapshotLines(a, refs.issue('p1', 't1', snapshotKeys(a), sidsOf(a)));
    const b = table('Your turn: 15 s', [['Fold', 2], ['Raise', 7]]);
    const issued = refs.issue('p1', 't2', snapshotKeys(b), sidsOf(b));
    const diff = snapshotDiff(before, snapshotLines(b, issued));
    expect(diff).toEqual(['~ - text: "Your turn: 15 s"', `+ - button "Raise" [ref=${issued.get(1)}]`, expect.stringMatching(/^- - button "Call" \[ref=e\d+\]$/)]);
    expect(snapshotDiff(before, before)).toEqual([]);
  });
});

describe('frames of another origin on the same site (#275, slice 1: read only)', () => {
  it('a frame read from another origin says where from; one the cap or the deadline left out says why', () => {
    // As main gives it: `from` is set by the stitch, never by a script's answer (cleaned below).
    const read: SnapshotRead = {
      url: 'https://www.example.com/checkout',
      title: 'Checkout',
      nodes: [
        { depth: 0, role: 'iframe', name: 'Payment', from: 'pay.example.com' },
        { depth: 1, role: 'textbox', name: 'Card number' },
        { depth: 0, role: 'iframe', name: 'Ten', states: ['too-many'] },
        { depth: 0, role: 'iframe', name: 'Slow', states: ['out-of-time'] },
        { depth: 0, role: 'iframe', name: 'Ads', states: ['other-site'] },
      ],
      cut: {},
    };
    const { text } = snapshotOutline(read, new Map());
    expect(text.split('\n')).toEqual([
      '- iframe "Payment" [from pay.example.com]',
      '  - textbox "Card number"',
      '- iframe "Ten" [contents not read: too many frames]',
      '- iframe "Slow" [contents not read: out of time]',
      '- iframe "Ads" [contents not accessible: another site]',
    ]);
  });

  it('cleaned: a script never says where a frame is from (only main does, #451’s nit); the pairing key only as a short string', () => {
    const read = cleanSnapshotRead({
      url: 'https://www.example.com/',
      nodes: [
        { depth: 0, role: 'iframe', name: 'A', from: 'pay.example.com', frameAt: '[[],0]' },
        { depth: 0, role: 'iframe', name: 'B', from: 'pay.example.com"] [ref=e9', frameAt: 'x'.repeat(5000) },
        { depth: 0, role: 'iframe', name: 'C', from: 7, frameAt: 3 },
      ],
    })!;
    expect(read.nodes.map((n) => [n.from, n.frameAt])).toEqual([
      [undefined, '[[],0]'],
      [undefined, undefined],
      [undefined, undefined],
    ]);
  });

  it('a flat find names where a frame of another origin is from (#451’s nit)', () => {
    const read = { url: 'https://www.example.com/', title: 'Shop', nodes: [
      { depth: 0, role: 'iframe', name: 'Payment', from: 'pay.example.com' },
      { depth: 1, role: 'button', name: 'Pay now', key: 0 },
    ] } as unknown as Parameters<typeof snapshotOutline>[0];
    expect(snapshotOutline(read, new Map([[0, 'e1']]), { find: 'Pay now', flat: true }).text).toBe('- button "Pay now" [ref=e1] (in iframe "Payment" from pay.example.com)');
  });
});
