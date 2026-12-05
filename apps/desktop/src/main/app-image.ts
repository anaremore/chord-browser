/**
 * The AppImage this Chord runs from, if it does. An AppImage says where it is in `APPIMAGE`, and where it's unpacked in
 * `APPDIR`, and whatever it starts has both: a Chord from a .deb, started by another AppImage's app, would take that app's
 * file for its own, start it in its place, or put an update there.
 */
import { realpathSync } from 'node:fs';

export function ownAppImage(env: NodeJS.ProcessEnv = process.env, execPath: string = process.execPath): string | undefined {
  const { APPIMAGE: image, APPDIR: folder } = env;
  if (!image || !folder) return undefined;
  const real = (path: string) => {
    try {
      return realpathSync(path);
    } catch {
      return path;
    }
  };
  return real(execPath).startsWith(`${real(folder).replace(/\/+$/, '')}/`) ? image : undefined;
}
