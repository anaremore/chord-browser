/**
 * Finding the user's own Claude Code and Codex (ARCHITECTURE.md §11.1,
 * docs/research/assistant.md §1.7, §3.5, §4.3–4.4). Chord spawns only real
 * executables with shell:false (npm's .cmd shims are followed to the binary
 * they wrap), reads sign-in state from each CLI's own exit code, and never
 * opens a credential file or logs a CLI's auth output.
 */
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import type { AssistantCli, AssistantProvider } from '@chord/core';
import { app } from 'electron';
import { defaultWslDistro, probeWsl, quoteWindowsArg, spawnSpec, wslLaunch, wslSignInArgs, wslTarget, type Launch, type WslTarget } from './launch';

import { localModels, ollamaUrl, type LocalModel } from './ollama';

export type { Launch } from './launch';

export interface ProviderStatus {
  provider: AssistantProvider;
  installed: boolean;
  /** Shown in Settings so the user can see which install Chord uses. */
  path: string | null;
  version: string | null;
  signedIn: boolean | null;
  /** How it's billed: a subscription sign-in, or an API key the user set (research §1.7: say so). */
  billing: 'subscription' | 'api-key' | 'other' | null;
  /** Older than Chord's minimum: the assistant warns but still tries (research §4.3: warn, don't block). */
  tooOld: boolean;
  /** Installed only inside WSL (Windows): the distro it runs in. */
  wsl: string | null;
  /** Ollama: the chat models on this computer, or null when it isn't running (`installed` is then false). */
  models?: LocalModel[] | null;
}

/** A provider as detected: its status (shown in Setup and Settings), and how to start it (main only: never sent to a page). */
export interface Detected {
  status: ProviderStatus;
  launch: Launch | null;
}

export const notInstalled = (provider: AssistantProvider): ProviderStatus => ({ provider, installed: false, path: null, version: null, signedIn: null, billing: null, tooOld: false, wsl: null });

/** research §11: the flags the assistant uses arrived by these versions. */
const MIN_VERSION: Record<AssistantCli, string> = { claude: '2.1.268', codex: '0.160.0' };

const exe = (name: string) => (process.platform === 'win32' ? `${name}.exe` : name);

function compareVersions(a: string, b: string): number {
  const pa = a.split('.').map(Number);
  const pb = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) {
    const d = (pa[i] ?? 0) - (pb[i] ?? 0);
    if (d !== 0) return d;
  }
  return 0;
}

const parseVersion = (text: string): string | null => /(\d+\.\d+\.\d+)/.exec(text)?.[1] ?? null;

let shellPath: Promise<string> | null = null;
/** GUI apps don't inherit the login shell's PATH on macOS and Linux (research §4.3, lesson 2). */
function loginShellPath(): Promise<string> {
  if (process.platform === 'win32') return Promise.resolve('');
  shellPath ??= new Promise((done) => {
    const shell = process.env['SHELL'] || '/bin/zsh';
    execFile(shell, ['-ilc', 'printf %s "$PATH"'], { timeout: 5000 }, (error, stdout) => done(error ? '' : stdout.trim()));
  });
  return shellPath;
}

async function searchPath(): Promise<string[]> {
  const home = homedir();
  const known =
    process.platform === 'win32'
      ? [
          join(home, '.local', 'bin'),
          join(process.env['APPDATA'] ?? join(home, 'AppData', 'Roaming'), 'npm'),
          join(process.env['LOCALAPPDATA'] ?? join(home, 'AppData', 'Local'), 'Programs', 'OpenAI', 'Codex', 'bin'),
          join(process.env['LOCALAPPDATA'] ?? join(home, 'AppData', 'Local'), 'pnpm'),
          join(home, 'scoop', 'shims'),
          join(home, '.volta', 'bin'),
        ]
      : [join(home, '.local', 'bin'), '/opt/homebrew/bin', '/usr/local/bin', '/usr/bin', join(home, '.npm-global', 'bin'), join(home, '.volta', 'bin')];
  const fromEnv = (process.env['PATH'] ?? '').split(delimiter);
  const fromShell = (await loginShellPath()).split(':');
  return [...new Set([...known, ...fromEnv, ...fromShell].filter(Boolean))];
}

/** npm installs leave a shim; the real binary lives in the package (research §3.7, §4.4). */
function behindShim(provider: AssistantCli, dir: string): string | null {
  const modules = [join(dir, 'node_modules'), join(dir, '..', 'lib', 'node_modules')];
  if (provider === 'claude') {
    for (const m of modules) {
      const bin = join(m, '@anthropic-ai', 'claude-code', 'bin', exe('claude'));
      if (existsSync(bin)) return bin;
    }
    return null;
  }
  const triple =
    process.platform === 'win32'
      ? process.arch === 'arm64'
        ? 'aarch64-pc-windows-msvc'
        : 'x86_64-pc-windows-msvc'
      : process.platform === 'darwin'
        ? process.arch === 'arm64'
          ? 'aarch64-apple-darwin'
          : 'x86_64-apple-darwin'
        : process.arch === 'arm64'
          ? 'aarch64-unknown-linux-musl'
          : 'x86_64-unknown-linux-musl';
  const pkg = `codex-${process.platform}-${process.arch}`;
  for (const m of modules) {
    for (const root of [join(m, '@openai', 'codex', 'node_modules', '@openai', pkg), join(m, '@openai', pkg)]) {
      const bin = join(root, 'vendor', triple, 'bin', exe('codex'));
      if (existsSync(bin)) return bin;
    }
  }
  return null;
}

