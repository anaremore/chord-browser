import { describe, expect, it, vi } from 'vitest';
import { openable, progIdIn, startAgainWith, urlsFromArgv } from '../../src/main/os-links';

describe('urlsFromArgv', () => {
  it('takes the one argument after --single-argument, whatever it contains', () => {
    // Chromium hands everything after the switch over as one argument: a crafted link can't add switches.
    expect(urlsFromArgv(['C:\\Chord\\Chord.exe', '--single-argument', 'https://example.com/a" --inspect=9229'])).toEqual([
      'https://example.com/a%22%20--inspect=9229',
    ]);
  });

  it('finds the link after --single-argument when a hand-off added switches in between', () => {
    expect(urlsFromArgv(['/opt/Chord/chord', '--single-argument', '--original-process-start-time=13', 'https://x.example/', 'https://y.example/'])).toEqual([
      'https://x.example/',
    ]);
    // Development: Electron's own app-folder argument can land after it too.
    expect(urlsFromArgv(['electron', '--single-argument', '/work/chord/apps/desktop', 'https://x.example/'])).toEqual(['https://x.example/']);
  });

  it('collects web links from a plain command line and skips switches and Chord itself', () => {
    expect(urlsFromArgv(['/opt/Chord/chord', '--no-sandbox', 'https://a.example/', 'http://b.example/x', 'https://a.example/'])).toEqual([
      'https://a.example/',
      'http://b.example/x',
    ]);
    expect(urlsFromArgv(['electron', 'Z:\\Projects\\chord-browser\\apps\\desktop', '--remote-debugging-port=0'])).toEqual([]);
  });

  it('ignores schemes Chord shouldn’t be launched with', () => {
    expect(urlsFromArgv(['chord', 'javascript:alert(1)', 'chrome://settings', 'mailto:a@b.c', 'ftp://x'])).toEqual([]);
  });

  it('caps a flood of links', () => {
    expect(urlsFromArgv(Array.from({ length: 50 }, (_, i) => `https://e.example/${i}`))).toHaveLength(20);
  });
});

describe('openable', () => {
  it('turns an absolute path to a web page into a file URL', () => {
    const url = openable('/tmp/page.html');
    expect(url).toMatch(/^file:\/\/.*\/tmp\/page\.html$/);
    expect(openable('"/tmp/page.htm"')).toMatch(/^file:\/\/.*\/tmp\/page\.htm$/);
  });

  it('refuses other files and relative paths', () => {
    expect(openable('/tmp/run.exe')).toBeNull();
    expect(openable('page.html')).toBeNull();
  });
});

describe('progIdIn', () => {
  it('reads the ProgId from reg query output', () => {
    const output = '\r\nHKEY_CURRENT_USER\\Software\\...\\https\\UserChoice\r\n    ProgId    REG_SZ    ChordHTML\r\n\r\n';
    expect(progIdIn(output)).toBe('ChordHTML');
    expect(progIdIn('ERROR: The system was unable to find the specified registry key or value.')).toBeNull();
  });
});

/** Electron's own check on Windows (shell/app/command_line_args.cc, electron_main_win.cc): what starts with such arguments, the relauncher too. */
const electronStarts = (argv: readonly string[]): boolean => {
  const end = argv.indexOf('--');
  const checked = end < 0 ? argv : argv.slice(0, end);
  const link = checked.findIndex((arg) => /^[a-z][a-z0-9+.-]+:/i.test(arg));
  return link < 0 || link === checked.length - 1;
};
/** What Chromium takes for a switch. */
const switches = (argv: readonly string[]) => argv.slice(0, argv.indexOf('--') < 0 ? undefined : argv.indexOf('--')).filter((arg) => /^(-|\/(?!work|apps|opt))/.test(arg));

