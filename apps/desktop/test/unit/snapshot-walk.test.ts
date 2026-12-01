/**
 * #666 (#599's nits): the snapshot's walk is made once per document and kept there (#502), one for each kind. A plain
 * outline's and one with boxes (the page's text, TEXT_LIB) are kept under names of their own, so neither ever runs the
 * other's; and a call only adds its own values after the kept walk, so what's kept can't be another call's source
 * (#599 round 1, S2).
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('electron', () => ({ webContents: { fromFrame: () => null } }));
const { snapshotScript } = await import('../../src/main/control/snapshot');
const { TEXT_LIB } = await import('../../src/main/control/extract');

const PLAIN_KEY = "Symbol.for('__chordSnapshotWalk')";
const BOXES_KEY = "Symbol.for('__chordSnapshotWalkBoxes')";
/** The walk a call runs: its script up to the values it adds. */
const walkOf = (script: string) => script.slice(0, script.lastIndexOf('({'));

describe('the snapshot’s walk, kept once per document (#502, #666)', () => {
  it('a plain outline runs the plain walk, kept under its own name, without the text library', () => {
    const plain = snapshotScript('agent', 'token-1', true, false);
    expect(plain).toContain(PLAIN_KEY);
    expect(plain).not.toContain(BOXES_KEY);
    expect(plain).not.toContain(TEXT_LIB);
  });

  it('one with boxes runs the boxes walk, kept under its own name, with the text library', () => {
    const boxes = snapshotScript('agent', 'token-1', true, true);
    expect(boxes).toContain(BOXES_KEY);
    expect(boxes).not.toContain(PLAIN_KEY);
    expect(boxes).toContain(TEXT_LIB);
  });

  it('calls of a kind share the one walk; what follows it is each call’s own values, and only those', () => {
    const a = snapshotScript('agent-a', 'token-a', true, false);
    const b = snapshotScript('agent-b', 'token-b', false, false);
    expect(walkOf(a)).toBe(walkOf(b));
    expect(a.slice(walkOf(a).length)).toContain('"owner":"agent-a"');
    expect(b.slice(walkOf(b).length)).toContain('"owner":"agent-b"');
    expect(walkOf(a)).not.toContain('agent-a');
    expect(walkOf(snapshotScript('agent-a', 'token-a', true, true))).not.toBe(walkOf(a));
  });
});
