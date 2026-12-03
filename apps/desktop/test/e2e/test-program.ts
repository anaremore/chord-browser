/**
 * A program of the test's own that the system opens `testprogram:` links with, on each system as an installed one is, and what it was
 * given (#712). Measured in S22's spike. Taken out again at the end. No digit in the kind: `xdg-open` takes one for a file's name.
 */
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';

export const KIND = 'testprogram';
const LSREGISTER = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';

export interface TestProgram {
  /** Its name, as the system has it. */
  name: string;
  /** The addresses it was given, in order. */
  got(): string[];
  remove(): void;
}

export function installTestProgram(): TestProgram {
  const dir = mkdtempSync(join(tmpdir(), 'chord-program-'));
  const log = join(dir, 'got.log');
  const script = join(dir, 'program.cjs');
  // One line for each time it's run: its arguments, as JSON.
  writeFileSync(script, `require('fs').appendFileSync(${JSON.stringify(log)}, JSON.stringify(process.argv.slice(2)) + '\\n')`);
  const got = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').filter(Boolean) : []);
  const args = () => got().map((line) => (JSON.parse(line) as string[]).join(' '));
  if (process.platform === 'linux') {
    const folder = join(homedir(), '.local/share/applications');
    const file = join(folder, 'chord-e2e-program.desktop');
    mkdirSync(folder, { recursive: true });
    const icon = join(dir, 'icon.png');
    writeFileSync(icon, Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64'));
    writeFileSync(file, `[Desktop Entry]\nType=Application\nName=Chord Test Program\nExec=${process.execPath} ${script} %u\nIcon=${icon}\nMimeType=x-scheme-handler/${KIND};x-scheme-handler/mailto;\nNoDisplay=true\n`);
    // Mail links too: Chord opens them its own way here (main/app-links/open.ts).
    execFileSync('xdg-mime', ['default', 'chord-e2e-program.desktop', `x-scheme-handler/${KIND}`, 'x-scheme-handler/mailto']);
    return { name: 'Chord Test Program', got: args, remove: () => rmSync(file, { force: true }) };
  }
  if (process.platform === 'win32') {
    const key = `HKCU\\Software\\Classes\\${KIND}`;
    const add = (...more: string[]) => execFileSync('reg', ['add', ...more, '/f']);
    add(key, '/ve', '/d', 'URL:Chord Test Program');
    add(key, '/v', 'URL Protocol', '/d', '');
    add(`${key}\\shell\\open\\command`, '/ve', '/d', `"${process.execPath}" "${script}" "%1"`);
    // Windows names the program by its file's own description.
    return { name: 'Node.js JavaScript Runtime', got: args, remove: () => execFileSync('reg', ['delete', key, '/f']) };
  }
  const bundle = join(homedir(), 'Applications', 'Chord Test Program.app');
  mkdirSync(join(homedir(), 'Applications'), { recursive: true });
  execFileSync('osacompile', ['-o', bundle, '-e', `on open location u\ndo shell script "printf '%s\\\\n' " & quoted form of u & " >> " & quoted form of ${JSON.stringify(log)}\nend open location`]);
  const plist = (command: string) => execFileSync('/usr/libexec/PlistBuddy', ['-c', command, join(bundle, 'Contents/Info.plist')]);
  for (const command of ['Add :CFBundleURLTypes array', 'Add :CFBundleURLTypes:0 dict', 'Add :CFBundleURLTypes:0:CFBundleURLName string testprogram', 'Add :CFBundleURLTypes:0:CFBundleURLSchemes array', `Add :CFBundleURLTypes:0:CFBundleURLSchemes:0 string ${KIND}`]) plist(command);
  execFileSync('codesign', ['--force', '--deep', '-s', '-', bundle]);
  execFileSync(LSREGISTER, ['-f', bundle]);
  return {
    name: 'Chord Test Program',
    got,
    remove: () => {
      execFileSync(LSREGISTER, ['-u', bundle]);
      rmSync(bundle, { recursive: true, force: true });
    },
  };
}
