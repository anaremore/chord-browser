/**
 * The sidebar's tabs (DESIGN.md §3.2, §6.5, §7.2): Favorites shared by every
 * chord, pinned tabs and nestable folders above the Today divider, Today
 * below. Everything drags: within a list rows make room live, dragging
 * sideways in Pinned moves a row in or out of folders, dropping on the other
 * list pins or unpins, on the Favorites row adds a favorite, and on a chord
 * in the switcher moves the tab there. Every move is committed to main once,
 * on drop.
 *
 * Within a list, rows make room through React, in the order a drag has them
 * so far, not by dnd-kit moving them in the DOM: above 150 rows either list
 * is windowed (DESIGN.md §6.7, virtual.ts; Pinned scrolls on its own past half
 * the pane), and dnd-kit only knows the rows that are mounted. Across lists
 * nothing makes room: the row it would land next to shows where, and on drop
 * React moves it.
 *
 * Rows aren't Motion components (it costs about as much to mount as the rest
 * of a row): both lists animate their rows themselves, from their indices
 * (today-motion.ts). A row that leaves its list for good (closed, archived,
 * pinned) animates out in its own element, put back where it was; rows that
 * merely scroll out of a list's window just go.
 *
 * Split view (DESIGN.md §8.4): a split is one row; opened, its tabs show
 * under it. A tab dropped on the page goes beside it in a split, and a split's
 * tab dragged out to the sidebar leaves the split.
 */
import {
  children,
  countText,
  countWithin,
  isInternalUrl,
  favoritesFor,
  splitMembers,
  rowMark,
  sumMarks,
  tabForFavorite,
  unreadWords,
  uuidv7,
  nodeOf,
  childrenShared,
  type ChordId,
  type Favorite,
  type FolderNode,
  type LiveTab,
  type SidebarNode,
  type SplitNode,
  type State,
  type RowMark,
  type TabNode,
} from '@chord/core';
import { CollisionPriority } from '@dnd-kit/abstract';
import { pointerIntersection } from '@dnd-kit/collision';
import { Accessibility, AutoScroller, type Draggable, KeyboardSensor, PointerActivationConstraints, PointerSensor } from '@dnd-kit/dom';
import { DragDropProvider, useDraggable, useDragDropMonitor, useDroppable } from '@dnd-kit/react';
import { isSortable, useSortable } from '@dnd-kit/react/sortable';
import type { SystemInfo } from '@chord/ipc';
import { size, type Appearance } from '@chord/tokens';
import { Archive, ChevronRight, Folder, FolderOpen, PictureInPicture, Plus, RotateCw, ScreenShare, Undo2, Volume2, VolumeX, X } from 'lucide-react';
import { PresenceContext } from 'motion/react';
import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  startTransition,
  useState,
  type CSSProperties,
  type FocusEvent,
  type KeyboardEvent,
  type MouseEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal, flushSync } from 'react-dom';
import { useRoving } from '../shared/a11y';
import { Favicon } from '../shared/Favicon';
import { AssistantIcon } from '../shared/icons';
import { INSTANT, type MotionMode, type SpringFor } from '../shared/motion';
import { displayHost, pageTitle } from '../shared/site';
import { announce } from './announce';
import { api } from './api';
import styles from './App.module.css';
import { SlidingPill } from './SlidingPill';
import { canFly, flashArchive, flyToArchive, MAX_FLIGHTS, takeArchived } from './ArchiveArc';
import { enter, leave, slideFrom, type Leaving } from './today-motion';
import { AssistantReadTabs } from './assistant-context';
import { EdgeScroller } from './edge-scroll';
import { useKeys } from './keys';
import { SPLIT_DROP, splitDropFor, type SplitDrop } from './split-drop';
import { CHORD_DROP, flattenPinned, type Nodes, levelsFor, MAX_VISUAL_DEPTH, projectDrop, type Drop, type FlatRow } from './tree';
import { useListWindow } from './useListWindow';
import { grow, inOrder, inSpan, landsAt, moveId, OVERSCAN, pieces, reconcile, rowChanges, visibleSpan, WINDOW_ABOVE, type Placed, type RowChanges } from './virtual';

const PINNED_ZONE = 'pinned-zone';
const FAVORITES_ZONE = 'favorites-zone';
const FAVORITE = 'fav:';
/** Today's rows (tabs and splits), top to bottom. */
const todayIds = (state: State, chordId: ChordId) =>
  childrenShared(state, chordId, 'today', null)
    .filter((n) => n.kind !== 'folder')
    .map((n) => n.id);
/** What each kind of row takes as a drop (constant, so dnd-kit sees the same options every render). */
const ROW_ACCEPTS = ['tab', 'folder', 'split'];
const FRAME_ACCEPTS = ['tab'];
const FAVORITE_ACCEPTS = ['favorite', 'tab'];
/** Hovering a closed folder this long while dragging opens it (DESIGN.md §6.5). */
const SPRING_LOAD_MS = 600;

type Section = 'pinned' | 'today';

/* ---------- Drag state, shared by every list in the sidebar ---------- */

/** How long a drop's order is kept when no new state comes to draw (a move main refused): #555. */
const LET_GO_MS = 1000;

interface DragState {
  /**
   * What's being dragged: a tab, a folder, a split, or a favorite. `member`:
   * a split's tab dragged from under its split's row (not one of the list's rows).
   */
  active: { id: string; type: 'tab' | 'folder' | 'split' | 'favorite'; member: boolean } | null;
  /** Where a row dragged within Pinned would land, so it can show at that depth. */
  projected: Drop | null;
  /**
   * A list's rows in the order a drag within it has them so far (they make
   * room as it goes), kept after the drop until main has made the move.
   */
  order: ListOrder | null;
}

interface ListOrder {
  chordId: string;
  section: Section;
  ids: readonly string[];
  /** The row dragged. */
  moved: string;
  /** A folder dragged in Pinned: it travels closed, and stays so until main has the move. */
  hiding: string | null;
}

/**
 * A list's rows in the order a drag has them so far (`order`, when it's that
 * list's), kept up with the rows as they change under it (a folder springing
 * open); else the rows as they are (`base`).
 */
function orderOf(order: ListOrder | null, section: Section, chordId: string, base: readonly string[]): readonly string[] {
  return order?.chordId === chordId && order.section === section ? reconcile(order.ids, base, order.moved) : base;
}

/** Whether an element, as it's drawn now, has this point in it. */
function holds(element: Element | undefined, at: { x: number; y: number }): boolean {
  const box = element?.getBoundingClientRect();
  return Boolean(box && at.x >= box.left && at.x < box.right && at.y >= box.top && at.y < box.bottom);
}

/** The sidebar, if it's there to be seen: docked, or peeking over the page. */
const sidebarShown = (): HTMLElement | undefined => {
  const sidebar = document.querySelector<HTMLElement>('[data-region="sidebar"]');
  return sidebar && !sidebar.inert ? sidebar : undefined;
};

const DragContext = createContext<DragState>({ active: null, projected: null, order: null });
const useDrag = () => useContext(DragContext);

/**
 * One drag-and-drop space for the whole sidebar, so a tab can go from its
 * list to Favorites, to another chord in the switcher, or onto the page
 * beside the tab shown there (`frame`: where the page's drop zones go).
 * While a tab is dragged the shell is lifted over the page (`onLift`).
 */
