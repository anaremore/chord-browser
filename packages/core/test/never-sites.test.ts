/** The *Never read* list as sync carries it (#736): which site an entry is for, and what a list and the sites' records mean together. */
import { describe, expect, it } from 'vitest';
import { checkSyncRecord, isNeverReadable, localSettingFields, NEVER_LIST, NEVER_MARK, neverChange, neverKeys, neverMark, neverSiteKey, neverSiteOf, neverSitesOf, sameNeverSites, settingFields, settingsFromFields, type DataRecord, type NeverSite, type Stamp } from '../src';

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
    // Anything Settings takes has a key of its own, host or not.
    ['*.bank.example', '*.bank.example'],
    ['a.example, b.example', 'a.example, b.example'],
    ['My Bank', 'my bank'],
    ["o'bank.example", "o'bank.example"],
  ])('%s: %s', (entry, key) => {
    expect(neverSiteKey(entry)).toBe(key);
  });

  it('an address with a name in it keeps that site from being read, as any other way of writing it', () => {
    expect(isNeverReadable('https://bank.example/account', ['https://me:x@bank.example/'])).toBe(true);
    expect(isNeverReadable('https://www.bank.example/account', ['https://me:x@bank.example/'])).toBe(true);
    expect(isNeverReadable('https://me.example/', ['https://me:x@bank.example/'])).toBe(false);
    expect(isNeverReadable('http://[::1]:8080/x', ['http://[::1]/'])).toBe(true);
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

  it('a record whose entry is for another site, or isn’t text, keeps its own site on the list', () => {
    expect(neverSiteOf('a.example', 'b.example', false, at(1))).toMatchObject({ entry: 'a.example', gone: false });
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
    const record = (id: string): DataRecord => ({ type: 'never', id, at: at(5), set: { entry: id, deleted: false } });
    for (const id of ['bank.example', '*.bank.example', 'a.example, b.example', "o'bank.example", '[::1]', 'x'.repeat(1000)]) expect(checkSyncRecord(record(id), () => ''), id.slice(0, 30)).toEqual(record(id));
    for (const id of ['', 'x'.repeat(1001)]) expect(checkSyncRecord(record(id), () => '')).toBeNull();
  });
});
