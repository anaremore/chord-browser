/**
 * Acting on pages (S18 M2c; docs/decisions/S18-agent-mcp.md, "M2: plan"): the pure parts. What each acting tool asks
 * for, the keys press_key may send and how they're sent, the words the bar, the site card and the activity line use,
 * and what an agent hears when an action can't be done. Main's half is apps/desktop/src/main/control/act.ts.
 *
 * - **Elements, not pixels.** Every action names a `ref` from the tab's latest snapshot (control-snapshot.ts), checked
 *   again in the page before anything is sent; nothing takes a position or a selector.
 * - **Trusted input.** Clicks and keys go through `sendInputEvent` (main's control/input.ts, which refuses anything off
 *   agentInputAllowed); text goes in by `insertText`, never as keys.
 * - **Every action is `act` in M2c:** the first on a site asks (the site card); M2d adds the risky steps.
 */
import type { AGENT_KEYS, AgentInputLike } from './agent-input';

/** The acting tools (navigate and back need no element). */
export type ActTool = 'click' | 'type' | 'press_key' | 'select_option' | 'hover' | 'navigate' | 'back';
/** Tools that act on an element by its ref, and so on a site: they ask the site card first. */
const ELEMENT_TOOLS = ['click', 'type', 'press_key', 'select_option', 'hover'] as const;
export type ElementTool = (typeof ELEMENT_TOOLS)[number];

/** The most text `type` puts in at once. */
export const TYPE_TEXT_MAX = 5000;
/** The longest address `navigate` goes to. */
export const NAVIGATE_URL_MAX = 2048;
/** How long an action waits for what it set off: a navigation's load, at most. */
export const ACT_LOAD_MS = 10_000;
/** How long it waits for the page to settle when nothing navigates: quiet for SETTLE_QUIET_MS, at most this. */
export const ACT_SETTLE_MS = 500;
export const ACT_SETTLE_QUIET_MS = 100;
/** The bar keeps each wording at least this long, so a fast agent doesn't make it flicker. */
export const ACT_BAR_MIN_MS = 600;
/**
 * How long an agent's tab stays shown as worked on (its frame's blue edge and its bar) after its last call (the owner,
 * 2026-11-24: the frame flashing off and on between actions was jarring; it stays on). Longer than a model's pause to
 * think between moves; Stop, your taking the tab, or the agent letting go end it at once.
 */
export const AGENT_STEADY_MS = 45_000;
/**
 * How long an agent's tabs keep running at full speed (never background-throttled: their animation frames go on off
 * screen) with no call from it (#358). Its whole session otherwise, from its first call until it's done, stopped or
 * paused; this is the safety valve for a session never ended, an agent that's gone quiet without saying done.
 */
export const AGENT_UNTHROTTLED_IDLE_MS = 10 * 60_000;

