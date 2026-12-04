/**
 * The chats' unsent texts, by chat. Main has them: a box that shows one says here what you do in it. What you said there before you left goes
 * at its end once it's written down (dictation, #861), and the box shows it too. Each of those words is in the text once: the box says with
 * each text how far it has them, and the later ones are put in it again.
 */
import { ASSISTANT_DRAFT_MAX, withLate, type LateWords } from '@chord/core';

/** So many are there for a box to show. */
const LATE_KEPT = 10;

export class Drafts {
  texts: Record<string, string> = {};
  private readonly late = new Map<string, (LateWords & { n: number })[]>();
  private n = 0;
  /** What each chat's text is kept by, by its running name, also once it isn't in memory any more: words that were said there find it. Null: it was deleted with all of them. */
  private readonly keys = new Map<string, string | null>();

  /** A chat is shown by this name from now on. A chord's new one has another each time, and one text till it gets its id. */
  called(name: string, key: string): void {
    this.keys.set(name, key);
  }

  keyOf(name: string): string | null | undefined {
    return this.keys.get(name);
  }

  /** What `dictated` put in this one, for its box. `n` counts up, whatever the chat. */
  lateIn(key: string): (LateWords & { n: number })[] {
    return this.late.get(key) ?? [];
  }

  /** Its box's text. `late`: the last of those that's in it. */
  keep(key: string, text: string, late = Infinity): void {
    for (const words of this.lateIn(key)) if (words.n > late) text = withLate(text, words);
    this.texts[key] = text.slice(0, ASSISTANT_DRAFT_MAX);
  }

  /** It was sent: it's no draft any more. Words that came in that moment weren't in it, and the others are over: a second box that hasn't heard of them doesn't bring them back. Whether there was one. */
  send(key: string, late = Infinity): boolean {
    const had = key in this.texts;
    delete this.texts[key];
    const next = this.lateIn(key).filter(({ n }) => n > late);
    if (next.length > 0) {
      this.late.set(key, next);
      this.keep(key, '', late);
    } else this.late.delete(key);
    return had;
  }

  /** Words that were written down once their box had gone. False: there was no room for all of them. */
  dictated(key: string, { was, text: words }: LateWords): boolean {
    const text = this.texts[key] ?? '';
    const over = Math.max(0, withLate(text, { was, text: words }).length - ASSISTANT_DRAFT_MAX);
    const fit = words.slice(0, Math.max(0, words.length - over));
    if (!fit) return false;
    this.texts[key] = withLate(text, { was, text: fit });
    this.late.set(key, [...this.lateIn(key).slice(1 - LATE_KEPT), { was, text: fit, n: ++this.n }]);
    return over === 0;
  }

  /** A new chat got its id, by whatever name words were said in it. Whether there was a text. */
  moved(from: string, to: string): boolean {
    for (const [name, key] of this.keys) if (key === from) this.keys.set(name, to);
    const had = from in this.texts;
    const text = this.texts[from];
    const late = this.late.get(from);
    if (text) this.texts[to] = text;
    if (late) this.late.set(to, late);
    this.forget(from);
    return had;
  }

  forget(key: string): void {
    delete this.texts[key];
    this.late.delete(key);
  }

  clear(): void {
    this.texts = {};
    this.late.clear();
    for (const name of this.keys.keys()) this.keys.set(name, null);
  }
}
