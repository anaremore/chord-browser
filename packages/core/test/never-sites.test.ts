/** The *Never read* list as sync carries it (#736): which site an entry is for, and what a list and the sites' records mean together. */
import { describe, expect, it } from 'vitest';
import { apply, checkSyncRecord, DEFAULT_SETTINGS, diagnosticsEntries, emptyState, NEVER_ENTRY_MAX, restoreSettings, isNeverReadable, localSettingFields, NEVER_LIST, NEVER_MARK, neverChange, neverKeys, neverMark, neverRecordsFor, neverSiteKey, neverSiteOf, neverSitesOf, sameNeverSites, settingFields, settingsFromFields, type DataRecord, type DiagnosticsEvent, type NeverSite, type Stamp } from '../src';

const at = (ms: number): Stamp => [ms, 0, '000000000000000a'];
const on = (id: string, entry = id): NeverSite => ({ id, entry, gone: false, at: at(1) });
const off = (id: string): NeverSite => ({ id, entry: id, gone: true, at: at(1) });

describe('which site an entry is for', () => {
  it.each<[string, string]>([
    ['bank.example', 'bank.example'],
    ['https://www.Bank.example/login?x=1', 'bank.example'],
    ['BANK.EXAMPLE.', 'bank.example'],
    ['bank.example:8443', 'bank.example'],
    // An address's host, whatever name and password are in front of it.
    ['https://me:x@bank.example/', 'bank.example'],
    ['https://me:y@mail.example/', 'mail.example'],
    ['http://[::1]/', '[::1]'],
    // The same without a scheme, and with another.
    ['me:x@two.example', 'two.example'],
    ['me@two.example/inbox', 'two.example'],
    ['[::1]:8080', '[::1]'],
    ['ftp://bank.example/x', 'bank.example'],
    ['bank.example:port', 'bank.example'],
    ['bank.example?x=1', 'bank.example'],
    ['bücher.example', 'xn--bcher-kva.example'],
    ['0x7f.1', '127.0.0.1'],
    // More slashes than a scheme has, and an address with a name before a port that isn't one.
    ['//mail.example.com', 'mail.example.com'],
    ['bank.example:pw@evil.example', 'evil.example'],
    // What's cut off goes to the end of the entry, line breaks and all, and what's left is read as it is.
    ['bank.example:a\nb', 'bank.example'],
    ['bank .example/x', 'bank .example/x'],
    // Dots at the end are cut once it's read, so a short IPv4 form with two isn't one.
    ['0x7f.1.', '127.0.0.1'],
    ['0x7f.1..', '0x7f.1'],
    // With everything under it, as an entry always means.
    ['*.bank.example', 'bank.example'],
    ['.bank.example', 'bank.example'],
    // One `www.` only.
    ['www.www.bank.example', 'www.bank.example'],
    // Anything else Settings takes has a key of its own.
    ['a.example, b.example', 'a.example, b.example'],
    ['My Bank', 'my bank'],
    ["o'bank.example", "o'bank.example"],
  ])('%s: %s', (entry, key) => {
    expect(neverSiteKey(entry)).toBe(key);
  });

  it.each<[string, string]>([
    ['me:x@two.example', 'https://two.example/'],
    ['*.bank.example', 'https://login.bank.example/'],
    ['*.bank.example', 'https://bank.example/'],
    ['.bank.example', 'https://login.bank.example/'],
    ['[::1]:8080', 'http://[::1]:8080/'],
  ])('%s keeps %s from being read', (entry, url) => {
    expect(isNeverReadable(url, [entry])).toBe(true);
    expect(isNeverReadable('https://me.example/', [entry])).toBe(false);
  });

  it('an address with a name in it keeps that site from being read, as any other way of writing it', () => {
    expect(isNeverReadable('https://bank.example/account', ['https://me:x@bank.example/'])).toBe(true);
    expect(isNeverReadable('https://www.bank.example/account', ['https://me:x@bank.example/'])).toBe(true);
    expect(isNeverReadable('https://me.example/', ['https://me:x@bank.example/'])).toBe(false);
    expect(isNeverReadable('http://[::1]:8080/x', ['http://[::1]/'])).toBe(true);
  });
});

