/**
 * Which pages a command would close (#144), asked before it's done: what the store's own reducer says it would do, on a copy
 * that's thrown away. So a new way to close a tab needs nothing here, but its command in `CLOSES`.
 *
 * - A tab's page closes, or sleeps (`view.destroy`, `view.sleep`), or Chord's own page comes in its place.
 * - A window's Peek closes as another tab, pane or chord shows there (`view.show`: Browser's runEffects).
 * - A proxy that changes closes every page of the sessions on it, to open them again on the new route (Browser's
 *   reroutePages): the reducer knows no pages of those, so their proxy before and after is compared.
 */
import { apply, isInternalUrl, proxyFor, sameProxy, type Command, type NodeId, type ProfileId, type State, type WindowId } from '@chord/core';

/** A page you've used, as what would close it knows it. */
export interface UsedPage<P> {
  page: P;
  /** Its tab. */
  nodeId?: NodeId | undefined;
  /** The window whose Peek it's in. */
  peekOf?: WindowId | undefined;
  /** Whose sign-ins it has: they go with a proxy. */
  profileId?: ProfileId | undefined;
}

/** The commands that may close a tab's page. With none of these, only a Peek can go. */
export const CLOSES: ReadonlySet<Command['t']> = new Set<Command['t']>([
  'tab.close',
  'tab.archive',
  'tab.sleep',
  'tab.navigate',
  'node.moveToChord',
  'folder.delete',
  'window.close',
  'chord.delete',
  'chord.profile',
  'chord.proxy',
  'import.undo',
]);

/** The commands that may change which proxy a page's sign-ins have: its own, its chord's going, or coming back. */
const CHANGES_PROXY: ReadonlySet<Command['t']> = new Set<Command['t']>(['chord.proxy', 'chord.profile', 'chord.delete', 'chord.restore', 'import.undo']);

/** Which of these the commands, one after the other, would close. `newId` as the store's. */
export function closedBy<P>(state: State, commands: readonly Command[], used: readonly UsedPage<P>[], newId: () => string): P[] {
  const gone = new Set<P>();
  const peeks = used.some((u) => u.peekOf);
  let now = state;
  for (const command of commands) {
    const proxies = CHANGES_PROXY.has(command.t) || (command.t === 'settings.set' && command.settings.proxy !== undefined);
    if (!CLOSES.has(command.t) && !proxies && !peeks) continue;
    const { state: next, effects } = apply(now, command, { now: Date.now(), newId });
    for (const effect of effects) {
      const goes = (u: UsedPage<P>) =>
        effect.e === 'view.destroy' || effect.e === 'view.sleep'
          ? u.nodeId === effect.nodeId
          : effect.e === 'view.show'
            ? u.peekOf === effect.windowId
            : // Chord's own page in its place: another view (tabs.ts' navigate). Any other address asks as it loads.
              effect.e === 'view.navigate' && isInternalUrl(effect.url) && u.nodeId === effect.nodeId;
      for (const u of used) if (goes(u)) gone.add(u.page);
    }
    if (proxies) for (const u of used) if (u.profileId && !sameProxy(proxyFor(now, u.profileId), proxyFor(next, u.profileId))) gone.add(u.page);
    now = next;
  }
  return used.filter((u) => gone.has(u.page)).map((u) => u.page);
}
