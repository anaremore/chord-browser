/**
 * The message box's microphone (S21; docs/decisions/S21-dictation: the mock's A, the box itself is the sign). Main decides everything:
 * this shows what it says (`dictation:sign`), and asks. It never has the microphone or the sound, only how loud it is.
 */
import { DICTATION_KINDS, DICTATION_MAX_SECONDS, ended, heldKey, wordsAt, type DictationAction, type HeldKey, type Platform, type SpeechModelsView } from '@chord/core';
import { Check, Mic, TriangleAlert, X } from 'lucide-react';
import { useEffect, useEffectEvent, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type RefObject } from 'react';
import { coming, fell as fellBy } from '../shared/speech-models';
import { over, still } from '../shared/still';
import { announce } from './announce';
import { api } from './api';
import styles from './Assistant.module.css';
import { Ring } from './Downloads';
import { lineFor, LONG_LINE, LONG_MS, SOON, SOON_LINE, toStart, WAITS_LINE, type Shown } from './dictation-line';
import { inserted, listening, said, withWords, type LiveWords } from './live-words';

const BARS = 17;
/** Those of the box's own: they go as you type, start or press Esc. */
const LINES: readonly Shown['is'][] = ['busy', 'unheard', 'slow', 'left', 'here'];
export interface Dictating {
  shown: Shown;
  /** The box is the sign now: it isn't typed in. */
  on: boolean;
  say(action: DictationAction, by?: HTMLElement): void;
  /** The download that stopped goes on. */
  download(): void;
  /** Its keys come before the box's own. Whether it took this one. */
  onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>): boolean;
  onKeyUp(e: KeyboardEvent<HTMLTextAreaElement>): void;
  onBlur(): void;
  /** The speech model's card is open: there's none here to write it down with. */
  asksForModel: boolean;
  /** `focus`: the keys go to the box. */
  closeCard(focus?: boolean): void;
  cardKey(e: KeyboardEvent<HTMLElement>): boolean;
  /** Goes up as the keyboard is to go to the card. */
  toCard: number;
  /** You typed, sent or pressed Esc: a problem's line goes, with the sound kept for it. */
  moveOn(): void;
  /** What came as you talk: shown over the box until it goes in it. */
  live: LiveWords | null;
  /** The box is about to have another text (a message to edit): what's under way for it is over, and nothing of it stays. */
  leave(): void;
}

/** The box's text while you talk, with what came in it. The box itself is behind it, untouched. */
export function LiveText({ live, share, input }: { live: LiveWords; share: number | null; input: RefObject<HTMLTextAreaElement | null> }) {
  const text = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLSpanElement>(null);
  /** You're reading along: what's just been said is in sight. Not once you've scrolled away from it, until you're back. */
  const along = useRef(true);
  useLayoutEffect(() => {
    if (along.current) end.current?.scrollIntoView({ block: 'nearest' });
  }, [live]);
  const all = live.before + live.words + inserted(live).slice(live.words.length) + live.after;
  return (
    <div
      ref={text}
      data-live-words
      className={`${styles.input} ${styles.liveText}`}
      data-sized={share === null ? undefined : true}
      style={share === null ? undefined : ({ '--box-share': share } as CSSProperties)}
      aria-hidden
      onScroll={() => {
        const [mark, box] = [end.current!.getBoundingClientRect(), text.current!.getBoundingClientRect()];
        along.current = mark.top >= box.top - 1 && mark.bottom <= box.bottom + 1;
      }}
      // You can select in it. Otherwise the keyboard stays the box's, as after a click in the box.
      onMouseUp={() => document.getSelection()?.isCollapsed !== false && input.current?.focus()}
    >
      {live.before}
      {live.words}
      <span ref={end} className={styles.liveEnd} />
      {inserted(live).slice(live.words.length)}
      {live.after}
      {/* A last line with nothing in it yet is a line too. */}
      {all.endsWith('\n') && <br />}
    </div>
  );
}

