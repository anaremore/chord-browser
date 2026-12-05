/**
 * Agents on or off (S18 M1b, M1d), the only part of the feature main loads by
 * itself. Off (Settings → Agents, the default): nothing but a look at the
 * store's changes for the setting. On (the setting, or CHORD_AGENTS=1 in a
 * development build), the service starts, which serves one pipe and one token file.
 */
import { agentsServe, type State } from '@chord/core';
import type { Change } from '../store';
import type { AgentService } from './service';

export interface AgentSwitchDeps {
  packaged: boolean;
  store: { readonly state: State; subscribe(listener: (change: Change) => void): () => void };
  /** CHORD_AGENTS (development builds only). */
  devSwitch: string | undefined;
  /** Makes the service: called only when Agents is on. */
  make(): Promise<AgentService>;
}

export interface AgentSwitch {
  /** The service, once Agents has been on. */
  readonly service: AgentService | null;
  /** Whatever's under way to start or stop. */
  settled(): Promise<void>;
  quit(): Promise<void>;
}

export function watchAgents(deps: AgentSwitchDeps): AgentSwitch {
  let service: AgentService | null = null;
  let queue = Promise.resolve();
  let quitting = false;
  const apply = (on: boolean) => {
    queue = queue
      .then(async () => {
        if (on) {
          if (quitting) return;
          service ??= await deps.make();
          // Quitting began while it was made: it never starts.
          if (!quitting) await service.start();
        } else await service?.stop();
      })
      .catch((error: unknown) => console.warn('[chord] agents:', error instanceof Error ? error.message : error));
  };
  const serving = () => agentsServe({ packaged: deps.packaged }, deps.store.state.settings.agentsEnabled, deps.devSwitch);
  let on = serving();
  if (on) apply(true);
  deps.store.subscribe((change) => {
    if (!change.patches.some((p) => p.path[0] === 'settings' && p.path[1] === 'agentsEnabled')) return;
    const now = serving();
    if (now !== on) apply((on = now));
  });
  return {
    get service() {
      return service;
    },
    settled: () => queue,
    quit: async () => {
      quitting = true;
      // Agents can act no more from this moment, whatever is still under way (#684); then what that leaves is ended too.
      const stopped = service?.stop(true);
      await queue;
      await stopped;
      await service?.stop(true);
    },
  };
}
