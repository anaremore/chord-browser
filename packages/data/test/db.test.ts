import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { apply, restoreState, seedState, nodeOf, nodeList, nodeIds, type Command, type Context, type ProxySettings, type State, type TabNode } from '@chord/core';
import { agreementsChecked } from '@chord/core/extension-access';
import { ChordDatabase, errorPasses } from '../src/db';
import { MIGRATIONS } from '../src/migrations';
import { oldDatabase } from './old-version';
import { opsForState, opsFromPatches, type WriteOp } from '../src';

let dir: string;
let file: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'chord-data-'));
  file = join(dir, 'chord.db');
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

let n = 0;
const ctx: Context = { now: 5000, newId: () => `id-${++n}` };
const THEME = { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' as const };
const seed = () =>
  seedState({ now: 1000, newId: ctx.newId, theme: { stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' }, homeUrl: 'https://home.test/' });

/** Apply commands to state and the database, the way main and chord-data do. */
function drive(db: ChordDatabase, state: State, commands: Command[]): State {
  for (const command of commands) {
    const result = apply(state, command, ctx);
    db.write(opsFromPatches(result.patches, result.state));
    state = result.state;
  }
  return state;
}

/** What survives a restart: everything except engine state, closed tabs and the version. */
const durable = (s: State) => ({
  settings: s.settings,
  sitePermissions: s.sitePermissions,
  downloads: s.downloads,
  extensions: s.extensions,
  chords: s.chords,
  nodes: s.nodes,
  windows: s.windows,
});

const ICON = 'data:image/png;base64,iVBORw0KGgo=';

/** Rows in a table, read through a separate connection that's closed again (Windows can't delete open files). */
function count(table: string): number {
  const db = new DatabaseSync(file);
  try {
    return Number((db.prepare(`SELECT count(*) AS n FROM ${table}`).get() as { n: number }).n);
  } finally {
    db.close();
  }
}

/** What the migration says of an extension that was there before Chord asked (#591). */
const BEFORE = { v: 1, agreed: { sites: [], unread: [], permissions: [], devtools: false }, before: true };

describe('chord-data', () => {
  it('starts empty, then round-trips a session through a restart', () => {
    let db = new ChordDatabase(file);
    expect(db.version).toBe(MIGRATIONS.length);
    expect(db.load()).toBeNull();

    let state = seed();
    db.write(opsForState(state));
    const windowId = Object.keys(state.windows)[0]!;
    state = drive(db, state, [
      { t: 'tab.open', windowId, url: 'https://a.test/' },
      { t: 'tab.open', windowId, url: 'https://b.test/', background: true },
      { t: 'tab.updated', nodeId: 'id-4', title: 'A page', favicon: ICON },
      { t: 'tab.updated', nodeId: 'id-5', title: 'B page', favicon: ICON },
      { t: 'window.sidebar', windowId, sidebar: 'collapsed' },
      { t: 'window.bounds', windowId, bounds: { x: 40, y: 50, width: 1100, height: 760, maximized: false } },
      { t: 'settings.set', settings: { searchEngine: 'duckduckgo', motion: { tabMoves: false } } },
      { t: 'chord.theme', chordId: Object.keys(state.chords)[0]!, theme: { grain: 0.45, appearance: 'dark' } },
      { t: 'permission.set', origin: 'https://meet.test', permissions: ['camera', 'microphone'], decision: 'allow' },
      { t: 'permission.set', origin: 'https://ads.test', permissions: ['notifications'], decision: 'block' },
      {
        t: 'download.update',
        download: {
          id: 'd1',
          url: 'https://a.test/f.zip',
          filename: 'f.zip',
          path: 'C:/Downloads/f.zip',
          mime: 'application/zip',
          state: 'completed',
          received: 10,
          total: 10,
          speed: 0,
          startedAt: 3,
          endedAt: 4,
        },
      },
    ]);
    db.close();

    db = new ChordDatabase(file);
    const restored = restoreState(db.load(), { now: 9, newId: ctx.newId, theme: state.chords[Object.keys(state.chords)[0]!]!.theme, homeUrl: 'x' });
    expect(durable(restored)).toEqual(durable(state));
    expect((nodeOf(restored, 'id-4') as TabNode).favicon).toBe(ICON);
    // Two tabs share one stored icon.
    db.close();
    expect(count('favicon')).toBe(1);
  });

  it('remembers installed extensions per profile, and forgets removed ones', () => {
    const db = new ChordDatabase(file);
    let state = seed();
    db.write(opsForState(state));
    const ext = (profileId: string, id: string, version: string) => ({
      id,
      profileId,
      name: 'uBlock Origin Lite',
      version,
      source: 'store' as const,
      path: `C:/Chord/Extensions/${profileId}/${id}/${version}_0`,
      notifiedVersion: null,
      pinned: true,
      installedAt: 1,
      updatedAt: 2,
    });
    const ubol = 'ddkjiahejlhfcafbddmgiahcphecmpfh';
    const agreed = { sites: ['https://a.example/*'], unread: [], permissions: ['tabs'], devtools: false };
    const access = { v: 1 as const, agreed, held: { version: '2027', asks: { ...agreed, devtools: true }, since: 4 }, told: { ...agreed, permissions: ['cookies'] } };
    state = drive(db, state, [
      { t: 'extension.record', extension: ext('default', ubol, '2026.1013.1') },
      { t: 'extension.record', extension: ext('work', ubol, '2026.1013.1') },
      { t: 'extension.record', extension: { ...ext('default', ubol, '2026.1021.1354'), notifiedVersion: '2026.1013.1', rulesets: { version: '2026.1021.1354', owed: ['privacy'], restore: [], unasked: 2 }, access } },
      { t: 'extension.forget', profileId: 'work', id: ubol },
      { t: 'extension.pin', profileId: 'default', id: ubol, pinned: false },
    ]);
    const saved = db.load();
    db.close();
    expect(saved?.extensions).toEqual([{ ...ext('default', ubol, '2026.1021.1354'), notifiedVersion: '2026.1013.1', rulesets: { version: '2026.1021.1354', owed: ['privacy'], restore: [], unasked: 2 }, access, pinned: false }]);
    expect(restoreState(saved, { now: 9, newId: ctx.newId, theme: state.chords[Object.keys(state.chords)[0]!]!.theme, homeUrl: 'x' }).extensions).toEqual(state.extensions);
  });

  it('keeps a split view through a restart, and forgets it once it dissolves', () => {
    let db = new ChordDatabase(file);
    let state = seed();
    db.write(opsForState(state));
    const windowId = Object.keys(state.windows)[0]!;
    const first = nodeList(state)[0]!.id;
    state = drive(db, state, [{ t: 'split.add', windowId, withId: first, url: 'https://beside.test/', direction: 'column' }]);
    const split = nodeList(state).find((n) => n.kind === 'split')!;
    state = drive(db, state, [{ t: 'split.resize', splitId: split.id, sizes: [0.3, 0.7] }]);
    db.close();
    db = new ChordDatabase(file);
    const back = restoreState(db.load(), { now: 0, newId: ctx.newId, theme: state.chords[split.chordId]!.theme, homeUrl: 'https://home.test/' });
    expect(nodeOf(back, split.id)).toMatchObject({ kind: 'split', direction: 'column', sizes: [0.3, 0.7] });
    expect(nodeList(back).filter((n) => n.parentId === split.id)).toHaveLength(2);
    drive(db, state, [{ t: 'split.separate', splitId: split.id }]);
    db.close();
    expect(count('split')).toBe(0);
  });

  it('deletes closed tabs and unused icons', () => {
    let db = new ChordDatabase(file);
    let state = seed();
    db.write(opsForState(state));
    const windowId = Object.keys(state.windows)[0]!;
    state = drive(db, state, [
      { t: 'tab.open', windowId, url: 'https://a.test/' },
      { t: 'tab.updated', nodeId: 'id-4', favicon: ICON },
      { t: 'tab.close', windowId, nodeId: 'id-4' },
    ]);
    db.close();
    db = new ChordDatabase(file);
    expect(db.load()!.nodes.map((node) => node.id).sort()).toEqual(nodeIds(state).sort());
    db.close();
    expect(count('favicon')).toBe(0);
  });

  it("keeps an open tab's back/forward history across a restart, written after its row, and drops it with the tab", () => {
    let db = new ChordDatabase(file);
    let state = seed();
    db.write(opsForState(state));
    const windowId = Object.keys(state.windows)[0]!;
    const result = apply(state, { t: 'tab.open', windowId, url: 'https://a.test/2' }, ctx);
    state = result.state;
    const tabId = nodeIds(state).find((id) => nodeOf(state, id)!.kind === 'tab' && (nodeOf(state, id) as TabNode).url === 'https://a.test/2')!;
    const nav = { entries: [{ url: 'https://a.test/1', title: 'One' }, { url: 'https://a.test/2', title: 'Two', pageState: 'scrolled' }], index: 1 };
    // The history arrives in the same batch as the tab's row, ahead of it: still kept.
    db.write([{ k: 'nav', id: tabId, value: nav }, ...opsFromPatches(result.patches, state)]);
    db.close();

    db = new ChordDatabase(file);
    expect(db.loadNavs()).toEqual({ [tabId]: nav });
    // A tab's own row, written again, leaves its history alone; null clears it.
    db.write(opsForState(state));
    expect(db.loadNavs()[tabId]).toEqual(nav);
    db.write([{ k: 'nav', id: tabId, value: null }]);
    expect(db.loadNavs()).toEqual({});
    db.write([{ k: 'nav', id: tabId, value: nav }]);
    drive(db, state, [{ t: 'tab.close', windowId, nodeId: tabId as never }]);
    expect(db.loadNavs()).toEqual({});
    db.close();
  });

  it('gives a chord with separate sign-ins its own profile, and prunes it once nothing uses it', () => {
    let db = new ChordDatabase(file);
    let state = seed();
    db.write(opsForState(state));
    const chordId = Object.keys(state.chords)[0]!;
    state = drive(db, state, [{ t: 'chord.profile', chordId, profileId: 'work-1' }]);
    db.close();
    db = new ChordDatabase(file);
    expect(db.load()!.chords[0]!.profileId).toBe('work-1');
    // Still used: nothing to prune.
    expect(db.pruneProfiles()).toEqual([]);
    drive(db, state, [{ t: 'chord.profile', chordId, profileId: 'default' }]);
    expect(db.pruneProfiles()).toEqual(['persist:p-work-1']);
    expect(db.pruneProfiles()).toEqual([]);
    db.close();
    expect(count('profile')).toBe(1);
  });

  describe('a profile no chord uses, pruned at launch with the extensions installed in it (#330)', () => {
    const ext = (profileId: string) => ({
      id: 'ddkjiahejlhfcafbddmgiahcphecmpfh',
      profileId,
      name: 'uBlock Origin Lite',
      version: '2026.1013.1',
      source: 'store' as const,
      path: `C:/Chord/Extensions/${profileId}/ubol/2026.1013.1_0`,
      notifiedVersion: null,
      pinned: true,
      installedAt: 1,
      updatedAt: 2,
    });

    it('a chord sharing sign-ins again, and one deleted: theirs go; a live chord’s and the default’s stay (Neon’s SF1 on #335)', () => {
      let db = new ChordDatabase(file);
      let state = seed();
      db.write(opsForState(state));
      const windowId = Object.keys(state.windows)[0]!;
      state = drive(db, state, [
        { t: 'chord.create', windowId, name: 'Two', icon: 'T', theme: THEME },
        { t: 'chord.create', windowId, name: 'Three', icon: 'H', theme: THEME },
      ]);
      // Three chords, not one: each command below acts (Neon's B2 on #335).
      const [shared, deleted, live] = Object.keys(state.chords);
      expect([shared, deleted, live].every(Boolean)).toBe(true);
      state = drive(db, state, [
        { t: 'chord.profile', chordId: shared!, profileId: 'p-shared' },
        { t: 'chord.profile', chordId: deleted!, profileId: 'p-deleted' },
        { t: 'chord.profile', chordId: live!, profileId: 'p-live' },
        { t: 'extension.record', extension: ext('default') },
        { t: 'extension.record', extension: ext('p-shared') },
        { t: 'extension.record', extension: ext('p-deleted') },
        { t: 'extension.record', extension: ext('p-live') },
      ]);
      expect(Object.values(state.chords).map((c) => c.profileId).sort()).toEqual(['p-deleted', 'p-live', 'p-shared']);
      // The first shares sign-ins again; the second is deleted (its Undo lasts the session: nothing of it is saved).
      drive(db, state, [
        { t: 'chord.profile', chordId: shared!, profileId: 'default' },
        { t: 'chord.delete', chordId: deleted! },
      ]);
      db.close();
      db = new ChordDatabase(file);
      expect(db.pruneProfiles().sort()).toEqual(['persist:p-p-deleted', 'persist:p-p-shared']);
      const saved = db.load();
      db.close();
      expect((saved?.extensions ?? []).map((e) => e.profileId).sort()).toEqual(['default', 'p-live']);
    });

    it('no chord on the default sign-ins: the default’s extensions stay all the same (Neon’s round 2 of #335)', () => {
      let db = new ChordDatabase(file);
      let state = seed();
      db.write(opsForState(state));
      const [only] = Object.keys(state.chords);
      state = drive(db, state, [
        { t: 'chord.profile', chordId: only!, profileId: 'p-own' },
        { t: 'extension.record', extension: ext('default') },
      ]);
      expect(Object.values(state.chords).map((c) => c.profileId)).toEqual(['p-own']);
      db.close();
      db = new ChordDatabase(file);
      expect(db.pruneProfiles()).toEqual([]);
      const saved = db.load();
      db.close();
      expect((saved?.extensions ?? []).map((e) => e.profileId)).toEqual(['default']);
    });

    it('rows already orphaned (a profile pruned before #330, its extension rows left): they go too (Neon’s B1 on #335)', () => {
      let db = new ChordDatabase(file);
      db.write(opsForState(seed()));
      db.close();
      const raw = new DatabaseSync(file);
      raw.prepare(
        "INSERT INTO extension (profile_id, id, name, version, source, path, notified_version, pinned, installed_at, updated_at) VALUES ('p-orphan', ?, 'E', '1', 'store', '/x', NULL, 1, 0, 0)",
      ).run('a'.repeat(32));
      raw.close();
      db = new ChordDatabase(file);
      db.pruneProfiles();
      const saved = db.load();
      db.close();
      expect(saved?.extensions ?? []).toEqual([]);
      expect(count('extension')).toBe(0);
    });
  });

  it('upgrades a version-15 profile to 16, and keeps the proxy for every chord and a chord’s own across a restart', () => {
    const v15 = oldDatabase(file, 15);
    v15.prepare('INSERT INTO chord (id, profile_id, name, icon, theme, rank, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      'c-old',
      'default',
      'Old',
      '✦',
      JSON.stringify({ stops: [{ l: 0.7, c: 0.1, h: 200 }], grain: 0.2, appearance: 'auto' }),
      'a0',
      1,
      1,
    );
    v15.close();

    let db = new ChordDatabase(file);
    expect(db.version).toBe(MIGRATIONS.length);
    // A chord from before has none of its own: it uses the proxy for every chord.
    expect(db.load()!.chords[0]).not.toHaveProperty('proxy');
    db.close();

    db = new ChordDatabase(file);
    let state = seed();
    db.write(opsForState(state));
    const chordId = Object.keys(state.chords)[0]!;
    const all: ProxySettings = { mode: 'server', server: { scheme: 'http', host: '10.0.0.2', port: 3128, bypass: ['<local>'] }, pac: null };
    const own: ProxySettings = { mode: 'server', server: { scheme: 'socks5', host: 'proxy.example', port: 1080, bypass: [] }, pac: null };
    state = drive(db, state, [
      { t: 'settings.set', settings: { proxy: all } },
      { t: 'chord.proxy', chordId, proxy: own, profileId: 'lab-1' },
    ]);
    db.close();
    db = new ChordDatabase(file);
    const saved = db.load()!;
    const restored = restoreState(saved, { now: 0, newId: ctx.newId, theme: state.chords[chordId]!.theme, homeUrl: 'https://home.test/' });
    expect(restored.settings.proxy).toEqual(all);
    expect(restored.chords[chordId]).toMatchObject({ profileId: 'lab-1', proxy: own });
    // Back to the proxy for every chord: the column empties.
    drive(db, state, [{ t: 'chord.proxy', chordId, proxy: null }]);
    db.close();
    db = new ChordDatabase(file);
    expect(db.load()!.chords.find((c) => c.id === chordId)).not.toHaveProperty('proxy');
    db.close();
  });

  it('upgrades a version-16 profile to 17: settings, Favorites and routes get the time they change, from 0 for rows from before', () => {
    const v16 = oldDatabase(file, 16);
    v16.prepare('INSERT INTO setting (key, value) VALUES (?, ?)').run('searchEngine', '"google"');
    v16.prepare('INSERT INTO favorite (id, url, title, rank, created_at) VALUES (?, ?, ?, ?, ?)').run('fav-old', 'https://old.test/', 'Old', 'a0', 1);
    v16.close();

    const db = new ChordDatabase(file);
    expect(db.version).toBe(MIGRATIONS.length);
    const stamps = () => {
      const raw = new DatabaseSync(file, { readOnly: true });
      try {
        const of = (sql: string) => Object.fromEntries((raw.prepare(sql).all() as { id: string; updated_at: number }[]).map((r) => [r.id, r.updated_at]));
        return { ...of('SELECT key AS id, updated_at FROM setting'), ...of('SELECT id, updated_at FROM favorite'), ...of('SELECT host AS id, updated_at FROM link_route') };
      } finally {
        raw.close();
      }
    };
    // When a row from before last changed isn't known: older than anything.
    expect(stamps()).toEqual({ searchEngine: 0, 'fav-old': 0 });

    const chord = Object.values(seed().chords)[0]!;
    const favorite = { id: 'fav-old', url: 'https://old.test/', title: 'Old', favicon: null, rank: 'a0', createdAt: 1 };
    db.write([{ k: 'chord', id: chord.id, value: chord }], 100);
    db.write(
      [
        { k: 'setting', id: 'searchEngine', value: 'google' },
        { k: 'favorite', id: 'fav-old', value: favorite },
        { k: 'linkRoute', id: 'news.test', value: { host: 'news.test', chordId: chord.id, createdAt: 200 } },
      ],
      200,
    );
    // Written again unchanged, the setting and the Favorite keep theirs; the new route has its own.
    expect(stamps()).toEqual({ searchEngine: 0, 'fav-old': 0, 'news.test': 200 });
    db.write(
      [
        { k: 'setting', id: 'searchEngine', value: 'kagi' },
        { k: 'favorite', id: 'fav-old', value: { ...favorite, title: 'Renamed' } },
        { k: 'linkRoute', id: 'news.test', value: { host: 'news.test', chordId: chord.id, createdAt: 200 } },
      ],
      300,
    );
    expect(stamps()).toEqual({ searchEngine: 300, 'fav-old': 300, 'news.test': 200 });

    // The computer's id: made once, then the same.
    const device = db.device();
    expect(device).toMatch(/^[0-9a-f]{16}$/);
    expect(db.device()).toBe(device);
    db.close();
    const again = new ChordDatabase(file);
    expect(again.device()).toBe(device);
    again.close();
  });

  it('keeps a site’s Always across a restart, one app for each kind, and forgets what’s taken back (#899)', () => {
    const zoom = { program: 'Zoom', path: '/Applications/zoom.us.app', at: 5 };
    let db = new ChordDatabase(file);
    let state = seed();
    db.write(opsForState(state));
    state = drive(db, state, [
      { t: 'appLink.always', origin: 'https://zoom.test', kind: 'zoommtg', always: zoom },
      { t: 'appLink.always', origin: 'https://zoom.test', kind: 'mailto', always: { program: 'Mail', path: '/System/Applications/Mail.app', at: 6 } },
      { t: 'appLink.always', origin: 'https://meet.test', kind: 'zoommtg', always: zoom },
    ]);
    db.close();
    db = new ChordDatabase(file);
    expect(db.load()!.appLinksAlways).toEqual({
      'https://zoom.test': { zoommtg: zoom, mailto: { program: 'Mail', path: '/System/Applications/Mail.app', at: 6 } },
      'https://meet.test': { zoommtg: zoom },
    });
    drive(db, state, [
      { t: 'appLink.always', origin: 'https://zoom.test', kind: 'mailto', always: null },
      { t: 'appLink.always', origin: 'https://meet.test', kind: 'zoommtg', always: null },
    ]);
    db.close();
    db = new ChordDatabase(file);
    expect(db.load()!.appLinksAlways).toEqual({ 'https://zoom.test': { zoommtg: zoom } });
    db.close();
  });

  it('keeps page zoom per site across a restart, and forgets a site set back to 100%', () => {
    let db = new ChordDatabase(file);
    let state = seed();
    db.write(opsForState(state));
    state = drive(db, state, [
      { t: 'zoom.set', host: 'a.test', factor: 1.25 },
      { t: 'zoom.set', host: 'b.test:8080', factor: 0.8 },
    ]);
    db.close();
    db = new ChordDatabase(file);
    expect(db.load()!.siteZoom).toEqual({ 'a.test': 1.25, 'b.test:8080': 0.8 });
    drive(db, state, [{ t: 'zoom.set', host: 'a.test', factor: 1 }]);
    db.close();
    db = new ChordDatabase(file);
    expect(db.load()!.siteZoom).toEqual({ 'b.test:8080': 0.8 });
    db.close();
  });

  it('keeps Effects per site across a restart, checks them as it reads them, and forgets a removed site', () => {
    let db = new ChordDatabase(file);
    const site = {
      host: 'news.test',
      wet: false,
      css: 'h1 { color: red }',
      cssOn: false,
      hidden: [
        { selector: '#ad', label: 'div#ad', on: true, at: 2 },
        { selector: '#promo', label: 'Promo', on: false, at: 2 },
      ],
      presets: ['dark' as const],
      assistant: [{ id: 'd1', ask: 'Bigger text', summary: 'Bigger body text', css: 'body { font-size: 20px }', on: false, at: 3 }],
      createdAt: 1,
      updatedAt: 4,
    };
    db.write([
      { k: 'effect', id: 'news.test', value: { ...site, compiled: 'h1 {\n  color: red !important;\n}', sanitizer: 1 } },
      { k: 'effect', id: 'other.test:8080', value: { ...site, host: 'other.test:8080', css: '', hidden: [], presets: ['reading-width'], assistant: [], compiled: 'x', sanitizer: 1 } },
    ]);
    db.close();
    db = new ChordDatabase(file);
    const loaded = db.loadEffects();
    expect(loaded.map((e) => e.host).sort()).toEqual(['news.test', 'other.test:8080']);
    expect(loaded.find((e) => e.host === 'news.test')).toEqual({ ...site, compiled: 'h1 {\n  color: red !important;\n}', sanitizer: 1 });
    db.write([{ k: 'effect', id: 'other.test:8080', value: null }]);
    // A row changed by hand: what doesn't check out is dropped as it's read (an unknown preset, a selector too long).
    const raw = new DatabaseSync(file);
    raw.prepare(`UPDATE effect SET presets = '["dark","neon"]', hidden = ? WHERE host = 'news.test'`).run(JSON.stringify([{ selector: 'x'.repeat(2000), label: 'big' }, { selector: '#ok', label: 'ok' }]));
    raw.close();
    db.close();
    db = new ChordDatabase(file);
    const [only] = db.loadEffects();
    expect(db.loadEffects()).toHaveLength(1);
    expect(only!.presets).toEqual(['dark']);
    expect(only!.hidden.map((h) => h.selector)).toEqual(['#ok']);
    db.close();
    expect(count('effect')).toBe(1);
  });

  it('upgrades a version-14 profile to 15: a site’s Effects read as everything on, and each one’s switch is kept from then on', () => {
    const v14 = oldDatabase(file, 14);
    v14.prepare(
      `INSERT INTO effect (host, wet, css, hidden, presets, duet, compiled, sanitizer, created_at, updated_at)
       VALUES ('news.test', 1, 'h1 { color: red }', ?, '["dark"]', ?, 'h1 {\n  color: red !important;\n}', 1, 1, 2)`,
    ).run(JSON.stringify([{ selector: '#ad', label: 'div#ad', at: 1 }]), JSON.stringify([{ id: 'd1', ask: 'Bigger text', summary: 'Bigger', css: 'body { font-size: 20px }', at: 1 }]));
    v14.close();

    let db = new ChordDatabase(file);
    expect(db.version).toBe(MIGRATIONS.length);
    const [old] = db.loadEffects();
    expect(old).toMatchObject({ host: 'news.test', css: 'h1 { color: red }', cssOn: true, hidden: [{ selector: '#ad', on: true }], assistant: [{ id: 'd1', on: true }], compiled: 'h1 {\n  color: red !important;\n}', sanitizer: 1 });
    db.write([{ k: 'effect', id: 'news.test', value: { ...old!, cssOn: false, hidden: [{ ...old!.hidden[0]!, on: false }], assistant: [{ ...old!.assistant[0]!, on: false }], updatedAt: 3 } }]);
    db.close();
    db = new ChordDatabase(file);
    const [after] = db.loadEffects();
    expect(after).toMatchObject({ cssOn: false, hidden: [{ selector: '#ad', on: false }], assistant: [{ id: 'd1', on: false }], updatedAt: 3 });
    db.close();
  });

  it('keeps a muted tab muted across a restart, until it’s unmuted', () => {
    let db = new ChordDatabase(file);
    let state = seed();
    db.write(opsForState(state));
    const windowId = Object.keys(state.windows)[0]!;
    state = drive(db, state, [{ t: 'tab.open', windowId, url: 'https://music.test/' }]);
    const nodeId = state.windows[windowId]!.activeTab[state.windows[windowId]!.activeChordId]!;
    state = drive(db, state, [{ t: 'tab.mute', nodeId, muted: true }]);
    db.close();
    db = new ChordDatabase(file);
    expect((db.load()!.nodes.find((n) => n.id === nodeId) as TabNode).muted).toBe(true);
    drive(db, state, [{ t: 'tab.mute', nodeId, muted: false }]);
    db.close();
    db = new ChordDatabase(file);
    expect('muted' in db.load()!.nodes.find((n) => n.id === nodeId)!).toBe(false);
    db.close();
  });

  it('keeps a sandboxed popup’s tab marked across a restart (#601), and a tab whose page answered clean unmarked', () => {
    let db = new ChordDatabase(file);
    let state = seed();
    db.write(opsForState(state));
    const windowId = Object.keys(state.windows)[0]!;
    state = drive(db, state, [{ t: 'tab.open', windowId, url: 'https://pop.test/', id: 'pop', sandbox: { state: 'pending' } }]);
    state = drive(db, state, [{ t: 'tab.open', windowId, url: 'https://clean.test/', id: 'clean', sandbox: { state: 'pending' } }]);
    drive(db, state, [
      { t: 'tab.sandbox', nodeId: 'pop', sandbox: { state: 'marked', opaque: false } },
      { t: 'tab.sandbox', nodeId: 'clean', sandbox: null },
    ]);
    db.close();
    db = new ChordDatabase(file);
    const nodes = db.load()!.nodes;
    expect((nodes.find((n) => n.id === 'pop') as TabNode).sandbox).toEqual({ state: 'marked', opaque: false });
    expect('sandbox' in nodes.find((n) => n.id === 'clean')!).toBe(false);
    db.close();
  });

  it('a tab’s sandbox column holding anything but a mark (JSON null, junk) reads as the strictest mark, never none (#609 r1)', () => {
    let db = new ChordDatabase(file);
    const state = seed();
    db.write(opsForState(state));
    const windowId = Object.keys(state.windows)[0]!;
    drive(db, state, [
      { t: 'tab.open', windowId, url: 'https://a.test/', id: 'nulled', sandbox: { state: 'pending' } },
      { t: 'tab.open', windowId, url: 'https://b.test/', id: 'junk', sandbox: { state: 'pending' } },
    ]);
    db.close();
    const raw = new DatabaseSync(file);
    raw.prepare(`UPDATE tab SET sandbox = 'null' WHERE node_id = 'nulled'`).run();
    raw.prepare(`UPDATE tab SET sandbox = '{not json' WHERE node_id = 'junk'`).run();
    raw.close();
    db = new ChordDatabase(file);
    const nodes = db.load()!.nodes;
    for (const id of ['nulled', 'junk']) expect((nodes.find((n) => n.id === id) as TabNode).sandbox, id).toEqual({ state: 'marked', opaque: true });
    db.close();
  });

  it('keeps link routes across a restart, and forgets one that was removed', () => {
    let db = new ChordDatabase(file);
    let state = seed();
    db.write(opsForState(state));
    const chordId = Object.keys(state.chords)[0]!;
    state = drive(db, state, [
      { t: 'linkRoute.set', host: 'github.com', chordId },
      { t: 'linkRoute.set', host: 'linear.app', chordId },
    ]);
    db.close();
    db = new ChordDatabase(file);
    expect(
      db
        .load()!
        .linkRoutes!.map((r) => r.host)
        .sort(),
    ).toEqual(['github.com', 'linear.app']);
    drive(db, state, [{ t: 'linkRoute.delete', host: 'github.com' }]);
    db.close();
    db = new ChordDatabase(file);
    expect(db.load()!.linkRoutes).toEqual([{ host: 'linear.app', chordId, createdAt: expect.any(Number) }]);
    db.close();
  });

  it('keeps favorites (with their icons), folders and the sidebar width across a restart', () => {
    let db = new ChordDatabase(file);
    let state = seed();
    db.write(opsForState(state));
    const windowId = Object.keys(state.windows)[0]!;
    const chordId = Object.keys(state.chords)[0]!;
    const tabId = nodeList(state)[0]!.id;
    state = drive(db, state, [
      { t: 'tab.updated', nodeId: tabId, favicon: ICON },
      { t: 'favorite.add', favoriteId: 'fav-1', nodeId: tabId },
      { t: 'folder.create', folderId: 'folder-1', chordId, title: 'Reading', tabId },
      { t: 'folder.toggle', nodeId: 'folder-1', collapsed: true },
      { t: 'window.sidebarWidth', windowId, width: 320 },
    ]);
    db.close();
    db = new ChordDatabase(file);
    const saved = db.load()!;
    expect(saved.favorites).toEqual([state.favorites['fav-1']]);
    expect(saved.favorites![0]!.favicon).toBe(ICON);
    expect(saved.nodes.find((n) => n.id === 'folder-1')).toMatchObject({ kind: 'folder', title: 'Reading', collapsed: true });
    expect(saved.nodes.find((n) => n.id === tabId)).toMatchObject({ parentId: 'folder-1', section: 'pinned' });
    expect(saved.windows[0]!.sidebarWidth).toBe(320);
    drive(db, state, [{ t: 'favorite.remove', favoriteId: 'fav-1' }]);
    db.close();
    expect(count('favorite')).toBe(0);
  });

  it('rolls back a batch that breaks a constraint, keeping what was there', () => {
    const db = new ChordDatabase(file);
    const state = seed();
    db.write(opsForState(state));
    const tab = nodeList(state)[0] as TabNode;
    // A tab in a chord that doesn't exist fails the deferred foreign key at commit.
    expect(() =>
      db.write([
        { k: 'node', id: tab.id, value: { ...tab, title: 'changed' } },
        { k: 'node', id: 'stray', value: { ...tab, id: 'stray', chordId: 'missing' } },
      ]),
    ).toThrow();
    expect((db.load()!.nodes[0] as TabNode).title).toBe('');
    db.close();
  });

  it('upgrades a version-25 profile (0.16.0’s) to 27 (#686): its extensions as they were, with no ruleset remembered as turned on', () => {
    const v25 = oldDatabase(file, 25);
    const insert = v25.prepare(
      `INSERT INTO extension (profile_id, id, name, version, source, path, notified_version, pinned, installed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    );
    insert.run('default', 'a'.repeat(32), 'Only rules', '1.0', 'store', '/extensions/a', '1.0', 1, 1000, 2000);
    insert.run('default', 'b'.repeat(32), 'Not told yet', '2.0', 'store', '/extensions/b', null, 0, 1000, 2000);
    v25.close();

    const db = new ChordDatabase(file);
    expect(db.version).toBe(MIGRATIONS.length);
    // As main has them (agreementsChecked).
    const extensions = agreementsChecked(db.load()!.extensions!);
    const was = { profileId: 'default', source: 'store', installedAt: 1000, updatedAt: 2000 };
    expect(extensions).toEqual([
      { ...was, access: BEFORE, id: 'a'.repeat(32), name: 'Only rules', version: '1.0', path: '/extensions/a', notifiedVersion: '1.0', pinned: true },
      { ...was, access: BEFORE, id: 'b'.repeat(32), name: 'Not told yet', version: '2.0', path: '/extensions/b', notifiedVersion: null, pinned: false },
    ]);
    db.close();
  });

  it('a version back (#686, #591): what an older Chord writes to an extension’s row leaves its rulesets and what you agreed to as they were, and one it adds has nothing agreed to', () => {
    const id = 'a'.repeat(32);
    const ext = { id, profileId: 'default', name: 'Rules', version: '1.0', source: 'store' as const, path: '/a', notifiedVersion: '1.0', rulesets: { version: '1.0', owed: [] }, access: { v: 1 as const, agreed: { ...BEFORE.agreed, sites: ['https://a.example/*'] } }, pinned: true, installedAt: 1, updatedAt: 1 };
    const db = new ChordDatabase(file);
    db.write([{ k: 'extension', id: `default:${id}`, value: ext }]);
    db.close();
    // As 0.17.0 writes one (its db.ts): it names its columns, and knows nothing of this one.
    const older = new DatabaseSync(file);
    const row = older.prepare(
        `INSERT INTO extension (profile_id, id, name, version, source, path, notified_version, pinned, installed_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(profile_id, id) DO UPDATE SET name = excluded.name, version = excluded.version, source = excluded.source,
           path = excluded.path, notified_version = excluded.notified_version, pinned = excluded.pinned, updated_at = excluded.updated_at`,
    );
    row.run('default', id, 'Rules', '2.0', 'store', '/a2', '2.0', 0, 1, 5);
    const added = 'b'.repeat(32);
    row.run('default', added, 'Added', '1.0', 'store', '/b', '1.0', 0, 5, 5);
    older.close();
    const again = new ChordDatabase(file);
    expect(again.load()!.extensions).toEqual([
      { ...ext, version: '2.0', path: '/a2', notifiedVersion: '2.0', pinned: false, updatedAt: 5 },
      { id: added, profileId: 'default', name: 'Added', version: '1.0', source: 'store', path: '/b', notifiedVersion: '1.0', pinned: false, installedAt: 5, updatedAt: 5 },
    ]);
    again.close();
  });

  it('what you agreed to (#591): a row without it has none, and what can’t be read wasn’t agreed to, once main checks it', () => {
    const was = { profileId: 'default', name: 'X', version: '1.0', source: 'store' as const, path: '/a', notifiedVersion: '1.0', pinned: true, installedAt: 1, updatedAt: 1 };
    const [none, junk, odd] = ['a', 'b', 'c'].map((c) => c.repeat(32)) as [string, string, string];
    const db = new ChordDatabase(file);
    db.write([none, junk, odd].map((id) => ({ k: 'extension', id: `default:${id}`, value: { ...was, id } })));
    db.close();
    const raw = new DatabaseSync(file);
    raw.prepare('UPDATE extension SET access = ? WHERE id = ?').run('{ not json', junk);
    raw.prepare('UPDATE extension SET access = ? WHERE id = ?').run('{"agreed":{"sites":["https://a.example/path","https://b.example/*"]}}', odd);
    raw.close();
    const again = new ChordDatabase(file);
    const nothing = { v: 1, agreed: { sites: [], unread: [], permissions: [], devtools: false } };
    const saved = again.load()!.extensions!;
    // As it was saved: main checks it as it comes in, not chord-data.
    expect(saved).toEqual([{ ...was, id: none }, { ...was, id: junk, access: null }, { ...was, id: odd, access: { agreed: { sites: ['https://a.example/path', 'https://b.example/*'] } } }]);
    expect(agreementsChecked(saved)).toEqual([{ ...was, id: none }, { ...was, id: junk, access: nothing }, { ...was, id: odd, access: { ...nothing, agreed: { ...nothing.agreed, sites: ['https://b.example/*'] } } }]);
    again.close();
  });

  it('upgrades a version-6 profile (extensions, no Favorites yet) to 7, keeping everything', () => {
    // A profile as the build before Favorites left it: migrations 1-6, a chord and an installed extension.
    const v6 = oldDatabase(file, 6);
    const theme = JSON.stringify({ stops: [{ l: 0.72, c: 0.12, h: 270 }], grain: 0.2, appearance: 'auto' });
    v6.prepare('INSERT INTO chord (id, profile_id, name, icon, theme, rank, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').run(
      'c1', 'default', 'Personal', '✦', theme, 'a0', 0, 0,
    );
    v6.prepare(
      `INSERT INTO extension (profile_id, id, name, version, source, path, notified_version, pinned, installed_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run('default', 'cjpalhdlnbpafiamejdnhcphjbkeiagm', 'uBlock Origin Lite', '2026.10.1', 'store', '/extensions/ubol', '2026.10.1', 1, 1000, 1000);
    v6.close();

    const db = new ChordDatabase(file);
    expect(db.version).toBe(MIGRATIONS.length);
    const saved = db.load()!;
    expect(saved.chords.map((c) => c.name)).toEqual(['Personal']);
    // As main has them (agreementsChecked).
    expect(agreementsChecked(saved.extensions!)).toEqual([
      {
        id: 'cjpalhdlnbpafiamejdnhcphjbkeiagm',
        profileId: 'default',
        name: 'uBlock Origin Lite',
        version: '2026.10.1',
        source: 'store',
        path: '/extensions/ubol',
        notifiedVersion: '2026.10.1',
        access: BEFORE,
        pinned: true,
        installedAt: 1000,
        updatedAt: 1000,
      },
    ]);
    expect(saved.favorites).toEqual([]);
    // The new table takes favorites.
    db.write([{ k: 'favorite', id: 'fav-1', value: { id: 'fav-1', url: 'https://mail.test/', title: 'Mail', favicon: ICON, rank: 'a0', createdAt: 5 } }]);
    expect(db.load()!.favorites!.map((f) => f.url)).toEqual(['https://mail.test/']);
    db.close();
    // And the version-6 copy was kept.
    const backup = new DatabaseSync(`${file}.v6.bak`);
    expect(backup.prepare('PRAGMA user_version').get()).toEqual({ user_version: 6 });
    backup.close();
  });

  it('upgrades a version-22 profile to 23: its Favorites stay in every chord, and one can be a chord’s own', () => {
    const v22 = oldDatabase(file, 22);
    v22.prepare(`INSERT INTO favorite (id, url, title, favicon_key, rank, created_at) VALUES ('old', 'https://mail.test/', 'Mail', NULL, 'a0', 1)`).run();
    v22.close();
    const db = new ChordDatabase(file);
    expect(db.load()!.favorites).toEqual([{ id: 'old', url: 'https://mail.test/', title: 'Mail', favicon: null, rank: 'a0', createdAt: 1 }]);
    db.write([{ k: 'favorite', id: 'own', value: { id: 'own', url: 'https://docs.test/', title: 'Docs', favicon: null, rank: 'a1', createdAt: 2, chordId: 'work' } }]);
    expect(db.load()!.favorites!.find((f) => f.id === 'own')!.chordId).toBe('work');
    // In every chord again.
    db.write([{ k: 'favorite', id: 'own', value: { id: 'own', url: 'https://docs.test/', title: 'Docs', favicon: null, rank: 'a1', createdAt: 2 } }]);
    expect(db.load()!.favorites!.find((f) => f.id === 'own')).not.toHaveProperty('chordId');
    db.close();
  });

  it('upgrades a version-13 profile to 14: assistant chats keep their messages, and a chat can be set to ask every time', () => {
    const v13 = oldDatabase(file, 13);
    v13.exec('PRAGMA foreign_keys = ON');
    v13.prepare(
      `INSERT INTO duet_thread (id, chord_id, title, provider, model, provider_session_id, scope, created_at, updated_at, last_used_at)
       VALUES ('t1', 'c1', 'Laptops', 'claude', NULL, 's1', 'chord', 1, 2, 3)`,
    ).run();
    v13.prepare(`INSERT INTO duet_message (id, thread_id, role, text, body, created_at) VALUES ('m1', 't1', 'user', 'Compare these laptops', '{"role":"user","text":"Compare these laptops","attachments":[]}', 4)`).run();
    v13.close();

    const db = new ChordDatabase(file);
    expect(db.version).toBe(MIGRATIONS.length);
    const kept = db.assistant({ op: 'thread', threadId: 't1' });
    expect(kept.thread).toMatchObject({ title: 'Laptops', scope: 'chord', providerSessionId: 's1', lastUsedAt: 3 });
    expect(kept.messages?.map((m) => m.id)).toEqual(['m1']);
    // Search still finds it, and the new scope is allowed.
    expect(db.assistant({ op: 'search', query: 'laptops', limit: 10 }).hits?.map((h) => h.messageId)).toEqual(['m1']);
    db.assistant({ op: 'saveThread', thread: { ...kept.thread!, scope: 'every' } });
    expect(db.assistant({ op: 'thread', threadId: 't1' }).thread?.scope).toBe('every');
    // And deleting the chat still takes its messages with it: foreign keys are back on.
    db.assistant({ op: 'deleteThread', threadId: 't1' });
    expect(db.assistant({ op: 'search', query: 'laptops', limit: 10 }).hits).toEqual([]);
    db.close();
  });

  it('backs up the previous version before migrating', () => {
    const old = new DatabaseSync(file);
    old.exec(MIGRATIONS[0]!);
    old.exec('PRAGMA user_version = 1');
    old.close();
    // Pretend a newer build adds a migration.
    (MIGRATIONS as string[]).push('CREATE TABLE later (id INTEGER PRIMARY KEY) STRICT;');
    try {
      const db = new ChordDatabase(file);
      expect(db.version).toBe(MIGRATIONS.length);
      db.close();
      const backup = new DatabaseSync(`${file}.v1.bak`);
      expect(backup.prepare('PRAGMA user_version').get()).toEqual({ user_version: 1 });
      backup.close();
    } finally {
      (MIGRATIONS as string[]).pop();
    }
  });
});

/** A database's schema and every row in it, read through a connection of its own that's closed again. */
function contents(path: string): { version: unknown; schema: unknown[]; rows: Record<string, unknown[]> } {
  const db = new DatabaseSync(path);
  try {
    const schema = db.prepare(`SELECT type, name, tbl_name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name`).all();
    // sqlite_sequence too (#85): an AUTOINCREMENT table's next id is part of what an upgrade must leave as a new
    // database has it. SQLite's other internal tables (sqlite_stat*) aren't data.
    const tables = db.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND (name NOT LIKE 'sqlite_%' OR name = 'sqlite_sequence') ORDER BY name`).all() as { name: string }[];
    const rows = Object.fromEntries(tables.map(({ name }) => [name, db.prepare(`SELECT * FROM "${name}" ORDER BY 1`).all()]));
    return { version: db.prepare('PRAGMA user_version').get(), schema, rows };
  } finally {
    db.close();
  }
}

describe('migrations', () => {
  // Every old version, each opened by this build: upgrades go one version at a time, a new database all at once.
  it('a new database (one transaction) has the same schema and rows as each older version upgraded one step at a time', { timeout: 120_000 }, () => {
    new ChordDatabase(file).close();
    const fresh = contents(file);
    expect(fresh.version).toEqual({ user_version: MIGRATIONS.length });
    expect(fresh.schema.length).toBeGreaterThan(MIGRATIONS.length);
    for (let version = 1; version < MIGRATIONS.length; version++) {
      const old = join(dir, `v${version}.db`);
      oldDatabase(old, version).close();
      const db = new ChordDatabase(old);
      expect(db.version).toBe(MIGRATIONS.length);
      db.close();
      expect({ from: version, ...contents(old) }).toEqual({ from: version, ...fresh });
    }
  });

  // What made a new profile slow on a slow disk was a commit per migration, each a write (and on Windows an fsync) of
  // its own; the time is held in the perf suite (data.perf.test.ts), the count here, on any machine.
  it('a new database is made in one commit', () => {
    const db = new ChordDatabase(file);
    // Frames in the write-ahead log that end a transaction: their header's database size after the commit isn't 0.
    const wal = readFileSync(`${file}-wal`);
    const pageSize = wal.readUInt32BE(8);
    let commits = 0;
    for (let at = 32; at + 24 <= wal.length; at += 24 + pageSize) if (wal.readUInt32BE(at + 4) !== 0) commits++;
    db.close();
    expect(commits).toBe(1);
  });

  it('a new database whose migrations fail is left empty, and made whole the next time', () => {
    // Pretend a newer build adds a migration that leaves a row pointing at nothing.
    (MIGRATIONS as string[]).push(`CREATE TABLE later (chord_id TEXT REFERENCES chord(id)) STRICT; INSERT INTO later VALUES ('gone');`);
    try {
      expect(() => new ChordDatabase(file)).toThrow(/new database's migrations left 1 rows pointing at nothing/);
    } finally {
      (MIGRATIONS as string[]).pop();
    }
    expect(contents(file)).toMatchObject({ version: { user_version: 0 }, schema: [], rows: {} });
    const db = new ChordDatabase(file);
    expect(db.version).toBe(MIGRATIONS.length);
    db.close();
  });
});

describe('a full disk', () => {
  it('a write past the room there is throws SQLite’s own error (FULL, which passes), never “no transaction is active”, and writes go in again once there’s room', () => {
    const db = new ChordDatabase(file);
    try {
      db.write(opsForState(seed()));
      const raw = (db as unknown as { db: DatabaseSync }).db;
      const pages = Number((raw.prepare('PRAGMA page_count').get() as { page_count: number }).page_count);
      raw.exec(`PRAGMA max_page_count = ${pages}`);
      // SQLite rolls the transaction back itself on a full disk: rolling back again would throw its own error over this one.
      const big = { k: 'setting', id: 'homeUrl', value: 'x'.repeat(2_000_000) } as WriteOp;
      let thrown: unknown = null;
      try {
        db.write([big]);
      } catch (error) {
        thrown = error;
      }
      expect((thrown as Error).message).toMatch(/database or disk is full/);
      expect((thrown as { errcode: number }).errcode & 0xff).toBe(13);
      expect(errorPasses(thrown)).toBe(true);
      expect(errorPasses(new Error('NOT NULL constraint failed'))).toBe(false);
      expect(errorPasses(Object.assign(new Error('constraint'), { errcode: 2067 }))).toBe(false);
      expect(errorPasses(Object.assign(new Error('disk I/O error'), { errcode: 10 | (3 << 8) }))).toBe(true);
      raw.exec('PRAGMA max_page_count = 1073741823');
      db.write([big]);
      expect(db.load()!.settings.homeUrl).toHaveLength(2_000_000);
    } finally {
      db.close();
    }
  });
});
