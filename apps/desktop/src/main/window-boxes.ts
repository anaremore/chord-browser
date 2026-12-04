/**
 * The boxes in a window's popover that ask for the keyboard (a sign-in, a passkey, the passwords unlock), each by its id,
 * and which of them you've left (#797). A box is left by anything of yours that goes elsewhere, once you've had it in
 * sight: it's remembered for as long as the box lives, whatever tab or pane comes under it meanwhile, and Chord never
 * gives it the keyboard again by itself. Putting the keyboard in it yourself makes it yours again.
 */
export class AskingBoxes {
  /** Those in the popover now. */
  private shown: readonly string[] = [];
  /** Those you've had in sight since you last went elsewhere. */
  private readonly met = new Set<string>();

  /** `left` is every window's: a box goes with its tab to another. Ids are never used twice, so it only grows. */
  constructor(private readonly left: Set<string> = new Set()) {}

  /**
   * What's in the popover now. `came`: one has come, or come back, that you haven't left. `gone`: some went, and none
   * that's there asks any more.
   */
  show(boxes: readonly string[]): 'came' | 'gone' | null {
    const before = this.shown;
    if (before.length === boxes.length && boxes.every((box, i) => before[i] === box)) return null;
    this.shown = [...boxes];
    if (boxes.some((box) => !before.includes(box) && !this.left.has(box))) return 'came';
    return before.length > 0 && !this.asking ? 'gone' : null;
  }

  /** One of those there still asks: you haven't left it. */
  get asking(): boolean {
    return this.shown.some((box) => !this.left.has(box));
  }

  /** You can see them. */
  see(): void {
    for (const box of this.shown) this.met.add(box);
  }

  /** You went elsewhere: from every box you've had in sight. One you never saw, you can't have left. */
  leave(): void {
    for (const box of this.met) this.left.add(box);
    this.met.clear();
  }

  /** You put the keyboard in the popover: what's there is yours. */
  take(): void {
    for (const box of this.shown) {
      this.left.delete(box);
      this.met.add(box);
    }
  }

  /** The popover's page loaded anew: what asks there comes again. */
  again(): void {
    this.shown = [];
  }
}