describe('startAgainWith: Chord started again once it has gone (#826)', () => {
  const exe = 'C:\\Chord\\Chord.exe';
  const [a, b] = ['https://a.example/', 'https://b.example/x?y=1'];
  it.each([
    ['as it was started, with the new link', ['/opt/chord', '--ozone-platform=wayland'], [a], ['--ozone-platform=wayland', '--', a]],
    ['with none', [exe], [], []],
    ['never the links of its own start', ['/opt/chord', 'https://old.example/', '--no-sandbox'], [a], ['--no-sandbox', '--', a]],
    ['nor those of a Chord that was started again', [exe, '--user-data-dir=D:\\mine', '--', 'https://old.example/'], [b], ['--user-data-dir=D:\\mine', '--', b]],
    ['a folder it runs from stays (a development build)', ['electron', '/work/apps/desktop', '--no-first-run'], [a], ['/work/apps/desktop', '--no-first-run', '--', a]],
    ['what another app put after --single-argument was no switch, and doesn’t become one', [exe, '--user-data-dir=D:\\mine', '--single-argument', '--inspect=9229', '--no-sandbox', '/no-sandbox', 'x'], [a], ['--user-data-dir=D:\\mine', '--', a]],
    ['nor what a link with spaces was split into', [exe, '--single-argument', 'https://old.example/', '--gpu-launcher=calc'], [], []],
  ])('%s', (_what, argv, urls, args) => {
    const relaunch = vi.fn();
    startAgainWith(urls, { argv, as: {}, relaunch });
    expect(relaunch.mock.calls).toEqual([[{ args }]]);
    // Electron starts it, with the switches it had and no other, and it opens those links.
    expect([electronStarts([exe, ...args]), urlsFromArgv([exe, ...args])]).toEqual([true, urls]);
    const before = argv.indexOf('--single-argument');
    expect(switches(args)).toEqual(switches(argv.slice(1, before < 0 ? undefined : before)));
  });

  it('many links: up to as many as one start opens, and Electron starts with them', () => {
    const relaunch = vi.fn();
    const urls = Array.from({ length: 25 }, (_, i) => `https://example.com/${i}`);
    startAgainWith(urls, { argv: [exe], as: {}, relaunch });
    const { args } = relaunch.mock.calls[0]![0] as { args: string[] };
    expect(args).toEqual(['--', ...urls.slice(0, 20)]);
    expect([electronStarts([exe, ...args]), electronStarts([exe, ...urls])]).toEqual([true, false]);
    expect(urlsFromArgv([exe, ...args])).toEqual(urls.slice(0, 20));
  });

  it('links too long for Windows’ command line: Chord comes back with as many as fit, in order', () => {
    const relaunch = vi.fn();
    const long = (n: number, length: number) => `https://example.com/${n}/${'a'.repeat(length)}`;
    const urls = [long(0, 12_000), long(1, 12_000), long(2, 12_000), long(3, 100), long(4, 40_000)];
    startAgainWith(urls, { argv: [exe, '--user-data-dir=D:\\mine'], as: {}, relaunch });
    const { args } = relaunch.mock.calls[0]![0] as { args: string[] };
    expect(args).toEqual(['--user-data-dir=D:\\mine', '--', urls[0], urls[1], urls[3]]);
    expect([exe, exe, ...args].join('" "').length).toBeLessThan(32_767);
    startAgainWith([urls[4]!], { argv: [exe], as: {}, relaunch });
    expect(relaunch.mock.lastCall).toEqual([{ args: [] }]);
  });

  it('an AppImage’s own file; and not at all when an installer does it', () => {
    const relaunch = vi.fn();
    startAgainWith([a], { argv: ['/tmp/.mount_x/chord'], as: { execPath: '/apps/Chord.AppImage' }, relaunch });
    expect(relaunch.mock.calls).toEqual([[{ args: ['--', a], execPath: '/apps/Chord.AppImage' }]]);
    startAgainWith([a], { argv: ['/tmp/.mount_x/chord'], as: null, relaunch });
    expect(relaunch).toHaveBeenCalledTimes(1);
  });
});