/** The cursor in sight, as it would be had you typed: the box was away while you talked, and forgets where it was scrolled to. */
function reveal(box: HTMLTextAreaElement): void {
  const before = box.cloneNode() as HTMLTextAreaElement;
  before.value = box.value.slice(0, box.selectionEnd);
  before.removeAttribute('aria-label');
  before.inert = true;
  Object.assign(before.style, { position: 'absolute', visibility: 'hidden', fieldSizing: 'fixed', inlineSize: `${box.offsetWidth}px`, blockSize: '0', minBlockSize: '0' });
  box.parentElement!.append(before);
  const bottom = before.scrollHeight;
  before.remove();
  const line = parseFloat(getComputedStyle(box).lineHeight);
  if (bottom > box.scrollTop + box.clientHeight) box.scrollTop = bottom - box.clientHeight;
  else if (bottom - 2 * line < box.scrollTop) box.scrollTop = Math.max(0, bottom - 2 * line);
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

/** That a model has come isn't so any more, or isn't what's to say. */
const notHere = (now: Shown): Shown => (now.is === 'here' ? { is: 'off' } : now);

export function useDictation({ has, input, chat, was, put, keep }: DictationBox): Dictating {
  const [shown, setShown] = useState<Shown>({ is: 'off' });
  const [live, setLive] = useState<LiveWords | null>(null);
  const [asksForModel, setAsks] = useState(false);
  /** Said once nothing else is: it may stop while you dictate with the other one. */
  const [fell, setFell] = useState<Extract<Shown, { is: 'fell' }> | null>(null);
  const [toCard, setToCard] = useState(0);
  const held = useRef<HeldKey>({ letter: false, since: null });
  const latest = useRef({ put, keep, chat, asksForModel });
  const words = useRef<LiveWords | null>(null);
  /** What went in the box as it failed, and where: Try again and Put it in go on from there. Gone with the first thing you type. */
  const goesOn = useRef<{ from: number; words: string } | null>(null);
  const show = (next: LiveWords | null) => {
    words.current = next;
    setLive(next);
  };
  const on = shown.is === 'asking' || shown.is === 'listening' || shown.is === 'working';
  /** Words have just gone in the box. */
  const arrived = useRef(false);
  // Once the box is there again, with them in it.
  useLayoutEffect(() => {
    const box = input.current;
    // (Not by its `readOnly`, which is off as they're written: it's still away, and the next message says it's over.)
    if (!arrived.current || !box || on || words.current) return;
    arrived.current = false;
    reveal(box);
  });
  // As another chat is shown, and not a frame later: the next thing main says may be that the dictation is over.
  useLayoutEffect(() => {
    const now = words.current;
    if (now && now.chat !== chat) show(now.chat === was ? { ...now, chat } : null);
    if (latest.current.chat !== chat && latest.current.chat !== was) goesOn.current = null;
    latest.current = { put, keep, chat, asksForModel };
  });
  useEffect(() => {
    let last = '';
    let long: ReturnType<typeof setTimeout> | undefined;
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
      arrived.current = true;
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
      const waits = sign.is === 'listening' && Boolean(sign.waits);
      const now = `${soon ? 'soon' : sign.is}${slow ? ' slow' : ''}${waits ? ' waits' : ''}`;
      if (now === last && sign.is !== 'failed') return;
      const [listened, wasSoon] = [last.startsWith('listening'), last.startsWith('soon')];
      last = now;
      clearTimeout(long);
      if (sign.is === 'working')
        long = setTimeout(() => {
          announce(LONG_LINE);
          setShown((at) => (at.is === 'working' ? { ...at, long: true } : at));
        }, LONG_MS);
      // (The line that it's too slow is an alert of its own.)
      if (soon) {
        if (!wasSoon) announce(SOON_LINE);
      } else if (sign.is === 'listening' && !slow && !listened) announce(waits ? `Listening. ${WAITS_LINE}` : 'Listening');
      else if (sign.is === 'working') announce('Writing it down');
      // Nothing went wrong, so it's said when it's quiet. (A problem's line is an alert of its own.)
      else if (sign.is === 'failed' && sign.left) announce(`${lineFor(sign, 'linux')!.text} Put it in?`);
      // Stopped isn't done, and it isn't said twice: whoever stopped it knows.
      if (sign.is === 'off' && settle() && !sign.stopped) announce('Done');
      if (sign.is === 'failed') settle();
      if (sign.is === 'asking' || sign.is === 'off') goesOn.current = null;
      setShown(sign.is === 'failed' ? sign : sign.is === 'listening' ? { is: 'listening', soon, slow, waits } : sign.is === 'working' ? { is: 'working', slow } : { is: sign.is !== 'off' ? sign.is : slow ? 'slow' : sign.left ? 'left' : 'off' });
    });
    const offWords = api.dictation.onWords(({ text, how, period, n }) => {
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
      if (how === 'more') void api.dictation.has(n);
    });
    // One you asked for has come, with the card open or not.
    let before: SpeechModelsView | null = null;
    let events = 0;
    const sees = (view: SpeechModelsView) => {
      const was = before;
      before = view;
      const come = was && DICTATION_KINDS.find((kind) => ['fetching', 'making'].includes(was.states[kind].is) && view.states[kind].is === 'ready');
      // (Not over a dictation, or a problem.)
      if (come) setShown((now) => (now.is === 'off' ? { is: 'here', first: !DICTATION_KINDS.some((other) => other !== come && view.states[other].is === 'ready') } : now));
      // None is here any more: you can't talk now.
      else if (view.used === null) setShown(notHere);
      const stopped = was && !latest.current.asksForModel ? DICTATION_KINDS.find((kind) => ['fetching', 'making'].includes(was.states[kind].is) && fellBy(view.states[kind])) : undefined;
      if (stopped) setFell({ is: 'fell', kind: stopped, state: view.states[stopped], unheard: false });
      // It goes on, or was taken away. Or the other one is coming, or has come: then the note is old, and its Continue would do nothing.
      else setFell((now) => (now && view.states[now.kind].is === now.state.is && !DICTATION_KINDS.some((other) => other !== now.kind && (['fetching', 'making'].includes(view.states[other].is) || other === come)) ? now : null));
    };
    const offModels = api.dictation.models.onChanged((view) => {
      events++;
      sees(view);
    });
    // As it was before the first of those: that may be the one that says it has come. After two, they say more than this.
    void api.dictation.models.now().then((view) => {
      if (!view || events > 1) return;
      const next = before;
      before = view;
      if (next) sees(next);
    });
    return () => {
      events = Infinity;
      offSign();
      offWords();
      offModels();
      clearTimeout(long);
    };
  }, [input]);

  // What isn't an alert of its own is said as it's shown, and only then.
  useEffect(() => {
    if (shown.is !== 'here' && shown.is !== 'left') return;
    const tell = () => announce(shown.is === 'here' && shown.first ? 'You can talk now.' : lineFor(shown, 'linux')!.text);
    tell();
    // You're in another window, where this one isn't heard: once more as you're back.
    if (shown.is !== 'left' || document.hasFocus()) return;
    window.addEventListener('focus', tell, { once: true });
    return () => window.removeEventListener('focus', tell);
  }, [shown]);

  /** `by`: the microphone's button, if it was pressed by the keyboard, which then stays there. */
  const say = (action: DictationAction, by?: HTMLElement) => {
    // Chosen: there's no more to say about it.
    if (action === 'after') setShown((now) => (now.is === 'slow' ? { is: 'off' } : now));
    // Its keys are the box's, whichever button was pressed.
    if (action !== 'letGo' && action !== 'settings') input.current?.focus();
    void api.dictation.act(action).then((started) => {
      // It listens: Enter and Esc are its own, however soon.
      if (started === 'started') {
        over(input.current);
        // You talk, with the model that's here.
        setAsks(false);
        setToCard(0);
      }
      else if (started === 'model') {
        // Once more while it's there: to the card.
        if (asksForModel) setToCard((n) => n + 1);
        setAsks(true);
        // The card says what there is to say.
        setShown(notHere);
        setFell(null);
        by?.focus();
      }
      else if (started === 'busy') setShown({ is: 'busy' });
      // Main didn't hear the press: a screen reader's, say. Not while it's on: that was a second press.
      else if (started === 'no') setShown((now) => (now.is === 'off' || now.is === 'failed' ? { is: 'unheard' } : now));
    });
  };
  const download = () => {
    if (!fell) return;
    still(input.current);
    input.current?.focus();
    void api.dictation.models.act(fell.kind, 'download').then((heard) => setFell((now) => now && { ...now, unheard: !heard }));
  };
  const key = (e: KeyboardEvent<HTMLTextAreaElement> | globalThis.KeyboardEvent, type: 'down' | 'up'): boolean => {
    if (!has) return false;
    const next = heldKey(held.current, { type, code: e.code, ctrl: e.ctrlKey, shift: e.shiftKey, alt: e.altKey, meta: e.metaKey, repeat: e.repeat, at: performance.now() }, shown.is === 'asking' || shown.is === 'listening');
    held.current = next.held;
    if (next.swallow) e.preventDefault();
    if (next.say) say(next.say);
    return next.swallow;
  };
  // You've selected some of the words over the box, so the keyboard is nobody's: Esc, Enter and the shortcut are still this one's.
  const fromWords = useEffectEvent((e: globalThis.KeyboardEvent) => {
    if (e.target !== document.body || key(e, 'down') || e.repeat || (e.key !== 'Escape' && e.key !== 'Enter')) return;
    e.preventDefault();
    if (e.key === 'Escape') say('cancel');
    else if (shown.is === 'listening') say('done');
  });
  useEffect(() => {
    if (!on) return;
    window.addEventListener('keydown', fromWords);
    return () => window.removeEventListener('keydown', fromWords);
  }, [on]);
  const moveOn = () => {
    goesOn.current = null;
    if (shown.is === 'failed') say('cancel');
    else if (LINES.includes(shown.is)) setShown({ is: 'off' });
  };
  /** While the card is there, from the box and the microphone: the first Tab goes to it, the next ones where they always do. Esc puts it away. */
  const cardKey = (e: KeyboardEvent<HTMLElement>): boolean => {
    if (on || !asksForModel || e.nativeEvent.isComposing) return false;
    if (e.key === 'Tab' && !e.shiftKey && toCard === 0) setToCard(1);
    else if (e.key === 'Escape') {
      setAsks(false);
      setToCard(0);
    } else return false;
    e.preventDefault();
    return true;
  };
  const says = shown.is === 'off' && fell ? fell : shown;
  return {
    shown: says,
    on,
    say,
    download,
    cardKey,
    asksForModel,
    toCard,
    closeCard: (focus = true) => {
      setAsks(false);
      setToCard(0);
      if (focus) input.current?.focus();
    },
    onKeyDown: (e) => {
      if (key(e, 'down')) return true;
      if (cardKey(e)) return true;
      if (!on) {
        // A problem's line, or words that are offered: the first Esc is theirs, the next a reply's or a card's.
        if (e.key !== 'Escape' || (says.is !== 'failed' && says.is !== 'fell' && !LINES.includes(says.is))) return false;
        e.preventDefault();
        // (Not as you type: it came by itself, and you may be typing.)
        if (says.is === 'fell') setFell(null);
        else moveOn();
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

/** Told of every bit that comes, and drawn again once for each percent: only the button, and not the box with it. */
function useComing(): ReturnType<typeof coming> {
  const [now, setNow] = useState<ReturnType<typeof coming>>(null);
  useEffect(() => {
    let later = false;
    const sees = (view: SpeechModelsView | null) => {
      const next = coming(view);
      setNow((was) => (was?.says === next?.says ? was : next));
    };
    const off = api.dictation.models.onChanged((view) => {
      later = true;
      sees(view);
    });
    void api.dictation.models.now().then((view) => {
      if (!later) sees(view);
    });
    return () => {
      later = true;
      off();
    };
  }, []);
  return now;
}

export function DictateButton({ dictating, platform }: { dictating: Dictating; platform: Platform }) {
  const on = useComing();
  // With its card open, that says it.
  const comes = dictating.asksForModel ? null : on;
  // As it's pressed, not as it's let go of: main takes a start only within a second of the press (press.ts).
  return (
    <button
      type="button"
      className={`${styles.iconButton} ${styles.dictate}`}
      data-steady
      aria-label="Dictate"
      // How far the model is, for a screen reader too, and not only in the tooltip. The name stays *Dictate*: that's what you say to press it.
      aria-description={comes ? `${toStart(platform)} ${comes.says}` : undefined}
      title={[`Dictate. ${toStart(platform)}`, comes?.says].filter(Boolean).join('\n')}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        still(e.currentTarget);
        dictating.say('start');
      }}
      onMouseDown={keep}
      onKeyDown={dictating.cardKey}
      // Only the keyboard's and a screen reader's own: a pointer's press has started it.
      onClick={(e) => {
        if (e.detail !== 0) return;
        still(e.currentTarget);
        dictating.say('start', e.currentTarget);
      }}
    >
      {comes && <Ring progress={comes.percent / 100} />}
      <Mic size={16} strokeWidth={1.75} />
    </button>
  );
}

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, '0')}`;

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
            {clock(seconds)}
            {DICTATION_MAX_SECONDS - seconds <= 30 && ` of ${clock(DICTATION_MAX_SECONDS)}`}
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

/**
 * One line under the box: that it stops soon, or that it couldn't, with the way out (dictation-line.ts). That the model has come, or that its download stopped, is said over
 * the box, where its card was: the microphone stays where it is, as you're about to click it.
 */
export function DictationLine({ dictating: { shown, say, download }, platform, over = false }: { dictating: Dictating; platform: Platform; over?: boolean }) {
  const line = (shown.is === 'here' || shown.is === 'fell') === over ? lineFor(shown, platform) : null;
  if (!line) return null;
  if (line.kind === 'soon') return <p className={styles.dictationLine}>{line.text}</p>;
  const { button } = line;
  const problem = line.kind === 'problem';
  return (
    <p className={`${styles.dictationLine} ${problem ? styles.dictationProblem : styles.dictationMaybe}`} role={problem ? 'alert' : undefined}>
      {problem ? <TriangleAlert size={14} strokeWidth={2} aria-hidden /> : <Mic size={14} strokeWidth={2} aria-hidden />}
      <span>{line.text}</span>
      {button && (
        <button type="button" className={styles.quiet} onMouseDown={keep} onClick={() => (button.says === 'download' ? download() : say(button.says))}>
          {button.label}
        </button>
      )}
    </p>
  );
}