export function SidebarDnd({
  state,
  chordId,
  windowId,
  frame,
  onLift,
  onDragging,
  current,
  children: content,
}: {
  state: State;
  chordId: ChordId;
  windowId: string;
  frame: HTMLElement | null;
  onLift(lifted: boolean): void;
  /** Something of the sidebar's is dragged; then it's let go, with the pointer in the sidebar or not. */
  onDragging(on: boolean, inside: boolean): void;
  /** The state as the mirror has it now, drawn or not (`mirror.get`): whether a newer one is waiting to be drawn. */
  current(): State;
  children: ReactNode;
}) {
  const [drag, setDrag] = useState<DragState>({ active: null, projected: null, order: null });
  const springTimer = useRef<{ id: string; timer: ReturnType<typeof setTimeout> } | null>(null);
  // Handlers read the latest state, not the one from when the drag began.
  const latest = useRef({ state, chordId, drag, windowId });
  latest.current = { state, chordId, drag, windowId };
  /**
   * The drag as last rendered: what the rows show (#547). dnd-kit's React adapter runs onDragOver and onDragMove inside
   * startTransition, so on a slow machine the rows drawn trail `latest` (which onDragOver writes at once) by several
   * reorders; the drop reads this, not `latest`, so it lands where the row showed.
   */
  const rendered = useRef(drag);
  // Once it's drawn, never during a render: a render React paused (a transition) would let pointerup read a drag the
  // rows don't show yet (#551 r1, Opus's S1).
  useLayoutEffect(() => {
    rendered.current = drag;
  });

  const clearSpring = () => {
    if (springTimer.current) clearTimeout(springTimer.current.timer);
    springTimer.current = null;
  };

  /**
   * A drop's order, let go of once the state with its move is drawn (#555). Main sends that state before its
   * `node.move` resolves, but the shell draws a new state at its next frame (shared/frames.ts' `nextFrame`, the
   * mirror's notify: shell/main.tsx): let go of at the resolve, a frame could draw the old state with no order, the row
   * back where the drag began, and Pinned's scroll anchoring followed it up (to the top, from rows down). So, at the
   * resolve: with no newer state waiting (it's drawn already, or the move changed nothing), let go of at once; else after
   * the next state is drawn, or, if none comes, a moment later (round 1 of #570, SF1: a folder dropped back in place
   * stayed closed for that moment).
   */
  const letting = useRef<{ held: ListOrder; timer: ReturnType<typeof setTimeout> } | null>(null);
  const release = (held: ListOrder) => {
    if (letting.current?.held === held) {
      clearTimeout(letting.current.timer);
      letting.current = null;
    }
    setDrag((d) => (d.order === held ? { ...d, order: null } : d));
  };
  const letGo = (held: ListOrder) => {
    if (current() === latest.current.state) return release(held);
    const timer = setTimeout(() => release(held), LET_GO_MS);
    letting.current = { held, timer };
  };
  useEffect(() => {
    const waiting = letting.current;
    if (waiting) release(waiting.held);
    // Only a new state drawn lets go.
  }, [state]);
  // The list gone (its chord switched away, the sidebar collapsed): its moment's wait goes with it (#570 r1, Opus's N2).
  useEffect(
    () => () => {
      if (letting.current) clearTimeout(letting.current.timer);
      letting.current = null;
    },
    [],
  );

  /**
   * The drop is over (round 1 of #570, SF2): a reorder dnd-kit reports after it (onDragOver, 10–90 ms on, from the
   * adapter's transition) would set an order the drop never held, and the row would stay drawn rows from the state's
   * place. Set at the drop, cleared when the next drag starts.
   */
  const ended = useRef(false);

  /** A closed folder right above the dragged row opens after a moment. */
  const springLoad = (folderId: string | null) => {
    if (springTimer.current?.id === folderId) return;
    clearSpring();
    if (!folderId) return;
    springTimer.current = {
      id: folderId,
      timer: setTimeout(() => {
        springTimer.current = null;
        void api.state.dispatch({ t: 'folder.toggle', nodeId: folderId, collapsed: false });
      }, SPRING_LOAD_MS),
    };
  };

  /** The Pinned rows as drawn while dragging (a dragged folder travels closed). */
  const pinnedRows = () => {
    const { state: s, chordId: c, drag: d } = latest.current;
    return flattenPinned(s, c, d.active?.type === 'folder' ? d.active.id : null);
  };

  /** The pointer's x the Pinned projection last used: the drop uses it too, so it lands at the depth drawn (#508 r1). */
  const projectedX = useRef<number | null>(null);
  /**
   * Where the drag shows a Pinned row: its place in the order the drag left (reconciled with the rows as they are now),
   * else `fallback` (its sortable index). The drop, and the indent drawn, both project from here (#503, #508 r1).
   */
  const shownAt = (sourceId: string, fallback: number): number => {
    const { drag: d, chordId: c } = latest.current;
    if (d.order?.chordId !== c || d.order.section !== 'pinned') return fallback;
    const at = orderOf(d.order, 'pinned', c, pinnedRows().map((r) => r.id)).indexOf(sourceId);
    return at >= 0 ? at : fallback;
  };
  /**
   * A drop within a list: where the row lands, and the order the rows keep until main has the move. Where the drag shows it,
   * in the drag's own order; else, when that's out of view, under the pointer (`landsAt`). The list is measured here, once,
   * never as the pointer moves.
   * `draw` draws that order. For a row under the pointer, there and then: drawn later, dnd-kit would first fly it to the
   * place left behind. And with no scroll anchoring: it would follow the rows that close up there, a row up, and leave the
   * dropped one just out of view.
   */
  const dropWithin = (source: Draggable, section: Section, ids: readonly string[], shown: number, y: number): { place: number; held: ListOrder | null; draw(): void } => {
    const { drag: d, chordId: c } = latest.current;
    const id = String(source.id);
    const list = source.element?.closest<HTMLElement>('[data-edge-scroll]');
    const box = list?.getBoundingClientRect();
    const place = list && box ? landsAt(shown, ids.length, size.row, { top: list.scrollTop, height: box.height }, y - box.top) : shown;
    const hold = (order: ListOrder) => setDrag((now) => ({ ...now, order }));
    if (place === shown || !list) {
      const held = d.order?.chordId === c && d.order.section === section ? d.order : null;
      return { place, held, draw: () => held && hold(held) };
    }
    const held: ListOrder = { chordId: c, section, ids: moveId(ids, id, ids[place]!), moved: id, hiding: d.active?.type === 'folder' ? id : null };
    const draw = () => {
      list.style.overflowAnchor = 'none';
      // Chromium keeps the row it was already following, and would make up for all of this the moment anchoring is back on
      // (a row's scroll, half a second later; seen on Wayland). A scroll by script makes it forget: there and back, never drawn.
      const top = list.scrollTop;
      list.scrollTop = top - 1;
      list.scrollTop = top;
      flushSync(() => hold(held));
      // Until dnd-kit is done with the drop (its placeholder holds the new place while the row flies there), and that's laid out.
      const settle = () => {
        if (list.isConnected && list.querySelector(DND_BUSY)) requestAnimationFrame(settle);
        else requestAnimationFrame(() => requestAnimationFrame(() => list.style.removeProperty('overflow-anchor')));
      };
      requestAnimationFrame(settle);
    };
    return { place, held, draw };
  };
  /** Where a row dragged within Pinned lands, from its live index and how far it moved sideways. */
  const projectWithin = (sourceId: string, index: number, dx: number): Drop | null => {
    const rows = pinnedRows();
    const from = rows.find((r) => r.id === sourceId);
    if (!from) return null;
    const without = rows.filter((r) => r.id !== sourceId);
    return projectDrop(without, index, from.depth, levelsFor(dx));
  };

  return (
    <DragContext.Provider value={drag}>
      <DragDropProvider
        // The rows are a tree with keyboard moves of its own (treeKeys below), so dnd-kit's own
        // screen-reader layer (a "draggable" role description, a pressed state on rows) stays out.
        // Today scrolls at its edges with EdgeScroller, which reads no layout as the pointer moves.
        plugins={(defaults) => [...defaults.filter((plugin) => plugin !== Accessibility && plugin !== AutoScroller), EdgeScroller]}
        sensors={(defaults) => [
          // The keyboard moves rows its own way (treeKeys below), so dnd-kit's keyboard sensor stays out.
          ...defaults.filter((sensor) => sensor !== PointerSensor && sensor !== KeyboardSensor),
          // A few pixels of travel before a drag starts, so clicks stay clicks.
          PointerSensor.configure({ activationConstraints: () => [new PointerActivationConstraints.Distance({ value: 4 })] }),
        ]}
        onDragStart={(event) => {
          const source = event.operation.source;
          if (!source) return;
          ended.current = false;
          const type = source.type === 'folder' || source.type === 'favorite' || source.type === 'split' ? source.type : 'tab';
          setDrag({ active: { id: String(source.id), type, member: type === 'tab' && !isSortable(source) }, projected: null, order: null });
          // A tab can be dropped on the page, so the shell goes over it to show where.
          if (type === 'tab') onLift(true);
          onDragging(true, true);
        }}
        onDragMove={(event) => {
          const { source, position } = event.operation;
          if (!isSortable(source) || source.group !== 'pinned') return;
          // From where this move goes: dnd-kit tells of it before it moves the pointer's position, so position.current is
          // one move behind, and the indent drawn would lag the drop's (#508 r1, Fable's B1). And from the shown place.
          const x = event.to?.x ?? position.current.x + (event.by?.x ?? 0);
          projectedX.current = x;
          const projected = projectWithin(String(source.id), shownAt(String(source.id), source.index), x - position.initial.x);
          const before = latest.current.drag.projected;
          if (projected && (projected.depth !== before?.depth || projected.parentId !== before?.parentId || projected.index !== before?.index)) {
            setDrag((d) => ({ ...d, projected }));
          }
          // A closed folder just above the row: spring it open.
          const rows = pinnedRows().filter((r) => r.id !== String(source.id));
          const above = rows[source.index - 1];
          springLoad(above?.kind === 'folder' && above.collapsed ? above.id : null);
        }}
        onDragOver={(event, manager) => {
          // Live reordering stays within a list (see the note at the top).
          const { source, target } = event.operation;
          if (isSortable(source) && isSortable(target) && source.group !== target.group) event.preventDefault();
          // Reported after the drop: nothing moves any more (SF2).
          if (ended.current) {
            if (isSortable(source) && isSortable(target)) event.preventDefault();
            return;
          }
          // Within a list, React makes room: the dragged row moves to where the row under it is.
          if (isSortable(source) && isSortable(target) && source.group === target.group && (source.group === 'today' || source.group === 'pinned')) {
            event.preventDefault();
            const { state: s, chordId: c, drag: d } = latest.current;
            const section = source.group as Section;
            const ids = orderOf(d.order, section, c, section === 'today' ? todayIds(s, c) : pinnedRows().map((r) => r.id));
            const next = moveId(ids, String(source.id), String(target.id));
            if (next !== ids) {
              const order = { chordId: c, section, ids: next, moved: String(source.id), hiding: d.active?.type === 'folder' ? d.active.id : null };
              // A second move before React draws the first builds on it.
              latest.current = { ...latest.current, drag: { ...d, order } };
              // Pinned's projection from its new place too: onDragMove projected from the place before this move, and the
              // pointer may not move again before it's let go (#503).
              const { position } = event.operation;
              const x = projectedX.current ?? position.current.x;
              const projected = section === 'pinned' ? (projectWithin(String(source.id), shownAt(String(source.id), source.index), x - position.initial.x) ?? d.projected) : d.projected;
              latest.current = { ...latest.current, drag: { ...latest.current.drag, projected } };
              setDrag((dd) => ({ ...dd, order, projected }));
              // As dnd-kit does after its own moves: the dragged row is under the pointer now, until it moves on.
              manager.collisionObserver.disable();
              void manager.renderer.rendering
                .then(() => manager.actions.setDropTarget(source.id))
                .finally(() => manager.collisionObserver.enable());
            }
          }
          // Dragging over a closed folder from the other list springs it open too.
          const node = target ? nodeOf(latest.current.state, String(target.id)) : undefined;
          if (isSortable(source) && source.group !== 'pinned') springLoad(node?.kind === 'folder' && node.collapsed ? node.id : null);
        }}
        onDragEnd={(event) => {
          // From the rows as rendered, not the reorders still waiting in a transition (#547): the drop, and shownAt below.
          latest.current = { ...latest.current, drag: rendered.current };
          ended.current = true;
          const { projected, order } = latest.current.drag;
          const lastX = projectedX.current;
          projectedX.current = null;
          if (latest.current.drag.active?.type === 'tab') onLift(false);
          onDragging(false, holds(sidebarShown(), event.operation.position.current));
          setDrag({ active: null, projected: null, order: null });
          clearSpring();
          if (event.canceled) return;
          const { source, target, position } = event.operation;
          if (!source) return;
          const { state: s, chordId: c, windowId: w } = latest.current;
          // On the page or a chord only if the pointer's last move left it there, as it's drawn now. dnd-kit's own target can be
          // an older move's: on a slow computer it can still be the one before. Seen in #699's test, where the system's pointer,
          // at rest over the page, is heard between the test's moves.
          const seen = !(target?.type === 'frame' || target?.type === 'chord') || holds(target.element, position.current);
          const targetId = target && seen ? String(target.id) : '';
          const below = () => {
            const box = target?.shape?.boundingRectangle;
            return box ? position.current.y > box.top + box.height / 2 : false;
          };

          // Favorites: reorder among themselves.
          if (source.type === 'favorite') {
            if (isSortable(source) && source.group === 'favorites') {
              void api.state.dispatch({ t: 'favorite.move', favoriteId: String(source.id).slice(FAVORITE.length), index: source.index, chordId: c });
            }
            return;
          }
          const nodeId = String(source.id);
          const node = nodeOf(s, nodeId);
          if (!node) return;

          // Onto the page: beside the tab shown there, in a split (or to another place in the split shown).
          if (targetId === SPLIT_DROP) {
            // As it's drawn, as its highlight is (SplitDropZone).
            const box = target?.element?.getBoundingClientRect();
            const drop = box
              ? splitDropFor(s, w, nodeId, { x: position.current.x - box.left, y: position.current.y - box.top }, { width: box.width, height: box.height })
              : null;
            if (drop) void api.state.dispatch(drop.command);
            return;
          }
          // Onto a chord in the switcher: the tab moves there.
          if (targetId.startsWith(CHORD_DROP)) {
            if (node.kind === 'tab') void api.sidebar.moveToChord(nodeId, targetId.slice(CHORD_DROP.length));
            return;
          }
          // Onto Favorites: a new favorite, where it was dropped.
          if (targetId === FAVORITES_ZONE || (isSortable(target) && target.group === 'favorites')) {
            if (node.kind !== 'tab') return;
            const order = favoritesFor(s, c);
            const at = isSortable(target) ? order.findIndex((f) => FAVORITE + f.id === targetId) : order.length;
            const box = target?.shape?.boundingRectangle;
            const after = box ? position.current.x > box.left + box.width / 2 : true;
            void api.state.dispatch({ t: 'favorite.add', favoriteId: uuidv7(), nodeId, index: at < 0 ? order.length : at + (after ? 1 : 0) });
            return;
          }
          if (targetId === PINNED_ZONE) {
            void api.state.dispatch({ t: 'node.move', nodeId, section: 'pinned', index: 0, parentId: null });
            return;
          }
          // A split's tab dragged from under its row isn't one of the list's rows: it lands beside one, leaving
          // its split (DESIGN.md §8.4). Let go away from any row, a row or more from where it started, it leaves
          // its split all the same, landing just after it.
          const from = isSortable(source) ? (source.group as Section) : null;
          if (!from && (node.kind !== 'tab' || source.type !== 'tab')) return;
          const to = isSortable(target) && (target.group === 'pinned' || target.group === 'today') ? (target.group as Section) : null;
          if (!from && !to) {
            const moved = Math.hypot(position.current.x - position.initial.x, position.current.y - position.initial.y);
            if (moved >= size.row) void api.state.dispatch({ t: 'split.remove', nodeId });
            return;
          }

          // Within Pinned: where the projection says, at the depth it showed. The rows stay in the order the drag
          // left them until main has the move (the move puts it there), so nothing jumps back.
          if (isSortable(source) && from === 'pinned' && (to === 'pinned' || to === null)) {
            // Where the drag shows it, at the depth its indent shows: the projection drawn. It's kept current by every
            // move (onDragMove, from where the move goes and the shown place) and every reorder (onDragOver), so a move
            // that gave the row its place, let go right after, lands there (#503), at the depth drawn (#508 r1). A place
            // out of view isn't where it shows: under the pointer then, projected from there (#699).
            const shown = shownAt(nodeId, source.index);
            const { place, held, draw } = dropWithin(source, 'pinned', orderOf(order, 'pinned', c, pinnedRows().map((r) => r.id)), shown, position.current.y);
            const drop = (place === shown ? projected : null) ?? projectWithin(nodeId, place, (lastX ?? position.current.x) - position.initial.x);
            if (!drop) return;
            draw();
            void api.state
              .dispatch({ t: 'node.move', nodeId, section: 'pinned', index: drop.index, parentId: drop.parentId })
              .finally(() => {
                if (held) letGo(held);
              });
            return;
          }
          // Within Today: where it made room, or under the pointer if that's out of view (#699). The rows stay in that order
          // until main has the move, so nothing jumps back.
          if (isSortable(source) && from === 'today' && (to === 'today' || to === null)) {
            const ids = orderOf(order, 'today', c, todayIds(s, c));
            const { place, held, draw } = dropWithin(source, 'today', ids, ids.indexOf(nodeId), position.current.y);
            draw();
            void api.state
              .dispatch({ t: 'node.move', nodeId, section: 'today', index: held && place >= 0 ? place : source.index })
              .finally(() => {
                if (held) letGo(held);
              });
            return;
          }
          // Across: above the row it was dropped on, or below if past its middle. The row's place
          // comes from our own order; dnd-kit's index can lag behind after earlier drops.
          if (to === 'today') {
            const at = childrenShared(s, c, 'today', null).findIndex((n) => n.id === targetId);
            if (at >= 0) void api.state.dispatch({ t: 'node.move', nodeId, section: 'today', index: at + (below() ? 1 : 0) });
            return;
          }
          if (to === 'pinned') {
            const rows = flattenPinned(s, c);
            const at = rows.findIndex((r) => r.id === targetId);
            if (at < 0) return;
            const drop = projectDrop(rows, at + (below() ? 1 : 0), 0, levelsFor(position.current.x - position.initial.x));
            void api.state.dispatch({ t: 'node.move', nodeId, section: 'pinned', index: drop.index, parentId: drop.parentId });
          }
        }}
      >
        {content}
        {frame && drag.active?.type === 'tab' && <SplitDropZone state={state} windowId={windowId} host={frame} />}
      </DragDropProvider>
    </DragContext.Provider>
  );
}

