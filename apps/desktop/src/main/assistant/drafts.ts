/**
 * The chats' unsent texts, by chat. The box that shows one has its own, which it saves here as you type; and what you said there before you left is
 * put in here once it's written down (dictation, #861), for the box to take in too. Each of those words is in the text once, wherever it
 * was as it came: the box says with each text how far it has taken them in, and the later ones are put in it again.
 */
import { ASSISTANT_DRAFT_MAX, lateEdit, spokenAt, withEdit, type LateWords, type SpokenAt } from '@chord/core';

/** So many are there for a box to take in. */
const LATE_KEPT = 10;

export class Drafts {
  texts: Record<string, string> = {};
  private readonly late = new Map<string, (LateWords & { n: number })[]>();
  /** Where what's being said now is in them. */
  private readonly said = new Map<string, SpokenAt>();
  /** When one was sent last. */
  private readonly sent = new Map<string, number>();
  /** Counts up with each of those. */
  private n = 0;

  /** What `dictated` put in this one, for its box. */
  lateIn(key: string): (LateWords & { n: number })[] {
    return this.late.get(key) ?? [];
  }

  /** Its box's text. `late`: the last of those that's in it. `said`: where the words are that come as you talk. */
  keep(key: string, text: string, late = Infinity, said?: { from: number; words: string }): void {
    let from = said?.from ?? 0;
    for (const words of this.lateIn(key)) {
      const edit = words.n > late ? lateEdit(text, words) : null;
      if (!edit) continue;
      text = withEdit(text, edit);
      if (edit.to <= from) from += edit.text.length - (edit.to - edit.from);
    }
    if (said) this.said.set(key, spokenAt(text, from, said.words, ++this.n));
    this.texts[key] = text.slice(0, ASSISTANT_DRAFT_MAX);
  }

  /** It was sent: it's no draft any more. Words that came in that moment weren't in it. */
  send(key: string, late = Infinity): void {
    delete this.texts[key];
    this.sent.set(key, ++this.n);
    if (this.lateIn(key).some(({ n }) => n > late)) this.keep(key, '', late);
  }

  /** Where what you're saying is in it. Asked once, as its box goes: what's said there next is another's. */
  saidIn(key: string): SpokenAt | null {
    const at = this.said.get(key) ?? null;
    this.said.delete(key);
    return at;
  }

  /** Words that were written down once their box had gone. False: there was no room for all of them. */
  dictated(key: string, words: LateWords): boolean {
    // What came of them went with a message since.
    if (words.at && words.at.n < (this.sent.get(key) ?? 0)) return true;
    const text = this.texts[key] ?? '';
    let edit = lateEdit(text, words);
    if (!edit) return true;
    const over = withEdit(text, edit).length - ASSISTANT_DRAFT_MAX;
    if (over > 0) {
      words = { ...words, text: words.text.slice(0, Math.max(0, words.text.length - over)), period: false };
      edit = lateEdit(text, words)!;
    }
    this.texts[key] = withEdit(text, edit).slice(0, ASSISTANT_DRAFT_MAX);
    this.late.set(key, [...this.lateIn(key).slice(1 - LATE_KEPT), { ...words, n: ++this.n }]);
    return over <= 0;
  }

  /** A new chat got its id. */
  moved(from: string, to: string): void {
    const text = this.texts[from];
    if (text) this.texts[to] = text;
    for (const kept of [this.late, this.said, this.sent] as Map<string, unknown>[]) if (kept.has(from)) kept.set(to, kept.get(from));
    this.forget(from);
  }

  forget(key: string): void {
    delete this.texts[key];
    for (const kept of [this.late, this.said, this.sent]) kept.delete(key);
  }

  clear(): void {
    this.texts = {};
    for (const kept of [this.late, this.said, this.sent]) kept.clear();
  }
}