describe('there’s one rule for which site an entry is for', () => {
  // (That no other place has one: apps/desktop's never-sites-rule.test.ts, which reads the sources.)
  it('diagnostics leaves out a frame’s errors however its site is written', () => {
    for (const entry of ['//mail.example.com', 'me:x@mail.example.com', 'ftp://mail.example.com', '*.mail.example.com', 'https://www.Mail.example.com/x']) {
      const events: DiagnosticsEvent[] = [
        { kind: 'console', call: { type: 'error', args: [{ type: 'string', value: 'SECRET in its frame' }], executionContextId: 2, timestamp: 1 } },
        { kind: 'log', entry: { source: 'network', level: 'error', text: 'SECRET of one that’s gone', timestamp: 2 } },
      ];
      const { entries } = diagnosticsEntries(events, {}, { sites: [entry], contexts: { 2: { origin: 'https://mail.example.com', frameId: 'f' } }, page: 'https://www.example.com/' });
      expect(JSON.stringify(entries), entry).not.toContain('SECRET');
      // The frame gone, its site the page's own: nothing says which frame a line was from.
      expect(JSON.stringify(diagnosticsEntries([events[1]!], {}, { sites: [entry], contexts: {}, page: 'https://www.example.com/' }).entries), entry).not.toContain('SECRET');
    }
  });
});

describe('isNeverReadable', () => {
  it('asks each host the page’s is under, and follows a list that changes', () => {
    const list = ['bank.example', 'deep.sub.mail.example', '10.0.0.1'];
    const never = (url: string) => isNeverReadable(url, list);
    expect(['https://bank.example/', 'https://www.bank.example./', 'https://a.b.bank.example/', 'https://x.deep.sub.mail.example/', 'http://10.0.0.1:8080/'].map(never)).toEqual(Array(5).fill(true));
    expect(['https://notbank.example/', 'https://example/', 'https://sub.mail.example/', 'http://0.0.1/', 'file:///bank.example'].map(never)).toEqual(Array(5).fill(false));
    list.push('news.example');
    expect(never('https://news.example/')).toBe(true);
    expect(isNeverReadable('https://news.example/', [])).toBe(false);
    expect(isNeverReadable('https://news.example/', ['', '  ', 'my bank'])).toBe(false);
  });
});

describe('the list, from the whole list and the sites’ records', () => {
  it.each<[string, unknown, NeverSite[], string[]]>([
    ['a live record is on it, whatever the list says', ['a.example'], [on('b.example')], ['a.example', 'b.example']],
    ['one that’s gone is off it, however it’s written there', ['https://www.b.example/', 'a.example'], [off('b.example')], ['a.example']],
    ['as the list has it, when both do', ['https://www.b.example/'], [on('b.example', 'b.example')], ['https://www.b.example/']],
    ['a site with no record yet, as the list has it', ['a.example'], [], ['a.example']],
    ['two ways of writing one site: both, as they were written', ['a.example', 'www.a.example'], [on('a.example')], ['a.example', 'www.a.example']],
    ['no list at all', undefined, [on('b.example'), on('a.example')], ['a.example', 'b.example']],
    ['a list with what isn’t a site in it', ['a.example', 7, '', null, 'x'.repeat(501)], [], ['a.example']],
    ['nothing', [], [off('a.example')], []],
  ])('%s', (_what, list, records, sites) => {
    expect(neverSitesOf(list, records)).toEqual(sites);
  });

  it('a record is for what its entry says, also when its id was made otherwise; one whose entry isn’t text, for its id', () => {
    expect(neverSiteOf('a.example', 'b.example', false, at(1))).toMatchObject({ entry: 'b.example', gone: false });
    expect(neverSitesOf([], [on('x', 'https://www.b.example/')])).toEqual(['https://www.b.example/']);
    // The site's own record gone, and another that's for it: on.
    expect(neverSitesOf(['www.b.example'], [off('b.example'), on('x', 'b.example')])).toEqual(['www.b.example']);
    expect(neverRecordsFor('b.example', [off('b.example'), on('x', 'www.b.example'), on('a.example')])).toEqual(['x']);
    expect(neverSiteOf('a.example', 7, undefined, at(1))).toMatchObject({ entry: 'a.example', gone: false });
    expect(neverSiteOf('a.example', 'https://www.a.example/', 1, at(1))).toMatchObject({ entry: 'https://www.a.example/', gone: false });
  });

  it('what a change to the list put on and took off goes by site', () => {
    expect(neverChange(['a.example', 'b.example'], ['www.a.example', 'c.example'])).toEqual({ added: ['c.example'], removed: ['b.example'] });
    expect(neverChange(['a.example', 'www.a.example'], ['a.example'])).toEqual({ added: [], removed: [] });
    expect(sameNeverSites(['a.example', 'b.example'], ['B.example', 'https://a.example/'])).toBe(true);
    expect([...neverKeys(['www.a.example', 'a.example'])]).toEqual([['a.example', 'www.a.example']]);
  });
});

