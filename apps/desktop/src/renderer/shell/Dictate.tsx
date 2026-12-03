/**
 * The message box's microphone (S21; docs/decisions/S21-dictation: the mock's A, the box itself is the sign). Main decides everything:
 * this shows what it says (`dictation:sign`), and asks. It never has the microphone or the sound, only how loud it is.
 */
import { DICTATION_MAX_SECONDS, formatKeys, heldKey, wordsAt, type DictationAction, type HeldKey, type Platform } from '@chord/core';
import { Check, Mic, TriangleAlert, X } from 'lucide-react';
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { announce } from './announce';
import { api } from './api';
import styles from './Assistant.module.css';
import { lineFor, SOON, SOON_LINE, type Shown } from './dictation-line';
import { ended, inserted, listening, said, withWords, type LiveWords } from './live-words';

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
  /** You typed, sent or pressed Esc: a problem's line goes, with the sound kept for it. */
  moveOn(): void;
  /** What came as you talk: shown over the box until it goes in it. */
  live: LiveWords | null;
  /** The box is about to have another text (a message to edit): what's under way for it is over, and nothing of it stays. */
  leave(): void;
}

/** The box's text while you talk, with what came in it. The box itself is behind it, untouched. */
export function LiveText({ live, share }: { live: LiveWords; share: number | null }) {
  const end = useRef<HTMLSpanElement>(null);
  // What's just been said is what you read along with.
  useLayoutEffect(() => void end.current?.scrollIntoView({ block: 'nearest' }), [live]);
  return (
    <div data-live-words className={`${styles.input} ${styles.liveText}`} data-sized={share === null ? undefined : true} style={share === null ? undefined : ({ '--box-share': share } as CSSProperties)} aria-hidden>
      {live.before}
      {live.words}
      <span ref={end} className={styles.liveEnd} />
      {inserted(live).slice(live.words.length)}
      {live.after}
    </div>
  );
}

/** The box it's for: the chat it belongs to, and how its text is kept. */
export interface DictationBox {
  has: boolean;
  input: RefObject<HTMLTextAreaElement | null>;
  chat: string;
  /** What that chat was called before, when it's the same one that has just got its id. */
  was: string | null;
  /** The box's text, changed and kept at once. */
  put(text: string): void;
  /** Kept as what's written in that chat, with the box left as it is. */
  keep(text: string, chat: string): void;
}

