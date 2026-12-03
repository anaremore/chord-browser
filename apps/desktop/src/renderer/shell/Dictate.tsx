/**
 * The message box's microphone (S21; docs/decisions/S21-dictation: the mock's A, the box itself is the sign). Main decides everything:
 * this shows what it says (`dictation:sign`), and asks. It never has the microphone or the sound, only how loud it is.
 */
import { DICTATION_MAX_SECONDS, DICTATION_SETTINGS, formatKeys, heldKey, wordsAt, type DictationAction, type DictationSign, type HeldKey, type Platform } from '@chord/core';
import { Check, Mic, TriangleAlert, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent, type RefObject } from 'react';
import { announce } from './announce';
import { api } from './api';
import styles from './Assistant.module.css';

/** What's shown without how loud it is, which only the bars follow. */
type Shown = { is: 'off' | 'asking' | 'listening' | 'working' } | Extract<DictationSign, { is: 'failed' }> | { is: 'busy' };

const BARS = 17;
/** The last seconds it counts down. */
const SOON = 10;

const PROBLEMS: Record<Extract<DictationSign, { is: 'failed' }>['why'], string> = {
  refused: 'Chord can’t use your microphone.',
  missing: 'No microphone found.',
  nothing: 'Nothing heard. Is the right microphone on?',
  engine: 'Chord couldn’t write that down.',
  memory: 'There isn’t enough free memory to write that down. Close something, then try again.',
};
const REFUSED: Partial<Record<Platform, string>> = { darwin: ' macOS is set not to let it.', win32: ' Windows is set not to let it.' };

export interface Dictating {
  shown: Shown;
  /** The box is the sign now: it isn't typed in. */
  on: boolean;
  say(action: DictationAction): void;
  /** Its keys come before the box's own. Whether it took this one. */
  onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): boolean;
  onKeyUp(e: KeyboardEvent<HTMLTextAreaElement>): void;
  onBlur(): void;
  /** You typed or sent: a problem's line goes, with the sound kept for it. */
  moveOn(): void;
}

export function useDictation(has: boolean, input: RefObject<HTMLTextAreaElement | null>, update: (text: string) => void): Dictating {
  const [shown, setShown] = useState<Shown>({ is: 'off' });
  const held = useRef<HeldKey>({ letter: false, since: null });
  const latest = useRef(update);
  useEffect(() => {
    latest.current = update;
  });
  useEffect(() => {
    let last: DictationSign['is'] = 'off';
    const offSign = api.dictation.onSign((sign) => {
      if (sign.is === last && sign.is !== 'failed') return;
      last = sign.is;
      if (sign.is === 'listening') announce('Listening');
      if (sign.is === 'working') announce('Writing it down');
      setShown(sign.is === 'failed' ? sign : { is: sign.is });
    });
    const offWords = api.dictation.onWords(({ text }) => {
      const box = input.current;
      if (!box) return;
      const { selectionStart: from, selectionEnd: to, value } = box;
      const words = wordsAt(value.slice(0, from), text, value.slice(to));
      box.readOnly = false;
      if (document.activeElement !== box) box.focus();
      box.setSelectionRange(from, to);
      // As typed text is, so Undo takes them out.
      if (!document.execCommand('insertText', false, words)) latest.current(value.slice(0, from) + words + value.slice(to));
      announce('Done');
    });
    return () => {
      offSign();
      offWords();
    };
  }, [input]);

  const on = shown.is === 'asking' || shown.is === 'listening' || shown.is === 'working';
  const say = (action: DictationAction) => {
    if (action === 'start') input.current?.focus();
    void api.dictation.act(action).then((started) => {
      if (started === 'busy') setShown({ is: 'busy' });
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
  return {
    shown,
    on,
    say,
    onKeyDown: (e) => {
      if (key(e, 'down')) return true;
      if (!on) return false;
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
    moveOn: () => {
      if (shown.is === 'failed') say('cancel');
      else if (shown.is === 'busy') setShown({ is: 'off' });
    },
  };
}

export function DictateButton({ dictating, platform }: { dictating: Dictating; platform: Platform }) {
  // As it's pressed, not as it's let go of: main takes a start only within a second of the press (press.ts).
  return (
    <button
      type="button"
      className={styles.iconButton}
      aria-label="Dictate"
      title={`Dictate (hold ${formatKeys('Ctrl+Shift+D', platform)})`}
      onPointerDown={(e) => e.button === 0 && dictating.say('start')}
      // The box keeps the keyboard.
      onMouseDown={(e) => e.preventDefault()}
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
  const soon = DICTATION_MAX_SECONDS - seconds <= SOON;
  useEffect(() => {
    if (soon) announce(`Stops by itself in ${SOON} seconds`);
  }, [soon]);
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
            {soon ? `${Math.max(0, Math.ceil(DICTATION_MAX_SECONDS - seconds))} s left` : `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`}
          </span>
        </>
      ) : (
        <>
          <span className={styles.liveSpin} aria-hidden />
          <span className={`${styles.liveWord} ${styles.liveGrow}`}>{shown.is === 'working' ? 'Writing it down…' : 'Opening the microphone…'}</span>
        </>
      )}
      <button type="button" className={styles.iconButton} aria-label="Cancel dictation" title="Cancel (Esc)" onClick={() => say('cancel')}>
        <X size={15} strokeWidth={1.75} />
      </button>
      {shown.is === 'listening' && (
        <button type="button" className={styles.send} aria-label="Done dictating" title="Done (Enter, or let go of the keys)" onClick={() => say('done')}>
          <Check size={16} strokeWidth={2.25} />
        </button>
      )}
    </div>
  );
}

/** One line under the box when it couldn't, with the way out. */
export function DictationProblemLine({ dictating: { shown, say }, platform }: { dictating: Dictating; platform: Platform }) {
  if (shown.is !== 'failed' && shown.is !== 'busy') return null;
  const refused = shown.is === 'failed' && shown.why === 'refused';
  return (
    <p className={styles.dictationProblem} role="alert">
      <TriangleAlert size={14} strokeWidth={2} aria-hidden />
      <span>{shown.is === 'busy' ? 'You’re already dictating in another window.' : PROBLEMS[shown.why] + (refused ? (REFUSED[platform] ?? '') : '')}</span>
      {refused && DICTATION_SETTINGS[platform] && (
        <button type="button" className={styles.quiet} onClick={() => say('settings')}>
          Open Settings
        </button>
      )}
      {shown.is === 'failed' && !refused && (
        <button type="button" className={styles.quiet} onClick={() => say(shown.kept ? 'again' : 'start')}>
          Try again
        </button>
      )}
    </p>
  );
}
