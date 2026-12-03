/**
 * The card the microphone opens while there's no speech model (S21 slice 4; the approved looks are in docs/decisions/S21-dictation). Nothing
 * is fetched before *Download*. It can be closed while it's going on, and the microphone opens it again.
 */
import type { SpeechModelsView } from '@chord/core';
import { Mic } from 'lucide-react';
import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react';
import { arrived, gigabytes, NVIDIA_LICENSE, progress, WAYS } from '../shared/speech-models';
import { announce } from './announce';
import { api } from './api';
import styles from './Assistant.module.css';

/** The models, while the card is open. */
function useModels(open: boolean): SpeechModelsView | null {
  const [view, setView] = useState<SpeechModelsView | null>(null);
  useEffect(() => {
    if (!open) return;
    let later = false;
    const off = api.dictation.models.onChanged((next) => {
      later = true;
      setView(next);
    });
    void api.dictation.models.view().then((now) => {
      if (!later) setView(now);
    });
    return off;
  }, [open]);
  return open ? view : null;
}

export function DictationCard({ open, close, onLink }: { open: boolean; close(): void; onLink(url: string): void }) {
  const view = useModels(open);
  const card = useRef<HTMLDivElement>(null);
  const here = view !== null && view.used !== null;
  // It's here: the microphone is what you wanted.
  const arrivedNow = useEffectEvent(() => {
    announce('You can talk now.');
    close();
  });
  useEffect(() => {
    if (here) arrivedNow();
  }, [here]);
  const shown = view !== null && !here;
  useEffect(() => {
    if (shown) card.current?.querySelector<HTMLElement>('[data-first]')?.focus();
  }, [shown]);
  if (!view || here) return null;
  // What was asked for last, while something is there of it; else what you chose, or what suits this computer.
  const kind = (['live', 'after'] as const).find((k) => !['none', 'ready'].includes(view.states[k].is)) ?? view.wants;
  const state = view.states[kind];
  const way = WAYS[kind];
  const act = (action: 'download' | 'cancel') => void api.dictation.models.act(kind, action);
  const notNow = (
    <button type="button" className={styles.secondary} onClick={close}>
      Not now
    </button>
  );
  const go = (label: string) => (
    <button type="button" className={styles.primary} data-first onClick={() => act('download')}>
      {label}
    </button>
  );
  const part = (title: string, body: ReactNode, actions: ReactNode) => (
    <div ref={card} className={styles.speechCard} role="group" aria-label={title} onKeyDown={(e) => e.key === 'Escape' && (e.stopPropagation(), close())}>
      <p className={styles.speechTitle}>
        <Mic size={16} strokeWidth={1.75} aria-hidden />
        {title}
      </p>
      {body}
      <div className={styles.speechActions}>{actions}</div>
    </div>
  );
  const done = progress(state);
  if (done !== null) {
    const title = state.is === 'making' ? 'Getting the speech model ready' : 'Getting the speech model';
    return part(
      title,
      <>
        <div className={styles.speechBar} role="progressbar" aria-label={title} aria-valuenow={Math.round(done * 100)}>
          <span style={{ transform: `scaleX(${done})` }} />
        </div>
        <p>{state.is === 'fetching' ? `${arrived(kind, state.have)}. You can keep browsing.` : 'This takes a moment.'}</p>
      </>,
      <button type="button" className={styles.secondary} data-first onClick={() => act('cancel')}>
        Cancel
      </button>,
    );
  }
  if (state.is === 'stopped')
    return part(
      'The download stopped',
      <p>Chord has {arrived(kind, state.have)} and picks up from there.</p>,
      <>
        <button type="button" className={`${styles.quiet} ${styles.speechLeft}`} onClick={() => act('cancel')}>
          Remove it
        </button>
        {go('Continue')}
      </>,
    );
  if (state.is === 'room')
    return part(
      'Talk instead of typing',
      <p>There isn’t room for the speech model. It needs {gigabytes(state.needs)}.</p>,
      <>
        {notNow}
        {go('Try again')}
      </>,
    );
  if (state.is === 'damaged')
    return part(
      'Talk instead of typing',
      <p>The speech model was damaged, so Chord removed it.</p>,
      <>
        {notNow}
        {go('Download again')}
      </>,
    );
  return part(
    'Talk instead of typing',
    <>
      <p>{way.card} It all happens on this computer: your voice never leaves it, and nothing is kept.</p>
      <p>
        It needs a speech model first: a <b>{way.size}</b> download from Hugging Face, once. While you dictate it takes about {way.memory} of memory.
      </p>
      {way.accepts && (
        <p>
          The model is made by NVIDIA. By downloading it you accept{' '}
          <button type="button" className={styles.link} onClick={() => onLink(NVIDIA_LICENSE)}>
            NVIDIA’s license
          </button>
          .
        </p>
      )}
    </>,
    <>
      <button type="button" className={`${styles.quiet} ${styles.speechLeft}`} onClick={() => void api.dictation.act('choices')}>
        Other choices
      </button>
      {notNow}
      {go('Download')}
    </>,
  );
}
