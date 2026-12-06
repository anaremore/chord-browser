/**
 * Each frame's preloads ask, as they start, whether their page is an agent's tab's (`AGENT_TAB_ASK`, frame-gate.ts): main
 * knows each page, where a process can hold frames of more than one (#923). Asked on the page's own channel, and only of a
 * page in a profile's session, where the frame preloads are: no other page (Chord's own, the dictation engine) has it.
 */
import { AGENT_TAB_ASK } from '@chord/chrome-extensions/frame-gate';
import type { Session, WebContents } from 'electron';

export function answerAgentTabAsks(contents: Pick<WebContents, 'session' | 'ipc'>, isProfileSession: (session: Session) => boolean, isAgentPage: (contents: WebContents) => boolean): void {
  let ours: boolean;
  try {
    ours = isProfileSession(contents.session);
  } catch {
    return;
  }
  if (!ours) return;
  contents.ipc.on(AGENT_TAB_ASK, (event) => {
    let agent = false;
    try {
      agent = isAgentPage(event.sender) === true;
    } catch {
      // Can't be told: answered as the preloads read any answer but `true`, and nothing thrown in main.
    }
    event.returnValue = agent;
  });
}
