/** The stand-in an extension's rulesets are set in before it loads (main/extensions/rules-only.ts, #686): its rules, and nothing that runs. */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rulesOnlyManifest, writeRulesOnly } from '../../src/main/extensions/rules-only';

let dir: string;
beforeEach(() => void (dir = mkdtempSync(join(tmpdir(), 'chord-rules-only-'))));
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const extension = (manifest: Record<string, unknown>, files: Record<string, string> = {}) => {
  for (const [name, text] of Object.entries({ 'manifest.json': JSON.stringify(manifest), ...files })) {
    mkdirSync(dirname(join(dir, 'ext', name)), { recursive: true });
    writeFileSync(join(dir, 'ext', name), text);
  }
  return join(dir, 'ext');
};
const resources = (...paths: string[]) => ({ manifest_version: 3, version: '1.0', key: 'K', declarative_net_request: { rule_resources: paths.map((path, i) => ({ id: `r${i}`, enabled: true, path })) } });

describe('the rules-only stand-in', () => {
  it('its ID, version, rulesets and every permission it declares, and none of what runs or a page could load', () => {
    expect(
      rulesOnlyManifest({
        ...resources('a.json'),
        permissions: ['tabs', 'declarativeNetRequestWithHostAccess', 'storage', 'declarativeNetRequest'],
        optional_permissions: ['history'],
        host_permissions: ['<all_urls>'],
        optional_host_permissions: ['https://*/*'],
        ...{ name: '__MSG_name__', default_locale: 'en', background: { service_worker: 'sw.js' }, content_scripts: [{}], action: { default_popup: 'p.html' }, options_page: 'o.html', devtools_page: 'd.html', web_accessible_resources: [{}], externally_connectable: {}, chrome_url_overrides: {}, side_panel: {}, sandbox: {} },
      }),
    ).toEqual({ manifest_version: 3, name: 'Rules', version: '1.0', key: 'K', permissions: ['tabs', 'declarativeNetRequestWithHostAccess', 'storage', 'declarativeNetRequest'], optional_permissions: ['history'], host_permissions: ['<all_urls>'], optional_host_permissions: ['https://*/*'], declarative_net_request: resources('a.json').declarative_net_request });
  });

  it('nothing to set: no rulesets, or Manifest V2: nothing is written', async () => {
    for (const manifest of [{ manifest_version: 3, version: '1' }, { ...resources(), version: '1' }, { ...resources('a.json'), manifest_version: 2 }]) {
      expect(await writeRulesOnly(extension(manifest), join(dir, 'out'))).toBe(false);
      expect(existsSync(join(dir, 'out'))).toBe(false);
    }
  });

  it('its rule files, as they are, wherever they’re named from; what was in the folder goes', async () => {
    mkdirSync(join(dir, 'out'));
    writeFileSync(join(dir, 'out', 'left.js'), 'from a Chord that was killed');
    expect(await writeRulesOnly(extension(resources('/rules/a.json', 'rules/a.json', 'b.json'), { 'rules/a.json': '[1]', 'b.json': '[2]', 'x.js': '1' }), join(dir, 'out'))).toBe(true);
    expect(readFileSync(join(dir, 'out', 'rules/a.json'), 'utf8')).toBe('[1]');
    expect(readFileSync(join(dir, 'out', 'b.json'), 'utf8')).toBe('[2]');
    for (const gone of ['left.js', 'x.js']) expect(existsSync(join(dir, 'out', gone))).toBe(false);
  });

  it('a ruleset named outside its folder: refused, and nothing is read or written there', async () => {
    writeFileSync(join(dir, 'secret.json'), 'mine');
    await expect(writeRulesOnly(extension(resources('../secret.json')), join(dir, 'out'))).rejects.toThrow('outside its folder');
    expect(existsSync(join(dir, 'secret.json'))).toBe(true);
    expect(existsSync(join(dir, 'out', 'manifest.json'))).toBe(false);
  });

  it('#690 r2, N1: its own manifest named as a ruleset, however it’s spelled: refused, and the real one is never written to', async () => {
    for (const path of ['manifest.json', '/manifest.json', 'MANIFEST.json', 'rules/../Manifest.JSON', 'manifest.json.', 'manifest.json ', 'manifest.json::$DATA']) {
      const from = extension(resources('a.json', path), { 'a.json': '[]' });
      const was = readFileSync(join(from, 'manifest.json'), 'utf8');
      await expect(writeRulesOnly(from, join(dir, 'out')), path).rejects.toThrow('its manifest named as a ruleset');
      expect(readFileSync(join(from, 'manifest.json'), 'utf8'), path).toBe(was);
    }
    // A file of another folder with that name is only a file.
    expect(await writeRulesOnly(extension(resources('rules/manifest.json'), { 'rules/manifest.json': '[3]' }), join(dir, 'out'))).toBe(true);
    expect(readFileSync(join(dir, 'out', 'rules/manifest.json'), 'utf8')).toBe('[3]');
  });
});
