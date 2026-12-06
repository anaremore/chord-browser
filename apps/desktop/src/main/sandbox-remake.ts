/**
 * #601 PR 2: a sandboxed popup's tab's page made again, with its limits put back. Chromium has no way to give a fresh
 * page sandbox flags, but a popup from a sandboxed frame keeps its frame's (#598). So a hidden page of Chord's (the
 * host, never a tab) holds a frame with the tab's policy, which opens one blank popup; that popup is the tab's page.
 *
 * The order (#601's review, B1): the guest is made and looked at on `about:blank`, from a world of Chord's, before
 * anything of the site loads in it. It must answer sandboxed, with scripts as the policy says; anything else, or no
 * answer in time, and it's closed (fail closed: Chord's frame). The host is closed as soon as the guest is there, on
 * every exit (SF1). What the guest then loads is the tab's (tabs.ts restores its history through the session's gate).
 */
import { WebContentsView, type Session, type WebContents } from 'electron';
import type { SandboxPolicy } from '@chord/core';

/** The frame's `sandbox` attribute for a policy: popups always (that's how the page is made), never top navigation or escape. */
export function frameFlags(policy: SandboxPolicy): string {
  // allow-scripts: the frame's own script opens the popup; the popup's scripts follow the policy (javascript: false).
  return ['allow-scripts', 'allow-popups', ...(policy.forms ? ['allow-forms'] : []), ...(policy.opaque ? [] : ['allow-same-origin'])].join(' ');
}

/** The host's page: a frame with the policy's flags, whose script opens one blank popup, once. */
export function hostPage(policy: SandboxPolicy): string {
  const inner = `<!doctype html><script>window.open('about:blank', '_blank')</script>`;
  const srcdoc = inner.replaceAll('&', '&amp;').replaceAll('"', '&quot;');
  return `data:text/html;charset=utf-8,${encodeURIComponent(`<!doctype html><iframe sandbox="${frameFlags(policy)}" srcdoc="${srcdoc}"></iframe>`)}`;
}

/**
 * What the look on the blank guest must answer (tabs.ts' SANDBOX_LOOK): Chromium's own message for a sandboxed page,
 * word for word (any other refusal, an opaque origin's, isn't the sandbox), with scripts as the policy says.
 */
export function blankAnswered(answer: unknown, policy: SandboxPolicy, sandboxed: string): boolean {
  if (typeof answer !== 'object' || answer === null) return false;
  const a = answer as { domain?: unknown; opaque?: unknown; scripts?: unknown };
  // A blank page in an opaque host is opaque whatever the flags; its origin is checked again on the site's page (the
  // tripwire, tabs.ts' watchSandbox).
  return a.domain === sandboxed && a.opaque === true && a.scripts === policy.scripts;
}

export interface RemakeDeps {
  /** The host's view (a seam for tests). */
  createHost(session: Session): WebContentsView;
  /** The look on the blank guest, from Chord's world: its answer, or undefined if none came. */
  look(guest: WebContents): Promise<unknown>;
  /** Chromium's message for a sandboxed page (tabs.ts' SANDBOXED_DOMAIN_ANSWER). */
  sandboxed: string;
}

const REMAKE_TIMEOUT_MS = 5000;

/** The host's frames have the frame preloads, as every web page's (#922; tabs.ts' PAGE_PREFERENCES). */
export const defaultHost = (session: Session): WebContentsView =>
  new WebContentsView({ webPreferences: { session, sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, nodeIntegrationInSubFrames: true, javascript: true } });

/**
 * One remake: the guest, on `about:blank`, sandboxed as `policy` says; or null (cancelled, timed out, or it didn't
 * answer as it must), with nothing left open. `cancelled` is asked at each step.
 */
export async function remakeGuest(session: Session, policy: SandboxPolicy, deps: RemakeDeps, cancelled: () => boolean, timeoutMs = REMAKE_TIMEOUT_MS): Promise<WebContents | null> {
  const host = deps.createHost(session);
  const hostContents = host.webContents;
  let guest: WebContents | null = null;
  const closeHost = () => {
    if (!hostContents.isDestroyed()) hostContents.close();
  };
  const closeGuest = () => {
    if (guest && !guest.isDestroyed()) guest.close();
    guest = null;
  };
  try {
    let settled = false;
    const made = new Promise<WebContents | null>((done) => {
      const resolve = (value: WebContents | null) => {
        settled = true;
        done(value);
      };
      const timer = setTimeout(() => resolve(null), timeoutMs);
      let opened = false;
      hostContents.setWindowOpenHandler(({ url }) => {
        // One popup, the blank one; never a second, nor anything else the host's frame asks for.
        if (opened || url !== 'about:blank') return { action: 'deny' };
        opened = true;
        return {
          action: 'allow',
          outlivesOpener: true,
          // The tab's page from now on: the frame preloads in its frames, as a tab's (#922; tabs.ts' PAGE_PREFERENCES).
          overrideBrowserWindowOptions: { show: false, webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false, webviewTag: false, nodeIntegrationInSubFrames: true, javascript: policy.scripts } },
          createWindow: (options) => {
            const contents = (options as { webContents: WebContents }).webContents;
            // Too late (the wait is over, null given): never left open (#617 r1, Opus's N3).
            if (settled) {
              contents.close();
              return contents;
            }
            clearTimeout(timer);
            // Only in the tab's session: a page in another's would mix sign-ins (fail closed).
            if (contents.session !== session) {
              contents.close();
              resolve(null);
              return contents;
            }
            guest = contents;
            resolve(contents);
            return contents;
          },
        };
      });
      void hostContents.loadURL(hostPage(policy)).catch(() => {
        clearTimeout(timer);
        resolve(null);
      });
    });
    const made1 = await made;
    // The host goes as soon as the guest is there (SF1): its frame can't open anything more, and window.opener is null.
    closeHost();
    if (!made1 || cancelled() || made1.isDestroyed()) return closeGuest(), null;
    const answer = await Promise.race([deps.look(made1), new Promise((resolve) => setTimeout(() => resolve(undefined), timeoutMs))]);
    if (cancelled() || made1.isDestroyed() || !blankAnswered(answer, policy, deps.sandboxed)) return closeGuest(), null;
    return made1;
  } catch {
    closeGuest();
    return null;
  } finally {
    closeHost();
  }
}
