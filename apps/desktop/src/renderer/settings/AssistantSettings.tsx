/**
 * Settings → Assistant (ARCHITECTURE.md §11, DESIGN.md §8.6): on or off, which of
 * your own CLIs it uses, what it may read without asking, sites it never
 * reads, and how long chats are kept.
 */
import { DEFAULT_SETTINGS, DICTATION_KINDS, ASSISTANT_PROVIDER_NAMES, ASSISTANT_READS_NOTHING, ASSISTANT_SCOPE_HINTS, ASSISTANT_SCOPE_NAMES, ASSISTANT_SCOPES, LOCAL_WARNING, modelSize, OLLAMA_DOWNLOAD, OLLAMA_MODELS, type AssistantKeep, type AssistantScope, type DictationKind } from '@chord/core';
import type { AssistantProviderInfo, SettingsSnapshot } from '@chord/ipc';
import { Check, X } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import { api } from './api';
import { RadioGroup, ResetButton, Row, SectionHeader, Segmented, Switch } from './controls';
import styles from './Settings.module.css';

/** What the assistant can read, least to most: Settings' "Nothing", then the scopes a chat can also choose. */
const READING: { key: 'nothing' | AssistantScope; name: string; hint: string }[] = [
  { key: 'nothing', ...ASSISTANT_READS_NOTHING },
  ...ASSISTANT_SCOPES.map((s) => ({ key: s, name: ASSISTANT_SCOPE_NAMES[s], hint: ASSISTANT_SCOPE_HINTS[s] })),
];

/** Ollama's row: running or not, and how many models it has on this computer. */
function ollamaDescription(models: AssistantProviderInfo['models']): string {
  if (!models) return 'Not running. Start it to use a model on this computer.';
  if (models.length === 0) return 'Running, but it has no models yet.';
  return `Running · ${models.length} model${models.length === 1 ? '' : 's'} on this computer. Nothing you ask leaves it.`;
}

/** The two ways dictation writes, by what they do for you (S21). */
const WRITES: Readonly<Record<DictationKind, { name: string; hint: string; needs: string }>> = {
  live: { name: 'Shows words as you talk', hint: 'English. Better where it’s noisy.', needs: '660 MB. Takes 1 GB of memory while you dictate.' },
  after: { name: 'Writes when you stop', hint: 'English and 24 other European languages.', needs: '670 MB. Takes 1.2 GB of memory while you dictate.' },
};

