/** Which AppImage is Chord's own (app-image.ts): what it's started by may have said of another (Fable's S2 on #835). */
import { expect, it } from 'vitest';
import { ownAppImage } from '../../src/main/app-image';

const image = { APPIMAGE: '/apps/Chord.AppImage', APPDIR: '/tmp/.mount_ChordX' };
it.each([
  ['runs from its own', image, '/tmp/.mount_ChordX/chord', '/apps/Chord.AppImage'],
  ['…unpacked to a folder with a slash at its end', { ...image, APPDIR: '/home/me/squashfs-root/' }, '/home/me/squashfs-root/chord', '/apps/Chord.AppImage'],
  ['a .deb’s, started by another AppImage’s app', { APPIMAGE: '/apps/Other.AppImage', APPDIR: '/tmp/.mount_Other' }, '/opt/Chord/chord', undefined],
  ['in a folder whose name only begins the same', image, '/tmp/.mount_ChordXY/chord', undefined],
  ['no AppImage', {}, '/opt/Chord/chord', undefined],
  ['half of it', { APPIMAGE: '/apps/Other.AppImage' }, '/opt/Chord/chord', undefined],
])('%s', (_what, env, execPath, own) => {
  expect(ownAppImage(env, execPath)).toBe(own);
});
