/**
 * A page's `alert`, `confirm` or `prompt` (DESIGN.md §7.18, #240): a card at the top middle of that page, which is dimmed
 * behind it. The first line is Chord's: who asks, as main read it from the frame. What's below is the page's own words,
 * as plain text. The page waits until you answer.
 */
import type { AppLinkPrompt, PageDialog, PageDialogState, SystemInfo } from '@chord/ipc';
import { DIALOG_TEXT_MAX } from '@chord/ipc';
import { durations } from '@chord/tokens';
import { useEffect, useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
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
      {'extension' in who && 'The extension '}
      <bdi className={styles.host}>{'site' in who ? who.site : who.extension}</bdi> {verb}
    </>
  );
}

const isCancel = (target: EventTarget) => target instanceof HTMLElement && target.hasAttribute('data-cancel');
const isField = (target: EventTarget) => target instanceof HTMLInputElement && target.type === 'text';

function Card({ dialog, shown }: { dialog: PageDialog; shown: number }) {
  const ids = useId();
  const form = useRef<HTMLFormElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const ok = useRef<HTMLButtonElement>(null);
  const message = useRef<HTMLParagraphElement>(null);
  const [text, setText] = useState(dialog.text);
  const [stop, setStop] = useState(false);
  const [sent, setSent] = useState(false);
  const [scrolls, setScrolls] = useState(false);
  // OK waits a moment each time the card comes on screen (its tab may have been behind), and its keys must be pressed
  // afresh then: a page can't time its question to land under a click or a key meant for itself (prompt-keys.ts). Cancel
  // and Esc always work.
  const [keys] = useState(() => new PromptKeys());
  /** The time on screen it was armed for. */
  const [armedFor, setArmedFor] = useState(0);
  const armed = shown > 0 && armedFor === shown;

  useLayoutEffect(() => {
    const el = message.current;
    if (el) setScrolls(el.scrollHeight > el.clientHeight + 1);
    // Drawn: main shows it.
    void api.dialog.drawn(dialog.id);
  }, [dialog.id]);

  // At once, and it stays there: a screen reader reads the card from where the keyboard is, and a move would cut it off.
  useEffect(() => {
    (field.current ?? ok.current)?.focus();
    field.current?.select();
  }, []);
  useEffect(() => {
    keys.disarm();
    if (shown === 0) return;
    const timer = setTimeout(() => {
      keys.arm();
      setArmedFor(shown);
    }, durations.promptInputDelay);
    return () => clearTimeout(timer);
  }, [keys, shown]);

  /** Tab goes round inside the card: what's behind it waits. */
  const tab = (event: KeyboardEvent<HTMLFormElement>) => {
    const stops = [...event.currentTarget.querySelectorAll<HTMLElement>('input, button, [tabindex="0"]')];
    const at = stops.indexOf(document.activeElement as HTMLElement);
    event.preventDefault();
    stops.at(event.shiftKey ? (at < 0 ? -1 : at - 1) : (at + 1) % stops.length)?.focus();
  };

  // The page didn't have the keyboard, so nor does the card: a screen reader hears of it all the same.
  const [announced, setAnnounced] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setAnnounced(!document.hasFocus()), durations.promptInputDelay);
    return () => clearTimeout(timer);
  }, []);

  const answer = (yes: boolean) => {
    if (sent) return;
    setSent(true);
    // Main didn't take it: the card is yours to answer again.
    api.dialog.answer(dialog.id, { ok: yes, text: yes && dialog.kind === 'prompt' ? text : '', stop }).catch(() => setSent(false));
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
        if (e.key === 'Tab') return tab(e);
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
        {/* Never `disabled`, which would drop the keyboard: `submit` refuses a press before its moment. */}
        <button ref={ok} type="submit" className={styles.primary} aria-disabled={sent || !armed || undefined}>
          OK
        </button>
      </div>
    </form>
  );
}

/**
 * A link that opens an app, asked about in a mini window (#904): the popover's card in words and buttons, here over the page, as
 * a page's question is. Its buttons wait their moment from each showing, as OK does; main checks that too.
 */
function AppLinkCard({ prompt, shown }: { prompt: AppLinkPrompt; shown: number }) {
  const ids = useId();
  const [armedFor, setArmedFor] = useState(0);
  const armed = shown > 0 && armedFor === shown;
  const first = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => void api.dialog.drawn(prompt.id), [prompt.id]);
  useEffect(() => first.current?.focus(), []);
  useEffect(() => {
    if (shown === 0) return;
    const timer = setTimeout(() => setArmedFor(shown), durations.promptInputDelay);
    return () => clearTimeout(timer);
  }, [shown]);
  const answer = (open: boolean) => {
    if (open && !armed) return;
    void api.dialog.appLink(prompt.id, open);
  };
  const { program, site, kind } = prompt;
  return (
    <div
      className={styles.card}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={`${ids}-who`}
      aria-describedby={`${ids}-message`}
      onKeyDown={(e) => {
        if (e.key !== 'Escape') return;
        e.preventDefault();
        answer(false);
      }}
    >
      <p id={`${ids}-who`} className={styles.who}>
        {program === null ? 'No app opens this link' : <>Open <bdi>{program}</bdi>?</>}
      </p>
      <p id={`${ids}-message`} className={styles.message} dir="auto">
        {program === null ? (
          site === null ? (
            <>No app on this computer handles “{kind}” links.</>
          ) : (
            <>
              <bdi className={styles.host}>{site}</bdi> tried to open a “{kind}” link, and no app on this computer handles those.
            </>
          )
        ) : site === null ? (
          'You entered this address.'
        ) : (
          <>
            <bdi className={styles.host}>{site}</bdi> wants to open this app.
          </>
        )}
      </p>
      <div className={styles.actions}>
        {program === null ? (
          <button ref={first} type="button" className={styles.primary} onClick={() => answer(false)}>
            OK
          </button>
        ) : (
          <>
            <button ref={first} type="button" className={styles.secondary} onClick={() => answer(false)}>
              Not now
            </button>
            <button type="button" className={styles.primary} aria-disabled={!armed || undefined} onClick={() => answer(true)}>
              Open <bdi>{program}</bdi>
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function PageDialogCard({ info: infoSource, state: stateSource }: { info: Live<SystemInfo>; state: Live<PageDialogState> }) {
  const info = useLive(infoSource);
  const state = useLive(stateSource);
  const { style, appearance } = chordStyle(state.theme ? { theme: state.theme } : null, info, state.interface);
  useRootColorScheme(appearance);
  useLayoutEffect(() => void document.documentElement.toggleAttribute('data-reduced-motion', state.reducedMotion), [state.reducedMotion]);
  return (
    <div className={styles.root} style={style} data-scrim={Boolean(state.dialog ?? state.appLink) || undefined}>
      {state.dialog && <Card key={state.dialog.id} dialog={state.dialog} shown={state.shown} />}
      {!state.dialog && state.appLink && <AppLinkCard key={state.appLink.id} prompt={state.appLink} shown={state.shown} />}
    </div>
  );
}