/**
 * Split view's drop zones over the page (DESIGN.md §8.4), drawn in `host`
 * (laid over the content frame) while a tab is dragged: where the tab would
 * go fills with the accent at 12%, ringed at 50%.
 */
function SplitDropZone({ state, windowId, host }: { state: State; windowId: string; host: HTMLElement }) {
  // Only with the pointer over the page. By dnd-kit's default the row's own shape touching it is enough when the pointer is on
  // no target, and a tab grabbed by its left end sticks out over the page.
  const { ref, isDropTarget } = useDroppable({ id: SPLIT_DROP, type: 'frame', accept: FRAME_ACCEPTS, collisionDetector: pointerIntersection });
  const [drop, setDrop] = useState<SplitDrop | null>(null);
  const latest = useRef(state);
  latest.current = state;
  // Peeking, the sidebar is over the page's start: the zones share what's beside it, so each has a part to drop on and to be seen,
  // in the smallest window too, where it covers more than half (#761).
  const zones = useRef<HTMLDivElement | null>(null);
  const zonesRef = useCallback(
    (element: HTMLDivElement | null) => {
      zones.current = element;
      ref(element);
    },
    [ref],
  );
  const [covered, setCovered] = useState(0);
  useLayoutEffect(() => {
    const sidebar = sidebarShown();
    // Not where it's drawn this moment: it may still be sliding in.
    setCovered(sidebar ? Math.max(0, sidebar.offsetLeft + sidebar.offsetWidth - host.getBoundingClientRect().left) : 0);
  });
  useDragDropMonitor({
    onDragMove(event) {
      const { source, position } = event.operation;
      const box = zones.current?.getBoundingClientRect();
      if (!source || !box) return;
      // Where this move goes, as the drop will have it: position.current is one move behind (as in SidebarDnd's onDragMove).
      const x = event.to?.x ?? position.current.x + (event.by?.x ?? 0);
      const y = event.to?.y ?? position.current.y + (event.by?.y ?? 0);
      const point = { x: x - box.left, y: y - box.top };
      const inside = point.x >= 0 && point.y >= 0 && point.x <= box.width && point.y <= box.height;
      const next = inside ? splitDropFor(latest.current, windowId, String(source.id), point, { width: box.width, height: box.height }) : null;
      setDrop((d) => (JSON.stringify(d?.rect) === JSON.stringify(next?.rect) ? d : next));
    },
  });
  const shown = isDropTarget ? drop : null;
  return createPortal(
    <div ref={zonesRef} className={styles.dropTarget} style={{ insetInlineStart: covered }} data-testid="split-drop" data-zone={shown ? JSON.stringify(shown.rect) : undefined}>
      {shown && (
        <span
          className={styles.dropZone}
          style={{ left: shown.rect.x, top: shown.rect.y, width: shown.rect.width, height: shown.rect.height }}
          aria-hidden
        />
      )}
    </div>,
    host,
  );
}

/* ---------- Rows ---------- */

/** A row picked up with Space, and where it was, so Esc can put it back. */
interface Moving {
  id: string;
  section: Section;
  parentId: string | null;
  index: number;
}

/**
 * What every row in a list shares. It's the same object from render to render,
 * so a row only redraws when its own props change (a tab switch redraws two
 * rows, not two hundred).
 */
interface RowContext {
  windowId: string;
  info: SystemInfo;
  appearance: Appearance;
  spring: SpringFor;
  setRenaming(id: string | null): void;
  toggleSplit(id: string, open: boolean): void;
  /** The close button's tooltip, keycap included: the same for every row. */
  closeTitle: { pinned: string; today: string };
  /** The speaker's tooltips, keycap included. */
  muteTitle: { mute: string; unmute: string };
  /** Hovering a row with a page shows a reload button beside its × (Settings → Appearance). */
  reloadButton: boolean;
}

/**
 * The props every row has. A row gets what it shows and nothing else, so
 * changes elsewhere don't redraw it. Drags come as props, not from the
 * context: a Pinned row leaving its list keeps animating out with the props
 * it had, and a re-render mid-exit (when the drag ends) would stop its exit for good.
 */
interface RowBase {
  /** Its place in the tree: level from 0, position among its siblings from 1, and how many they are. */
  depth: number;
  pos: number;
  size: number;
  ctx: RowContext;
}

/** What a row's sortable says about it: it's being dragged, or a drag would land on it. */
interface Sorting {
  dragging: boolean;
  target: boolean;
}
const RESTING: Sorting = { dragging: false, target: false };

/**
 * False while a row mounts, true from the next frame: for what can wait that
 * long. It's rendered as a transition, so many rows mounting at once (a chord
 * switch, an Undo, a scroll) share the work out without holding up a frame.
 */
function useSettled(): boolean {
  const [settled, setSettled] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => startTransition(() => setSettled(true)));
    return () => cancelAnimationFrame(frame);
  }, []);
  return settled;
}

interface RowSortableProps {
  id: string;
  index: number;
  group: Section;
  type: 'tab' | 'folder' | 'split';
  element: RefObject<HTMLElement | null>;
  handle: RefObject<HTMLElement | null>;
  onChange(sorting: Sorting): void;
}

/**
 * A row's part in drag and drop (dnd-kit's sortable): it finds the row and
 * its handle by ref, and says when the row is dragged or would take a drop.
 */
function RowSortable({ id, index, group, type, element, handle, onChange }: RowSortableProps) {
  const { isDragging, isDropTarget } = useSortable({ id, index, group, type, accept: ROW_ACCEPTS, element, handle });
  useLayoutEffect(() => onChange(isDragging || isDropTarget ? { dragging: isDragging, target: isDropTarget } : RESTING), [isDragging, isDropTarget, onChange]);
  return null;
}

/**
 * A row's sortable (`binder`, drawn inside the row), set up a frame after the
 * row mounts: it costs about as much as the rest of the row, and a drag
 * starting measures every one. Until then the row can't be dragged or dropped
 * on, for a frame no hand can drag in. Only rows that show have one
 * (`shows`): Today's rows just past the viewport don't until they scroll in.
 */
function useRowSortable(input: Omit<RowSortableProps, 'element' | 'handle' | 'onChange'>, shows: boolean) {
  const element = useRef<HTMLLIElement>(null);
  const handle = useRef<HTMLDivElement>(null);
  const [sorting, setSorting] = useState<Sorting>(RESTING);
  const settled = useSettled();
  const binder = settled && shows ? <RowSortable {...input} element={element} handle={handle} onChange={setSorting} /> : null;
  return { element, handle, isDragging: sorting.dragging, isDropTarget: sorting.target, binder };
}

/**
 * What makes a row a tree item (DESIGN.md §10: the sidebar is an ARIA tree).
 * The rows are drawn flat, indented by depth, so the tree's shape is told by
 * level, position and size. A row is named by its text. Its own buttons (×,
 * ↩, Stop sharing) are for the pointer: the keyboard has Delete, and the
 * row's menu (Shift+F10 or the menu key) has the rest.
 */
function treeItem({ depth, pos, size: count }: Pick<RowBase, 'depth' | 'pos' | 'size'>, tooltip: string) {
  return {
    role: 'treeitem',
    title: tooltip,
    // Focusable from the moment it mounts (the trees' roving Tab stop then makes one of them 0): a windowed
    // list mounts a row the keyboard asks for and focuses it in the same frame.
    tabIndex: -1,
    'aria-level': depth + 1,
    'aria-setsize': count,
    'aria-posinset': pos,
  } as const;
}


/** Where a row's menu opens: at the pointer, or under the row when the keyboard asked for it. */
export function menuPoint(e: MouseEvent): { x: number; y: number } {
  if (e.clientX !== 0 || e.clientY !== 0) return { x: e.clientX, y: e.clientY };
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  return { x: r.left + r.width / 2, y: r.bottom };
}

/** A pinned tab is "away" once it has left its pinned site; ↩ takes it back. */
function awayFromHome(tab: TabNode): boolean {
  if (!tab.pinnedUrl) return false;
  try {
    return new URL(tab.url).origin !== new URL(tab.pinnedUrl).origin;
  } catch {
    return false;
  }
}

