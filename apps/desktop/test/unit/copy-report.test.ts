/**
 * A tab of yours copying, as its preload reports it (preload/copy-report.ts): the page's real copy or cut (trusted),
 * never a synthetic event a page makes up, which writes nothing and would mark your own copy as the page's.
 */
import { describe, expect, it } from 'vitest';
import { installCopyReport } from '../../src/preload/copy-report';

describe('The page’s copies, reported (the final check of #150)', () => {
  it('a trusted copy or cut is reported; a synthetic one never is', () => {
    const listeners = new Map<string, (event: { isTrusted: boolean }) => void>();
    let reported = 0;
    installCopyReport({ addEventListener: (type, listener) => void listeners.set(type, listener) }, () => void reported++, () => undefined);
    listeners.get('copy')!({ isTrusted: false });
    listeners.get('cut')!({ isTrusted: false });
    expect(reported).toBe(0);
    listeners.get('copy')!({ isTrusted: true });
    listeners.get('cut')!({ isTrusted: true });
    expect(reported).toBe(2);
  });

  it('said again from a task after the event, once the page’s own listeners have written (#568)', () => {
    const listeners = new Map<string, (event: { isTrusted: boolean }) => void>();
    const reports: string[] = [];
    const tasks: (() => void)[] = [];
    let phase = 'event';
    installCopyReport({ addEventListener: (type, listener) => void listeners.set(type, listener) }, () => void reports.push(phase), (run) => void tasks.push(run));
    listeners.get('copy')!({ isTrusted: true });
    expect(reports).toEqual(['event']);
    // The page's listeners run, then the task after the dispatch.
    phase = 'after';
    for (const run of tasks.splice(0)) run();
    expect(reports).toEqual(['event', 'after']);
    // A synthetic event: neither.
    listeners.get('cut')!({ isTrusted: false });
    expect(tasks).toEqual([]);
  });
});
