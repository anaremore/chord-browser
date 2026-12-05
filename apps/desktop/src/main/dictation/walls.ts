/**
 * The walls around dictation's two pages of its own (S21; plan.md: *The engine page*, *The microphone*): the speech engine's
 * (page.ts) and the microphone's view (microphone.ts). Each has a session of its own, in memory, which reaches nothing: a fixed list
 * of files, a proxy that isn't there, no device, no download, no spelling, and no permission but the one the microphone's is made for.
 */
import type { Session, WebContents } from 'electron';
import { session } from 'electron';
import { seal, type Proxies } from '../proxy';
import { CHORD_SCHEME } from '../urls';

/** What a page may ask for, by whole address, and how each is answered. */
export type Answers = Map<string, () => Promise<Response>>;

/** On every answer. `policy` is the content policy; the workers and worklets have it too. */
export const headersWith = (policy: string, more: Record<string, string> = {}): Record<string, string> => ({
  'content-security-policy': policy,
  'cross-origin-resource-policy': 'same-origin',
  'x-content-type-options': 'nosniff',
  ...more,
});

export const answer = (headers: Record<string, string>, body: ConstructorParameters<typeof Response>[0], type: string, size: number): Response => new Response(body, { headers: { ...headers, 'content-type': type, 'content-length': String(size) } });

/** A request for a permission, as Electron gives it. */
export interface Asked {
  contents: WebContents | null;
  permission: string;
  mainFrame: boolean;
  url: string;
  /** For `media`: `audio`, `video`, or both. */
  types: readonly string[];
}

export class WalledSession {
  private made: Session | null = null;
  private allowed: Answers = new Map();

  constructor(
    private readonly partition: string,
    private readonly grants: (asked: Asked) => boolean = () => false,
  ) {}

  /** The session, with what may be asked for now. It's given only once the network service itself says it reaches nothing. */
  async ready(proxies: Proxies, answers: Answers): Promise<Session> {
    const ses = (this.made ??= this.make(proxies));
    this.allowed = answers;
    // Again each time: cheap, and nothing opens before it.
    await seal(ses);
    return ses;
  }

  private make(proxies: Proxies): Session {
    const ses = proxies.exempt(() => session.fromPartition(this.partition, { cache: false }));
    ses.setPermissionRequestHandler((contents, permission, callback, details) =>
      callback(
        this.grants({
          contents,
          permission,
          mainFrame: details.isMainFrame,
          url: details.requestingUrl,
          types: 'mediaTypes' in details ? (details.mediaTypes ?? []) : [],
        }),
      ),
    );
    ses.setPermissionCheckHandler(() => false);
    ses.setDevicePermissionHandler(() => false);
    ses.setSpellCheckerEnabled(false);
    ses.on('will-download', (event) => event.preventDefault());
    ses.webRequest.onBeforeRequest(({ url }, callback) => callback({ cancel: !this.allowed.has(url) }));
    const none = () => new Response(null, { status: 404, headers: headersWith("default-src 'none'") });
    ses.protocol.handle(CHORD_SCHEME, ({ url }) => this.allowed.get(url)?.().catch(none) ?? none());
    return ses;
  }
}

/** What every page in one is made with, but for its session and preload. They're never shown, and someone is waiting for them. */
export const WALLED_PREFERENCES = { sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInWorker: false, spellcheck: false, backgroundThrottling: false } as const;

/** A page that goes nowhere: no navigation, frame or window, and WebRTC kept to the proxy that isn't there. */
export function wallIn(contents: WebContents): void {
  contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp');
  contents.on('will-navigate', (event) => event.preventDefault());
  contents.on('will-frame-navigate', (event) => event.preventDefault());
  contents.on('will-redirect', (event) => event.preventDefault());
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
}