/** Indent for a row (DESIGN.md §3.2: 12 px per level, visually capped at 4). */
const indent = (depth: number) => ({ '--depth': Math.min(depth, MAX_VISUAL_DEPTH) }) as CSSProperties;

/** A tab's icon (Chord's own pages wear Chord's glyphs, DESIGN.md §7.3: a box for the archive) and title. */
/**
 * The count a page gives itself (DESIGN.md §7.2, counts on tabs), after the
 * row's title: a number in a small pill ("99+" past 99), or a dot when it has
 * no number. Screen readers hear it in the row's name ("Telegram, 3 unread").
 */
function Count({ unread }: { unread: RowMark }) {
  if (unread === null) return null;
  return unread === 'dot' || unread === 'asks' ? (
    <span className={styles.countDot} data-count data-asks={unread === 'asks' || undefined} aria-hidden />
  ) : (
    <span className={styles.count} data-count aria-hidden>
      {countText(unread)}
    </span>
  );
}

/** The count's words, for screen readers: the row's description ("3 unread"), as its other states are. */
function UnreadWords({ id, unread }: { id: string; unread: RowMark }) {
  return unread === null ? null : (
    <span id={`count-${id}`} hidden>
      {unreadWords(unread)}
    </span>
  );
}

/** A row's description: its state (sound, picture-in-picture, sharing), then its count. */
const describedBy = (state: string | undefined, id: string, unread: RowMark) => [state, unread === null ? undefined : `count-${id}`].filter(Boolean).join(' ') || undefined;

/** A tile's name with its count's words: "Telegram, 3 unread" (a row's are in its text). */
const withCount = (name: string, unread: RowMark) => (unread === null ? name : `${name}, ${unreadWords(unread)}`);

function TabFace({ tab, live, appearance }: { tab: TabNode; live: LiveTab | undefined; appearance: Appearance }) {
  return (
    <>
      {isInternalUrl(tab.url) ? (
        <Archive className={styles.rowGlyph} size={16} strokeWidth={1.75} aria-hidden />
      ) : (
        <Favicon url={tab.url} title={tab.title} favicon={tab.favicon} loading={Boolean(live?.loading) && (!tab.favicon || Boolean(live?.waitingForSession))} appearance={appearance} />
      )}
      <span className={styles.ellipsis}>{pageTitle(tab) || displayHost(tab.url) || 'New tab'}</span>
    </>
  );
}

/** A split's tabs' icons in a line, and their titles joined ("Docs + Figma"). */
function SplitFace({ panes, appearance }: { panes: readonly TabNode[]; appearance: Appearance }) {
  return (
    <>
      <span className={styles.splitIcons} aria-hidden>
        {panes.slice(0, 4).map((p) =>
          isInternalUrl(p.url) ? (
            <Archive key={p.id} className={styles.rowGlyph} size={16} strokeWidth={1.75} />
          ) : (
            <Favicon key={p.id} url={p.url} title={p.title} favicon={p.favicon} loading={false} appearance={appearance} />
          ),
        )}
      </span>
      <span className={styles.ellipsis}>
        <span className="sr-only">Split: </span>
        {splitTitle(panes)}
      </span>
    </>
  );
}

const splitTitle = (panes: readonly TabNode[]) => panes.map((p) => pageTitle(p) || displayHost(p.url) || 'New tab').join(' + ');

/**
 * A tab making sound (muted, it still is, silently) shows a speaker in the
 * slot just before × (DESIGN.md §7.2); clicking it mutes or unmutes the tab.
 * For the pointer, like the row's other buttons: the keyboard has the row's
 * menu and Mute or unmute tab's keys. The row's description says what it shows.
 */
/** Shown on hover just before × (or before the audio slot): reloads that tab's page, on screen or not. */
function ReloadButton({ tab }: { tab: TabNode }) {
  return (
    <button
      type="button"
      tabIndex={-1}
      aria-hidden
      className={styles.reload}
      aria-label={`Reload ${tab.title || 'tab'}`}
      title="Reload tab"
      onClick={() => void api.tab.reload(tab.id)}
    >
      <RotateCw size={13} strokeWidth={2} />
    </button>
  );
}

function Speaker({ tab, ctx }: { tab: TabNode; ctx: RowContext }) {
  const muted = Boolean(tab.muted);
  const Glyph = muted ? VolumeX : Volume2;
  return (
    <>
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        className={`${styles.pip} ${styles.speaker}`}
        aria-label={muted ? 'Unmute tab' : 'Mute tab'}
        title={muted ? ctx.muteTitle.unmute : ctx.muteTitle.mute}
        onClick={() => void api.state.dispatch({ t: 'tab.mute', nodeId: tab.id, muted: !muted })}
      >
        <Glyph size={14} strokeWidth={2} />
      </button>
      <span id={`audio-${tab.id}`} hidden>
        {muted ? 'Muted' : 'Playing sound'}
      </span>
    </>
  );
}

interface TabRowProps extends RowBase {
  tab: TabNode;
  live: LiveTab | undefined;
  index: number;
  /** It shows (in its list's viewport), or it's being moved: it takes part in drag and drop. */
  shows: boolean;
  section: Section;
  isActive: boolean;
  /** The assistant read it (DESIGN.md §7.8). */
  assistantRead: boolean;
  /** Picked up with the keyboard (Space). */
  moving: boolean;
  /** Where it would land while it's dragged in Pinned. */
  projected: Drop | null;
}

const TabRow = memo(function TabRow({ tab, live, index, shows, section, depth, pos, size: count, isActive, assistantRead, moving, projected, ctx }: TabRowProps) {
  // The row's surface is the drag handle; the <li> is the tree item that takes focus.
  const { element, handle, isDragging, isDropTarget, binder } = useRowSortable({ id: tab.id, index, group: section, type: 'tab' }, shows);
  const { windowId, appearance, spring } = ctx;
  const lifted = isDragging || moving;
  const pinned = section === 'pinned';
  const away = pinned && awayFromHome(tab);
  // A tab whose page isn't loaded (asleep, or not opened since launch) shows a faded icon (DESIGN.md §7.2).
  const asleep = !live && !isActive;
  // An unloaded pinned tab has nothing to close, so it shows no ×.
  const unloaded = pinned && asleep;
  // Its video popped out when you switched away (auto picture-in-picture).
  const popped = Boolean(live?.pip);
  // It's sharing (your screen, a window or a tab), or a page is sharing it: the slot shows Stop instead, which matters more.
  const sharing = Boolean(live?.sharing || live?.shared);
  const stopLabel = live?.sharing ? 'Stop sharing' : 'Stop sharing this tab';
  // It's making sound (muted, it still is, silently): the slot shows a speaker, unless one of those is there.
  const audible = Boolean(live?.audible) && !sharing && !popped;
  // The count its page gives itself (unread messages), or that it waits for your answer; a sleeping tab has none.
  const unread = rowMark(live, isActive);
  const dispatch = api.state.dispatch;
  const close = () => void dispatch({ t: 'tab.close', windowId, nodeId: tab.id });
  // Only a tab whose page is loaded has something to reload.
  const reloads = ctx.reloadButton && Boolean(live);
  const shownDepth = isDragging && projected ? projected.depth : depth;
  return (
    <li
      ref={element}
      {...treeItem({ depth, pos, size: count }, pageTitle(tab) || tab.url)}
      aria-selected={isActive}
      aria-current={isActive ? 'page' : undefined}
      aria-describedby={describedBy(sharing ? `sharing-${tab.id}` : popped ? `pip-${tab.id}` : audible ? `audio-${tab.id}` : undefined, tab.id, unread)}
      className={styles.item}
      style={indent(shownDepth)}
      data-row="tab"
      data-id={tab.id}
      data-parent={tab.parentId ?? undefined}
      // Pinned tabs get a hover preview (DESIGN.md §7.6).
      data-preview={pinned || undefined}
      // A pinned tab that hasn't been opened yet reads quieter (DESIGN.md §7.2).
      data-unloaded={unloaded || undefined}
      data-asleep={asleep || undefined}
      data-slot={popped || sharing || audible || undefined}
      data-reload={reloads || undefined}
      data-dragging={lifted || undefined}
      data-drop-target={(isDropTarget && !isDragging) || undefined}
      onMouseDown={(e: MouseEvent) => {
        if (e.button === 1) e.preventDefault(); // no autoscroll
      }}
      onAuxClick={(e: MouseEvent) => {
        if (e.button === 1) close();
      }}
      onContextMenu={(e: MouseEvent) => {
        e.preventDefault();
        void api.menu.tab(tab.id, menuPoint(e));
      }}
    >
      {binder}
      {isActive && <SlidingPill group={`active-pill-${tab.chordId}`} className={styles.activePill} glide={spring('snappy', 'tabMoves') !== INSTANT} />}
      <div
        ref={handle}
        className={`${styles.row} ${isActive ? styles.active : ''}`}
        data-activate
        onClick={() => void dispatch({ t: 'tab.activate', windowId, nodeId: tab.id })}
      >
        <TabFace tab={tab} live={live} appearance={appearance} />
        <Count unread={unread} />
        {assistantRead && <AssistantIcon className={styles.assistantRead} size={12} strokeWidth={2} role="img" aria-label="Read by the assistant" />}
        {/* Shared with an outside agent (S18 M1e): its ✳. */}
        {live?.agent?.state === 'shared' && (
          <span className={styles.agentShared} role="img" aria-label={`Shared with ${live.agent.name}`}>
            ✳
          </span>
        )}
      </div>
      {sharing ? (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          className={`${styles.pip} ${styles.sharing}`}
          aria-label={stopLabel}
          title={stopLabel}
          onClick={() => void api.share.stop(tab.id)}
        >
          <ScreenShare size={14} strokeWidth={2} />
        </button>
      ) : popped && (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          className={styles.pip}
          aria-label="Back to the tab"
          title="Back to the tab"
          onClick={() => void dispatch({ t: 'tab.activate', windowId, nodeId: tab.id })}
        >
          <PictureInPicture size={14} strokeWidth={2} />
        </button>
      )}
      {sharing && (
        <span id={`sharing-${tab.id}`} hidden>
          {live?.sharing ? 'Sharing' : 'Being shared'}
        </span>
      )}
      {popped && !sharing && (
        <span id={`pip-${tab.id}`} hidden>
          Its video plays in a small window
        </span>
      )}
      {audible && <Speaker tab={tab} ctx={ctx} />}
      <UnreadWords id={tab.id} unread={unread} />
      {reloads && <ReloadButton tab={tab} />}
      {away ? (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          className={styles.close}
          aria-label="Back to pinned page"
          title={`Back to ${displayHost(tab.pinnedUrl!)}`}
          onClick={() => void dispatch({ t: 'tab.navigate', nodeId: tab.id, url: tab.pinnedUrl! })}
        >
          <Undo2 size={14} strokeWidth={2} />
        </button>
      ) : unloaded ? null : (
        <button
          type="button"
          tabIndex={-1}
          aria-hidden
          className={styles.close}
          aria-label={`Close ${tab.title || 'tab'}`}
          title={pinned ? ctx.closeTitle.pinned : ctx.closeTitle.today}
          onClick={close}
        >
          <X size={14} strokeWidth={2} />
        </button>
      )}
    </li>
  );
});

interface FolderRowProps extends RowBase {
  folder: FolderNode;
  /** Closed, the counts of the tabs inside it, added up. */
  unread: RowMark;
  index: number;
  moving: boolean;
  projected: Drop | null;
  renaming: boolean;
}

