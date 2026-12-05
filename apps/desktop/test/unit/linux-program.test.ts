/** The program a kind of link opens on Linux (app-links/linux-program.ts, #712): its desktop file, as `xdg-mime` names it, a stand-in here. */
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { linuxIcon, linuxProgram, readDesktopFile } from '../../src/main/app-links/linux-program';

describe('a desktop file', () => {
  const file = (...lines: string[]) => ['[Desktop Entry]', 'Type=Application', ...lines].join('\n');
  it.each<[string, string, string, ReturnType<typeof readDesktopFile>]>([
    ['its name and icon', file('Name=Zoom', 'Icon=zoom'), '', { name: 'Zoom', icon: 'zoom' }],
    ['in the person’s language', file('Name=Mail', 'Name[de]=Post', 'Name[pt]=Correio'), 'de_DE.UTF-8', { name: 'Post', icon: null }],
    ['their own country’s first', file('Name=Mail', 'Name[pt]=Correio', 'Name[pt_BR]=E-mail'), 'pt_BR.UTF-8', { name: 'E-mail', icon: null }],
    ['not another part’s', `${file('Name=Zoom')}\n[Desktop Action New]\nName=New window`, '', { name: 'Zoom', icon: null }],
    ['with no name of its own', '[Desktop Action New]\nName=New window', '', null],
    ['said to be gone', file('Name=Zoom', 'Hidden=true'), '', null],
    ['comments, spaces and escapes', file('#Name=No', 'Name = A\\sb\\\\c'), '', { name: 'A b\\c', icon: null }],
    ['Windows’ line ends', file('Name=Zoom').replaceAll('\n', '\r\n'), '', { name: 'Zoom', icon: null }],
  ])('%s', (_, text, locale, program) => {
    expect(readDesktopFile(text, locale)).toEqual(program);
  });
});

describe.skipIf(process.platform === 'win32')('found', () => {
  let dir: string;
  let env: NodeJS.ProcessEnv;
  const put = (path: string, data: string | Buffer) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), data);
  };
  /** `xdg-mime`, answering so for `query default x-scheme-handler/<kind>`. */
  const mime = (script: string) => {
    put('bin/xdg-mime', `#!/bin/sh\n${script}\n`);
    chmodSync(join(dir, 'bin/xdg-mime'), 0o755);
  };
  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'chord-linux-program-'));
    env = { PATH: `${join(dir, 'bin')}${delimiter}/usr/bin${delimiter}/bin`, XDG_DATA_HOME: join(dir, 'own'), XDG_DATA_DIRS: `${join(dir, 'a')}:${join(dir, 'b')}:relative` };
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));
  const desktop = (name: string) => `[Desktop Entry]\nName=${name}\nIcon=prog\n`;

  it('by the kind asked for, the person’s own file first', async () => {
    mime('[ "$1 $2 $3" = "query default x-scheme-handler/zoommtg" ] && echo Zoom.desktop');
    put('b/applications/Zoom.desktop', desktop('Zoom in b'));
    expect(await linuxProgram('zoommtg', env)).toEqual({ name: 'Zoom in b', icon: 'prog', path: join(dir, 'b/applications/Zoom.desktop') });
    put('own/applications/Zoom.desktop', desktop('Zoom of mine'));
    // Where it was found: what *Always* is kept for (#899).
    expect(await linuxProgram('zoommtg', env)).toMatchObject({ name: 'Zoom of mine', path: join(dir, 'own/applications/Zoom.desktop') });
    await expect(linuxProgram('other', env)).rejects.toThrow();
  });

  it('a file in a folder is named with a dash', async () => {
    mime('echo kde-mail.desktop');
    put('a/applications/kde/mail.desktop', desktop('Mail'));
    expect(await linuxProgram('mailto', env)).toMatchObject({ name: 'Mail', path: join(dir, 'a/applications/kde/mail.desktop') });
  });

  it.each(['a/b/c.desktop', 'a/b-c.desktop', 'a-b/c.desktop', 'a-b-c.desktop'])('any of its dashes: %s', async (file) => {
    mime('echo a-b-c.desktop');
    put(`a/applications/${file}`, desktop('Mail'));
    expect((await linuxProgram('mailto', env))!.name).toBe('Mail');
  });

  it('an `xdg-mime` that takes too long can’t tell: never waited for without end', async () => {
    mime('exec sleep 60');
    await expect(linuxProgram('zoommtg', env)).rejects.toThrow();
  }, 30_000);

  it.each([
    ['none', 'echo'],
    ['a path', 'echo ../../etc/x.desktop'],
    ['something else', 'echo zoom'],
    ['a file that isn’t there', 'echo gone.desktop'],
  ])('%s: no program', async (_, script) => {
    mime(script);
    put('etc/x.desktop', desktop('X'));
    expect(await linuxProgram('zoommtg', env)).toBeNull();
  });

  it('its icon, from its path or the theme, as its file is', async () => {
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2]);
    expect(await linuxIcon(null, env)).toBeNull();
    expect(await linuxIcon('prog', env)).toBeNull();
    put('b/icons/hicolor/scalable/apps/prog.svg', '<svg/>');
    expect(await linuxIcon('prog', env)).toBe(`data:image/svg+xml;base64,${Buffer.from('<svg/>').toString('base64')}`);
    put('b/icons/hicolor/48x48/apps/prog.png', png);
    const address = `data:image/png;base64,${png.toString('base64')}`;
    expect(await linuxIcon('prog', env)).toBe(address);
    expect(await linuxIcon(join(dir, 'b/icons/hicolor/48x48/apps/prog.png'), env)).toBe(address);
    put('own/x.png', 'not a picture');
    expect(await linuxIcon(join(dir, 'own/x.png'), env)).toBeNull();
    put('own/large.png', Buffer.concat([png, Buffer.alloc(300 * 1024)]));
    expect(await linuxIcon(join(dir, 'own/large.png'), env)).toBeNull();
    expect(await linuxIcon('../prog', env)).toBeNull();
    // One that never ends isn't read (a pipe, /dev/zero).
    expect(await linuxIcon('/dev/zero', env)).toBeNull();
  });
});