describe('the list here', () => {
  const ctx = { now: 1, newId: () => 'x' };
  const start = (neverSites: string[]) => ({ ...emptyState(), settings: { ...DEFAULT_SETTINGS, assistant: { ...DEFAULT_SETTINGS.assistant, neverSites } } });

  it('one entry is put on or taken off, whatever else is on it by now', () => {
    const run = (neverSites: string[], site: string, on: boolean) => apply(start(neverSites), { t: 'assistant.neverSite', site, on }, ctx);
    expect(run(['a.example'], ' b.example ', true).state.settings.assistant.neverSites).toEqual(['a.example', 'b.example']);
    expect(run(['a.example', 'b.example'], 'a.example', false).state.settings.assistant.neverSites).toEqual(['b.example']);
    for (const [site, on] of [['a.example', true], ['b.example', false], ['  ', true]] as const) expect(run(['a.example'], site, on).patches).toEqual([]);
  });

  it('the same list set again changes nothing, so nothing is written for it', () => {
    const set = (neverSites: string[]) => apply(start(['a.example', 'b.example']), { t: 'settings.set', settings: { assistant: { neverSites } } }, ctx).patches.length;
    expect(set(['a.example', 'b.example'])).toBe(0);
    expect(set(['b.example', 'a.example'])).toBeGreaterThan(0);
    expect(set(['a.example'])).toBeGreaterThan(0);
  });

  it('a launch reads every site that sync can have made: any number, and as long as an entry can be', () => {
    const all = [...Array.from({ length: 3000 }, (_, i) => `site-${i}.example`), `https://long.example/${'x'.repeat(NEVER_ENTRY_MAX - 21)}`];
    expect(all.at(-1)).toHaveLength(NEVER_ENTRY_MAX);
    expect(restoreSettings({ assistant: { neverSites: all } }).assistant.neverSites).toEqual(all);
    expect(restoreSettings({ assistant: { neverSites: [7, null, 'x'.repeat(NEVER_ENTRY_MAX + 1), 'a.example'] } }).assistant.neverSites).toEqual(['a.example']);
  });
});

describe('what sync carries of it', () => {
  const assistant = (neverSites: string[]) => ({ enabled: true, neverSites });

  it('the list as it always went, and a mark that changes with it: never null, and never in a file', () => {
    const fields = localSettingFields('assistant', assistant(['a.example']), 'linux')!;
    expect(fields[NEVER_LIST]).toEqual(['a.example']);
    expect(fields[NEVER_MARK]).toBe(neverMark(['a.example']));
    expect(fields[NEVER_MARK]).toMatch(/^[0-9a-f]{8}$/);
    expect(localSettingFields('assistant', assistant([]), 'linux')![NEVER_MARK]).toMatch(/^[0-9a-f]{8}$/);
    expect(localSettingFields('assistant', assistant(['a.example', 'b.example']), 'linux')![NEVER_MARK]).not.toBe(fields[NEVER_MARK]);
    expect(settingFields('assistant', assistant(['a.example']), 'linux')).not.toHaveProperty([NEVER_MARK]);
    expect(settingsFromFields(fields, 'linux')['assistant']).toEqual(assistant(['a.example']));
  });

  it('a site’s record is taken with any key an entry can have', () => {
    const record = (id: string): DataRecord => ({ type: 'never-read', id, at: at(5), set: { entry: id, deleted: false } });
    for (const id of ['bank.example', '*,bank', 'a.example, b.example', "o'bank.example", '[::1]', 'x'.repeat(1000)]) expect(checkSyncRecord(record(id), () => ''), id.slice(0, 30)).toEqual(record(id));
    for (const id of ['', 'x'.repeat(1001)]) expect(checkSyncRecord(record(id), () => '')).toBeNull();
  });
});
