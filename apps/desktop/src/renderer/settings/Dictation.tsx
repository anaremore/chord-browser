/** Settings → Assistant → Dictation (S21 slice 4): on or off, and the two ways it writes, each with its speech model. */
import { DEFAULT_SETTINGS, DICTATION_KINDS, formatKeys, type DictationKind, type Platform, type SpeechModelsView } from '@chord/core';
import type { SettingsSnapshot } from '@chord/ipc';
import { useEffect, useRef, useState } from 'react';
import { arrived, fetching, gigabytes, NVIDIA_LICENSE, once, progress, WAYS } from '../shared/speech-models';
import { api } from './api';
import { RadioGroup, Row, Switch } from './controls';
import styles from './Settings.module.css';

export function Dictation({ settings, platform }: { settings: SettingsSnapshot['settings']; platform: Platform }) {
  const { dictate } = settings.assistant;
  const [view, setView] = useState<SpeechModelsView | null>(null);
  useEffect(() => {
    let later = false;
    const off = api.settings.speechModels.onChanged((next) => {
      later = true;
      setView(next);
    });
    void api.settings.speechModels.view().then((now) => {
      if (!later) setView(now);
    });
    return off;
    // What you choose changes what's used.
  }, [settings.assistant.dictation]);
  const set = (patch: Partial<SettingsSnapshot['settings']['assistant']>) => void api.settings.set({ assistant: patch });
  const chosen = view && (view.used ?? view.wants);
  return (
    <>
      <h2 className={styles.groupTitle}>Dictation</h2>
      <div className={styles.group}>
        <Row
          label="Dictate messages"
          description={`A microphone in the message box. Hold ${formatKeys('Ctrl+Shift+D', platform)} to talk. Nothing is sent until you send it.`}
          changed={dictate !== DEFAULT_SETTINGS.assistant.dictate}
          onReset={() => set({ dictate: DEFAULT_SETTINGS.assistant.dictate })}
          control={<Switch label="Dictate messages" checked={dictate} onChange={(on) => set({ dictate: on })} />}
        />
      </div>
      {dictate && view && (
        <>
          <RadioGroup className={`${styles.group} ${styles.groupAfter}`} label="How it writes">
            {DICTATION_KINDS.map((kind) => (
              <div key={kind} className={styles.way}>
                <button type="button" role="radio" aria-checked={chosen === kind} aria-labelledby={`way-${kind}`} aria-describedby={`way-${kind}-does`} className={styles.wayChoice} onClick={() => set({ dictation: kind })}>
                  <span className={styles.radio} data-on={chosen === kind || undefined} aria-hidden />
                  <span className={styles.rowText}>
                    <span id={`way-${kind}`} className={styles.rowLabel}>
                      {WAYS[kind].name}
                    </span>
                    <span id={`way-${kind}-does`} className={styles.rowDescription}>
                      {WAYS[kind].does}
                    </span>
                    <span className={styles.rowDescription}>
                      {WAYS[kind].size}. Takes {WAYS[kind].memory} of memory while you dictate.
                    </span>
                  </span>
                </button>
                <Model kind={kind} view={view} />
                <Note kind={kind} view={view} />
              </div>
            ))}
          </RadioGroup>
          <p className={styles.groupNote}>Nemotron Speech Streaming 0.6b: Licensed by NVIDIA Corporation under the NVIDIA Open Model License. Parakeet TDT 0.6b v3 by NVIDIA, CC BY 4.0. Chord uses converted copies.</p>
        </>
      )}
    </>
  );
}

/** The one thing you can do with a model now. */
function Model({ kind, view }: { kind: DictationKind; view: SpeechModelsView }) {
  const state = view.states[kind];
  const act = (action: 'download' | 'cancel' | 'remove') => void api.settings.speechModels.act(kind, action);
  const other = fetching(view);
  // The button you pressed is gone with what it was for: the keys go to the one that's there now.
  const main = useRef<HTMLButtonElement>(null);
  const pressed = useRef(false);
  useEffect(() => {
    if (pressed.current && document.activeElement === document.body) main.current?.focus();
  }, [state.is]);
  const button = (label: string, action: 'download' | 'cancel' | 'remove', disabled = false) => (
    <button
      ref={label === 'Remove it' ? null : main}
      type="button"
      className={styles.linkButton}
      aria-label={`${label}: ${WAYS[kind].name}`}
      disabled={disabled}
      onClick={(e) => {
        if (!once(e)) return;
        pressed.current = true;
        act(action);
      }}
    >
      {label}
    </button>
  );
  if (state.is === 'ready') {
    const writing = view.busy && view.used === kind;
    return (
      <>
        {writing && <span className={styles.rowDescription}>You’re dictating.</span>}
        {button('Remove', 'remove', writing)}
      </>
    );
  }
  if (other === kind) return button('Cancel', 'cancel');
  // One at a time.
  const waits = other !== null;
  if (state.is === 'stopped')
    return (
      <>
        {button('Remove it', 'cancel')}
        {button('Continue', 'download', waits)}
      </>
    );
  return button(state.is === 'damaged' ? 'Download again' : state.is === 'room' ? 'Try again' : 'Download', 'download', waits);
}

/** Under a model's words: how far it is, what's wrong, or the license that comes with it. */
function Note({ kind, view }: { kind: DictationKind; view: SpeechModelsView }) {
  const state = view.states[kind];
  const done = progress(state);
  if (done !== null) {
    const what = state.is === 'fetching' ? arrived(kind, state.have) : 'Getting the speech model ready';
    return (
      <div className={styles.wayNote}>
        <div className={styles.wayBar} role="progressbar" aria-label={what} aria-valuenow={Math.round(done * 100)}>
          <span className={styles.wayDone} style={{ transform: `scaleX(${done})` }} />
        </div>
        {what}
      </div>
    );
  }
  const wrong = state.is === 'stopped' ? `The download stopped. Chord has ${arrived(kind, state.have)} and picks up from there.` : state.is === 'room' ? `There isn’t room for the speech model. It needs ${gigabytes(state.needs)}.` : state.is === 'damaged' ? 'The speech model was damaged, so Chord removed it.' : null;
  if (!wrong && !WAYS[kind].accepts) return null;
  const license = (
    <button type="button" className={styles.wayLink} onClick={() => void api.settings.openUrl(NVIDIA_LICENSE)}>
      NVIDIA’s license
    </button>
  );
  return (
    <div className={styles.wayNote}>
      {wrong && <span>{wrong}</span>}
      {WAYS[kind].accepts && (state.is === 'ready' ? license : <span>By downloading it you accept {license}.</span>)}
    </div>
  );
}
