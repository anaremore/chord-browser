/**
 * A stand-in for an extension with only its declarativeNetRequest rules in it (#686): its ID, version, permissions and rule
 * files, and nothing that runs or that a page could load (no worker, script, page or web-accessible file). Chrome sets a new
 * version's rulesets as its manifest says before its worker runs, and a blocker then puts back the lists you chose. Electron
 * sets none, so Chord sets them while this is loaded, then loads the real one. Chromium keeps them, by the extension's ID and
 * each rule file's checksum.
 */
import { copyFile, link, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';

interface RulesManifest {
  manifest_version?: number;
  version?: string;
  key?: string;
  permissions?: unknown[];
  optional_permissions?: unknown[];
  host_permissions?: unknown[];
  optional_host_permissions?: unknown[];
  declarative_net_request?: { rule_resources?: { id: string; enabled?: boolean; path: string }[] };
}

/** The stand-in's manifest; null if there's nothing to set (no rulesets, or an older manifest). */
export function rulesOnlyManifest(m: RulesManifest): (RulesManifest & { name: string }) | null {
  if (m.manifest_version !== 3 || !m.declarative_net_request?.rule_resources?.length) return null;
  return {
    manifest_version: 3,
    name: 'Rules',
    version: m.version,
    // Its ID: without it, Chromium would make one from the folder.
    ...(m.key ? { key: m.key } : {}),
    // Every permission it has or may ask for, as it declares them: Chromium keeps what's granted, and what those permissions
    // keep (its alarms, say), by the extension's ID, and could let go of it for a manifest without them.
    ...Object.fromEntries((['permissions', 'optional_permissions', 'host_permissions', 'optional_host_permissions'] as const).flatMap((key) => (m[key] ? [[key, m[key]]] : []))),
    declarative_net_request: m.declarative_net_request,
  };
}

/** Writes the stand-in for the extension unpacked at `from` into `to` (replaced if it's there). False: nothing to set. */
export async function writeRulesOnly(from: string, to: string): Promise<boolean> {
  const manifest = rulesOnlyManifest(JSON.parse((await readFile(join(from, 'manifest.json'), 'utf8')).replace(/^\s+/, '')) as RulesManifest);
  if (!manifest) return false;
  await rm(to, { recursive: true, force: true });
  await mkdir(to, { recursive: true });
  const within = resolve(from) + sep;
  for (const { path } of manifest.declarative_net_request!.rule_resources!) {
    const source = resolve(from, `.${sep}${path}`);
    if (!source.startsWith(within)) throw new Error(`a ruleset outside its folder: ${path}`);
    const target = resolve(to, `.${sep}${path}`);
    await mkdir(dirname(target), { recursive: true });
    // Linked, where the disk can: a blocker's rules are tens of megabytes. Two rulesets can name one file.
    await link(source, target).catch(async (error: NodeJS.ErrnoException) => {
      if (error.code !== 'EEXIST') await copyFile(source, target);
    });
  }
  await writeFile(join(to, 'manifest.json'), JSON.stringify(manifest));
  return true;
}
