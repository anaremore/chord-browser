import type { WebContents } from 'electron';

/**
 * Pages that were ever an outside agent's (S18), until they're gone. As an agent's tab closes its node goes first, and its
 * page a moment after: in that gap its node no longer says it's an agent's, and the page is still there to be reached by
 * its ID (#921 r1, Fable's S1). A tab you keep gets a new page (core's keepAgentTab), so none of these is ever yours.
 */
export class AgentPages {
  private readonly pages = new WeakSet<WebContents>();

  /** It's an agent's tab's page, made just now. */
  mark(contents: WebContents): void {
    this.pages.add(contents);
  }

  /** Whether it's an agent's: one marked, or one whose tab is an agent's now (`now`). */
  has(contents: WebContents, now: () => boolean): boolean {
    return this.pages.has(contents) || now();
  }
}
