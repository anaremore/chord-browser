/**
 * What's behind the words in the assistant's message box (S23). The box has it, with its text, and sends both: another window may have
 * the same chat's box with other words in it, and send or empty that one meanwhile.
 */
import type { AssistantBehind } from '@chord/ipc';

/** The person's own words, and nothing else. */
const OWN: AssistantBehind = { from: [], reused: [] };
const REUSED_MAX = 50;

const also = (b: AssistantBehind, id: string): AssistantBehind =>
  b.reused.includes(id) ? b : b.reused.length >= REUSED_MAX ? { from: null, reused: [] } : { ...b, reused: [...b.reused, id] };

export class BoxWords {
  behind: AssistantBehind;
  /** Of everything that was in the box since the last message or chat: Undo can bring it back. */
  private ever: AssistantBehind;

  constructor(from: readonly string[] | null) {
    this.behind = this.ever = { from: from === null ? null : [...from], reused: [] };
  }

  /** A chat's draft is in the box now, as it was kept. Or nothing is, since it was sent. */
  shows(from: readonly string[] | null): void {
    this.behind = this.ever = { from: from === null ? null : [...from], reused: [] };
  }

  /** An earlier message's words are in the box. */
  reuse(messageId: string): void {
    this.behind = also(this.behind, messageId);
    this.ever = also(this.ever, messageId);
  }

  /** The box has this now. Emptied, what's written next is the person's own; and what Undo brings back is what it was. */
  has(text: string, undone = false): void {
    if (undone) this.behind = this.ever;
    else if (!text.trim()) this.behind = OWN;
  }
}
