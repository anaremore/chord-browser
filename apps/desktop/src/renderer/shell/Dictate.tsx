/**
 * The message box's microphone (S21; docs/decisions/S21-dictation: the mock's A, the box itself is the sign). Main decides everything:
 * this shows what it says (`dictation:sign`), and asks. It never has the microphone or the sound, only how loud it is.
 */
import { DICTATION_MAX_SECONDS, formatKeys, heldKey, wordsAt, type DictationAction, type HeldKey, type Platform } from '@chord/core';
import { Check, Mic, TriangleAlert, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { announce } from './announce';
import { api } from './api';
import styles from './Assistant.module.css';
import { lineFor, SOON, SOON_LINE, type Shown } from './dictation-line';

const BARS = 17;
export interface Dictating {
  shown: Shown;
  /** The box is the sign now: it isn't typed in. */
  on: boolean;
  say(action: DictationAction): void;
  /** Its keys come before the box's own. Whether it took this one. */
  onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): boolean;
  onKeyUp(e: KeyboardEvent<HTMLTextAreaElement>): void;
  onBlur(): void;
  /** The speech model's card is open: there's none here to write it down with. */
  asksForModel: boolean;
  closeCard(): void;
  /** You typed, sent or pressed Esc: a problem's line goes, with the sound kept for it. */
  moveOn(): void;
}

