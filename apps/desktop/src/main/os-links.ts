/**
 * How links reach Chord from the OS once it's the default browser
 * (ARCHITECTURE.md §15): the command lines other apps launch it with, and
 * Windows' record of which browser opens web links. Pure, so it's unit-tested.
 *
 * Windows passes a link after `--single-argument`, as Chrome's registration
 * does, so a crafted link can't add command-line switches. Linux passes them
 * as plain arguments (`%U`); a file the OS opens with Chord arrives as a path.
 */
import { isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';

/** One click shouldn't open a flood of tabs, whatever the command line says. */
const MAX_URLS = 20;

/** Windows starts nothing with a longer command line than 32,767 characters; a little is left for what Electron adds. */
const COMMAND_LINE_MAX = 32_000;

/** A link or file Chord can open as a tab, as a URL; null for anything else. */
export function openable(text: string): string | null {
  const value = text.trim().replace(/^"(.*)"$/s, '$1');
  if (/^(https?|file):\/\//i.test(value)) {
    try {
      return new URL(value).href;
    } catch {
      return null;
    }
  }
  if (isAbsolute(value) && /\.(html?|xhtml)$/i.test(value)) return pathToFileURL(value).href;
  return null;
}

/**
 * The URLs on a command line, in order, without duplicates. Switches and
 * Chord's own paths are skipped. After `--single-argument` only one link
 * counts, the first one found: a running Chord's second-instance argv can
 * come reordered with switches added (Electron documents this; macOS and
 * Linux do it), so it isn't always the very next argument.
 */
export function urlsFromArgv(argv: readonly string[]): string[] {
  const single = argv.indexOf('--single-argument');
  const urls: string[] = [];
  for (const arg of single >= 0 ? argv.slice(single + 1) : argv) {
    const url = arg.startsWith('-') ? null : openable(arg);
    if (url && !urls.includes(url)) urls.push(url);
    if (urls.length === (single >= 0 ? 1 : MAX_URLS)) break;
  }
  return urls;
}

/**
 * Chord starts itself again once it's gone (#826): as it was started, with these links in place of its own.
 *
 * - **Its own arguments** are those before `--single-argument` and `--`. What comes after is another app's word (a link,
 *   and whatever it was split into), and no switch while it's there: passed on without it, it would be one.
 * - **Chord comes back first,** with as many links as a command line holds.
 * - **Links go after `--`.** On Windows Electron starts nothing that has an argument after a link, unless it's there.
 *
 * `as`: another file than the one that runs (an AppImage's, as what it unpacked goes with it); null, an update's installer
 * opens Chord.
 */
export function startAgainWith(urls: readonly string[], deps: { argv: readonly string[]; as: { execPath?: string } | null; relaunch(options: { args: string[]; execPath?: string }): void }): void {
  if (!deps.as) return;
  const end = deps.argv.findIndex((arg) => arg === '--single-argument' || arg === '--');
  const own = deps.argv.slice(1, end < 0 ? undefined : end).filter((arg) => !openable(arg));
  // As many as fit, each in its quotes. This file is named twice, as Electron's helper starts it.
  let room = COMMAND_LINE_MAX - [deps.argv[0] ?? '', deps.argv[0] ?? '', deps.as.execPath ?? '', ...own].reduce((all, arg) => all + arg.length + 3, 0);
  const links = urls.slice(0, MAX_URLS).filter((url) => url.length + 3 <= room && (room -= url.length + 3) >= 0);
  deps.relaunch({ args: [...own, ...(links.length > 0 ? ['--', ...links] : [])], ...deps.as });
}

/** The ProgId value in `reg query … /v ProgId` output, if there is one. */
export function progIdIn(regOutput: string): string | null {
  return /^\s*ProgId\s+REG_SZ\s+(\S+)\s*$/im.exec(regOutput)?.[1] ?? null;
}
