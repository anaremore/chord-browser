/**
 * #939: a page Chord is closing (control/leased-close.ts' pageGoing) asks nothing: each question it asks as it goes
 * is answered Cancel at once, with no card. The control: the same page, not going, gets its card.
 */
import { EventEmitter } from 'node:events';
import type { WebContents } from 'electron';
import { afterEach, describe, expect, it, vi } from 'vitest';

let going = false;
vi.mock('electron', () => ({}));
vi.mock('../../src/main/control/leased-close', () => ({ pageGoing: () => going }));

afterEach(() => {
  going = false;
  vi.useRealTimers();
});

describe('a page Chord is closing asks nothing (#939)', () => {
  it.each([
    ['going: Cancel at once, no card', true],
    ['the control: not going, its card', false],
  ] as const)('%s', async (_name, isGoing) => {
    vi.useFakeTimers();
    const { PageDialogs } = await import('../../src/main/page-dialogs');
    const cards: unknown[] = [];
    const card = { update: () => undefined, show: () => undefined, hide: () => undefined, close: () => undefined };
    const named: Record<string, unknown> = {
      address: () => 'https://a.example/',
      extensionName: () => null,
      quiet: () => false,
      card: (contents: unknown) => (cards.push(contents), card),
    };
    // The rest of its deps: nothing to say.
    const deps = new Proxy(named, { get: (o, k: string) => (k in o ? o[k] : () => undefined) });
    const dialogs = new PageDialogs(deps as unknown as ConstructorParameters<typeof PageDialogs>[0]);
    const contents = Object.assign(new EventEmitter(), { isDestroyed: () => false, getURL: () => 'https://a.example/' });
    dialogs.attach(contents as unknown as WebContents);
    going = isGoing;
    const answers: [boolean, string][] = [];
    const frame = { origin: 'https://a.example', parent: null, processId: 1, routingId: 1, url: 'https://a.example/' };
    contents.emit('-run-dialog', { frame, dialogType: 'confirm', messageText: 'Sure?', defaultPromptText: '' }, (ok: boolean, text: string) => answers.push([ok, text]));
    await vi.advanceTimersByTimeAsync(0);
    expect(answers).toEqual(isGoing ? [[false, '']] : []);
    expect(cards).toHaveLength(isGoing ? 0 : 1);
  });
});