/** Development and tests: a fake CLI (a .mjs script run by Electron's Node) or another binary. */
function devOverride(provider: AssistantCli): string | null {
  if (app.isPackaged) return null;
  return process.env[provider === 'claude' ? 'CHORD_ASSISTANT_CLAUDE' : 'CHORD_ASSISTANT_CODEX'] || null;
}

/**
 * Development: run this inside WSL instead of the CLI found there, e.g.
 * `CHORD_ASSISTANT_CLAUDE_WSL="node /mnt/c/…/fake-claude.mjs"`, or just `claude`
 * to use the WSL install on a computer that also has a Windows one.
 */
function devWslArgv(provider: AssistantCli): string[] | null {
  if (app.isPackaged) return null;
  const value = process.env[provider === 'claude' ? 'CHORD_ASSISTANT_CLAUDE_WSL' : 'CHORD_ASSISTANT_CODEX_WSL']?.trim();
  return value ? value.split(/\s+/) : null;
}

/** Whether to look inside WSL for a provider not found on Windows (never when a development override points elsewhere). */
export function mayBeInWsl(provider: AssistantCli): boolean {
  return process.platform === 'win32' && (devWslArgv(provider) !== null || devOverride(provider) === null);
}

async function findBinary(provider: AssistantCli): Promise<string | null> {
  if (devWslArgv(provider)) return null;
  const override = devOverride(provider);
  if (override) return existsSync(override) ? override : null;
  for (const dir of await searchPath()) {
    const direct = join(dir, exe(provider));
    if (existsSync(direct) && !direct.endsWith('.cmd')) {
      // npm on macOS/Linux symlinks a JS launcher; prefer the native binary it would run.
      if (process.platform !== 'win32') return behindShim(provider, dirname(direct)) ?? direct;
      return direct;
    }
    if (process.platform === 'win32' && (existsSync(join(dir, `${provider}.cmd`)) || existsSync(join(dir, provider)))) {
      const real = behindShim(provider, dir);
      if (real) return real;
    }
  }
  return null;
}

/** How to start a binary: directly, or a development .mjs fake through Electron's own Node. */
function launchFor(path: string, env: NodeJS.ProcessEnv = process.env): Launch {
  if (/\.m?js$/.test(path)) return { command: process.execPath, prefix: [path], env: { ...env, ELECTRON_RUN_AS_NODE: '1' } };
  return { command: path, prefix: [], env: { ...env } };
}

function run(launch: Launch, args: string[], timeout = 15000): Promise<{ code: number; stdout: string }> {
  const spec = spawnSpec(launch, args);
  return new Promise((done) => {
    const child = execFile(spec.command, spec.args, { env: spec.env, timeout, windowsHide: true, maxBuffer: 1 << 20 }, (error, stdout) =>
      done({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, stdout: String(stdout) }),
    );
    child.stdin?.end();
  });
}

/** Where the user's Ollama listens on this computer. */
export const ollamaBase = (): string => ollamaUrl(process.env['OLLAMA_HOST']);

/**
 * Ollama: one request to its own address on this computer, asking what it has. Nothing is started, and there's no
 * sign-in: it's ready when it's running and has a model to chat with.
 */
export async function detectOllama(): Promise<ProviderStatus> {
  const models = await localModels(ollamaBase());
  return { ...notInstalled('ollama'), installed: models !== null, signedIn: models !== null && models.length > 0, models };
}

/** The provider installed on this computer itself (not WSL: see detectInWsl). */
export async function detect(provider: AssistantCli): Promise<Detected> {
  const path = await findBinary(provider);
  if (!path) return { status: notInstalled(provider), launch: null };
  return check(provider, launchFor(path), path);
}

/**
 * Claude Code or Codex installed only inside the default WSL distro
 * (Windows). The distro comes from the registry, so with no WSL nothing
 * starts and nothing shows; otherwise one probe, with a timeout, looks for
 * every provider asked for. Each one found runs through wsl.exe from then on.
 * Null when WSL didn't answer (as opposed to answering "not here").
 */
export async function detectInWsl(providers: readonly AssistantCli[], distro?: string | null): Promise<Detected[] | null> {
  const name = distro === undefined ? await defaultWslDistro() : distro;
  if (!name || providers.length === 0) return [];
  const probe = await probeWsl(name);
  if (!probe) return null;
  const found: Detected[] = [];
  for (const provider of providers) {
    const argv = devWslArgv(provider) ?? (probe.bins[provider] ? [probe.bins[provider]] : null);
    if (argv) found.push(await check(provider, wslLaunch(wslTarget(probe, argv)), argv.join(' '), probe.distro));
  }
  return found;
}