const FolderRow = memo(function FolderRow({ folder, unread, index, depth, pos, size: count, moving, projected, renaming, ctx }: FolderRowProps) {
  const { element, handle, isDragging, isDropTarget, binder } = useRowSortable({ id: folder.id, index, group: 'pinned', type: 'folder' }, true);
  const { setRenaming } = ctx;
  // A folder being dragged travels closed.
  const open = !folder.collapsed && !isDragging;
  const shownDepth = isDragging && projected ? projected.depth : depth;
  const toggle = () => void api.state.dispatch({ t: 'folder.toggle', nodeId: folder.id, collapsed: !folder.collapsed });
  const commit = (title: string) => {
    if (title.trim() && title.trim() !== folder.title) void api.state.dispatch({ t: 'folder.rename', nodeId: folder.id, title });
    setRenaming(null);
  };
  const Glyph = open ? FolderOpen : Folder;
  return (
    <li
      ref={element}
      {...treeItem({ depth, pos, size: count }, folder.title)}
      aria-expanded={open}
      aria-describedby={describedBy(undefined, folder.id, open ? null : unread)}
      className={styles.item}
      style={indent(shownDepth)}
      data-row="folder"
      data-id={folder.id}
      data-parent={folder.parentId ?? undefined}
      data-preview
      data-dragging={(isDragging || moving) || undefined}
      data-drop-target={(isDropTarget && !isDragging) || undefined}
      onContextMenu={(e: MouseEvent) => {
        e.preventDefault();
        void api.menu.tab(folder.id, menuPoint(e));
      }}
    >
      {binder}
      {/* The row's surface is always there: it's the drag handle, and dnd-kit keeps whatever it first found. */}
      <div ref={handle} className={styles.row} data-activate onClick={toggle} onDoubleClick={() => setRenaming(folder.id)}>
        <ChevronRight className={styles.chevron} data-open={open || undefined} size={12} strokeWidth={2} aria-hidden />
        <Glyph className={styles.rowGlyph} size={16} strokeWidth={1.75} aria-hidden />
        <span className={styles.ellipsis}>{folder.title}</span>
        {!open && <Count unread={unread} />}
      </div>
      <UnreadWords id={folder.id} unread={open ? null : unread} />
      {renaming && (
        // Over the title, where the name is typed.
        <input
          className={styles.folderInput}
          defaultValue={folder.title}
          aria-label="Folder name"
          maxLength={64}
          spellCheck={false}
          // Focus and select on mount, so typing replaces the name.
          ref={(el) => {
            if (el && document.activeElement !== el) {
              el.focus();
              el.select();
            }
          }}
          onKeyDown={(e) => {
            // The tree's keys stay out of the name being typed.
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.currentTarget.dataset['done'] = '1';
              commit(e.currentTarget.value);
              e.currentTarget.closest<HTMLElement>('[data-row]')?.focus();
            } else if (e.key === 'Escape') {
              // Mark done before moving focus so the synchronous onBlur doesn't commit the typed text.
              e.currentTarget.dataset['done'] = '1';
              setRenaming(null);
              e.currentTarget.closest<HTMLElement>('[data-row]')?.focus();
            }
          }}
          onBlur={(e) => {
            if (e.currentTarget.dataset['done']) return;
            commit(e.currentTarget.value);
          }}
        />
      )}
    </li>
  );
});

interface SplitRowProps extends RowBase {
  split: SplitNode;
  /** Its tabs' counts, added up (closed; opened, each tab shows its own). */
  unread: RowMark;
  /** As TabRowProps.shows. */
  shows: boolean;
  /** Its tabs, left to right. */
  panes: readonly TabNode[];
  index: number;
  section: Section;
  /** One of its tabs is the one on screen. */
  isActive: boolean;
  /** Opened, to list its tabs under it. */
  open: boolean;
  moving: boolean;
  projected: Drop | null;
}

/**
 * A split (DESIGN.md §7.9): one row, its tabs' icons in a line and their
 * titles joined ("Docs + Figma"). Clicking shows the split, focused where it
 * was last; the chevron (or →) opens it to list its tabs.
 */
const SplitRow = memo(function SplitRow({ split, unread, panes, index, shows, section, depth, pos, size: count, isActive, open, moving, projected, ctx }: SplitRowProps) {
  const { element, handle, isDragging, isDropTarget, binder } = useRowSortable({ id: split.id, index, group: section, type: 'split' }, shows);
  const { windowId, appearance, spring, toggleSplit } = ctx;
  const shownDepth = isDragging && projected ? projected.depth : depth;
  // The pane used last is the one focused again.
  const show = () => {
    const recent = [...panes].sort((a, b) => b.lastActiveAt - a.lastActiveAt)[0];
    if (recent && !isActive) void api.state.dispatch({ t: 'tab.activate', windowId, nodeId: recent.id });
  };
  return (
    <li
      ref={element}
      {...treeItem({ depth, pos, size: count }, splitTitle(panes))}
      aria-expanded={open}
      aria-selected={isActive}
      aria-current={isActive ? 'page' : undefined}
      aria-describedby={describedBy(undefined, split.id, open ? null : unread)}
      className={styles.item}
      style={indent(shownDepth)}
      data-row="split"
      data-id={split.id}
      data-parent={split.parentId ?? undefined}
      data-dragging={(isDragging || moving) || undefined}
      data-drop-target={(isDropTarget && !isDragging) || undefined}
      onContextMenu={(e: MouseEvent) => {
        e.preventDefault();
        void api.menu.tab(split.id, menuPoint(e));
      }}
    >
      {binder}
      {isActive && <SlidingPill group={`active-pill-${split.chordId}`} className={styles.activePill} glide={spring('snappy', 'tabMoves') !== INSTANT} />}
      <div ref={handle} className={`${styles.row} ${isActive ? styles.active : ''}`} data-activate onClick={show}>
        <SplitFace panes={panes} appearance={appearance} />
        {!open && <Count unread={unread} />}
      </div>
      <UnreadWords id={split.id} unread={open ? null : unread} />
      <button
        type="button"
        tabIndex={-1}
        aria-hidden
        className={styles.close}
        data-split-toggle
        aria-label={open ? 'Hide the tabs in this split' : 'Show the tabs in this split'}
        title={open ? 'Hide tabs' : 'Show tabs'}
        onClick={() => toggleSplit(split.id, !open)}
      >
        <ChevronRight className={styles.chevron} data-open={open || undefined} size={14} strokeWidth={2} />
      </button>
    </li>
  );
});

interface SplitMemberRowProps extends RowBase {
  tab: TabNode;
  live: LiveTab | undefined;
  /** Its pane has the focus. */
  focused: boolean;
}

/**
 * One of a split's tabs, listed under its opened row. Click focuses its pane;
 * drag it to a place in the sidebar to take it out of the split, or onto the
 * page to move its pane.
 */
const SplitMemberRow = memo(function SplitMemberRow({ tab, live, depth, pos, size: count, focused, ctx }: SplitMemberRowProps) {
  const { ref, handleRef, isDragging } = useDraggable({ id: tab.id, type: 'tab' });
  const { windowId, appearance } = ctx;
  const close = () => void api.state.dispatch({ t: 'tab.close', windowId, nodeId: tab.id });
  const audible = Boolean(live?.audible);
  const unread = rowMark(live, focused);
  return (
    <li
      ref={ref}
      {...treeItem({ depth, pos, size: count }, pageTitle(tab) || tab.url)}
      aria-selected={focused}
      aria-current={focused ? 'true' : undefined}
      aria-describedby={describedBy(audible ? `audio-${tab.id}` : undefined, tab.id, unread)}
      className={styles.item}
      style={indent(depth)}
      data-row="tab"
      data-id={tab.id}
      data-parent={tab.parentId ?? undefined}
      data-focused-pane={focused || undefined}
      data-slot={audible || undefined}
      data-reload={(ctx.reloadButton && Boolean(live)) || undefined}
      data-dragging={isDragging || undefined}
      onAuxClick={(e: MouseEvent) => {
        if (e.button === 1) close();
      }}
      onContextMenu={(e: MouseEvent) => {
        e.preventDefault();
        void api.menu.tab(tab.id, menuPoint(e));
      }}
    >
      <div
        ref={handleRef}
        className={styles.row}
        data-activate
        onClick={() => void api.state.dispatch({ t: 'tab.activate', windowId, nodeId: tab.id })}
      >
        <TabFace tab={tab} live={live} appearance={appearance} />
        <Count unread={unread} />
      </div>
      {audible && <Speaker tab={tab} ctx={ctx} />}
      <UnreadWords id={tab.id} unread={unread} />
      {ctx.reloadButton && live && <ReloadButton tab={tab} />}
      <button type="button" tabIndex={-1} aria-hidden className={styles.close} aria-label={`Close ${tab.title || 'tab'}`} title={ctx.closeTitle.today} onClick={close}>
        <X size={14} strokeWidth={2} />
      </button>
    </li>
  );
});

/* ---------- How the lists' rows move ---------- */

/** Rows dnd-kit is dragging or dropping: it moves those itself. */
const DND_BUSY = '[data-dnd-dragging], [data-dnd-dropping], [data-dnd-placeholder]';

/** Every row is one height (DESIGN.md §7.2), so a row's place in its list is its index times this. */
const ROW = size.row;

/** A list's rows in the DOM, in order, by ID (not dnd-kit's stand-in for a dragged one). */
function rowsIn(list: HTMLElement): [string, HTMLElement][] {
  const rows: [string, HTMLElement][] = [];
  for (const el of list.children)
    if (el instanceof HTMLElement && el.dataset['row'] && !el.hasAttribute('data-dnd-placeholder')) rows.push([el.dataset['id']!, el]);
  return rows;
}

const busy = (el: HTMLElement) => el.matches(DND_BUSY);

/* ---------- Leaving a list ---------- */

/**
 * A row that left its list for good goes its own way where it was (rows that
 * scroll out of Today's window aren't these): its element, which React has
 * just taken out of the list, is put back over the list in `layer` while it
 * animates out, then dropped. Nothing is drawn again. Closed rows drift left,
 * pinned ones lift toward Pinned, archived ones shrink and fade while their
 * favicon flies to the Archive button (DESIGN.md §6.5, today-motion.ts).
 */
function playExit(layer: HTMLElement, el: HTMLElement, top: number, kind: Leaving, flight: number | null): void {
  const icon = flight === null ? null : el.querySelector(`.${styles.row} > :first-child`);
  // No longer a row: out of the tree, out of the keyboard's way, and not what anything looking for rows finds.
  for (const name of ['data-row', 'data-id', 'role', 'tabindex']) el.removeAttribute(name);
  el.classList.add(styles.exitRow!);
  el.dataset['exit'] = kind;
  // Its favicon flies from where it shows; the row's own copy is hidden, so it seems to leave.
  if (icon) el.dataset['flying'] = '';
  el.style.top = `${top}px`;
  layer.append(el);
  if (icon) flyToArchive(icon, flight!);
  const done = () => el.remove();
  leave(el, kind).finished.then(done, done);
}

/**
 * Where to drop a tab to pin it while nothing is pinned yet: laid over the
 * Today divider, so the rows don't jump down when a drag begins (with the
 * keyboard they'd land somewhere else).
 */