export function useDictation(has: boolean, input: RefObject<HTMLTextAreaElement | null>, put: (text: string) => void): Dictating {
  const [shown, setShown] = useState<Shown>({ is: 'off' });
  const [asksForModel, setAsks] = useState(false);
  const held = useRef<HeldKey>({ letter: false, since: null });
  const latest = useRef(put);
  useEffect(() => {
    latest.current = put;
  });
  useEffect(() => {
    let last = '';
    /**
     * What came as you talk: where in the box, all of it, the space after it, the text that was selected there, and in how many steps Undo has it
     * (null when it hasn't: the words came while you were somewhere else).
     */
    let live: { from: number; text: string; space: string; was: string; steps: number | null } | null = null;
    const offSign = api.dictation.onSign((sign) => {
      // Ten a second while it listens: only what changes what's shown here.
      const soon = sign.is === 'listening' && DICTATION_MAX_SECONDS - sign.seconds <= SOON;
      const now = soon ? 'soon' : sign.is;
      if (now === last && sign.is !== 'failed') return;
      last = now;
      if (soon) announce(SOON_LINE);
      else if (sign.is === 'listening') announce('Listening');
      else if (sign.is === 'working') announce('Writing it down');
      // Nothing went wrong, so it's said when it's quiet. (A problem's line is an alert of its own.)
      else if (sign.is === 'failed' && sign.left) announce(`${lineFor(sign, 'linux')!.text} Put it in?`);
      if (live && (sign.is === 'off' || sign.is === 'failed')) {
        asOne(live);
        if (sign.is === 'off') announce('Done');
      }
      if (sign.is === 'asking' || sign.is === 'off') live = null;
      setShown(sign.is === 'failed' ? sign : sign.is === 'listening' ? { is: 'listening', soon } : { is: sign.is });
    });
    /** Something done to the box's text as typing does it, so Undo knows it. Not while you're typing somewhere else by now: that keeps the keyboard. Whether it was. */
    const typed = (box: HTMLTextAreaElement, edit: () => void): boolean => {
      const { activeElement } = document;
      if (activeElement !== document.body && !box.parentElement!.contains(activeElement)) return false;
      const { readOnly } = box;
      box.readOnly = false;
      box.focus();
      edit();
      box.readOnly = readOnly;
      return true;
    };
    /** `text` in place of what's from `from` to `to` in the box, and the cursor after it. Whether Undo knows it. */
    const write = (box: HTMLTextAreaElement, from: number, to: number, text: string, after = ''): boolean => {
      const { value } = box;
      const known = typed(box, () => {
        box.setSelectionRange(from, to);
        document.execCommand(text + after ? 'insertText' : 'delete', false, text + after);
        box.setSelectionRange(from + text.length, from + text.length);
      });
      latest.current(value.slice(0, from) + text + after + value.slice(to));
      return known;
    };
    /** One Undo for all that came: its steps are taken back, and it's put in again as one. */
    const asOne = (all: NonNullable<typeof live>) => {
      const box = input.current;
      if (!box || all.steps === null || all.steps < 2) return;
      const { value } = box;
      const known = typed(box, () => {
        for (let i = 0; i < all.steps!; i++) document.execCommand('undo');
        box.setSelectionRange(all.from, all.from + all.was.length);
        document.execCommand('insertText', false, all.text + all.space);
        box.setSelectionRange(all.from + all.text.length, all.from + all.text.length);
      });
      if (!known) return;
      all.steps = 1;
      latest.current(value);
    };
    const offWords = api.dictation.onWords(({ text, how }) => {
      const box = input.current;
      if (!box) return;
      const { selectionStart: from, selectionEnd: to, value } = box;
      if (how === 'back') {
        if (live) write(box, live.from, live.from + live.text.length + live.space.length, live.was);
        live = null;
        return;
      }
      if (how === 'more' && live) {
        const at = live.from + live.text.length;
        const known = write(box, at, at, text);
        live.steps = known && live.steps !== null ? live.steps + 1 : null;
        live.text += text;
        return;
      }
      const [before, after] = [value.slice(0, from), value.slice(to)];
      if (how === 'all') {
        write(box, from, to, wordsAt(before, text, after));
        announce('Done');
        return;
      }
      // The space before what's after the cursor stays there.
      const words = wordsAt(before, text, '');
      const space = wordsAt(before, text, after).slice(words.length);
      live = { from, text: words, space, was: value.slice(from, to), steps: write(box, from, to, words, space) ? 1 : null };
    });
    return () => {
      offSign();
      offWords();
    };
  }, [input]);

  const on = shown.is === 'asking' || shown.is === 'listening' || shown.is === 'working';
  const say = (action: DictationAction) => {
    // Its keys are the box's, whichever button was pressed.
    if (action !== 'letGo' && action !== 'settings') input.current?.focus();
    void api.dictation.act(action).then((started) => {
      if (started === 'model') setAsks(true);
      else if (started === 'busy') setShown({ is: 'busy' });
      // Main didn't hear the press: a screen reader's, say. Not while it's on: that was a second press.
      else if (started === 'no') setShown((now) => (now.is === 'off' || now.is === 'failed' ? { is: 'unheard' } : now));
    });
  };
  const key = (e: KeyboardEvent<HTMLTextAreaElement>, type: 'down' | 'up'): boolean => {
    if (!has) return false;
    const next = heldKey(held.current, { type, code: e.code, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey, repeat: e.repeat, at: performance.now() }, shown.is === 'asking' || shown.is === 'listening');
    held.current = next.held;
    if (next.swallow) e.preventDefault();
    if (next.say) say(next.say);
    return next.swallow;
  };
  const moveOn = () => {
    if (shown.is === 'failed') say('cancel');
    else if (shown.is === 'busy' || shown.is === 'unheard') setShown({ is: 'off' });
  };
  return {
    shown,
    on,
    say,
    asksForModel,
    closeCard: () => {
      setAsks(false);
      input.current?.focus();
    },
    onKeyDown: (e) => {
      if (key(e, 'down')) return true;
      if (!on) {
        // A problem's line, or words that are offered: the first Esc is theirs, the next a reply's or a card's.
        if (e.key !== 'Escape' || (shown.is !== 'failed' && shown.is !== 'busy' && shown.is !== 'unheard')) return false;
        e.preventDefault();
        moveOn();
        return true;
      }
      if (e.key === 'Escape') say('cancel');
      else if (e.key === 'Enter' && shown.is === 'listening') say('done');
      // Nothing else is the box's now: not its Enter, which sends, nor a waiting card's keys.
      if (e.key === 'Escape' || e.key === 'Enter') e.preventDefault();
      return true;
    },
    onKeyUp: (e) => void key(e, 'up'),
    // The box or the window lost the keyboard while the keys were held: nobody will say they were let go of.
    onBlur: () => {
      if (held.current.since !== null) say('letGo');
      held.current = { letter: false, since: null };
    },
    moveOn,
  };
}

