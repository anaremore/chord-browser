/**
 * The program a kind of link opens on Linux: its name and icon (#712). Electron's own lookup (GLib's) holds main up for 130 to 180 ms
 * the first time, so it's asked of `xdg-mime`, in a process of its own: what `xdg-open`, which opens the link, goes by too. Its
 * name is its desktop file's.
 */
import { execFile } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { isAbsolute, join } from 'node:path';
import { promisify } from 'node:util';

export interface LinuxProgram {
  name: string;
  /** Its desktop file, where it was found: what *Always* is kept for (#899). Two programs can share what they start; not a file. */
  path: string;
  /** Its icon, as the desktop file has it: a path, or a name in the icon theme. */
  icon: string | null;
}

/** A lookup that hangs is none. */
const LOOKUP_MS = 3000;
const LARGEST_ICON = 256 * 1024;
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
const ICON_SIZES = ['64x64', '48x48', '128x128', '256x256', '32x32'];

/** Where programs' files are, in the order they count (the desktop's own rule). */
function dataFolders(env: NodeJS.ProcessEnv): string[] {
  const own = env['XDG_DATA_HOME'] || join(homedir(), '.local/share');
  return [own, ...(env['XDG_DATA_DIRS'] || '/usr/local/share:/usr/share').split(':').filter(isAbsolute)];
}

/** What a desktop file says of its program: the name in the person's language if it has one. */
export function readDesktopFile(text: string, locale = ''): Omit<LinuxProgram, 'path'> | null {
  const entry = new Map<string, string>();
  let inside = false;
  for (const line of text.split(/\r?\n/)) {
    if (line.startsWith('[')) inside = line.trim() === '[Desktop Entry]';
    const at = line.indexOf('=');
    if (inside && at > 0 && !line.startsWith('#')) entry.set(line.slice(0, at).trim(), line.slice(at + 1).trim());
  }
  // `pt_BR.UTF-8`: pt_BR, then pt.
  const language = locale.split('.')[0]!;
  const name = [`Name[${language}]`, `Name[${language.split('_')[0]}]`, 'Name'].map((key) => entry.get(key)).find(Boolean);
  if (!name || entry.get('Hidden') === 'true') return null;
  return { name: name.replace(/\\([snt\\])/g, (_, c: string) => (c === '\\' ? '\\' : ' ')), icon: entry.get('Icon') || null };
}

/** A desktop file by its name, where a dash can also be a folder: `a-b-c.desktop` is `a/b/c.desktop` or `a/b-c.desktop` too. Its text and where it is. */
async function desktopFile(folder: string, name: string): Promise<{ text: string; path: string } | null> {
  const path = join(folder, name);
  const text = await readFile(path, 'utf8').catch(() => null);
  if (text !== null) return { text, path };
  for (let at = name.indexOf('-', 1); at > 0; at = name.indexOf('-', at + 1)) {
    const inside = join(folder, name.slice(0, at));
    if (name.startsWith('.') || !(await stat(inside).catch(() => null))?.isDirectory()) continue;
    const found = await desktopFile(inside, name.slice(at + 1));
    if (found !== null) return found;
  }
  return null;
}

/** Null for none. Rejects when that can't be told: no `xdg-mime`, or one that takes too long. */
export async function linuxProgram(kind: string, env: NodeJS.ProcessEnv = process.env): Promise<LinuxProgram | null> {
  const run = promisify(execFile);
  const { stdout } = await run('xdg-mime', ['query', 'default', `x-scheme-handler/${kind}`], { env, timeout: LOOKUP_MS });
  const file = stdout.trim().split('\n')[0]!.trim();
  // A desktop file's name, never a path.
  if (!/^[^/]+\.desktop$/.test(file)) return null;
  for (const folder of dataFolders(env)) {
    const found = await desktopFile(join(folder, 'applications'), file);
    if (found === null) continue;
    const program = readDesktopFile(found.text, env['LC_ALL'] || env['LC_MESSAGES'] || env['LANG']);
    return program && { ...program, path: found.path };
  }
  return null;
}

/** A program's icon as a data: address, as its file is; null for none, one too large for a card, or another format. */
export async function linuxIcon(icon: string | null, env: NodeJS.ProcessEnv = process.env): Promise<string | null> {
  for (const file of icon ? iconFiles(icon, env) : []) {
    // Its size first: the file is whatever a desktop file names.
    const known = await stat(file).catch(() => null);
    if (!known?.isFile() || known.size > LARGEST_ICON) continue;
    const image = await readFile(file).catch(() => null);
    if (!image) continue;
    if (image.subarray(0, 4).equals(PNG)) return `data:image/png;base64,${image.toString('base64')}`;
    if (/\.svg$/i.test(file)) return `data:image/svg+xml;base64,${image.toString('base64')}`;
  }
  return null;
}

/** An icon's files to try, best first: the one named, or the theme every other falls back to. */
function iconFiles(icon: string, env: NodeJS.ProcessEnv): string[] {
  if (isAbsolute(icon)) return [icon];
  if (icon.includes('/')) return [];
  const folders = dataFolders(env);
  return [...folders.flatMap((folder) => ICON_SIZES.map((size) => join(folder, 'icons/hicolor', size, 'apps', `${icon}.png`))), ...folders.map((folder) => join(folder, 'icons/hicolor/scalable/apps', `${icon}.svg`)), ...folders.map((folder) => join(folder, 'pixmaps', `${icon}.png`))];
}