function PinnedDropZone() {
  const { ref, isDropTarget } = useDroppable({ id: PINNED_ZONE, type: 'section', accept: ROW_ACCEPTS, collisionPriority: CollisionPriority.Low });
  return (
    <div ref={ref} className={`${styles.pinZone} ${styles.pinZoneOver}`} data-over={isDropTarget || undefined}>
      Drop here to pin
    </div>
  );
}

/* ---------- Favorites ---------- */

/** What a favorite's tab is doing with sound: playing it, playing it muted, or neither. */
type TileSound = 'playing' | 'muted' | null;

function FavoriteTile({
  favorite,
  index,
  active,
  sound,
  unread,
  appearance,
  windowId,
}: {
  favorite: Favorite;
  index: number;
  active: boolean;
  sound: TileSound;
  /** Its tab's count (unread messages), on the tile's top corner. */
  unread: RowMark;
  appearance: Appearance;
  windowId: string;
}) {
  const { ref, handleRef, isDragging, isDropTarget } = useSortable({ id: FAVORITE + favorite.id, index, group: 'favorites', type: 'favorite', accept: FAVORITE_ACCEPTS });
  const { active: dragged } = useDrag();
  const label = favorite.title || displayHost(favorite.url);
  const Glyph = sound === 'muted' ? VolumeX : Volume2;
  return (
    <li ref={ref} className={styles.favoriteItem} data-dragging={isDragging || undefined} data-drop-target={(dragged && isDropTarget && !isDragging) || undefined}>
      <button
        ref={handleRef}
        type="button"
        className={styles.favorite}
        aria-label={withCount(sound ? `${label}, ${sound === 'muted' ? 'muted' : 'playing sound'}` : label, unread)}
        aria-current={active ? 'page' : undefined}
        title={label}
        onClick={() => void api.state.dispatch({ t: 'favorite.open', windowId, favoriteId: favorite.id })}
        onContextMenu={(e: MouseEvent) => {
          e.preventDefault();
          void api.menu.favorite(favorite.id, { x: e.clientX, y: e.clientY });
        }}
      >
        <Favicon url={favorite.url} title={favorite.title} favicon={favorite.favicon} appearance={appearance} />
        {unread !== null && (
          <span className={unread === 'dot' || unread === 'asks' ? styles.favoriteCountDot : styles.favoriteCount} data-count aria-hidden>
            {countText(unread)}
          </span>
        )}
        {/* Its tab makes sound: a small speaker on the tile's corner (its row, in the list, mutes it). */}
        {sound && (
          <span className={styles.favoriteSound} aria-hidden>
            <Glyph size={10} strokeWidth={2.25} />
          </span>
        )}
      </button>
    </li>
  );
}

/**
 * Where a tab goes to become the first favorite: laid over the address while
 * a tab is dragged, so nothing below shifts when the drag begins.
 */
function FavoritesDropZone() {
  const { ref, isDropTarget } = useDroppable({ id: FAVORITES_ZONE, type: 'favorites', accept: 'tab', collisionPriority: CollisionPriority.Low });
  return (
    <div ref={ref} className={`${styles.pinZone} ${styles.favoritesZone}`} data-over={isDropTarget || undefined}>
      Drop here for Favorites
    </div>
  );
}

/**
 * Favorites (ROADMAP.md Q5): tiles at the top of the sidebar, the ones every
 * chord shares and this chord's own, in one order. A tile switches to this
 * chord's tab on that site, or opens it.
 */
export function FavoritesRow({ state, windowId, activeId, appearance }: { state: State; windowId: string; activeId: string | null; appearance: Appearance }) {
  const { active } = useDrag();
  const chordId = state.windows[windowId]?.activeChordId;
  const favorites = chordId ? favoritesFor(state, chordId) : [];
  if (favorites.length === 0) return active?.type === 'tab' ? <FavoritesDropZone /> : null;
  return (
    <FavoritesList>
      {favorites.map((favorite, index) => {
        const tab = chordId ? tabForFavorite(state, chordId, favorite.url) : undefined;
        const sound: TileSound = tab && state.live[tab.id]?.audible ? (tab.muted ? 'muted' : 'playing') : null;
        const unread = rowMark(tab && state.live[tab.id], Boolean(activeId && tab?.id === activeId));
        return (
          <FavoriteTile
            key={favorite.id}
            favorite={favorite}
            index={index}
            active={Boolean(activeId && tab?.id === activeId)}
            sound={sound}
            unread={unread}
            appearance={appearance}
            windowId={windowId}
          />
        );
      })}
    </FavoritesList>
  );
}

/** The row of tiles. A tab dropped anywhere on it, not just on a tile, becomes a favorite at the end. */
function FavoritesList({ children: tiles }: { children: ReactNode }) {
  const { ref } = useDroppable({ id: FAVORITES_ZONE, type: 'favorites', accept: 'tab', collisionPriority: CollisionPriority.Low });
  return (
    <ul ref={ref} className={styles.favorites} aria-label="Favorites">
      {tiles}
    </ul>
  );
}

/* ---------- Keyboard: the sidebar as a tree (DESIGN.md §14.3) ---------- */

/** A row as the keyboard walks the trees: Pinned's, then Today's, whether or not it's mounted. */
interface TreeRow {
  id: string;
  /** The folder or split it's listed under. */
  parent: string | null;
}

interface TreeKeys {
  state: State;
  windowId: string;
  info: SystemInfo;
  /** A pointer drag is under way. */
  dragging: boolean;
  moving: Moving | null;
  setMoving(moving: Moving | null): void;
  /** A row picked up was moved with a key: it's kept in view where main's move puts it. */
  moved(): void;
  setRenaming(id: string): void;
  openSplits: ReadonlySet<string>;
  toggleSplit(id: string, open: boolean): void;
  /** Every row in order, from the state: a windowed list doesn't have them all in the DOM. */
  rows(): readonly TreeRow[];
  /** Puts the keyboard on a row, scrolling it into view first (and mounting it, in a windowed list). */
  focus(id: string): void;
}

/**
 * With a row picked up (Space), ↑ ↓ move it among its siblings, committed as
 * it goes; Space or Enter drops it, Esc puts it back where it was (DESIGN.md §14.3).
 */
function moveKeys(event: KeyboardEvent<HTMLElement>, ctx: TreeKeys, moving: Moving): void {
  const node = nodeOf(ctx.state, moving.id);
  if (!node) return ctx.setMoving(null);
  const siblings = children(ctx.state, node.chordId, node.section, node.parentId);
  // React may move the row's element to reorder the list, which takes the focus away: give it back.
  const move = (index: number, parentId = node.parentId, section = node.section) => {
    ctx.moved();
    void api.state.dispatch({ t: 'node.move', nodeId: node.id, section, index, parentId }).then(() => ctx.focus(node.id));
  };
  switch (event.key) {
    case 'ArrowUp':
    case 'ArrowDown': {
      event.preventDefault();
      const at = siblings.findIndex((s) => s.id === node.id);
      const to = at + (event.key === 'ArrowUp' ? -1 : 1);
      if (to >= 0 && to < siblings.length) {
        move(to);
        announce(`${to + 1} of ${siblings.length}`);
      }
      return;
    }
    case ' ':
    case 'Enter': {
      event.preventDefault();
      const at = siblings.findIndex((s) => s.id === node.id);
      announce(`Dropped ${nameOf(ctx.state, node.id)}, ${at + 1} of ${siblings.length}`);
      return ctx.setMoving(null);
    }
    case 'Escape':
      event.preventDefault();
      move(moving.index, moving.parentId, moving.section);
      announce(`Put ${nameOf(ctx.state, node.id)} back`);
      return ctx.setMoving(null);
    case 'Tab':
      return ctx.setMoving(null);
  }
}

/** What a row is called, for announcements. */
function nameOf(state: State, id: string): string {
  const node = nodeOf(state, id);
  if (!node) return '';
  if (node.kind === 'folder') return node.title;
  if (node.kind === 'split') return splitTitle(splitMembers(state, id));
  return pageTitle(node) || displayHost(node.url) || 'New tab';
}

function treeKeys(event: KeyboardEvent<HTMLElement>, ctx: TreeKeys) {
  const row = (event.target as HTMLElement).closest<HTMLElement>('[data-row]');
  if (!row || event.altKey || ctx.dragging) return;
  const id = row.dataset['id']!;
  if (ctx.moving) return moveKeys(event, ctx, ctx.moving);
  // Rows in order from the state, not the DOM: a windowed list mounts only the rows near the viewport.
  const rows = ctx.rows();
  const at = rows.findIndex((r) => r.id === id);
  if (at < 0) return;
  const next = rows[at + 1];
  const node = nodeOf(ctx.state, id);
  const go = (to: TreeRow | undefined) => {
    if (!to) return;
    event.preventDefault();
    ctx.focus(to.id);
  };
  const mod = ctx.info.platform === 'darwin' ? event.metaKey : event.ctrlKey;
  switch (event.key) {
    case 'ArrowDown':
      return go(next);
    case 'ArrowUp':
      return go(rows[at - 1]);
    case 'Home':
      return go(rows[0]);
    case 'End':
      return go(rows.at(-1));
    case 'ArrowRight':
      if (node?.kind === 'split') {
        event.preventDefault();
        if (!ctx.openSplits.has(id)) ctx.toggleSplit(id, true);
        else if (next?.parent === id) ctx.focus(next.id);
        return;
      }
      if (node?.kind !== 'folder') return;
      event.preventDefault();
      if (node.collapsed) void api.state.dispatch({ t: 'folder.toggle', nodeId: id, collapsed: false });
      else if (next?.parent === id) ctx.focus(next.id);
      return;
    case 'ArrowLeft': {
      event.preventDefault();
      const parent = rows[at]!.parent;
      if (node?.kind === 'folder' && !node.collapsed) void api.state.dispatch({ t: 'folder.toggle', nodeId: id, collapsed: true });
      else if (node?.kind === 'split' && ctx.openSplits.has(id)) ctx.toggleSplit(id, false);
      else if (parent) ctx.focus(parent);
      return;
    }
    case 'Enter':
      // Open the tab (or the split), or open and close the folder: what a click on the row does.
      event.preventDefault();
      row.querySelector<HTMLElement>('[data-activate]')?.click();
      return;
    case ' ': {
      // Pick the row up.
      if (!node) return;
      event.preventDefault();
      const index = children(ctx.state, node.chordId, node.section, node.parentId).findIndex((s) => s.id === id);
      ctx.setMoving({ id, section: node.section, parentId: node.parentId, index });
      announce(`Picked up ${nameOf(ctx.state, id)}. Up and down arrows move it, Space drops it, Escape puts it back.`);
      return;
    }
    case 'F2':
      if (node?.kind === 'folder') {
        event.preventDefault();
        ctx.setRenaming(id);
      }
      return;
    case 'Delete':
    case 'Backspace': {
      if (event.key === 'Backspace' && !mod) return;
      event.preventDefault();
      if (node?.kind === 'folder') void api.sidebar.deleteFolder(id);
      else if (node?.kind === 'tab') {
        // Keep the keyboard in the list: focus moves to the neighbor that takes its place.
        const neighbor = next ?? rows[at - 1];
        if (neighbor) ctx.focus(neighbor.id);
        void api.state.dispatch({ t: 'tab.close', windowId: ctx.windowId, nodeId: id });
      }
      return;
    }
  }
}

/* ---------- The lists ---------- */

