/** Hands a link to its program (#712), by the system's own way. */
import type { Shell } from 'electron';
import type { AppLink } from './address';

/**
 * On Linux, Electron opens a mail link with `xdg-email`, which takes it apart and starts some mail programs with text of its own
 * making (Thunderbird with `to='…',subject=…`), where a link's words could be read as a file to attach. `xdg-open`, which
 * every other kind goes by, hands it over whole, to the program the card names. `openPath` is Electron's way to it (measured): it
 * also goes to the folder before the last `/`, and starts nothing if there's none, so that's escaped, which says the same.
 */
export async function openLink({ kind, address }: AppLink, shell: Pick<Shell, 'openExternal' | 'openPath'>, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (platform !== 'linux' || kind !== 'mailto') return await shell.openExternal(address);
  // Its message would name the address.
  if (await shell.openPath(address.replaceAll('/', '%2F'))) throw new Error('xdg-open');
}
