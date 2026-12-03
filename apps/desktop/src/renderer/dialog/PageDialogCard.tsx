/**
 * A page's `alert`, `confirm` or `prompt` (DESIGN.md §7.18, #240): a card at the top middle of that page, which is dimmed
 * behind it. The first line is Chord's: who asks, as main read it from the frame. What's below is the page's own words,
 * as plain text. The page waits until you answer.
 */
import type { PageDialog, PageDialogState, SystemInfo } from '@chord/ipc';
import { DIALOG_TEXT_MAX } from '@chord/ipc';
import { durations } from '@chord/tokens';
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { PromptKeys } from '../popover/prompt-keys';
import { useLive, type Live } from '../shared/live';
import { chordStyle, useRootColorScheme } from '../shared/theme';
import { api } from './api';
import styles from './PageDialogCard.module.css';

/** Who asks, in Chord's words. A site's address is set apart from the words around it, and never cut. */
function Who({ who, kind }: Pick<PageDialog, 'who' | 'kind'>) {
  const verb = kind === 'alert' ? 'says' : 'asks';
  if (who === 'page') return <>This page {verb}</>;
  if (who === 'part') return <>Part of this page {verb}</>;
  return (
    <>
      <bdi className={styles.host}>{'site' in who ? who.site : who.extension}</bdi> {verb}
    </>
  );
}

const isCancel = (target: EventTarget) => target instanceof HTMLElement && target.hasAttribute('data-cancel');
const isField = (target: EventTarget) => target instanceof HTMLInputElement && target.type === 'text';

function Card({ dialog }: { dialog: PageDialog }) {
  const ids = useId();
  const form = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const ok = useRef<HTMLButtonElement>(null);
  const message = useRef<HTMLParagraphElement>(null);
  const [text, setText] = useState(dialog.text);
  const [stop, setStop] = useState(false);
  const [sent, setSent] = useState(false);
  const [scrolls, setScrolls] = useState(false);
  // OK waits a moment after the card appears, and its keys must be pressed afresh then: a page can't time its question
  // to land under a click or a key meant for itself (prompt-keys.ts). Cancel and Esc always work.
  const [keys] = useState(() => new PromptKeys());
  const [armed, setArmed] = useState(false);

  useLayoutEffect(() => {
    const el = message.current;
    if (el) setScrolls(el.scrollHeight > el.clientHeight + 1);
    // Drawn: main shows it.
    void api.dialog.drawn(dialog.id);
  }, [dialog.id]);

  useEffect(() => {
    (field.current ?? form.current)?.focus();
    field.current?.select();
    let timer: ReturnType<typeof setTimeout>;
    // Counted from when it's on screen: a tab behind asks long before you look.
    const start = () => {
      clearTimeout(timer);
      if (document.visibilityState !== 'visible') return;
      timer = setTimeout(() => {
        keys.arm();
        setArmed(true);
      }, durations.promptInputDelay);
    };
    start();
    document.addEventListener('visibilitychange', start);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', start);
    };
  }, [keys]);
  // A question with no field: OK has the keyboard once it can take it, unless you've moved on (Cancel, the box).
  useEffect(() => {
    if (armed && !field.current && document.activeElement === form.current) ok.current?.focus();
  }, [armed]);

  // The page didn't have the keyboard, so nor does the card: a screen reader hears of it all the same.
  const [announced, setAnnounced] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setAnnounced(!document.hasFocus()), durations.promptInputDelay);
    return () => clearTimeout(timer);
  }, []);

  const answer = (yes: boolean) => {
    if (sent) return;
    setSent(true);
    void api.dialog.answer(dialog.id, { ok: yes, text, stop });
  };

  return (
    <form
      ref={form}
      tabIndex={-1}
      className={styles.card}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={`${ids}-who`}
      aria-describedby={`${ids}-message`}
      onKeyDownCapture={(e) => {
        if (!keys.keydown({ key: e.key, repeat: e.repeat, field: isField(e.target), cancel: isCancel(e.target) })) e.preventDefault();
      }}
      onKeyUpCapture={(e) => {
        if (!keys.keyup({ key: e.key, field: isField(e.target), cancel: isCancel(e.target) })) e.preventDefault();
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Escape' || e.nativeEvent.isComposing) return;
        e.preventDefault();
        answer(dialog.kind === 'alert');
      }}
      onSubmit={(e) => {
        e.preventDefault();
        if (keys.ready) answer(true);
      }}
    >
      <p className="sr-only" role="status" aria-live="polite">
        {announced && <Who who={dialog.who} kind={dialog.kind} />}
      </p>
      <p id={`${ids}-who`} className={styles.who}>
        <Who who={dialog.who} kind={dialog.kind} />
      </p>
      {/* One that scrolls can be scrolled from the keyboard. */}
      <p ref={message} id={`${ids}-message`} className={styles.message} dir="auto" {...(scrolls ? { tabIndex: 0, role: 'group', 'aria-label': 'Message' } : {})}>
        {dialog.message}
      </p>
      {dialog.kind === 'prompt' && (
        <input
          ref={field}
          className={styles.field}
          type="text"
          aria-labelledby={`${ids}-message`}
          autoComplete="off"
          spellCheck={false}
          dir="auto"
          maxLength={DIALOG_TEXT_MAX}
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      )}
      {dialog.again && (
        <label className={styles.stop}>
          <input type="checkbox" checked={stop} onChange={(e) => setStop(e.target.checked)} />
          Don’t let this page show more until it reloads
        </label>
      )}
      <div className={styles.actions}>
        {dialog.kind !== 'alert' && (
          <button type="button" className={styles.secondary} data-cancel onClick={() => answer(false)}>
            Cancel
          </button>
        )}
        <button ref={ok} type="submit" className={styles.primary} disabled={sent || !armed}>
          OK
        </button>
      </div>
    </form>
  );
}

export function PageDialogCard({ info: infoSource, state: stateSource }: { info: Live<SystemInfo>; state: Live<PageDialogState> }) {
  const info = useLive(infoSource);
  const state = useLive(stateSource);
  const { style, appearance } = chordStyle(state.theme ? { theme: state.theme } : null, info, state.interface);
  useRootColorScheme(appearance);
  return (
    <div className={styles.root} style={style} data-scrim={Boolean(state.dialog) || undefined}>
      {state.dialog && <Card key={state.dialog.id} dialog={state.dialog} />}
    </div>
  );
}