/** A row as drawn: a node, where it sits in the tree, and its place in the list dnd-kit sorts. */
interface Entry {
  id: string;
  node: SidebarNode;
  depth: number;
  /** The folder or split it's listed under. */
  parent: string | null;
  /** Its index among its list's sortable rows; -1 for a split's tab, which isn't one of them. */
  index: number;
  /** Its place among its siblings, from 1, and how many they are (for screen readers). */
  pos: number;
  size: number;
  /** One of a split's tabs, listed under its opened row. */
  member: boolean;
}

/** A split's tabs, left to right: `splitMembers` (@chord/core), from the sidebar's index of the nodes (tree.ts). */
function membersOf(state: Nodes, splitId: string): TabNode[] {
  const split = nodeOf(state, splitId);
  return split?.kind === 'split' ? childrenShared(state, split.chordId, split.section, splitId).filter((n): n is TabNode => n.kind === 'tab') : [];
}

/** `rows` as drawn, each opened split followed by its tabs (unless a drag is moving rows around them). */
function withMembers(state: Nodes, rows: readonly Omit<Entry, 'member'>[], openSplits: ReadonlySet<string>, showMembers: boolean): Entry[] {
  const out: Entry[] = [];
  for (const row of rows) {
    out.push({ ...row, member: false });
    if (row.node.kind !== 'split' || !showMembers || !openSplits.has(row.id)) continue;
    const members = membersOf(state, row.id);
    members.forEach((m, i) => out.push({ id: m.id, node: m, depth: row.depth + 1, parent: row.id, index: -1, pos: i + 1, size: members.length, member: true }));
  }
  return out;
}

/** Pinned's rows: each one's place among its siblings in the tree. */
function pinnedEntries(state: Nodes, rows: readonly FlatRow[]): Omit<Entry, 'member'>[] {
  const sizes = new Map<string | null, number>();
  for (const r of rows) sizes.set(r.parentId, (sizes.get(r.parentId) ?? 0) + 1);
  const seen = new Map<string | null, number>();
  return rows.flatMap((r, index) => {
    const node = nodeOf(state, r.id);
    if (!node) return [];
    const pos = (seen.get(r.parentId) ?? 0) + 1;
    seen.set(r.parentId, pos);
    return [{ id: r.id, node, depth: r.depth, parent: r.parentId, index, pos, size: sizes.get(r.parentId)! }];
  });
}

/** The trees' one Tab stop: the tab on screen, or the row last focused (shared/a11y.ts), placed on the next frame. */
const TREE_ROVING = { items: '[role="treeitem"]', current: '[aria-selected="true"]', deferred: true } as const;

const rowSelector = (id: string) => `[data-row][data-id="${CSS.escape(id)}"]`;