/** press_key's keys, as an agent names them (the plan's list). */
export const PRESS_KEYS = ['Enter', 'Tab', 'Shift+Tab', 'Escape', 'Backspace', 'Delete', 'Space', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown'] as const;
export type PressKey = (typeof PRESS_KEYS)[number];

/** The accelerator name sendInputEvent takes for each key, and the character its keypress types, if any. */
const KEY_EVENTS: Record<PressKey, { keyCode: (typeof AGENT_KEYS)[number]; char?: string; shift?: true }> = {
  Enter: { keyCode: 'Return', char: '\r' },
  Tab: { keyCode: 'Tab' },
  'Shift+Tab': { keyCode: 'Tab', shift: true },
  Escape: { keyCode: 'Escape' },
  Backspace: { keyCode: 'Backspace' },
  Delete: { keyCode: 'Delete' },
  Space: { keyCode: 'Space', char: ' ' },
  ArrowUp: { keyCode: 'Up' },
  ArrowDown: { keyCode: 'Down' },
  ArrowLeft: { keyCode: 'Left' },
  ArrowRight: { keyCode: 'Right' },
  Home: { keyCode: 'Home' },
  End: { keyCode: 'End' },
  PageUp: { keyCode: 'PageUp' },
  PageDown: { keyCode: 'PageDown' },
};

export const isPressKey = (key: unknown): key is PressKey => typeof key === 'string' && (PRESS_KEYS as readonly string[]).includes(key);

/** The events a key is sent as: down, its character (Enter's keypress submits a form), up. Every one is agentInputAllowed's. */
export function pressKeyEvents(key: PressKey): (AgentInputLike & { keyCode: string; modifiers?: string[] })[] {
  const k = KEY_EVENTS[key];
  const modifiers = k.shift ? { modifiers: ['shift'] } : {};
  return [{ type: 'keyDown', keyCode: k.keyCode, ...modifiers }, ...(k.char ? [{ type: 'char', keyCode: k.char, ...modifiers }] : []), { type: 'keyUp', keyCode: k.keyCode, ...modifiers }];
}

/**
 * A name from the page as Chord's own words show it: composed (NFC), without control and format characters, its
 * spaces collapsed, and without a field label's trailing colon (*Customer name:*: the owner's test of 0.15's preview).
 * What a step card checks the length of is what it shows (#360, Argon's SF1).
 */
export function cleanName(name: string): string {
  return name.normalize('NFC').replace(/[\p{Cc}\p{Cf}]/gu, '').replace(/\s+/g, ' ').trim().replace(/\s*:$/, '');
}

/** A name from the page, for Chord's own words: cut to 60 characters, in curly quotes. Empty names say what the element is. */
export function quotedName(name: string, role: string): string {
  const clean = cleanName(name);
  if (!clean) return `the ${role === 'generic' ? 'element' : role}`;
  return `“${clean.length > 60 ? `${clean.slice(0, 59)}…` : clean}”`;
}

/** What an action is, in Chord's words (never the agent's): `click “Start a return”`, for the site card and the activity line. */
export interface ActDescription {
  tool: ElementTool;
  /** The element, as the snapshot named it. */
  name: string;
  role: string;
  /** press_key's key; select_option's choice. */
  key?: PressKey;
  choice?: string;
}

export function actPhrase(a: ActDescription): string {
  const el = quotedName(a.name, a.role);
  switch (a.tool) {
    case 'click':
      return `click ${el}`;
    case 'type':
      return `type in ${el}`;
    case 'press_key':
      return `press ${a.key ?? 'a key'} in ${el}`;
    case 'select_option':
      return `choose ${quotedName(a.choice ?? '', 'option')} in ${el}`;
    case 'hover':
      return `point at ${el}`;
  }
}

/** The same, done: the activity line (*Clicked “Start a return”*). */
export function actDone(a: ActDescription): string {
  const phrase = actPhrase(a);
  const [verb, ...rest] = phrase.split(' ');
  const past: Record<string, string> = { click: 'Clicked', type: 'Typed', press: 'Pressed', choose: 'Chose', point: 'Pointed' };
  return `${past[verb!] ?? verb} ${rest.join(' ')}`;
}

/** What the bar says while an agent acts (present tense, after its name): `is clicking “Start a return”`. */
export type BarDoing = { tool: ElementTool; name: string; role: string; key?: PressKey; choice?: string } | { tool: 'navigate'; to: string } | { tool: 'back' } | { tool: 'wait_for' };

export function barDoing(d: BarDoing): string {
  switch (d.tool) {
    case 'navigate':
      return `is going to ${d.to}`;
    case 'back':
      return 'is going back';
    // Never what it waits for (the agent's words in Chord's own bar): only that it waits (M2g-1).
    case 'wait_for':
      return 'is waiting on this page';
    case 'click':
      return `is clicking ${quotedName(d.name, d.role)}`;
    case 'type':
      return `is typing in ${quotedName(d.name, d.role)}`;
    case 'press_key':
      return `is pressing ${d.key ?? 'a key'}`;
    case 'select_option':
      return `is choosing ${quotedName(d.choice ?? '', 'option')} in ${quotedName(d.name, d.role)}`;
    case 'hover':
      return `is pointing at ${quotedName(d.name, d.role)}`;
  }
}

/** The URL parser (core has no DOM lib: as control-risk.ts declares it). */
declare const URL: unknown;

/**
 * An address on a card that asks before the tab goes there (leaving the site, or any address in a chat that read
 * elsewhere: S18 M2e-2c): the whole of it, query and fragment too, since they can carry data out (Neon's B1 on #151).
 * Parsed and written back as the URL parser has it, with no control or bidi characters that could make it read as
 * another (SF2), at most 2048 characters (navigate's own limit).
 */
export function wholeAddress(url: string): string {
  let href = url.trim();
  try {
    href = new (URL as unknown as new (url: string) => { href: string })(href).href;
  } catch {
    // Not an address the parser takes: shown as it was given, made plain.
  }
  // eslint-disable-next-line no-control-regex -- control characters are exactly what this removes
  return href.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').slice(0, 2048);
}

/** A navigation's target for the bar: host and path, no query or fragment, cut to 60 characters. */
export function barAddress(url: string): string {
  const m = /^https?:\/\/([^/?#]+)([^?#]*)/i.exec(url);
  const text = m ? `${m[1]}${m[2] === '/' ? '' : m[2]}` : url;
  return text.length > 60 ? `${text.slice(0, 59)}…` : text;
}

/** What an agent hears when an action can't be done, one sentence each, as the plan has them. */
/**
 * Fields that aren't text (the owner's hand test, #112): a time, a date, a month, a week. Typed into, their parts are
 * the browser's own (hour, minute) and text can land in the field that had the focus before; so `type` sets their value
 * in the page's own format (validated), as the fill does, and never types. (A color or a range field takes no text at
 * all: the snapshot names them a button and a slider, and `type` refuses them, Neon's review 2 of #112.)
 */
export const VALUE_TYPES: ReadonlySet<string> = new Set(['date', 'time', 'datetime-local', 'month', 'week']);
const VALUE_FORMAT: Record<string, RegExp> = {
  date: /^\d{4}-\d{2}-\d{2}$/,
  time: /^\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/,
  'datetime-local': /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?$/,
  month: /^\d{4}-\d{2}$/,
  week: /^\d{4}-W\d{2}$/,
};
const VALUE_EXAMPLE: Record<string, string> = {
  date: '2026-11-23',
  time: '18:30',
  'datetime-local': '2026-11-23T18:30',
  month: '2026-11',
  week: '2026-W48',
};

/** Whether `text` is a value a field of `type` takes (VALUE_TYPES), in its format. */
export function valueFits(type: string, text: string): boolean {
  return VALUE_FORMAT[type]?.test(text) ?? false;
}

const COVERED = 'Something is covering that element: ';
/** A refusal that says some of the page's own words: the name of what's in the way, which can be another site's frame's. The only one. */
export const quotesPage = (refusal: string): boolean => refusal.startsWith(COVERED);

export const ACT_REFUSALS = {
  // S18 M2e-1: a card let go of because the user took the tab over (a card's no that wasn't theirs).
  takenOver: 'The user took that tab over while you waited, so nothing was done there. Call snapshot again if you still need to act there.',
  changed: 'That element changed since the snapshot (it’s gone, hidden, or now says something else). Call snapshot again.',
  // Two or more alike (the same role, name, item and place: #211), and the page redrew them: never a guess.
  ambiguous: 'The page redrew that element, and it has a look-alike (the same name, in the same place), so which one you meant can’t be told and nothing was done. Call snapshot (with find: the words of its row or item) and use the ref of the one you mean. If it’s refused the same way again, the page keeps redrawing them: tell the user instead of trying again.',
  // The same element, in an unnamed row that says something else now (#268's review): maybe another row's control.
  rowChanged: 'The row that element is in says something else now, so it may be another row’s and nothing was done. Call snapshot and use the ref it gives. If it’s refused the same way again, the row keeps changing (a timer, a live count): tell the user instead of trying again.',
  // A row that says nothing but its control, redrawn (#268's review, S5): nothing tells it from the next row's.
  rowEmpty: 'The page redrew that element, and the row it’s in says nothing that tells it from another row’s, so it can’t be found again and nothing was done. Call snapshot and use the ref it gives right away. If it’s refused the same way again, the page keeps redrawing it: tell the user instead of trying again.',
  // Inside a frame in a tab of the user's (the assistant's lease): never acted on there.
  inFrameYours: 'That element is inside a frame on the page. Chord can read frames but can’t act inside them yet, so nothing was done. Ask the user to do it.',
  // The frame a ref is in loaded a new page since the snapshot (#351, Fable's N2: a frame that reloads itself).
  frameLoaded: 'The frame that element is in loaded a new page since the snapshot, so nothing was done. Call snapshot and use the refs it gives. If it’s refused the same way again, the frame keeps reloading: tell the user instead of trying again.',
  // The same, for a client whose find can't name a row by its words (the packaged assistant's, until its flat find ships).
  ambiguousPlain: 'The page redrew that element, and it has a look-alike (the same name, in the same place), so which one you meant can’t be told and nothing was done. Call snapshot and use the ref of the one you mean. If it’s refused the same way again, the page keeps redrawing them: tell the user instead of trying again.',
  covered: (what: string) => `${COVERED}${what}. Deal with it first, or call snapshot again.`,
  disabled: 'That element is disabled.',
  notEditable: 'That element doesn’t take text.',
  notSelect: 'That element isn’t a list of choices. Use click for it.',
  // Never the agent's words back (a choice that isn't on the page isn't quoted): the page's own options are in a snapshot.
  noChoice: 'That list has no such choice. Call snapshot for its choices.',
  twoChoices: 'That list has more than one choice by that name, so nothing was chosen. Ask the user to choose.',
  sensitive: 'That field is now a password, code or card field: the user fills it. Ask them to.',
  focusMoved: 'The page moved the focus away from that field, so nothing was typed. Call snapshot again.',
  // The focus went where Chord can't see (into a frame) while text or a key went in: some of it may have gone there.
  focusLost: 'The focus moved while that went in, so some of it may not have reached the field. Call snapshot and check it.',
  closed: 'Chord can’t see inside that element (it hides what’s in it from other scripts), so it doesn’t act on it. Ask the user to.',
  // S18 M2d: risky steps.
  // The owner's hand test (#112): what typing did is checked, and fields that aren't text are set, not typed into.
  notTyped: 'That field didn’t change, so the text didn’t go in. Call snapshot and check the field.',
  typedElsewhere: 'Another field changed while typing, so the text may have gone there instead. Nothing more was done: call snapshot and check the fields.',
  badValue: (type: string) => `A ${type} field takes a value like ${VALUE_EXAMPLE[type] ?? 'the page’s own format'}; nothing was put in it.`,
  stepDenied: 'The user said no to this step. Don’t try it another way; ask the user what to do.',
  // #360: Don't on a Send data card once the step's own input went in (the click happened; only its sends didn't).
  sendsDenied: 'The step went in, but the user said no to what the page then tried to send, so it wasn’t sent. Call snapshot to see the page, and don’t do the step again; ask the user what to do.',
  stepChanged: 'The page changed what that step would do while the card was up, so nothing was done. Call snapshot again.',
  sendsDropped: 'The user didn’t answer in time, so what the page was sending was dropped. Ask the user, then do that step again.',
  sendsTooMany: 'The page kept sending data to more sites, so Chord dropped the rest and stopped. Ask the user what to do.',
  // #143 (Neon's B4): navigate's card allowed after the page it held a send for had moved on.
  movedOn: 'The page moved on to another page while the card was up, so what it was sending was dropped.',
  // #143: an action on a tab whose last step's sends still wait on the user's card (that call answered at its deadline).
  sendsPending: 'What this tab sent after your last step still waits for the user on Chord’s card. Its outcome comes with your next result: wait a moment or do something else, then go on here.',
  unsecured: 'A frame on this page couldn’t be secured, so Chord won’t act here. Try another page, or ask the user.',
  // It can follow an input that ran (#143, round 2 of #266): never an invitation to do the step again unseen.
  // The typing guard can't be made sure of (#354): a document that rewrote itself (document.open()) with the page
  // listening on its window before Chord, or a guard that can't be armed. Nothing was typed or pressed.
  // Said the same before the field's click and after it (#368, Opus's S4): no text or key, either way.
  cantGuard: 'Chord can’t guard typing on this page (it rewrote itself, or listens to keys before Chord can), so no text or key went in. Ask the user to do it.',
  // #403, asked before anything's pressed, so nothing went in (never noCheck's *may have gone in*), #430's S2:
  // - no guard in the document at all (a top document that isn't http or https): no retry will find one;
  guardMissing: 'Chord can’t guard typing on this page, so nothing was typed or pressed. Ask the user to do it.',
  // - the guard didn't answer in time: one more try, then the user;
  guardUnanswered: 'The page’s typing guard didn’t answer, so nothing was typed or pressed. Try once more; if it’s refused the same way again, ask the user to do it.',
  // - an agent's tab whose frames couldn't be read for its guard per document (its DevTools busy: noCheck's hint).
  guardUnread: 'Chord couldn’t read this page’s frames to guard typing (is its DevTools window busy?), so nothing was typed or pressed. Try once more; if it’s refused the same way again, ask the user to do it.',
  // The same once the text went in, for the key after it (Enter, to submit: #368 round 2, Opus's S2).
  cantGuardAfterText: 'The text went in, but Chord can’t guard the key after it on this page now (it rewrote itself, or listens to keys before Chord can), so Enter wasn’t pressed. Call snapshot and check the field, then ask the user to submit it.',
  // #635 and #652's one rule: the user used a window of this page's group mid-step; the step stopped, the hold kept.
  usedWindow: 'The user used another window of this page, so this step stopped. The step may have gone in. Stop, and tell them what you did and what’s left.',
  // GHSA-282j: a frame of the page moved on in a way Chord couldn't follow while acting: stopped, the tab refused until
  // its page is loaded anew (frame-sends.ts' tripTab). The step may have gone in.
  frameLeft: 'A frame of this page moved on in a way Chord couldn’t follow, so Chord stopped acting here. The step may have gone in. Nothing more can be done on this site, in this tab or a new one, until the user reloads this tab or closes it: ask the user to.',
  noCheck: 'Chord couldn’t check that page right now (is its DevTools window busy?). The step may have gone in: call snapshot before you try it again.',
  // The tab's page crashed (#115 PR 2): an outside agent's own tab is never reloaded by Chord, so its own way first
  // (#336, Fable's S2: a new tab of the address, then this one closed, works at once), or the user's reload.
  crashed: 'That tab stopped working (its page crashed), so nothing was done. Open the address in a new tab and close this one, or ask the user to reload it.',
  // The same, once input went in (#336, Opus's B1): a page that crashes itself after a click on Buy may have bought.
  crashedAfter: 'That tab stopped working (its page crashed) during the step, so it may have gone in. Open the address in a new tab and close this one (or ask the user to reload it), then check before you try it again.',
  // A tab of the user's (the assistant's lease): Chord reloads a crashed tab itself, so no reload advice (#336, Fable's S4).
  crashedYours: 'The tab’s page crashed, so nothing was done. Call snapshot in a moment (Chord reloads it); if it’s still stopped, tell the user.',
  crashedAfterYours: 'The tab’s page crashed during the step, so it may have gone in: call snapshot before you try it again.',
  // An outside agent's tab, reached by a caller that can't open or close tabs (the assistant) (#336, Neon's NB3).
  crashedAgentTab: 'That tab stopped working (its page crashed), so nothing was done. Ask the user to reload it.',
  crashedAfterAgentTab: 'That tab stopped working (its page crashed) during the step, so it may have gone in. Ask the user to reload it, then check before you try it again.',
  file: 'That opens a file picker: agents never choose files. Ask the user to.',
  noMove: 'The page didn’t see the pointer arrive, so nothing was clicked. Call snapshot again, then try once more.',
  // #347 (B7): an element in a frame under a transform or a zoom (its own, a frame's, or a box's above them): where
  // the pointer would land can't be told, so it isn't placed.
  cantPoint: 'Chord can’t place the pointer there (that element, its frame or a box around them is transformed or zoomed), so nothing was done. If it was still moving (a panel sliding in), try once more in a moment; if it’s refused again, ask the user to do it.',
  sharedReadOnly: 'That tab is shared with you to read, not to act on. Ask the user if they want you to act in your own tab.',
  // S20 (#578): a shared tab the agent may act in, paused by your hand there; only the tab's own bar lifts it.
  sharedPaused: 'The user is using that tab, so you’re paused there. Wait until they let you continue.',
  siteDenied: (site: string) => `The user didn’t let you act on ${site}. Don’t act there again unless the user asks you to.`,
  noSite: 'Chord can’t act on this page (it isn’t a web page).',
  key: `press_key takes one of: ${PRESS_KEYS.join(', ')}. Put text in with type.`,
  text: `type takes text of at most ${TYPE_TEXT_MAX} characters.`,
  noBack: 'That tab has nowhere to go back to.',
  backMoved: 'That tab’s history changed while it waited to go back (it went somewhere else first), so it didn’t go back. Call snapshot to see where it is.',
  overtaken: 'That load was dropped before it started (stopped, or another load came first), so the tab didn’t go there. Call snapshot to see where it is.',
  notReady: 'The tab’s session wasn’t ready in time (its proxy or its ad blocking still starting), so nothing loaded. Try again.',
} as const;

/**
 * #143: a call answers by its deadline (an outside agent's CALL_WAIT_MS, under every client's own timeout) even while
 * a Send data card for what its step sent is still up. The step ran: the call says so, and that what it sent waits for
 * the user; the card stays up, and its outcome comes with the agent's next result (sendsLater).
 */
export const ACT_SENDS_WAITING = 'What the page is sending waits for the user on Chord’s card: don’t repeat this step. Its outcome comes with your next result.';

/** #143: why a step's sends, handed over past its call's deadline, went or didn't (HandedOver's one exit, settle). */
export type SendsWhy = 'allowed' | 'no' | 'no-answer' | 'took-over' | 'stopped' | 'moved-on' | 'closed' | 'ended' | 'too-many' | 'frame-gone' | 'unchecked';

/** Each reason a step's sends didn't go, in the past tense: what happened, never what to call next. */
const SENDS_WHY: Record<Exclude<SendsWhy, 'allowed'>, string> = {
  no: 'the user said no.',
  'no-answer': 'the user didn’t answer in time.',
  'took-over': 'the user took the tab.',
  stopped: 'the user pressed Stop.',
  'moved-on': 'the page moved on to another page first.',
  closed: 'the tab was closed.',
  ended: 'the agent’s session with Chord ended.',
  'too-many': 'the page kept sending to more sites, so Chord dropped the rest.',
  // #627 r2 (Opus's S): a frame of the page went or moved on with what it sent held (control/frame-sends.ts).
  'frame-gone': 'a frame of the page went away or moved on first, so it wasn’t sent.',
  unchecked: 'Chord couldn’t check it.',
};

/**
 * #143: one step's sends, settled after its call answered, for the agent's next result. Inside the untrusted envelope
 * (toolResult): `step` is the page's own words (`Clicked “Dark mode”`). `went`: all of it (the user allowed it), some
 * (allowed, then a later card wasn't), or none.
 */
export interface SendsLater {
  tab_id: string;
  tool: string;
  step: string;
  went: 'all' | 'some' | 'none';
  why: string;
}

/** The entry for a step's settled sends: `allowed` only when every card was allowed. */
export function sendsLater(tab: string, tool: string, step: string, why: SendsWhy, someAllowed: boolean): SendsLater {
  if (why === 'allowed') return { tab_id: tab, tool, step, went: 'all', why: 'The step ran, and what it sent went: the user allowed it.' };
  const went = someAllowed ? 'some' : 'none';
  return { tab_id: tab, tool, step, went, why: `The step ran; ${went === 'some' ? 'some of what it sent went, the rest didn’t' : 'what it sent didn’t go'}: ${SENDS_WHY[why]}` };
}