/** The box keeps the keyboard as a button is clicked: losing it is letting go of the shortcut. */
const keep = (e: MouseEvent) => e.preventDefault();

export function DictateButton({ dictating, platform }: { dictating: Dictating; platform: Platform }) {
  // As it's pressed, not as it's let go of: main takes a start only within a second of the press (press.ts).
  return (
    <button
      type="button"
      className={styles.iconButton}
      aria-label="Dictate"
      title={`Dictate (hold ${formatKeys('Ctrl+Shift+D', platform)})`}
      onPointerDown={(e) => e.button === 0 && dictating.say('start')}
      onMouseDown={keep}
      // Only the keyboard's and a screen reader's own: a pointer's press has started it.
      onClick={(e) => e.detail === 0 && dictating.say('start')}
    >
      <Mic size={16} strokeWidth={1.75} />
    </button>
  );
}

/** The box's lower row while it's on: what it's doing, how loud it is and how long it's been. */
export function DictationLive({ dictating: { shown, say } }: { dictating: Dictating }) {
  const [{ levels, seconds }, setHeard] = useState<{ levels: number[]; seconds: number }>({ levels: Array<number>(BARS).fill(0), seconds: 0 });
  useEffect(
    () =>
      api.dictation.onSign((sign) => {
        if (sign.is === 'listening') setHeard((was) => ({ levels: [...was.levels.slice(1), sign.level], seconds: sign.seconds }));
      }),
    [],
  );
  return (
    <div className={styles.live}>
      {shown.is === 'listening' ? (
        <>
          <span className={styles.liveDot} aria-hidden />
          <span className={styles.liveWord}>Listening</span>
          <span className={styles.liveBars} aria-hidden>
            {levels.map((level, i) => (
              // How loud a voice is goes by its square root, near enough: soft speech still moves them.
              <i key={i} style={{ scale: `1 ${0.2 + 0.8 * Math.min(1, Math.sqrt(level * 1.5))}` }} />
            ))}
          </span>
          <span className={styles.liveTime} aria-hidden>
            {Math.floor(seconds / 60)}:{String(Math.floor(seconds % 60)).padStart(2, '0')}
          </span>
        </>
      ) : (
        <>
          <span className={styles.liveSpin} aria-hidden />
          <span className={`${styles.liveWord} ${styles.liveGrow}`}>{shown.is === 'working' ? 'Writing it down…' : 'Opening the microphone…'}</span>
        </>
      )}
      <button type="button" className={styles.iconButton} aria-label="Cancel dictation" title="Cancel (Esc)" onMouseDown={keep} onClick={() => say('cancel')}>
        <X size={15} strokeWidth={1.75} />
      </button>
      {shown.is === 'listening' && (
        <button type="button" className={styles.send} aria-label="Done dictating" title="Done (Enter, or let go of the keys)" onMouseDown={keep} onClick={() => say('done')}>
          <Check size={16} strokeWidth={2.25} />
        </button>
      )}
    </div>
  );
}

/** One line under the box: that it stops soon, or that it couldn't, with the way out (dictation-line.ts). */
export function DictationLine({ dictating: { shown, say }, platform }: { dictating: Dictating; platform: Platform }) {
  const line = lineFor(shown, platform);
  if (!line) return null;
  if (line.kind === 'soon') return <p className={styles.dictationLine}>{line.text}</p>;
  const { button } = line;
  const problem = line.kind === 'problem';
  return (
    <p className={`${styles.dictationLine} ${problem ? styles.dictationProblem : styles.dictationMaybe}`} role={problem ? 'alert' : undefined}>
      {problem ? <TriangleAlert size={14} strokeWidth={2} aria-hidden /> : <Mic size={14} strokeWidth={2} aria-hidden />}
      <span>{line.text}</span>
      {button && (
        <button type="button" className={styles.quiet} onMouseDown={keep} onClick={() => say(button.says)}>
          {button.label}
        </button>
      )}
    </p>
  );
}
