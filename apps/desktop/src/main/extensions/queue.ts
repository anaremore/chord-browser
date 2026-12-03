/**
 * One extension's turns: every load, unload and write of its folder that Chord makes waits for the one before it (#732's S24). An
 * update, a new proxy, an Add and an Undo can come at once, and each is several steps with waits between.
 *
 * A turn reads what's installed as it begins, never as it was asked for. Two things don't wait, and a turn looks for them after
 * each of its own waits: Remove, which takes the extension out at once, and the extension loading itself again
 * (`chrome.runtime.reload()`), which Electron does without Chord.
 */
export class ExtensionQueue {
  private readonly last = new Map<string, Promise<unknown>>();

  /**
   * @param limitMs How long a turn can hold up the next. One that never ends (a load Electron never answers) would keep the
   *   extension as it is for good.
   * @param idle Called once no turn of an extension's is under way or waiting.
   */
  constructor(
    private readonly limitMs: () => number,
    private readonly idle: (key: string) => void,
  ) {}

  /** Whether a turn of this extension's is under way or waiting. */
  busy(key: string): boolean {
    return this.last.has(key);
  }

  /** `turn`, once those before it are over. Its answer, or its error, is the caller's, and never the next one's. Not from inside a turn of the same extension: that waits for itself. */
  run<T>(key: string, turn: () => Promise<T>): Promise<T> {
    const before = this.last.get(key);
    const mine = (async () => {
      if (before) await before;
      return await turn();
    })();
    const over = this.settled(mine, before);
    this.last.set(key, over);
    void over.then(() => {
      if (this.last.get(key) !== over) return;
      this.last.delete(key);
      this.idle(key);
    });
    return mine;
  }

  /** Once a turn ended, however it did, or had its time since it began. */
  private async settled(mine: Promise<unknown>, before: Promise<unknown> | undefined): Promise<void> {
    if (before) await before;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, this.limitMs());
      timer.unref?.();
    });
    await Promise.race([mine.then(() => undefined, () => undefined), late]);
    clearTimeout(timer);
  }
}
