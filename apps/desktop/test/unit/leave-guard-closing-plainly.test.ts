/**
 * #939: a tab whose close waited for the windows of its group closing through it (control/leased-close.ts) is let go
 * as it closes: its close was decided before it waited (its leave card asked then, or none), so its page doesn't ask
 * again however long the wait was. The control: the same page, not closing plainly, is kept for its card.
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { describe, expect, it, vi } from 'vitest';

let plainly = false;
vi.mock('electron', () => ({}));
vi.mock('../../src/main/control/leased-close', () => ({ pageGoing: () => false, pageGoingByMain: () => false, pageClosingPlainly: () => plainly }));
vi.mock('../../src/main/control/user-watch', () => ({ userTabHeld: () => false }));

describe('a tab closing plainly after its wait (#939)', () => {
  it.each([
    ['closing plainly: let go, nothing asked', true, true],
    ['the control: not, its page is kept to be asked', false, false],
  ] as const)('%s', async (_name, isPlainly, letGo) => {
    const { LeaveGuard } = await import('../../src/main/leave-guard');
    // Its deps: nobody leaving, nothing hidden or quiet; a page you've used.
    const deps = new Proxy({} as Record<string, unknown>, { get: (_o, k: string) => (k === 'lastGesture' ? () => Date.now() : k === 'run' ? () => new Promise(() => undefined) : () => false) });
    const guard = new LeaveGuard(deps as unknown as ConstructorParameters<typeof LeaveGuard>[0]);
    const contents = Object.assign(new EventEmitter(), {
      isDestroyed: () => false,
      isCrashed: () => false,
      executeJavaScript: () => new Promise(() => undefined),
      mainFrame: { frames: [] },
      navigationHistory: { canGoBack: () => false },
    });
    guard.attach(contents as unknown as WebContents);
    (guard as unknown as { pages: Map<unknown, { touched: boolean }> }).pages.get(contents)!.touched = true;
    plainly = isPlainly;
    const event = { prevented: false, preventDefault: () => void (event.prevented = true) };
    contents.emit('will-prevent-unload', event);
    expect(event.prevented).toBe(letGo);
  });
});
