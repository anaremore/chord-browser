/**
 * The agent with a fake bridge, for agent.spec.ts: every message it would send main, recorded
 * in the page (as structured clones, as the bridge copies them).
 */
import { CLEAN_DOMAIN_MESSAGE, SANDBOXED_DOMAIN_MESSAGE, sandboxedDocument, sandboxedTop, startAgents, type AgentsStop } from '../../src/passwords/agent/frames';

const messages: [string, unknown][] = [];
let stop: AgentsStop | null = null;
/** The listener the agent registered for main's fills (the sentinel's `onFill`). */
let onFill: ((payload: unknown) => void) | null = null;

(globalThis as unknown as { chordAgentTest: unknown }).chordAgentTest = {
  start() {
    stop?.();
    onFill = null;
    stop = startAgents({
      send: (channel, payload) => void messages.push([channel, structuredClone(payload)]),
      onFill: (listener) => void (onFill ??= listener),
      // The sentinel's sandbox record (sandbox-recorder.ts, where a spec installed it): without it, no frame is used.
      ...(typeof (globalThis as { chordVouched?: unknown }).chordVouched === 'function'
        ? { vouched: (el: Element) => (globalThis as unknown as { chordVouched: (el: Element) => boolean }).chordVouched(el) }
        : {}),
    });
  },
  /** The agent stopped, as the sentinel stops it (the switch off, the page gone). */
  stop() {
    stop?.();
    stop = null;
  },
  /** A fill as main sends it, through the bridge. */
  fill: (payload: unknown) => onFill?.(structuredClone(payload)),
  /** #68's probe on a fresh document, with a setter that behaves as `outcome` says. */
  probe(outcome: 'clean' | 'sandboxed' | 'other' | 'none' | 'no-setter' | 'tail') {
    const doc = document.implementation.createHTMLDocument('');
    const throwing = (message: string) => () => {
      throw new DOMException(message, 'SecurityError');
    };
    const setter =
      outcome === 'no-setter'
        ? null
        : outcome === 'none'
          ? () => {}
          : throwing(
              outcome === 'clean'
                ? CLEAN_DOMAIN_MESSAGE
                : outcome === 'tail'
                  ? "Failed to set something else: '' is an empty domain."
                  : outcome === 'sandboxed'
                    ? "Failed to set the 'domain' property on 'Document': Assignment is forbidden for sandboxed iframes."
                    : 'Something else.',
            );
    return sandboxedDocument(doc, setter);
  },
  /** #512's top-document probe on a fresh document, with a setter that behaves as `outcome` says. */
  probeTop(outcome: 'clean' | 'sandboxed' | 'other' | 'none' | 'no-setter' | 'tail') {
    const doc = document.implementation.createHTMLDocument('');
    const throwing = (message: string) => () => {
      throw new DOMException(message, 'SecurityError');
    };
    const setter =
      outcome === 'no-setter'
        ? null
        : outcome === 'none'
          ? () => {}
          : throwing(
              outcome === 'clean'
                ? CLEAN_DOMAIN_MESSAGE
                : outcome === 'tail'
                  ? "Failed to set something else: '' is an empty domain."
                  : outcome === 'sandboxed'
                    ? SANDBOXED_DOMAIN_MESSAGE
                    : 'Something else.',
            );
    return sandboxedTop(doc, setter);
  },
  /** #68's probe on the page's own document, with the real setter (#512: a top document's sandbox flags). */
  sandboxed: () => sandboxedDocument(document),
  messages: () => messages.slice(),
  clear: () => void (messages.length = 0),
  /** What the frames' hub holds: agents, forms reports, fill listeners and form owners (phase 3C). */
  frames: () => stop?.stats() ?? null,
};
