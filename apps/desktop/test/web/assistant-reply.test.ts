/**
 * A long turn shows each update of one reply on its own (#812): while the reply is being written, only the last of them
 * is. An earlier one that ends in something still undecided, such as a line of dashes, shows it.
 */
import { parseHTML } from 'linkedom';
import { act, createElement } from 'react';
import type { createRoot as CreateRoot, Root } from 'react-dom/client';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const dom = parseHTML('<!doctype html><html><body><div id="root"></div></body></html>');
const globals = globalThis as unknown as Record<string, unknown>;

let Reply: (props: Record<string, unknown>) => unknown;
let createRoot: typeof CreateRoot;
beforeAll(async () => {
  (dom.document as unknown as { oninput: null }).oninput = null;
  for (const name of ['window', 'document', 'navigator', 'Node', 'Element', 'HTMLElement', 'HTMLInputElement', 'HTMLFormElement', 'HTMLButtonElement', 'Event', 'KeyboardEvent', 'MouseEvent', 'CustomEvent']) {
    if (!(name in globals) || name === 'window' || name === 'document') globals[name] = (dom as unknown as Record<string, unknown>)[name] ?? (dom.window as unknown as Record<string, unknown>)[name];
  }
  globals['IS_REACT_ACT_ENVIRONMENT'] = true;
  (dom.window as unknown as { chord: unknown }).chord = { assistant: { act: vi.fn() } };
  ({ createRoot } = await import('react-dom/client'));
  ({ Reply } = (await import('../../src/renderer/shell/Assistant')) as unknown as { Reply: typeof Reply });
  // The panel and all it draws with are compiled here: past the usual ten seconds with the other tests running.
}, 60_000);

let root: Root;
let container: HTMLElement;
beforeEach(() => {
  container = dom.document.getElementById('root') as unknown as HTMLElement;
  root = createRoot(container);
});
afterEach(() => act(() => root.unmount()));

const message = { id: 'm1', threadId: 't1', createdAt: 0, body: { role: 'assistant', text: 'Before:\n---\n\nAfter:\n---', citations: [], status: 'streaming' } };
const show = (props: Record<string, unknown>) => act(() => root.render(createElement(Reply as never, { message, onLink: vi.fn(), names: {}, offerCodex: false, ...props })));
const dividers = () => container.querySelectorAll('hr').length;

describe('a reply that’s being written', () => {
  it('holds what’s undecided at the end of its last update', () => {
    show({ text: 'After:\n---' });
    expect(container.textContent).toContain('After:');
    expect(dividers()).toBe(0);
  });

  it('and not at the end of an earlier one, which is over (as the panel shows it: without the images)', () => {
    show({ text: 'Before:\n---', images: false });
    expect(dividers()).toBe(1);
  });

  it('draws a table where there’s nothing to watch its width with', () => {
    show({ text: '| A |\n|---|\n| 1 |\n', images: false });
    expect(container.querySelectorAll('td').length).toBe(1);
  });
});