export function useDictation({ has, input, chat, was, put, keep }: DictationBox): Dictating {
  const [shown, setShown] = useState<Shown>({ is: 'off' });
  const [live, setLive] = useState<LiveWords | null>(null);
  const held = useRef<HeldKey>({ letter: false, since: null });
  const latest = useRef({ put, keep, chat });
  const words = useRef<LiveWords | null>(null);
  /** What went in the box as it failed, and where: Try again and Put it in go on from there. Gone with the first thing you type. */
  const goesOn = useRef<{ from: number; words: string } | null>(null);
  const show = (next: LiveWords | null) => {
    words.current = next;
    setLive(next);
  };
  // As another chat is shown, and not a frame later: the next thing main says may be that the dictation is over.
  useLayoutEffect(() => {
    const now = words.current;
    if (now && now.chat !== chat) show(now.chat === was ? { ...now, chat } : null);
    if (latest.current.chat !== chat && latest.current.chat !== was) goesOn.current = null;
    latest.current = { put, keep, chat };
  });
  useEffect(() => {
    let last = '';
    /** `text` in place of what's from `from` to `to` in the box, as typing does it, so one Undo takes it out. Not while you're typing somewhere else by now: that keeps the keyboard, and the words are in the box's text. */
    const write = (box: HTMLTextAreaElement, from: number, to: number, text: string, after: string) => {
      const { value } = box;
      const { activeElement } = document;
      if (activeElement === document.body || box.parentElement!.contains(activeElement)) {
        box.readOnly = false;
        box.focus();
        box.setSelectionRange(from, to);
        document.execCommand('insertText', false, text + after);
        box.setSelectionRange(from + text.length, from + text.length);
      }
      latest.current.put(value.slice(0, from) + text + after + value.slice(to));
    };
    /** It's over, or has failed: what came as you talked goes in the box. */
    const settle = () => {
      const now = words.current;
      show(null);
      const box = input.current;
      // Another chat's box: the words are kept in their own (`keep`).
      if (!now?.words || !box || now.chat !== latest.current.chat) return false;
      const from = now.before.length;
      write(box, from, from + now.was.length, now.words, inserted(now).slice(now.words.length));
      goesOn.current = { from, words: now.words };
      return true;
    };
    const offSign = api.dictation.onSign((sign) => {
      // Ten a second while it listens: only what changes what's shown here.
      const soon = sign.is === 'listening' && DICTATION_MAX_SECONDS - sign.seconds <= SOON;
      const slow = sign.is !== 'asking' && sign.is !== 'failed' && Boolean(sign.slow);
      const now = `${soon ? 'soon' : sign.is}${slow ? ' slow' : ''}`;
      if (now === last && sign.is !== 'failed') return;
      last = now;
      // (The line that it's too slow is an alert of its own.)
      if (soon) announce(SOON_LINE);
      else if (sign.is === 'listening' && !slow) announce('Listening');
      else if (sign.is === 'working') announce('Writing it down');
      // Nothing went wrong, so it's said when it's quiet. (A problem's line is an alert of its own.)
      else if (sign.is === 'failed' && sign.left) announce(`${lineFor(sign, 'linux')!.text} Put it in?`);
      if (sign.is === 'off' && settle()) announce('Done');
      if (sign.is === 'failed') settle();
      if (sign.is === 'asking' || sign.is === 'off') goesOn.current = null;
      setShown(sign.is === 'failed' ? sign : sign.is === 'listening' ? { is: 'listening', soon, slow } : sign.is === 'working' ? { is: 'working', slow } : { is: sign.is === 'off' && slow ? 'slow' : sign.is });
    });
    const offWords = api.dictation.onWords(({ text, how, period }) => {
      const box = input.current;
      if (!box) return;
      const { selectionStart: from, selectionEnd: to, value } = box;
      const { chat: here, keep: keepIn } = latest.current;
      if (how === 'all') {
        const all = wordsAt(value.slice(0, from), ended(text, period, value.slice(to)), value.slice(to));
        write(box, from, to, all, '');
        announce('Done');
        return;
      }
      const now = words.current;
      if (how === 'back') {
        if (now) keepIn(value, now.chat);
        show(null);
        return;
      }
      // After a failure, over again from where it began: the words that are there are part of it.
      const at = goesOn.current;
      const began = now ?? (at ? { ...listening(here, value, at.from, at.from + at.words.length), words: at.words } : listening(here, value, from, to));
      const next = how === 'whole' ? said({ ...began, words: '' }, ended(text, period, began.after)) : said(began, text);
      show(next);
      // Now, and not at the end: the panel may close the next moment, or Chord.
      keepIn(withWords(next), next.chat);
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
      if (started === 'busy') setShown({ is: 'busy' });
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
    goesOn.current = null;
    if (shown.is === 'failed') say('cancel');
    else if (shown.is === 'busy' || shown.is === 'unheard' || shown.is === 'slow') setShown({ is: 'off' });
  };
  return {
    shown,
    on,
    say,
    onKeyDown: (e) => {
      if (key(e, 'down')) return true;
      if (!on) {
        // A problem's line, or words that are offered: the first Esc is theirs, the next a reply's or a card's.
        if (e.key !== 'Escape' || !['failed', 'busy', 'unheard', 'slow'].includes(shown.is)) return false;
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
    live,
    leave: () => {
      const now = words.current;
      if (now) keep(now.before + now.was + now.after, now.chat);
      show(null);
      goesOn.current = null;
      if (on || shown.is === 'failed') void api.dictation.act('cancel');
    },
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