export function AssistantSettings({ snapshot }: { snapshot: SettingsSnapshot }) {
  const assistant = snapshot.settings.assistant;
  const [providers, setProviders] = useState<AssistantProviderInfo[]>([]);
  const [site, setSite] = useState('');
  const [confirmClear, setConfirmClear] = useState(false);
  useEffect(() => {
    const refresh = () => void api.settings.assistant({ do: 'detect' }).then(setProviders);
    refresh();
    // After signing in in a terminal, coming back shows the new state.
    window.addEventListener('focus', refresh);
    return () => window.removeEventListener('focus', refresh);
  }, []);
  useEffect(() => {
    if (!confirmClear) return;
    const timer = setTimeout(() => setConfirmClear(false), 4000);
    return () => clearTimeout(timer);
  }, [confirmClear]);
  const set = (patch: Partial<typeof assistant>) => void api.settings.set({ assistant: patch });
  // A model is one provider's own: another's starts at its default, or Ollama's first model.
  const use = (p: AssistantProviderInfo, on: boolean) => set({ provider: on ? p.provider : null, model: on ? (p.models?.[0]?.name ?? null) : null });
  const local = providers.find((p) => p.provider === 'ollama')?.models ?? [];
  const useLocal = (on: boolean) => set(on ? { localModels: true, provider: 'ollama', model: local[0]?.name ?? null } : { localModels: false });
  const { dictation } = snapshot;
  const writes = dictation && (assistant.dictation ?? (dictation.here.includes(dictation.suits) ? dictation.suits : dictation.here[0]));
  const addSite = () => {
    const value = site.trim().toLowerCase();
    if (!value) return;
    void api.settings.neverSite(value, true);
    setSite('');
  };

  return (
    <>
      <SectionHeader title="Assistant" description="Chat about your pages and tabs with your own Claude Code or Codex, or with a model on this computer. Chord never sees your sign-in." />
      <div className={styles.group}>
        <Row
          label="Show the assistant"
          description="Off removes the panel, its button and shortcut. Nothing runs."
          control={<Switch label="Show the assistant" checked={assistant.enabled} onChange={(enabled) => set({ enabled })} />}
        />
      </div>

      <h2 className={styles.groupTitle}>On this computer</h2>
      <div className={styles.group}>
        {providers.map((p) =>
          p.provider === 'ollama' ? (
            <Fragment key={p.provider}>
              <Row
                label={ASSISTANT_PROVIDER_NAMES.ollama}
                description={ollamaDescription(p.models)}
                control={
                  p.signedIn || assistant.localModels ? (
                    <Switch label="Use Ollama" checked={assistant.localModels} onChange={useLocal} />
                  ) : (
                    <button type="button" className={styles.linkButton} onClick={() => void api.settings.assistant({ do: 'detect' }).then(setProviders)}>
                      Check again
                    </button>
                  )
                }
              />
              {assistant.localModels && local.length > 0 && (
                <RadioGroup className={styles.choices} label="Model" describedBy="ollama-note">
                  {local.map((m) => (
                    <button key={m.name} type="button" role="radio" aria-checked={assistant.provider === 'ollama' && assistant.model === m.name} className={styles.choice} onClick={() => set({ provider: 'ollama', model: m.name })}>
                      <span className={styles.choiceName}>{m.name}</span>
                      <span className={styles.rowDescription}>{modelSize(m.bytes)}</span>
                      <Check className={styles.check} data-off={assistant.provider !== 'ollama' || assistant.model !== m.name || undefined} size={16} strokeWidth={2.25} aria-hidden />
                    </button>
                  ))}
                </RadioGroup>
              )}
              {/* The way to what's missing, as in the panel's Setup. */}
              {local.length === 0 && (
                <p className={styles.choicesNote}>
                  <button type="button" className={styles.linkButton} onClick={() => void api.settings.openUrl(p.models ? OLLAMA_MODELS : OLLAMA_DOWNLOAD)}>
                    {p.models ? 'Find a model' : 'How to install Ollama'}
                  </button>
                </p>
              )}
              {/* Before it's on too: what can go wrong is for deciding by. */}
              <p id="ollama-note" className={styles.choicesNote}>
                {LOCAL_WARNING} It can’t fill in forms or click on pages. One bigger than your graphics memory works, but slowly.
              </p>
            </Fragment>
          ) : (
            <Row
              key={p.provider}
              label={p.wsl ? `${ASSISTANT_PROVIDER_NAMES[p.provider]} in WSL (${p.wsl})` : ASSISTANT_PROVIDER_NAMES[p.provider]}
              description={
                !p.installed
                  ? 'Not installed.'
                  : `Installed ${p.version ?? ''}${p.signedIn ? ' · Signed in' : p.signedIn === false ? ' · Not signed in' : ''}${p.billing === 'api-key' ? ' · Using your API key, billed to it' : ''}${p.tooOld ? ' · Needs an update' : ''}${p.path ? ` · ${p.path}` : ''}`
              }
              control={
                // Too old to say whether it's signed in (signedIn null): the description says it needs an update.
                p.installed && p.signedIn === false ? (
                  <button type="button" className={styles.linkButton} onClick={() => void api.settings.assistant({ do: 'signIn', provider: p.provider }).then(setProviders)}>
                    Sign in
                  </button>
                ) : p.installed && p.signedIn ? (
                  <Switch label={`Use ${ASSISTANT_PROVIDER_NAMES[p.provider]}`} checked={assistant.provider === p.provider} onChange={(on) => use(p, on)} />
                ) : null
              }
            />
          ),
        )}
        <Row
          label="Codex can make images"
          description="When you ask, Codex makes them with its own image tool, within your plan's limits. They're kept with the chat, and deleted with it, Codex's own copy too."
          changed={assistant.codexImages !== DEFAULT_SETTINGS.assistant.codexImages}
          onReset={() => set({ codexImages: DEFAULT_SETTINGS.assistant.codexImages })}
          control={<Switch label="Codex can make images" checked={assistant.codexImages} onChange={(codexImages) => set({ codexImages })} />}
        />
      </div>

      <h2 className={styles.groupTitle}>
        What it can read
        <ResetButton
          label="Reset What it can read to default"
          visible={assistant.readsNothing !== DEFAULT_SETTINGS.assistant.readsNothing || assistant.scope !== DEFAULT_SETTINGS.assistant.scope}
          onReset={() => set({ readsNothing: DEFAULT_SETTINGS.assistant.readsNothing, scope: DEFAULT_SETTINGS.assistant.scope })}
        />
      </h2>
      <RadioGroup className={styles.group} label="What it can read">
        {READING.map((r) => {
          const chosen = r.key === 'nothing' ? assistant.readsNothing : !assistant.readsNothing && assistant.scope === r.key;
          return (
            <button
              key={r.key}
              type="button"
              role="radio"
              aria-checked={chosen}
              className={styles.choice}
              onClick={() => set(r.key === 'nothing' ? { readsNothing: true } : { readsNothing: false, scope: r.key })}
            >
              <span className={styles.rowText}>
                <span className={styles.rowLabel}>{r.name}</span>
                <span className={styles.rowDescription}>{r.hint}</span>
              </span>
              {chosen && <Check className={styles.check} size={16} strokeWidth={2.25} aria-hidden />}
            </button>
          );
        })}
      </RadioGroup>
      <p className={styles.groupNote}>
        {snapshot.assistantActing
          ? 'Each chat can choose for itself from the panel, except Nothing, which only changes here. Whatever you choose, it never reads private windows, form fields, or the sites below. It clicks and types only as set in Acting on pages.'
          : 'Each chat can choose for itself from the panel, except Nothing, which only changes here. Whatever you choose, it only reads, and never sees private windows, form fields, or the sites below.'}
      </p>
      <div className={`${styles.group} ${styles.groupAfter}`}>
        <Row
          label="Never read"
          description="Sites it can't read or have attached, whatever a chat allows. Private windows, Chord's pages and form fields are never read. A picture of another site's page can still show their images and videos."
          control={
            <span className={styles.slider}>
              <input
                className={styles.siteInput}
                value={site}
                placeholder="bank.example"
                aria-label="Add a site it never reads"
                maxLength={300}
                onChange={(e) => setSite(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && addSite()}
              />
            </span>
          }
        />
        {assistant.neverSites.map((s) => (
          <Row
            key={s}
            label={s}
            control={
              <button type="button" className={styles.reset} data-visible aria-label={`Allow reading ${s} again`} onClick={() => void api.settings.neverSite(s, false)}>
                <X size={13} strokeWidth={2} />
              </button>
            }
          />
        ))}
      </div>

      {snapshot.assistantActing && (
        <>
          <h2 className={styles.groupTitle}>Acting on pages</h2>
          <div className={styles.group}>
            <Row
              label="Click and type on pages"
              description={`When you ask, it clicks, types and presses keys in the tab on screen. It asks before acting on a site, and before anything it does sends data, submits, pays, sends or deletes. Pages can still send some things on their own after it clicks, like live game moves.${assistant.readsNothing ? ' Off while it reads nothing: it can’t act on a page it can’t read.' : ''}`}
              changed={assistant.acting !== DEFAULT_SETTINGS.assistant.acting}
              onReset={() => set({ acting: DEFAULT_SETTINGS.assistant.acting })}
              // With Nothing, main doesn't let it act: shown off, and not to be changed until it reads (Neon's N3 on #151).
              control={<Switch label="Click and type on pages" checked={assistant.acting && !assistant.readsNothing} disabled={assistant.readsNothing} onChange={(acting) => set({ acting })} />}
            />
          </div>
          <div className={`${styles.group} ${styles.groupAfter}`} role="group" aria-label="Sites it can click and type on">
            <Row label="Sites it can click and type on" description={assistant.actSites.length > 0 ? 'It asks before acting on any other site.' : 'Asks before acting on any site.'} control={null} />
            {[...assistant.actSites].reverse().map((s) => (
              <Row
                key={s}
                label={s}
                control={
                  <button type="button" className={styles.linkButton} aria-label={`Remove ${s}`} onClick={() => set({ actSites: assistant.actSites.filter((x) => x !== s) })}>
                    Remove
                  </button>
                }
              />
            ))}
          </div>
        </>
      )}

      {dictation && dictation.here.length > 0 && (
        <>
          <h2 className={styles.groupTitle}>Dictation</h2>
          <RadioGroup className={styles.group} label="Dictation">
            {DICTATION_KINDS.map((kind) => (
              <button key={kind} type="button" role="radio" aria-checked={writes === kind} disabled={!dictation.here.includes(kind)} className={`${styles.choice} ${styles.way}`} onClick={() => set({ dictation: kind })}>
                <span className={styles.radio} data-on={writes === kind || undefined} aria-hidden />
                <span className={styles.rowText}>
                  <span className={styles.rowLabel}>{WRITES[kind].name}</span>
                  <span className={styles.rowDescription}>{WRITES[kind].hint}</span>
                  <span className={styles.rowDescription}>{WRITES[kind].needs}</span>
                </span>
              </button>
            ))}
          </RadioGroup>
          <div className={`${styles.group} ${styles.groupAfter}`}>
            <Row
              label="Tidy up what I say"
              description="In English: leaves out “um” and “uh”, and writes prices, percentages and web addresses as you’d type them."
              changed={assistant.tidyDictation !== DEFAULT_SETTINGS.assistant.tidyDictation}
              onReset={() => set({ tidyDictation: DEFAULT_SETTINGS.assistant.tidyDictation })}
              control={<Switch label="Tidy up what I say" checked={assistant.tidyDictation} onChange={(tidyDictation) => set({ tidyDictation })} />}
            />
          </div>
          <p className={styles.groupNote}>Nemotron Speech Streaming 0.6b: Licensed by NVIDIA Corporation under the NVIDIA Open Model License. Parakeet TDT 0.6b v3 by NVIDIA, CC BY 4.0. Chord uses converted copies.</p>
        </>
      )}

      <h2 className={styles.groupTitle}>Chats</h2>
      <div className={styles.group}>
        <Row
          label="Keep chats"
          description="Older chats are deleted, with the provider's local copy."
          changed={assistant.keep !== DEFAULT_SETTINGS.assistant.keep}
          onReset={() => set({ keep: DEFAULT_SETTINGS.assistant.keep })}
          control={
            <Segmented<AssistantKeep>
              label="Keep chats"
              value={assistant.keep}
              options={[
                { value: 'forever', label: 'Forever' },
                { value: '90d', label: '90 days' },
                { value: '30d', label: '30 days' },
              ]}
              onChange={(keep) => set({ keep })}
            />
          }
        />
        <Row
          label="Clear all chats"
          description="Claude Code and Codex keep their own local copy of each chat while it exists; deleting a chat deletes theirs too."
          control={
            <button type="button" className={styles.linkButton} onClick={() => (confirmClear ? (setConfirmClear(false), void api.settings.assistant({ do: 'clearAll' })) : setConfirmClear(true))}>
              {confirmClear ? 'Clear them all?' : 'Clear all'}
            </button>
          }
        />
      </div>
    </>
  );
}
