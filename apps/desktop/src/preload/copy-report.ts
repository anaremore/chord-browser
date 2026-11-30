/**
 * A tab of yours copying (its copy or cut event, in its top frame): main puts the clipboard back only if the assistant's
 * click set it off (control/user-watch.ts' userTabCopied; Claude's B2, round 2 of #150). Trusted events only: a page's
 * own `new ClipboardEvent('copy')` writes nothing, and would mark your copy as the page's (the final check of #150).
 * Your own copy ends any lease first (your key), so it's never put back.
 *
 * Said twice (#568): as the event starts (this listener is the window's first), and again from a task after it
 * (`later`), once every listener, the page's too, has run and written what it copies. Main takes the clipboard a moment
 * after the last report, so a page listener slow to write (over the moment main waits) is still taken as the page's,
 * however slow: past COPY_SETTLE_MAX_MS, the second report starts a taking of its own, which that cap doesn't limit.
 */
type CopyWindow = { addEventListener(type: string, listener: (event: { isTrusted: boolean }) => void, capture: boolean): void };

export function installCopyReport(win: CopyWindow, report: () => void, later: (run: () => void) => void): void {
  for (const type of ['copy', 'cut'])
    win.addEventListener(
      type,
      (event) => {
        if (!event.isTrusted) return;
        report();
        later(report);
      },
      true,
    );
}