/** A WSL install remembered from an earlier look: its last status, launched through wsl.exe again. */
export function rememberedInWsl(status: ProviderStatus, target: WslTarget): Detected {
  return { status: { ...status, wsl: target.distro }, launch: wslLaunch(target) };
}

async function check(provider: AssistantCli, launch: Launch, path: string, wsl: string | null = null): Promise<Detected> {
  const version = parseVersion((await run(launch, ['--version'])).stdout);
  const status: ProviderStatus = { ...notInstalled(provider), installed: true, path, version, tooOld: version ? compareVersions(version, MIN_VERSION[provider]) < 0 : false, wsl };
  // Claude Code 1.x has no `auth` command: `claude auth status` would start a session with that as its prompt.
  // An old one is reported as needing an update, sign-in unknown (seen with 1.0.34 inside WSL).
  if (provider === 'claude' && status.tooOld) return { status, launch };
  if (provider === 'claude') {
    // Exit 0 when signed in. Only authMethod is read; the JSON can hold account details, never logged.
    const auth = await run(launch, ['auth', 'status']);
    let method: string;
    try {
      method = String((JSON.parse(auth.stdout) as { authMethod?: unknown }).authMethod ?? '');
    } catch {
      method = '';
    }
    status.signedIn = auth.code === 0 && method !== 'none';
    status.billing = method === 'claude.ai' || method === 'oauth_token' ? 'subscription' : method === 'api_key' || method === 'api_key_helper' ? 'api-key' : method ? 'other' : null;
  } else {
    const auth = await run(launch, ['login', 'status']);
    status.signedIn = auth.code === 0;
    status.billing = status.signedIn ? 'subscription' : null;
  }
  return { status, launch };
}

/** "Sign in": the provider's own login, in a terminal. Chord never sees the result, only the next status. */
export function openSignIn(provider: AssistantCli, launch: Launch): void {
  const args = provider === 'claude' ? ['auth', 'login'] : ['login'];
  if (launch.wsl) {
    // Inside WSL, through the user's login shell, in a console window of its own.
    const wslArgs = wslSignInArgs(launch.wsl, args);
    if (!wslArgs) {
      console.warn('[chord] the WSL sign-in command can’t be launched safely through cmd.exe');
      return;
    }
    const line = `start "Sign in" ${[launch.command, ...wslArgs].map(quoteWindowsArg).join(' ')}`;
    const child = spawn('cmd.exe', ['/d', '/s', '/c', line], { windowsVerbatimArguments: true, detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => undefined);
    child.unref();
    return;
  }
  const path = launch.prefix.at(-1) ?? launch.command;
  const how = signInSpawn(process.platform, path, args);
  if (!how) {
    // Windows: a path cmd.exe would misread. Elsewhere: no terminal on PATH.
    console.warn(process.platform === 'win32' ? '[chord] the sign-in command’s path can’t be launched safely through cmd.exe' : '[chord] no terminal to sign in from');
    return;
  }
  const child = spawn(how.command, how.args, { ...(how.verbatim ? { windowsVerbatimArguments: true, windowsHide: true } : {}), detached: true, stdio: 'ignore' });
  child.on('error', () => undefined);
  child.unref();
}

/** Linux terminals, the system's choice first. */
const TERMINALS = ['x-terminal-emulator', 'gnome-terminal', 'konsole', 'xterm'];

const onSystemPath = (name: string): boolean => (process.env['PATH'] ?? '').split(delimiter).some((dir) => dir !== '' && existsSync(join(dir, name)));

/**
 * How "Sign in" opens a terminal running `path args`: the program to spawn and its arguments, or null where it
 * can't. Windows: through cmd.exe's `start`, the path in quotes, so one with a quote or a % (which cmd.exe reads
 * even inside quotes) is refused. macOS: Terminal, the path single-quoted for its shell. Linux: the first terminal
 * on PATH (`onPath`), given the path as an argument.
 */
function signInSpawn(platform: NodeJS.Platform, path: string, args: readonly string[], onPath: (name: string) => boolean = onSystemPath): { command: string; args: string[]; verbatim: boolean } | null {
  if (platform === 'win32') {
    if (/["%\r\n]/.test(path)) return null;
    return { command: 'cmd.exe', args: ['/d', '/s', '/c', `start "Sign in" "${path}" ${args.join(' ')}`], verbatim: true };
  }
  if (platform === 'darwin') {
    const command = [path, ...args].map((a) => `'${a.replaceAll("'", `'\\''`)}'`).join(' ');
    return { command: 'osascript', args: ['-e', `tell application "Terminal" to do script ${JSON.stringify(command)}`, '-e', 'tell application "Terminal" to activate'], verbatim: false };
  }
  const term = TERMINALS.find(onPath);
  if (!term) return null;
  return { command: term, args: term === 'gnome-terminal' ? ['--', path, ...args] : ['-e', path, ...args], verbatim: false };
}

/** Claude names a project folder after its working directory, every other character a dash. */
export const claudeProjectFolder = (cwd: string): string => cwd.replace(/[^a-zA-Z0-9]/g, '-');
export const claudeConfigDir = (): string => process.env['CLAUDE_CONFIG_DIR'] || join(homedir(), '.claude');
