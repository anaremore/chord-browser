/**
 * The two ways out of a chat to a cloud app, and no third (docs/decisions/S23-local-or-cloud). Claude Code and Codex run on
 * this computer and send what they're given to their makers, so what they're given is made here and nowhere else:
 * `toCloud()` makes the only type their sessions' `send` takes, and `resultForCloud()` the only one their `onTool` may answer.
 *
 * Neither reads a setting: what was ticked and which sites are kept on this computer come as arguments. (S23 slice 1a: there's
 * no card yet, and no kept site, so what's ticked is what always went, core's `everyTurn`.)
 */
import { appOf, forCloud, marks, marksOf, resultMayGo, toolResult, userTurnText, withApp, type AssistantApp, type AssistantCli, type AssistantFrom, type AssistantGiven, type AssistantMessage, type AssistantThread } from '@chord/core';
import type { ToolOutput } from '../control/scope';
import type { SessionImage } from './adapter';

let message: (text: string, images: readonly SessionImage[]) => CloudMessage;
let result: (out: ToolOutput) => CloudResult;

/**
 * What a cloud app is given as a message. Only this file can make one: its private fields keep a plain object, or a spread copy with
 * other words, from having its type. What gets round the types (a cast, `Object.assign`) ends at `read`, the only way a session takes
 * it: there's nothing in it for an object that wasn't made here.
 */
export class CloudMessage {
  readonly #text: string;
  readonly #images: readonly SessionImage[];
  private constructor(text: string, images: readonly SessionImage[]) {
    this.#text = text;
    this.#images = images;
  }
  get text(): string {
    return this.#text;
  }
  get images(): readonly SessionImage[] {
    return this.#images;
  }
  static read(m: CloudMessage): { text: string; images: readonly SessionImage[] } {
    return { text: m.#text, images: m.#images };
  }
  static {
    message = (text, images) => new CloudMessage(text, images);
  }
}

/** What a cloud app is given as a tool's answer. Only this file can make one, as above. */
export class CloudResult {
  readonly #out: Pick<ToolOutput, 'text' | 'image'> & { isError: boolean };
  private constructor(out: ToolOutput) {
    this.#out = { ...(out.text === undefined ? {} : { text: out.text }), ...(out.image ? { image: out.image } : {}), isError: out.isError ?? false };
  }
  get text(): string | undefined {
    return this.#out.text;
  }
  get image(): ToolOutput['image'] {
    return this.#out.image;
  }
  get isError(): boolean {
    return this.#out.isError;
  }
  static read(r: CloudResult): Pick<ToolOutput, 'text' | 'image'> & { isError: boolean } {
    return r.#out;
  }
  static {
    result = (out) => new CloudResult(out);
  }
}

/** What a message to a cloud app changes in the chat, saved as one before the text goes. */
export interface Given {
  thread: AssistantThread;
  messages: AssistantMessage[];
}

export interface ToCloud {
  app: AssistantCli;
  thread: AssistantThread;
  /** The message, as the person sent it, and its images. */
  request: AssistantMessage;
  images: readonly SessionImage[];
  /** The chat before it. */
  earlier: readonly AssistantMessage[];
  /** The earlier items that may go, and the pages ('every': as between two cloud apps, where nobody is asked). */
  ticked: ReadonlySet<string>;
  pages: 'every' | readonly string[];
  kept: readonly string[];
  now: number;
  /** Saved, or it throws: then nothing goes. */
  save(given: Given): Promise<void>;
}

/**
 * A chat's message for a cloud app: with the earlier items that were ticked, cleaned and marked as untrusted data. Where it
 * goes is written down first: on each item, and that something has left the chat. Null: it may not go there.
 */
export async function toCloud(what: ToCloud): Promise<CloudMessage | null> {
  const { app, thread, request, earlier, now } = what;
  const others = (thread.apps ?? []).filter((a) => a.app !== app);
  const going = forCloud({ request, earlier, row: appOf(thread, app), others, ticked: what.ticked, pages: what.pages, kept: what.kept });
  if (!going || request.body.role !== 'user') return null;
  const given = (m: AssistantMessage, as: AssistantGiven): AssistantMessage => {
    const { sent } = marksOf(m);
    // What isn't known about where it went before stays so.
    return { ...m, body: { ...m.body, ...marks({ sent: sent === 'unknown' ? sent : [...sent.filter((g) => g.app !== app || Boolean(g.request) !== Boolean(as.request)), as] }) } as AssistantMessage['body'] };
  };
  const { left: _left, ...rest } = thread;
  await what.save({
    thread: { ...rest, apps: withApp(thread.apps, going.row) },
    messages: [...earlier.filter((m) => going.given.has(m.id)).map((m) => given(m, { app, at: now })), given(request, { app, at: now, request: true })],
  });
  return message(going.text + userTurnText(request.body.text, going.attachments), what.images);
}

/** A request with no chat (Effects' patches): Chord's own wording and what the person typed in its card. `from`: the page it's about. */
export function requestForCloud(text: string, from: AssistantFrom, kept: readonly string[]): CloudMessage | null {
  return resultMayGo(from, kept, []) ? message(text, []) : null;
}

/** What an app is told instead of a result that may not go to it: never which page, nor why this one. */
export const WITHHELD: ToolOutput = { text: toolResult({ refused: 'That isn’t available in this chat. Carry on without it.' }, false), isError: true, from: [] };

/** A tool's answer for a cloud app: dropped whole when any address behind it is kept on this computer or held from that app, or may be. */
export const resultForCloud = (out: ToolOutput, kept: readonly string[], held: AssistantApp['held']): CloudResult => result(resultMayGo(out.from ?? 'unknown', kept, held) ? out : WITHHELD);