export function SidebarTabs({
  chordId,
  state,
  windowId,
  activeId,
  info,
  appearance,
  spring,
  tabMotion,
}: {
  chordId: ChordId;
  state: State;
  windowId: string;
  activeId: string | null;
  info: SystemInfo;
  appearance: Appearance;
  spring: SpringFor;
  /** How tab moves animate (DESIGN.md §6.8 "Animate tab moves", and reduced motion, §6.6). */
  tabMotion: MotionMode;
}) {
  const { active, projected, order } = useDrag();
  const dragging = active !== null;
  const [moving, setMoving] = useState<Moving | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  useEffect(() => api.sidebar.onRename(({ nodeId }) => setRenaming(nodeId)), []);
  const [openSplits, setOpenSplits] = useState<ReadonlySet<string>>(() => new Set());
  const toggleSplit = useCallback(
    (id: string, open: boolean) =>
      setOpenSplits((s) => {
        const next = new Set(s);
        if (open) next.add(id);
        else next.delete(id);
        return next;
      }),
    [],
  );
  const readTabs = useContext(AssistantReadTabs);
  const { keycap, withKeys } = useKeys(info);
  const pinnedTree = useRoving<HTMLUListElement>(TREE_ROVING);
  const todayTree = useRoving<HTMLUListElement>(TREE_ROVING);
  const tree = useRef<HTMLDivElement>(null);
  const help = `tree-help-${chordId}`;
  // A split's tabs list under its opened row, except while a row is dragged (dnd-kit then moves rows around them).
  const showMembers = !active || active.member;

  // The rows, as drawn: Pinned's tree flattened, and each list in the order a drag has it so far. A dragged folder
  // travels closed, until main has its move.
  // Worked out again only when they change, not on every redraw (a scroll redraws once a row): with thousands of
  // pinned tabs, that's milliseconds.
  const held = order?.chordId === chordId && order.section === 'pinned' ? order : null;
  const hiding = active?.type === 'folder' ? active.id : (held?.hiding ?? null);
  const { nodes } = state;
  const { pinned, pinnedAt } = useMemo(() => {
    const at = { nodes };
    const flat = flattenPinned(at, chordId, hiding);
    const rows = withMembers(at, pinnedEntries(at, held ? inOrder(flat, orderOf(held, 'pinned', chordId, flat.map((r) => r.id))) : flat), openSplits, showMembers);
    return { pinned: rows, pinnedAt: new Map(rows.map((e, i) => [e.id, i])) };
  }, [nodes, chordId, hiding, held, openSplits, showMembers]);
  const todayOrder = order?.chordId === chordId && order.section === 'today' ? order.ids : null;
  const { todayNodes, today, todayAt } = useMemo(() => {
    const at = { nodes };
    const listed = inOrder(
      childrenShared(at, chordId, 'today', null).filter((n) => n.kind !== 'folder'),
      todayOrder,
    );
    const rows = withMembers(at, listed.map((node, index) => ({ id: node.id, node, depth: 0, parent: null, index, pos: index + 1, size: listed.length })), openSplits, showMembers);
    return { todayNodes: listed, today: rows, todayAt: new Map(rows.map((e, i) => [e.id, i])) };
  }, [nodes, chordId, todayOrder, openSplits, showMembers]);

  // Each list's window (DESIGN.md §6.7): above 150 rows, only the rows near the viewport are mounted. Today scrolls
  // in what's left of the pane, Pinned once it reaches its cap. The rows past a window's edges come a frame after the
  // list mounts (a chord switch): they don't show, so they needn't hold up that frame. Each chord's lists are
  // where it left them.
  const win = useListWindow(ROW, `${chordId}:today`, today.length);
  const pinnedWin = useListWindow(ROW, `${chordId}:pinned`, pinned.length, { capped: true });
  const overscan = useSettled() ? OVERSCAN : 0;
  const [focused, setFocused] = useState<string | null>(null);
  const [pendingFocus, setPendingFocus] = useState<string | null>(null);
  // Mounted wherever they are: the tab on screen (its pill glides from there, and it's the trees' Tab stop), a row
  // being dragged or moved with the keyboard, and the row with the keyboard (or about to get it).
  const kept = [activeId, activeId ? (nodeOf(state, activeId)?.parentId ?? null) : null, active?.id, moving?.id, focused, pendingFocus];
  const windowOf = (count: number, view: { top: number; height: number }, at: ReadonlyMap<string, number>) => {
    const inView = visibleSpan(view.top, view.height, ROW, count);
    const near = grow(inView, overscan, count);
    const keep = kept.flatMap((id) => {
      const i = id ? at.get(id) : undefined;
      return i === undefined ? [] : [i];
    });
    const windowed = count > WINDOW_ABOVE;
    return { inView, near, windowed, drawn: pieces(count, windowed ? near : null, keep) };
  };
  const { inView, near, windowed, drawn } = windowOf(today.length, win.view, todayAt);
  const pinnedWindow = windowOf(pinned.length, pinnedWin.view, pinnedAt);

  // Where each list's rows were at the last commit (by index, mounted or not) and their elements then (a row that
  // leaves goes out in its own), and where Today sat on screen: what the rows animate from (today-motion.ts).
  const [presence] = useState(() => ({
    today: { slots: todayAt, shown: new Map() } as Placed<HTMLElement>,
    pinned: { slots: pinnedAt, shown: new Map() } as Placed<HTMLElement>,
    offset: null as number | null,
    pinnedRows: pinned.length,
    pinnedHeight: pinnedWin.view.height,
  }));
  const pinnedList = useRef<HTMLUListElement>(null);
  const todayExits = useRef<HTMLDivElement>(null);
  const pinnedExits = useRef<HTMLDivElement>(null);

  const closeToday = withKeys('Close tab', 'tab.close');
  const closePinned = withKeys('Close (stays pinned)', 'tab.close');
  const mute = withKeys('Mute tab', 'tab.mute');
  const unmute = withKeys('Unmute tab', 'tab.mute');
  const reloadButton = state.settings.tabReloadButton;
  const ctx = useMemo<RowContext>(
    () => ({ windowId, info, appearance, spring, setRenaming, toggleSplit, closeTitle: { today: closeToday, pinned: closePinned }, muteTitle: { mute, unmute }, reloadButton }),
    [windowId, info, appearance, spring, toggleSplit, closeToday, closePinned, mute, unmute, reloadButton],
  );

  useLayoutEffect(() => {
    const list = win.list;
    const before = { ...presence };
    // How far Today moved on screen since (Pinned grew or shrank above it): rows that move with it slide too. Only
    // Pinned moves it, so it's measured only when Pinned's rows or height change; the first time, on the next frame,
    // with the rest of that frame's layout (measuring now would lay out a pane that just mounted, mid-commit). Only
    // Pinned's rows changing slides Today's: a new height alone (the pane resized, so the cap did) just measures again.
    const measure = () => list?.getBoundingClientRect().top ?? null;
    const pinnedHeight = pinnedWin.view.height;
    const rowsChanged = before.pinnedRows !== pinned.length;
    let offset: number | null = null;
    if (tabMotion === 'on' && before.offset !== null) offset = rowsChanged || before.pinnedHeight !== pinnedHeight ? measure() : before.offset;
    else if (tabMotion === 'on')
      requestAnimationFrame(() => {
        if (presence.offset === null && presence.pinnedRows === pinned.length) presence.offset = measure();
      });
    const shift = rowsChanged && offset !== null && before.offset !== null ? before.offset - offset : 0;
    presence.offset = offset;
    presence.pinnedRows = pinned.length;
    presence.pinnedHeight = pinnedHeight;
    presence.today = { slots: todayAt, shown: new Map() };
    presence.pinned = { slots: pinnedAt, shown: new Map() };
    // Which of the rows that left Today went to the archive.
    const archived = new Set<string>();
    for (const id of before.today.slots.keys()) if (!todayAt.has(id) && takeArchived(id)) archived.add(id);
    // "Animate tab moves" off: rows just change place.
    if (tabMotion === 'off' || !list) return;
    const { top } = win.last.current;
    const pinnedView = pinnedWin.last.current;
    const shows = (view: { top: number; height: number }) => (slot: number) => (slot + 1) * ROW > view.top && slot * ROW < view.top + view.height;
    // Near the viewport only (DESIGN.md §6.7), and while a row is dragged, dnd-kit moves them.
    const inToday = rowChanges(rowsIn(list), before.today, todayAt, {
      rowHeight: ROW,
      near: (slot) => inSpan(near, slot),
      shows: shows(win.last.current),
      shift,
      still: dragging,
      busy,
    });
    // Pinned's list is gone with its last row.
    const pinnedRows = pinnedList.current ? rowsIn(pinnedList.current) : [];
    const inPinned = rowChanges(pinnedRows, before.pinned, pinnedAt, {
      rowHeight: ROW,
      near: (slot) => inSpan(pinnedWindow.near, slot),
      shows: shows(pinnedView),
      shift: 0,
      still: dragging,
      busy,
    });
    presence.today = { slots: todayAt, shown: inToday.shown };
    presence.pinned = { slots: pinnedAt, shown: inPinned.shown };
    const quiet = (c: RowChanges<HTMLElement>) => c.gone.length === 0 && c.arrived.length === 0 && c.moved.length === 0;
    // Nothing to show, or a hidden sidebar (minimal mode): nothing animates.
    if ((quiet(inToday) && quiet(inPinned)) || !list.checkVisibility({ visibilityProperty: true })) return;
    if (tabMotion === 'reduced') {
      // Reduced motion: rows go and move at once, and the Archive button's highlight fades (DESIGN.md §6.6).
      if (inToday.gone.some((g) => archived.has(g.id))) flashArchive();
      return;
    }
    let flights = 0;
    const fly = inToday.gone.length > 0 && canFly();
    const todayLayer = todayExits.current;
    for (const { id, el, slot } of todayLayer ? inToday.gone : []) {
      const kind: Leaving = archived.has(id) ? 'archive' : nodeOf(state, id)?.section === 'pinned' ? 'pin' : 'close';
      const flight = kind === 'archive' && fly && el.dataset['row'] === 'tab' && flights < MAX_FLIGHTS ? flights++ : null;
      playExit(todayLayer!, el, slot * ROW - top + shift, kind, flight);
    }
    const pinnedLayer = pinnedExits.current;
    for (const { el, slot } of pinnedLayer ? inPinned.gone : []) playExit(pinnedLayer!, el, slot * ROW - pinnedView.top, 'close', null);
    for (const [order, el] of inToday.arrived.entries()) enter(el, false, order);
    // A row that came from Today lands in Pinned with a little give (DESIGN.md §6.5, Pin).
    for (const [order, el] of inPinned.arrived.entries()) enter(el, before.today.slots.has(el.dataset['id']!), order);
    for (const { el, dy } of [...inToday.moved, ...inPinned.moved]) slideFrom(el, dy);
  });

  // The tab on screen came to a row of Pinned's that doesn't show (Pinned at its cap): pinned with its key, or
  // switched to with Ctrl+Tab or the command bar. Pinned scrolls to show it, as the keyboard's moves do. Not when the
  // chord's lists mount (they're where they were left), not mid-drag or with a row picked up, and not for a click on
  // one of Pinned's rows (it shows). A Today row clicked and then pinned is scrolled to: it lands at Pinned's end.
  const activeRow = activeId && !pinnedAt.has(activeId) ? (nodeOf(state, activeId)?.parentId ?? null) : activeId;
  const activeInPinned = activeRow !== null && pinnedAt.has(activeRow) ? activeRow : null;
  const revealed = useRef(activeInPinned);
  const clicked = useRef<{ id: string; at: number } | null>(null);
  useLayoutEffect(() => {
    if (revealed.current === activeInPinned) return;
    revealed.current = activeInPinned;
    const click = clicked.current;
    clicked.current = null;
    if (activeInPinned === null || dragging || moving || (click?.id === activeInPinned && performance.now() - click.at < 1000)) return;
    pinnedWin.reveal(pinnedAt.get(activeInPinned)!);
  });

  // A row picked up and moved with a key stays in view in its list where main's move puts it: the move lands after
  // the key, sometimes a render after the keyboard was put on the row where it was. Only after a key moved it, so
  // scrolling away with the wheel, or rows coming and going above it (another window, a page), is left alone.
  const movingAt = moving ? (pinnedAt.get(moving.id) ?? todayAt.get(moving.id)) : undefined;
  const movingIn = moving && pinnedAt.has(moving.id) ? pinnedWin : win;
  const keyMoved = useRef(false);
  useLayoutEffect(() => {
    if (!moving) keyMoved.current = false;
    if (!keyMoved.current || movingAt === undefined) return;
    keyMoved.current = false;
    movingIn.reveal(movingAt);
  }, [moving, movingAt]);

  // The keyboard asked for a row that wasn't mounted: now it is.
  useLayoutEffect(() => {
    if (!pendingFocus) return;
    tree.current?.querySelector<HTMLElement>(rowSelector(pendingFocus))?.focus({ preventScroll: true });
    setPendingFocus(null);
  }, [pendingFocus]);

  /** Puts the keyboard on a row, scrolled into view in its list (and mounted) first. */
  const focusRow = (id: string) => {
    const inPinned = pinnedAt.get(id);
    const at = inPinned ?? todayAt.get(id);
    const list = inPinned === undefined ? win : pinnedWin;
    if (at === undefined) {
      tree.current?.querySelector<HTMLElement>(rowSelector(id))?.focus();
      return;
    }
    list.reveal(at);
    const el = list.list?.querySelector<HTMLElement>(rowSelector(id));
    if (el) el.focus({ preventScroll: true });
    else setPendingFocus(id);
  };
  // Keys whose work finishes later (a move committed by main) focus with the rows as they are then.
  const focusLatest = useRef(focusRow);
  useLayoutEffect(() => {
    focusLatest.current = focusRow;
  });

  const todayRef = useCallback(
    (el: HTMLUListElement | null) => {
      win.ref(el);
      return todayTree.ref(el);
    },
    [win.ref, todayTree.ref],
  );
  const pinnedRef = useCallback(
    (el: HTMLUListElement | null) => {
      pinnedList.current = el;
      pinnedWin.ref(el);
      return pinnedTree.ref(el);
    },
    [pinnedWin.ref, pinnedTree.ref],
  );

  const rowFor = (e: Entry, section: Section, at = 0) => {
    const node = e.node;
    const base = { depth: e.depth, pos: e.pos, size: e.size, ctx };
    if (e.member && node.kind === 'tab') return <SplitMemberRow key={e.id} tab={node} live={state.live[e.id]} focused={e.id === activeId} {...base} />;
    const drag = { moving: moving?.id === e.id, projected: active?.id === e.id ? projected : null };
    const shows = inSpan(section === 'pinned' ? pinnedWindow.inView : inView, at) || drag.moving || active?.id === e.id;
    switch (node.kind) {
      case 'tab':
        return <TabRow key={e.id} tab={node} live={state.live[e.id]} index={e.index} shows={shows} section={section} isActive={e.id === activeId} assistantRead={readTabs.has(e.id)} {...drag} {...base} />;
      case 'folder':
        return <FolderRow key={e.id} folder={node} unread={node.collapsed ? countWithin(state, e.id) : null} index={e.index} renaming={renaming === e.id} {...drag} {...base} />;
      case 'split': {
        const panes = membersOf(state, e.id);
        return (
          <SplitRow
            key={e.id}
            split={node}
            // On screen, its pages' questions are in front of you.
            unread={sumMarks(panes.map((p) => rowMark(state.live[p.id], panes.some((q) => q.id === activeId))))}
            panes={panes}
            index={e.index}
            shows={shows}
            section={section}
            isActive={panes.some((p) => p.id === activeId)}
            open={openSplits.has(e.id)}
            {...drag}
            {...base}
          />
        );
      }
    }
  };

  /** A list's rows as its window has them: one flat list of keyed children, so rows keep their elements as it moves. */
  const rowsOf = (entries: readonly Entry[], pieces: ReturnType<typeof windowOf>['drawn'], section: Section) =>
    pieces.flatMap((piece, i) =>
      piece.kind === 'gap'
        ? [<li key={`gap-${i}`} className={styles.gap} role="none" aria-hidden style={{ blockSize: (piece.last - piece.first + 1) * ROW }} />]
        : entries.slice(piece.first, piece.last + 1).map((e, i) => rowFor(e, section, piece.first + i)),
    );
  /** The row with the keyboard, in either list: it stays mounted wherever its list is scrolled. */
  const trackFocus = (e: FocusEvent<HTMLElement>) => setFocused((e.target as HTMLElement).closest<HTMLElement>('[data-row]')?.dataset['id'] ?? null);
  const dropFocus = (e: FocusEvent<HTMLElement>) => {
    if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setFocused(null);
  };

  return (
    <div
      ref={tree}
      className={styles.tree}
      onKeyDown={(e) =>
        treeKeys(e, {
          state,
          windowId,
          info,
          dragging,
          moving,
          setMoving,
          moved: () => void (keyMoved.current = true),
          setRenaming,
          openSplits,
          toggleSplit,
          rows: () => [...pinned, ...today],
          focus: (id) => focusLatest.current(id),
        })
      }
      // A click drops a row picked up with the keyboard.
      onPointerDown={(e) => {
        if (moving) setMoving(null);
        // A row of Pinned's clicked shows already: the tab it opens isn't scrolled to.
        const row = (e.target as HTMLElement).closest<HTMLElement>('[data-row]');
        const id = row && pinnedList.current?.contains(row) ? row.dataset['id'] : undefined;
        clicked.current = id ? { id, at: performance.now() } : null;
      }}
    >
      {/*
        The rows' one Motion element, the active pill, comes and goes with its row, not with the chord pane around
        the lists: outside the pane's presence.
      */}
      <PresenceContext.Provider value={null}>
      <div className={styles.pinnedBox}>
        {pinned.length > 0 && (
          <ul
            ref={pinnedRef}
            className={styles.pinnedList}
            // Edge scrolled only while it's at its cap (edge-scroll.ts).
            data-edge-scroll="capped"
            role="tree"
            aria-label="Pinned"
            aria-describedby={help}
            data-windowed={pinnedWindow.windowed || undefined}
            // At its cap with more below: its lower edge fades (DESIGN.md §6.7).
            data-more={pinnedWin.view.more || undefined}
            // Its rows overflow it: it scrolls (and clips); below its cap nothing does.
            data-capped={pinnedWin.view.capped || undefined}
            onFocus={trackFocus}
            onBlur={dropFocus}
          >
            {rowsOf(pinned, pinnedWindow.drawn, 'pinned')}
          </ul>
        )}
        {/* Rows leaving Pinned go out here, where they were (playExit). */}
        <div ref={pinnedExits} className={styles.pinnedExits} aria-hidden inert />
      </div>

      <div className={styles.divider}>
        {pinned.length === 0 && active && active.type !== 'favorite' && !state.windows[windowId]?.private && <PinnedDropZone />}
        <span className={styles.hairline} role="separator" />
        {todayNodes.some((n) => n.kind === 'tab') && (
          <button type="button" className={styles.clear} title="Archive every unpinned tab (splits stay)" onClick={() => void api.action.run('today.clear')}>
            Clear
          </button>
        )}
      </div>

      <button type="button" className={`${styles.row} ${styles.newTab}`} onClick={() => void api.overlay.open('new')}>
        <Plus size={16} strokeWidth={1.75} aria-hidden />
        <span className={styles.ellipsis}>New tab</span>
        <kbd className={styles.rowKeycap}>{keycap('tab.new')}</kbd>
      </button>

      <div className={styles.todayBox}>
        <ul
          ref={todayRef}
          className={styles.list}
          data-edge-scroll
          role="tree"
          aria-label="Unpinned tabs"
          aria-describedby={help}
          data-windowed={windowed || undefined}
          onFocus={trackFocus}
          onBlur={dropFocus}
        >
          {rowsOf(today, drawn, 'today')}
        </ul>
        {/* Rows leaving Today go out here, where they were (playExit). */}
        <div ref={todayExits} className={styles.exits} aria-hidden inert />
      </div>
      </PresenceContext.Provider>
      <span id={help} hidden>
        Arrow keys move between rows; right and left open and close folders. Enter opens a tab. Space picks a row up to move it. Delete closes a tab.
      </span>
    </div>
  );
}
