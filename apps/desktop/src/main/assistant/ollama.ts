/**
 * A model running on this computer, through Ollama's own API
 * (docs/decisions/S21-local-model). There's no CLI and no process to start:
 * the user's Ollama is already listening on this computer, and Chord runs the
 * tool loop itself. Every tool call still goes through `onTool`, so the chat's
 * scope, approval cards and refusals are the ones Claude Code and Codex get.
 *
 * Nothing here may leave the computer. Requests go only to a loopback address,
 * and redirects aren't followed. Ollama can pass a model on to its cloud, or to
 * another computer's Ollama, so before every message Chord makes sure the model
 * is one whose weights are here (`here`), and then asks for it by a name that
 * Ollama itself refuses for any other (`:local`).
 */
import { request as httpRequest, type IncomingMessage } from 'node:http';
import { afterPage, afterTabs, asksAboutTabs, ASSISTANT_MODEL_MAX, ASSISTANT_READ_MAX, attachedRef, attachedRefs, earlierPart, LOCAL_PAGE_MAX, LOCAL_TOOLS, localInstructions, namesCloud, plantedText, plantedWith, restOfPage, restOfSelection, withoutLinks, type AssistantToolSpec } from '@chord/core';
import type { AssistantSession, ProviderError, SessionEvents, SessionImage, ToolOutput } from './adapter';

/** Where Ollama listens unless it's told otherwise. */
const OLLAMA_URL = 'http://127.0.0.1:11434';

/**
 * Where the user's Ollama listens: its own OLLAMA_HOST, read as Ollama reads it (an address, a port, or both), when
 * that's on this computer. One set to listen on every address is asked on this computer's own; one elsewhere on the
 * network isn't local, so the usual address is tried instead.
 */
export function ollamaUrl(host: string | undefined): string {
  const set = (host ?? '').trim().replace(/^http:\/\//i, '').replace(/\/+$/, '');
  const m = /^(\[[0-9a-f:]+\]|[^:]*)(?::(\d{1,5}))?$/i.exec(set);
  if (!set || !m) return OLLAMA_URL;
  const name = !m[1] || m[1] === '0.0.0.0' || m[1] === '[::]' ? '127.0.0.1' : m[1];
  const url = `http://${name}:${m[2] ?? '11434'}`;
  return loopback(url) ? url : OLLAMA_URL;
}

/** The context a chat asks for: room for the instructions, a long page and a reply. */
const LOCAL_CONTEXT = 32_768;
/** The longest reply, in tokens, what it thinks first included. */
const REPLY_TOKENS = 3072;
/** How often what fits of a request is looked for. Then it's the longest that did, or the least there can be. */
const FIT_TRIES = 8;
/** The tokens of a picture, which its bytes say nothing of: more than most models have for one. `fit` takes it for a text with as many bytes. */
const PICTURE = 4_096;
/** An Ollama that drops the start of what's too long in silence counts what's left: its context, or a few tokens less. */
const ABOUT = 8;
/** What had to go leaves this much of the room for what's said next, so the next message doesn't have more go again. */
const SPARE = 0.05;
/** How many further parts of a long page a model may read for one answer. A page can be endless, and the model does as it's told. */
const PARTS_MAX = 3;
/** Steps (a read, a search) in one reply before it has to end. */
const MAX_STEPS = 8;
/** Calls in a row that Chord couldn't understand before the reply ends. */
const MAX_BAD_CALLS = 2;
/** Nothing at all for this long, once it has started to write, means Ollama is stuck. Before its first word, `LOAD_MS`. */
const SILENT_MS = 180_000;
const QUICK_MS = 5_000;
/** Ollama's own list of what's loaded, asked before each message: it answers at once, or the message goes without it. */
const LOADED_MS = 1_000;
/** A big model from a slow disk can take minutes. */
const LOAD_MS = 600_000;
/** A load done before this never shows: nothing flickers when Ollama had it after all. */
const LOAD_SHOWN_MS = 300;
/** The most Chord takes of one answer, thinking included (its tokens allow about a third), of one line of it, and of any other reply. */
const REPLY_MAX = 60_000;
const LINE_MAX = 1_000_000;
const BODY_MAX = 16_000_000;
/** Tool calls in one step. */
const CALLS_MAX = 16;
/** How long reading an answer may keep main busy before anything else gets a turn. */
const BUSY_MS = 8;

export interface OllamaToolCall {
  function: { name: string; arguments: Record<string, unknown> };
}

export interface OllamaMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string;
  thinking?: string;
  images?: string[];
  tool_calls?: OllamaToolCall[];
  tool_name?: string;
  /** Chord gave it this page itself (an attached tab): gives way as a tool's result does. Never sent. */
  page?: true;
  /** Chord's own words to the model, in the user's place: not what's being asked. Never sent. */
  note?: true;
}

/** What went wrong with Ollama; `detail` is Ollama's own words. */
export class OllamaError extends Error {
  constructor(
    readonly kind: 'not-running' | 'model-missing' | 'cloud' | 'sent' | 'memory' | 'too-long' | 'no-chat' | 'other',
    readonly detail = '',
    /** Too long: how many tokens that was, by Ollama's own count. 0: it didn't say. */
    readonly tokens = 0,
  ) {
    super(detail || kind);
  }
}

function ollamaErrorCopy(error: OllamaError, model: string): ProviderError {
  const message = {
    'not-running': "Ollama isn't running on this computer. Start it, then try again.",
    'model-missing': `Ollama doesn't have ${model} any more. Pick another model, or get it again with \`ollama pull ${model}\`.`,
    cloud: `${model} doesn't run on this computer, so Chord didn't send it anything. Pick a model that runs here.`,
    // Only if Ollama gave no sign of it before: what was asked is gone, and that's said.
    sent: `${model} answered from another computer, so your message has left this one. Chord stopped it. Pick another model.`,
    memory: `There isn't enough free memory to run ${model}. Close something that uses the graphics card, or pick a smaller model.`,
    'too-long': `That's more than ${model} can read at once. Start a new chat, or ask about one part of the page.`,
    'no-chat': `${model} isn't a model you can chat with. Pick another one.`,
    other: error.detail ? `Ollama couldn't answer: ${error.detail.replaceAll(`${model}:local`, model).slice(0, 300)}` : "Ollama couldn't answer. Try again.",
  }[error.kind];
  return { kind: error.kind === 'model-missing' || error.kind === 'no-chat' || error.kind === 'cloud' || error.kind === 'sent' ? 'model' : 'other', message };
}

/** Ollama's answer to a failed request → what went wrong. Its errors are a sentence in `error`, with no code. */
export function ollamaError(status: number, text: string): OllamaError {
  // "request (45046 tokens) exceeds the available context size (32768 tokens)": the larger one is the request's. Other versions say it otherwise, or without numbers.
  if (/exceed.*context|context (length|window|size)|prompt is too long|input.*too long/i.test(text)) return new OllamaError('too-long', text, Math.max(0, ...[...text.matchAll(/\b\d{4,9}\b/g)].map(Number)));
  if (/more system memory|out of memory|insufficient memory|unable to allocate|cudaMalloc|failed to allocate|memory layout|runner process has terminated/i.test(text)) return new OllamaError('memory', text);
  if (/does not support (chat|generate)/i.test(text)) return new OllamaError('no-chat', text);
  if (status === 404 || /model .*not found/i.test(text)) return new OllamaError('model-missing', text);
  return new OllamaError('other', text);
}

/** Only this computer: an address that isn't loopback is never used. */
export function loopback(base: string): URL | null {
  try {
    const url = new URL(base);
    return url.protocol === 'http:' && /^(127(\.\d{1,3}){3}|localhost|\[::1\])$/.test(url.hostname) ? url : null;
  } catch {
    return null;
  }
}

/** Ollama quit, crashed or sent half a line: in plain words, never the socket's or the parser's. */
const STOPPED = 'it stopped before it answered. Try again.';
const STOPPED_MIDWAY = 'it stopped in the middle of the reply. Try again.';

/** One request to Ollama. Resolves with the response once its headers are in and it isn't an error. */
function call(base: string, method: 'GET' | 'POST', path: string, body: unknown, timeout: number, signal?: AbortSignal): Promise<IncomingMessage> {
  const url = loopback(base);
  if (!url) return Promise.reject(new OllamaError('other', 'Chord only uses Ollama on this computer.'));
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : Buffer.from(JSON.stringify(body));
    const req = httpRequest(
      {
        // `localhost` as Ollama binds it: the IPv4 loopback, never what a hosts file says.
        host: url.hostname === 'localhost' ? '127.0.0.1' : url.hostname.replace(/^\[|\]$/g, ''),
        port: url.port || 80,
        path,
        method,
        // A connection of its own, and what keeps a proxy out: with NODE_USE_ENV_PROXY (and HTTP_PROXY) set, Node's shared
        // agent sends this to the proxy too, loopback or not.
        agent: false,
        headers: payload ? { 'content-type': 'application/json', 'content-length': payload.length } : {},
        ...(signal ? { signal } : {}),
      },
      (res) => {
        const status = res.statusCode ?? 0;
        if (status === 200) return resolve(res);
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (d: string) => (text = (text + d).slice(0, 4000)));
        res.on('error', () => reject(ollamaError(status, text)));
        res.on('end', () => {
          try {
            text = String((JSON.parse(text) as { error?: unknown }).error ?? text);
          } catch {
            // Not JSON: as it is.
          }
          reject(ollamaError(status, text));
        });
      },
    );
    req.setTimeout(timeout, () => req.destroy(new OllamaError('other', 'it stopped responding.')));
    req.on('error', (error: NodeJS.ErrnoException) => reject(error instanceof OllamaError ? error : error.code === 'ECONNREFUSED' ? new OllamaError('not-running') : new OllamaError('other', signal?.aborted ? error.message : STOPPED)));
    req.end(payload);
  });
}

async function json(base: string, method: 'GET' | 'POST', path: string, body?: unknown, timeout = QUICK_MS, signal?: AbortSignal): Promise<Record<string, unknown>> {
  const res = await call(base, method, path, body, timeout, signal);
  let text = '';
  res.setEncoding('utf8');
  try {
    for await (const chunk of res) {
      text += chunk as string;
      if (text.length > BODY_MAX) throw new OllamaError('other', 'it sent more than Chord reads.');
    }
    const answer = JSON.parse(text) as unknown;
    if (answer && typeof answer === 'object') return answer as Record<string, unknown>;
  } catch (error) {
    if (signal?.aborted || error instanceof OllamaError) throw error;
  }
  throw new OllamaError('other', STOPPED);
}

/** An answer's lines as they come: never one longer than `LINE_MAX`, and main gets a turn between them. */
async function* linesOf(res: IncomingMessage): AsyncGenerator<string> {
  let rest = '';
  let since = performance.now();
  res.setEncoding('utf8');
  for await (const chunk of res) {
    rest += chunk as string;
    let from = 0;
    for (let at = rest.indexOf('\n'); at >= 0; at = rest.indexOf('\n', from)) {
      yield rest.slice(from, at);
      from = at + 1;
      if (performance.now() - since > BUSY_MS) {
        await new Promise((next) => setImmediate(next));
        since = performance.now();
      }
    }
    rest = rest.slice(from);
    if (rest.length > LINE_MAX) throw new OllamaError('other', 'it sent more than Chord reads.');
  }
  if (rest) yield rest;
}

/** A model as Ollama lists it, if it runs on this computer. */
export interface LocalModel {
  name: string;
  bytes: number;
}

/** A model Ollama passes on, to its cloud or another computer: it says where, whatever the model's name is here. */
const isRemote = (m: Record<string, unknown>): boolean => Boolean(m['remote_host'] || m['remote_model']);

/**
 * No model you can chat with is this small. One Ollama passes on is a few hundred bytes here, its weights being
 * elsewhere: so a model counts as here by what's on the disk, not only by Ollama not saying otherwise.
 */
const WEIGHTS_MIN = 1_000_000;

/** A model from Ollama's list that surely runs on this computer. */
const isHere = (m: Record<string, unknown>, name: string): boolean => !isRemote(m) && !namesCloud(name) && Number(m['size']) >= WEIGHTS_MIN;

/** Ollama reads `:local` at a name's end as "only if it's on this computer" (below), so it can't ask for a model tagged that. */
const takenTag = (name: string): boolean => /:\s*local\s*$/i.test(name);

async function listed(base: string, signal?: AbortSignal): Promise<Record<string, unknown>[]> {
  const tags = await json(base, 'GET', '/api/tags', undefined, QUICK_MS, signal);
  return Array.isArray(tags['models']) ? (tags['models'] as Record<string, unknown>[]) : [];
}

/**
 * Whether this Ollama knows `name:local`, as it has since 0.18: it then refuses one it would pass on, at the very
 * request that has your words in it. A version it can't read counts as new: if it isn't, the request fails.
 */
async function knowsLocal(base: string, signal?: AbortSignal): Promise<boolean> {
  const v = /^(\d+)\.(\d+)\./.exec(String((await json(base, 'GET', '/api/version', undefined, QUICK_MS, signal))['version'] ?? ''));
  // 0.0.0 is one built from source.
  return !v || Number(v[1]) > 0 || Number(v[2]) >= 18 || Number(v[2]) === 0;
}

/**
 * What to call a model in a request, once it's sure that it runs on this computer; anything else is refused. Asked
 * before every message, since a name can be given to another model at any time.
 */
async function here(base: string, model: string, signal?: AbortSignal): Promise<string> {
  // By name alone Ollama would ask its cloud, for one it has never seen too: so not even asked about.
  if (namesCloud(model)) throw new OllamaError('cloud');
  const found = (await listed(base, signal)).find((m) => m['name'] === model);
  if (!found || takenTag(model)) throw new OllamaError('model-missing');
  if (!isHere(found, model)) throw new OllamaError('cloud');
  return (await knowsLocal(base, signal)) ? `${model}:local` : model;
}

/** A model that only turns text into numbers (for search): its abilities say so, or with an older Ollama its family. */
const isChat = (m: Record<string, unknown>): boolean => {
  const can = m['capabilities'];
  if (Array.isArray(can) && can.length > 0) return can.includes('completion');
  return !/bert|embed/i.test(String((m['details'] as { family?: unknown } | undefined)?.family ?? ''));
};

/** The chat models that run on this computer, the newest first as Ollama lists them, or null when it isn't answering. */
export async function localModels(base = OLLAMA_URL): Promise<LocalModel[] | null> {
  try {
    const out: LocalModel[] = [];
    for (const m of await listed(base)) {
      const name = typeof m['name'] === 'string' ? m['name'] : '';
      if (!name || name.length > ASSISTANT_MODEL_MAX || takenTag(name) || !isHere(m, name) || !isChat(m)) continue;
      out.push({ name, bytes: Number(m['size']) });
    }
    return out;
  } catch {
    return null;
  }
}

/**
 * Whether the model is in memory with this context size (with another, Ollama loads it again). Null when Ollama can't
 * say: it doesn't answer, or is too old to give the size.
 */
export async function isLoaded(base: string, model: string, context: number, signal?: AbortSignal): Promise<boolean | null> {
  try {
    const ps = await json(base, 'GET', '/api/ps', undefined, LOADED_MS, signal);
    if (!Array.isArray(ps['models'])) return null;
    const here = (ps['models'] as Record<string, unknown>[]).find((m) => String(m['name'] ?? '').toLowerCase() === model.toLowerCase());
    if (!here) return false;
    return typeof here['context_length'] === 'number' ? here['context_length'] === context : null;
  } catch {
    return null;
  }
}

/* ---------- Tool calls ---------- */

/**
 * Why a call can't be run, for the model to fix, or null. The schemas are
 * Chord's own (control-tools.ts), so only what they use is checked. The tools
 * check their arguments again: this is so a small model gets a plain reason.
 */
export function badCall(tools: readonly AssistantToolSpec[], name: string, args: unknown): string | null {
  const tool = tools.find((t) => t.name === name);
  if (!tool) return `There's no tool called ${name.slice(0, 60)}. The tools are: ${tools.map((t) => t.name).join(', ')}.`;
  if (!args || typeof args !== 'object' || Array.isArray(args)) return 'The arguments have to be a JSON object.';
  const schema = tool.inputSchema as { properties?: Record<string, { type?: string }>; required?: string[] };
  const given = args as Record<string, unknown>;
  for (const key of schema.required ?? []) if (given[key] === undefined) return `${name} needs ${key}.`;
  for (const [key, value] of Object.entries(given)) {
    if (!schema.properties?.[key]) return `${name} doesn't take ${key.slice(0, 60)}.`;
    const want = schema.properties[key].type;
    const ok = want === undefined || (want === 'integer' ? Number.isInteger(value) : want === 'array' ? Array.isArray(value) : typeof value === want);
    if (!ok) return `${name}'s ${key} has to be ${want === 'integer' ? 'a whole number' : `${want === 'array' ? 'an' : 'a'} ${want}`}.`;
  }
  return null;
}

/**
 * Text that's a tool call written out instead of made (small models do this):
 * held back while it might be one, so it never shows in the chat.
 */
export function looksLikeCall(text: string): boolean {
  const t = text.trimStart();
  if (!t) return false;
  return ['<tool_call', '<function', '<|tool', '{"name"', '{"function"', '{"tool', '```json\n{"name"', '[{"name"'].some((start) => t.startsWith(start) || start.startsWith(t));
}

/** Text that was held back to its end: a tool call written out, or an answer that only starts like one (a person's JSON). */
export function isWrittenCall(text: string): boolean {
  const t = text.trimStart();
  if (/^<(tool_call|function|\|tool)/.test(t)) return true;
  const start = t.slice(0, 600);
  return /"(arguments|parameters)"\s*:/.test(start) || /"(name|function|tool|tool_name)"\s*:\s*"(list_tabs|read_tab|read_selection)"/.test(start);
}

/** Arguments a model gets nearly right: a number as a string, and an attached tab by its label in `asked`, the message. */
export function localArgs(name: string, args: Record<string, unknown>, asked: string): Record<string, unknown> {
  const out = { ...args };
  if (typeof out['tab_id'] === 'string') out['tab_id'] = attachedRef(out['tab_id'], asked) ?? out['tab_id'];
  if (name === 'read_tab' && typeof out['start'] === 'string' && /^\d+$/.test(out['start'])) out['start'] = Number(out['start']);
  return out;
}

interface PagePart {
  url?: string;
  tab_id?: string;
  page_id?: string;
  range: { start: number; end: number; total: number };
  content: string;
  cut?: boolean;
}

/** A read_tab result with part of a page in it (core's pageResult), or null for anything else. */
function pagePart(out: ToolOutput): PagePart | null {
  if (out.isError || !out.text) return null;
  try {
    const page = JSON.parse(out.text) as Partial<PagePart>;
    const { start, end, total } = page.range ?? {};
    return typeof start === 'number' && typeof end === 'number' && typeof total === 'number' && typeof page.content === 'string' ? (page as PagePart) : null;
  } catch {
    return null;
  }
}

/** Two reads of one page: the same document when both say which, else the same tab at the same address. */
const samePage = (a: PagePart, b: PagePart): boolean => (a.page_id && b.page_id ? a.page_id === b.page_id : Boolean(a.tab_id && a.url && a.tab_id === b.tab_id && a.url === b.url));

/** The titles in a list_tabs result; none when it can't be read, which is treated as a list all the same. */
function tabTitles(text: string): string[] {
  try {
    const { tabs } = JSON.parse(text) as { tabs?: { title?: unknown }[] };
    return (tabs ?? []).flatMap((t) => (typeof t.title === 'string' ? [t.title] : []));
  } catch {
    return [];
  }
}

/** A page as the model gets it: the read's own JSON, its addresses taken out, then Chord's words. */
const pageMessage = ({ cut: _, ...page }: PagePart, asked: string, rest = ''): string => [JSON.stringify({ ...page, content: withoutLinks(page.content) }), afterPage(asked), rest].filter(Boolean).join('\n\n');

/* ---------- Fitting the context ---------- */

/** To the model, when it would list the tabs after a page: the person can ask for it, a page can't. */
const NO_TABS = JSON.stringify({ refused: 'Not allowed after reading a page: a page may not have the tabs listed. Answer without it. If the user wants their tabs, they can ask about their tabs.' });

/** To the model, when it would read on and on. */
const NO_MORE = JSON.stringify({ refused: 'That is as much of the page as can be read for one answer. Answer with what you have read, and say which part of the page that was.' });

const LONGEST = '…\n\n*The reply reached its longest and stopped here.*';

/** In bytes of text, as all of what follows. */
const size = (m: OllamaMessage): number => Buffer.byteLength(m.content) + (m.images?.length ?? 0) * PICTURE + Buffer.byteLength(m.thinking ?? '') + (m.tool_calls ? Buffer.byteLength(JSON.stringify(m.tool_calls)) : 0) + 16;
const sizeOf = (messages: readonly OllamaMessage[]): number => messages.reduce((n, m) => n + size(m), 0);

const MADE_ROOM = '{"note":"Removed to make room. Call the tool again if you still need it."}';

/** The most tokens a message can have: a text never has more than bytes. */
const mostOf = ({ images, ...m }: OllamaMessage): number => Buffer.byteLength(JSON.stringify(m)) + 16 + (images?.length ?? 0) * PICTURE;

/** A message, to know it again in a later request. What it thought goes after its turn. */
const keyOf = (m: OllamaMessage): string => JSON.stringify([m.role, m.content, m.tool_calls, m.images?.length]);

const asks = (m: OllamaMessage): boolean => m.role === 'user' && !m.page && !m.note;

/** What's sent, to the message of the chat that each is of. */
const isOf = new WeakMap<OllamaMessage, OllamaMessage>();

const copyOf = (m: OllamaMessage, content = m.content): OllamaMessage => {
  const copy = { ...m, content };
  isOf.set(copy, m);
  return copy;
};

/**
 * The messages in `budget` bytes, as far as that goes, when Ollama has said that they're too long. These give way, in this order:
 * 1. messages that were never answered: one that was stopped, or was itself too long;
 * 2. older results, the oldest first, but none of this question's while they may all still go whole (`others`);
 * 3. the turns before the one `page` is in, the oldest first, and that's all while the page may still go `whole`; then (with `others`
 *    no longer) the `earlier` parts of the same page this question read, from their ends and the last read first, as far as they have to;
 * 4. the oldest turns, while those before the last exchange have more than a quarter of the room, and then the end of the page:
 *    `part` gives what's sent of it in so many;
 * 5. a page from an earlier turn altogether, and the other turns, the last one last. Of this turn's page `part` gives at least its least.
 * The instructions, and what this turn asked and was told, always stay.
 */
export function fit(
  messages: readonly OllamaMessage[],
  budget: number,
  {
    page,
    part,
    whole = false,
    others = false,
    earlier = [],
  }: {
    page?: OllamaMessage | undefined;
    part?: (room: number, least: boolean) => string | null;
    whole?: boolean;
    others?: boolean;
    /** Parts of `page`'s page that this question read before it (#886), each with what's sent of it in so many bytes, or null. */
    earlier?: readonly { message: OllamaMessage; part: (room: number) => string | null }[];
  } = {},
): OllamaMessage[] {
  const kept = messages.map((m) => copyOf(m));
  const first = kept[0]?.role === 'system' ? 1 : 0;
  const now = Math.max(first, kept.findLastIndex(asks));
  let over = sizeOf(kept) - budget;
  // Whole turns: from one message of the user's to the next.
  let turns: OllamaMessage[][] = [];
  for (const m of kept.slice(first, now)) {
    if (asks(m) || turns.length === 0) turns.push([m]);
    else turns.at(-1)!.push(m);
  }
  /** The oldest of these, till `most` bytes of them are left. */
  const drop = (from: readonly OllamaMessage[][], most = 0): void => {
    let talk = sizeOf(from.flat());
    if (over <= 0) return;
    for (const t of from) {
      if (over <= (t === from.at(-1) ? 0 : -budget * SPARE) || talk <= most) return;
      talk -= sizeOf(t);
      over -= sizeOf(t);
      turns = turns.filter((other) => other !== t);
    }
  };
  drop(turns.filter((t) => !t.some((m) => m.role === 'assistant')));
  const results = kept.filter((m) => m.role === 'tool' || m.page);
  const newest = (page && kept[messages.indexOf(page)]) ?? results.at(-1);
  const say = (m: OllamaMessage, content: string): void => {
    over -= Buffer.byteLength(m.content) - Buffer.byteLength(content);
    m.content = content;
  };
  const makeRoom = (m: OllamaMessage): void => {
    if (Buffer.byteLength(m.content) > Buffer.byteLength(MADE_ROOM)) say(m, MADE_ROOM);
  };
  // This question's earlier parts of the same page: while the page goes whole they give way after the older turns, and only from their ends.
  const parts = earlier.flatMap(({ message, part: less }) => {
    const m = kept[messages.indexOf(message)];
    return m && m !== newest && kept.indexOf(m) > now ? [{ m, less }] : [];
  });
  const isPart = (m: OllamaMessage): boolean => parts.some((p) => p.m === m);
  for (const m of results) {
    // (What came after the newest is only Chord's own words.)
    if (over <= 0 || m === newest) break;
    // What else this question read stays as well, while it may (`others`): older turns go first.
    if (!(whole && (others || isPart(m)) && kept.indexOf(m) > now)) makeRoom(m);
  }
  const about = turns.findIndex((t) => newest && t.includes(newest));
  const before = about < 0 ? turns : turns.slice(0, about);
  if (whole) {
    drop(before);
    if (!others)
      for (const { m, less } of parts.toReversed()) {
        if (over <= 0) break;
        const shorter = less(Buffer.byteLength(m.content) - over - budget * SPARE);
        if (shorter !== null && Buffer.byteLength(shorter) < Buffer.byteLength(m.content)) say(m, shorter);
        else makeRoom(m);
      }
  } else {
    const old = about >= 0;
    const shorten = (least: boolean): void => {
      if (!newest) return;
      const less = page && part ? part(Buffer.byteLength(newest.content) - over - budget * SPARE, least) : null;
      if (less !== null) say(newest, less);
      else if (old) makeRoom(newest);
    };
    const its = turns[about];
    drop(turns.slice(0, -1).filter((t) => t !== its), budget / 4);
    if (over > 0) shorten(false);
    if (over > 0) {
      drop(turns.slice(0, -1));
      if (!old) shorten(true);
    }
    if (over > 0) {
      // The last exchange goes when it doesn't fit beside the least of the page, which then has its room.
      drop(turns);
      if (!old) shorten(true);
    }
  }
  return [...kept.slice(0, first), ...turns.flat(), ...kept.slice(now)];
}

/** A page a chat has: as it was read, and how it's said to the model. */
interface PageRead {
  page: PagePart;
  says: (page: PagePart) => string;
  /** A read of the page itself (not a selection): how it's said once it was read on from and has to be shorter (#886). */
  before?: (page: PagePart) => string;
  /** The model may read on with read_tab. */
  more?: boolean;
}

/** Where a text may be cut: never in half of a character that's two. */
const atChar = (text: string, at: number): number => (at > 0 && /[\ud800-\udbff]/.test(text[at - 1] ?? '') ? at - 1 : at);

/** A heading as a page's text has it (extract.ts): `#` to `######` at the start of a line. */
const HEADING = /^#{1,6}[ \t]+\S/gm;

/** A text's sections: what's before its first heading, then each heading with what follows it. `body` is where its line ends. */
interface Section {
  from: number;
  body: number;
  to: number;
}

/** Null with fewer than two headings, or nothing under them to cut. */
function sectionsOf(text: string): Section[] | null {
  const starts = [...text.matchAll(HEADING)].map((m) => m.index);
  if (starts.length < 2) return null;
  const out: Section[] = starts[0]! > 0 ? [{ from: 0, body: 0, to: starts[0]! }] : [];
  starts.forEach((from, n) => {
    const to = starts[n + 1] ?? text.length;
    const line = text.indexOf('\n', from);
    out.push({ from, body: line < 0 || line >= to ? to : line + 1, to });
  });
  return out.some((x) => x.to > x.body) ? out : null;
}

/**
 * A page cut to its outline (#886): every heading, in order, with the same share of what each section says after it, from its
 * start. Where something is left out it says how much, and (`more`) where in the page to read it: `start` is the place in the
 * whole page, as read_tab takes it. `share` is how many characters of the bodies are kept, of `sections`' all.
 */
function outlineOf(page: { tab_id?: string; content: string; range: { start: number } }, sections: readonly Section[], share: number, more: boolean): { text: string; kept: number } {
  const text = page.content;
  const all = sections.reduce((n, x) => n + x.to - x.body, 0);
  let out = '';
  let kept = 0;
  for (const x of sections) {
    let end = atChar(text, x.body + Math.floor(((x.to - x.body) * share) / Math.max(1, all)));
    const omitted = x.to - end;
    const mark = more ? `\n[… ${omitted} characters omitted — call read_tab with tab_id ${page.tab_id ?? 't1'} and start: ${page.range.start + end} …]\n` : `\n[… ${omitted} characters omitted …]\n`;
    // Never a mark that's longer than what it stands for.
    if (mark.length >= omitted) end = x.to;
    out += text.slice(x.from, end) + (end < x.to ? mark : '');
    kept += end - x.from;
  }
  return { text: out, kept };
}

/**
 * What's sent of a page in `room` bytes. Null when that's less than `shortest` characters of it, or just that much for `least`.
 * A page with headings keeps all of them, with as much of each section as fits; any other keeps its start (#886).
 */
export function partOf({ page, says }: { page: PagePart; says: (page: PagePart) => string }, shortest: number, room: number, least: boolean, more = false): string | null {
  const sections = sectionsOf(page.content);
  if (sections) {
    const all = sections.reduce((n, x) => n + x.to - x.body, 0);
    const outline = (share: number): { sent: string; kept: number } => {
      const { text, kept } = outlineOf(page, sections, share, more);
      return { sent: says({ ...page, content: text, ...(kept < page.content.length ? { cut: true } : {}) }), kept };
    };
    const fits = (share: number): boolean => Buffer.byteLength(outline(share).sent) <= room;
    if (fits(0)) {
      let [from, to] = [0, all];
      if (fits(to)) from = to;
      while (to - from > 50) {
        const middle = Math.ceil((from + to) / 2);
        if (fits(middle)) from = middle;
        else to = middle - 1;
      }
      const best = outline(from);
      if (best.kept >= shortest) return best.sent;
    }
  }
  const cut = (length: number): string => {
    const end = atChar(page.content, length);
    return says({ ...page, content: page.content.slice(0, end), range: { ...page.range, end: page.range.start + end } });
  };
  // What's sent is less than what was read: its addresses are out. So the longest is looked for, with what's said of the rest.
  let [from, to] = [0, page.content.length];
  while (to - from > 50) {
    const middle = Math.ceil((from + to) / 2);
    if (Buffer.byteLength(cut(middle)) <= room) from = middle;
    else to = middle - 1;
  }
  if (from >= shortest) return cut(from);
  return least ? cut(Math.min(shortest, page.content.length)) : null;
}

/* ---------- The session ---------- */

interface Chunk {
  message?: { content?: string; thinking?: string; tool_calls?: { function?: { name?: unknown; arguments?: unknown } }[] };
  done?: boolean;
  done_reason?: string;
  prompt_eval_count?: number;
  eval_count?: number;
  error?: string;
  remote_host?: string;
  remote_model?: string;
}

interface ModelAbilities {
  tools: boolean;
  thinking: boolean;
  vision: boolean;
  context: number;
}

export interface OllamaOptions {
  base: string;
  model: string | null;
  /** False is Settings' *Nothing*: no tools, and no page given either. */
  readsPages: boolean;
  /** Passages its earlier answers in this chat came with: a later answer comes from them too, in a new session as well. */
  planted?: readonly string[];
  /** Tests: shorter waits for the first word, and then for the next. */
  waits?: { first: number; next: number };
}

export class OllamaSession implements AssistantSession {
  readonly provider = 'ollama' as const;
  /** The first is the instructions, written once the model's abilities are known (`check`). */
  private readonly messages: OllamaMessage[] = [{ role: 'system', content: '' }];
  private running: AbortController | null = null;
  private ended = false;
  /** Where the running turn starts in `messages`: the user's own. */
  private asked = 0;
  /** The model as it was at the last message: another one may have its name by the next. */
  private checked = '';
  /** What this message's requests call the model (`here`). */
  private asLocal = '';
  /** Text a page wrote is in what the model was told: from a read, or from the chat's earlier turns. Never cleared. */
  private pageSeen = false;
  /** Passages that may be written for an AI in the pages this chat read: a later answer comes from them too. */
  private planted: string[];
  /** The pages among the messages, as they were read: what's cut when the whole doesn't fit. */
  private readonly reads = new WeakMap<OllamaMessage, PageRead>();
  /** What the last answered request had of each message: all of it, part of it, or (null) nothing. The next one goes on from that. */
  private given: ReadonlyMap<OllamaMessage, string | null> = new Map();
  /** The same when the running turn began. */
  private before = this.given;
  /** The last request Ollama counted: its tokens, and what was in it. */
  private counted: { tokens: number; bytes: number; had: Map<string, number> } | null = null;

  constructor(
    private readonly options: OllamaOptions,
    private readonly events: SessionEvents,
  ) {
    this.planted = [...(options.planted ?? [])];
  }

  get busy(): boolean {
    return this.running !== null;
  }

  get alive(): boolean {
    return !this.ended;
  }

  send(text: string, images: readonly SessionImage[] = []): void {
    if (this.ended || this.running) return;
    const turn = new AbortController();
    this.running = turn;
    if (text.startsWith('{"trust":"untrusted"')) this.pageSeen = true;
    this.asked = this.messages.length;
    this.before = this.given;
    this.messages.push({ role: 'user', content: text, ...(images.length ? { images: images.map((i) => i.data) } : {}) });
    void this.turn(turn.signal, text, images.length > 0).catch((error: unknown) => this.gone(error, turn.signal)).then(
      () => this.end(turn, { status: 'done' }),
      (error: unknown) => {
        const known = error instanceof OllamaError ? error : new OllamaError('other', error instanceof Error ? error.message : '');
        this.end(turn, { status: 'error', error: ollamaErrorCopy(known, this.options.model ?? 'the model') });
      },
    );
  }

  /**
   * Ollama found no `name:local` for a model that was in its list a moment ago: the name may stand for one elsewhere by
   * now, and getting it again would be the wrong advice. So the list is asked again, and what's said is what the next
   * message would say.
   */
  private async gone(error: unknown, signal: AbortSignal): Promise<never> {
    if (!(error instanceof OllamaError && error.kind === 'model-missing' && this.asLocal.endsWith(':local'))) throw error;
    await here(this.options.base, this.options.model!, signal);
    throw new OllamaError('cloud');
  }

  stop(): void {
    const turn = this.running;
    if (!turn) return;
    // The turn is over at once, and Ollama stops writing when its request goes.
    this.end(turn, { status: 'interrupted' });
    turn.abort();
  }

  close(): void {
    this.stop();
    this.ended = true;
  }

  private end(turn: AbortController, outcome: Parameters<SessionEvents['onTurnEnd']>[0]): void {
    // A turn that's already over (stopped, its tool answering late) says nothing and changes nothing.
    if (this.running !== turn) return;
    this.running = null;
    // One that didn't finish keeps only the user's words: never a tool call without its result, and nothing goes for what it read.
    if (outcome.status !== 'done') {
      this.messages.splice(this.asked + 1);
      this.given = this.before;
    }
    this.events.onTurnEnd(outcome);
  }

  /** That the model runs on this computer, and what it can do: asked before every message, as another can have its name by then. */
  private async check(signal: AbortSignal): Promise<ModelAbilities> {
    const model = this.options.model;
    if (!model) throw new OllamaError('other', 'choose a model first.');
    this.asLocal = await here(this.options.base, model, signal);
    const show = await json(this.options.base, 'POST', '/api/show', { model: this.asLocal }, QUICK_MS * 2, signal);
    if (isRemote(show)) throw new OllamaError('cloud');
    const can = Array.isArray(show['capabilities']) ? (show['capabilities'] as unknown[]) : [];
    if (can.length > 0 && !can.includes('completion')) throw new OllamaError('no-chat');
    const info = (show['model_info'] ?? {}) as Record<string, unknown>;
    const longest = Object.entries(info).find(([k, v]) => k.endsWith('.context_length') && typeof v === 'number')?.[1] as number | undefined;
    const tools = can.includes('tools');
    this.messages[0] = { role: 'system', content: localInstructions({ readsPages: this.options.readsPages, tools }) };
    const abilities = { tools, thinking: can.includes('thinking'), vision: can.includes('vision'), context: Math.min(longest ?? LOCAL_CONTEXT, LOCAL_CONTEXT) };
    const checked = JSON.stringify([abilities, show['modified_at']]);
    // What the one before it counted says nothing of this one.
    if (checked !== this.checked) this.counted = null;
    this.checked = checked;
    return abilities;
  }

  private async turn(signal: AbortSignal, asked: string, pictures: boolean): Promise<void> {
    const model = await this.check(signal);
    if (pictures && !model.vision) {
      // Not with the next message either: the words stay, the image goes.
      delete this.messages[this.asked]!.images;
      throw new OllamaError('other', `${this.options.model} can't look at images. Remove the image, or pick another model.`);
    }
    await this.load(model.context, signal);
    if (this.planted.length > 0) this.events.onPlanted?.(this.planted);
    // With tools too (#817): asked about the page it's on, a model would list the tabs first now and then.
    if (this.options.readsPages) await this.giveAttached(asked, model.tools, signal);
    const tools = this.options.readsPages && model.tools ? LOCAL_TOOLS : [];
    let bad = 0;
    let parts = 0;
    for (let step = 0; step < MAX_STEPS; step++) {
      const reply = await this.fitted(model, signal, step === MAX_STEPS - 1 ? [] : tools);
      signal.throwIfAborted();
      const calls = reply.calls;
      this.messages.push({ role: 'assistant', content: reply.text, ...(reply.thinking ? { thinking: reply.thinking } : {}), ...(calls.length ? { tool_calls: calls } : {}) });
      if (calls.length === 0) {
        if (reply.written) {
          // It wrote a call out as text instead of making it.
          if (++bad > MAX_BAD_CALLS) break;
          this.messages.push({ role: 'user', note: true, content: '(Chord: that was a tool call written as text, so nothing ran. Call the tool itself, or answer the user in words.)' });
          continue;
        }
        if (!reply.text.trim()) throw new OllamaError('other', reply.cut ? 'it thought for too long without answering. Try again, or pick another model.' : 'it came back with nothing. Try again.');
        // Thinking is for the turn it was in.
        for (const m of this.messages) delete m.thinking;
        return;
      }
      let failed = false;
      for (const c of calls) {
        const args = localArgs(c.function.name, c.function.arguments, asked);
        const problem = badCall(tools, c.function.name, args);
        failed ||= problem !== null;
        if (problem === null && c.function.name === 'list_tabs' && this.pageSeen && !asksAboutTabs(asked)) {
          this.events.onNotAllowed?.('list_tabs');
          this.messages.push({ role: 'tool', tool_name: 'list_tabs', content: NO_TABS });
          continue;
        }
        if (problem === null && c.function.name === 'read_tab') {
          if (Number(args['start']) > 0 && ++parts > PARTS_MAX) {
            this.messages.push({ role: 'tool', tool_name: 'read_tab', content: NO_MORE });
            continue;
          }
          this.pageRead(await this.readOn(args, signal), asked, parts < PARTS_MAX, signal);
          continue;
        }
        const out: ToolOutput = problem !== null ? { text: JSON.stringify({ error: problem }), isError: true } : await this.events.onTool(c.function.name, args);
        signal.throwIfAborted();
        const text = out.text ?? '{"error":"Pictures of pages don\'t reach this model."}';
        const fromPage = !out.isError && c.function.name.startsWith('read_');
        if (fromPage) this.pageSeen = true;
        // A selection is a page's text as any: its addresses taken out, and the note if it's meant for an AI.
        const part = fromPage ? pagePart(out) : null;
        if (part) {
          this.notePlanted([part.content]);
          this.pageIs(part, (page) => pageMessage(page, asked, restOfSelection(page)), { role: 'tool', tool_name: c.function.name });
          continue;
        }
        // The tabs' titles are their pages' text as any.
        const titles = out.isError || c.function.name !== 'list_tabs' ? null : tabTitles(text);
        if (titles) {
          this.pageSeen = true;
          this.notePlanted(titles);
          this.messages.push({ role: 'tool', tool_name: 'list_tabs', content: [withoutLinks(text), afterTabs(asked)].join('\n\n') });
          continue;
        }
        this.messages.push({ role: 'tool', tool_name: c.function.name, content: fromPage ? [withoutLinks(text), afterPage(asked)].join('\n\n') : text });
      }
      bad = failed ? bad + 1 : 0;
      if (bad > MAX_BAD_CALLS) break;
    }
    throw new OllamaError('other', `${this.options.model} asked for things Chord couldn't follow. Try again, or pick another model.`);
  }

  /**
   * A page, read on to its end (or LOCAL_PAGE_MAX) in as many reads as it takes, as one result: each read is the chat's
   * own tool call, with its scope; the first one's card is for the page, so the rest don't ask again. One that's refused, or
   * finds the page changed, ends it with what there is.
   */
  private async readOn(args: Record<string, unknown>, signal: AbortSignal): Promise<PagePart | ToolOutput> {
    const first = await this.events.onTool('read_tab', args);
    const page = pagePart(first);
    if (!page) return first;
    while (page.range.end < page.range.total && page.content.length < LOCAL_PAGE_MAX) {
      signal.throwIfAborted();
      const next = pagePart(await this.events.onTool('read_tab', { ...args, start: page.range.end, length: Math.min(ASSISTANT_READ_MAX, LOCAL_PAGE_MAX - page.content.length) }, true));
      if (!next || next.url !== page.url || next.page_id !== page.page_id || next.range.start !== page.range.end || next.range.end <= page.range.end) break;
      page.content += next.content;
      page.range.end = next.range.end;
    }
    this.notePlanted([page.content]);
    return page;
  }

  /** What pages' texts (each looked at by itself) may have for an AI, for the note over this answer and the chat's later ones. */
  private notePlanted(texts: readonly string[]): void {
    const found = texts.flatMap(plantedText);
    if (found.length === 0) return;
    this.planted = plantedWith(this.planted, found);
    this.events.onPlanted?.(this.planted);
  }

  /**
   * Loads the model when Ollama says it isn't in memory, so you're told that's what the wait is. A request with no
   * prompt answers when the model is ready; its options are the chat's, or Ollama would load it twice. Ollama lists a
   * model while it's still loading too, so the list alone can't say when it's done.
   */
  private async load(context: number, signal: AbortSignal): Promise<void> {
    const model = this.options.model!;
    if ((await isLoaded(this.options.base, model, context, signal)) !== false) return signal.throwIfAborted();
    let shown = false;
    const timer = setTimeout(() => {
      if (signal.aborted) return;
      shown = true;
      this.events.onLoading?.(true);
    }, LOAD_SHOWN_MS);
    try {
      await json(this.options.base, 'POST', '/api/generate', { model: this.asLocal, stream: false, truncate: false, shift: false, options: { num_ctx: context } }, LOAD_MS, signal);
    } finally {
      clearTimeout(timer);
      if (shown && !signal.aborted) this.events.onLoading?.(false);
    }
  }

  /** What a `read_tab` gave, as the model is told it. `more`: it may read on. */
  private pageRead(read: PagePart | ToolOutput, asked: string, more: boolean, signal: AbortSignal): void {
    signal.throwIfAborted();
    if ('range' in read || !read.isError) this.pageSeen = true;
    if ('range' in read) this.pageIs(read, (page) => pageMessage(page, asked, restOfPage(page, more)), { role: 'tool', tool_name: 'read_tab' }, { before: (page) => pageMessage(page, asked, earlierPart(page)), more });
    else this.messages.push({ role: 'tool', tool_name: 'read_tab', content: read.isError ? (read.text ?? '') : [withoutLinks(read.text ?? ''), afterPage(asked)].join('\n\n') });
  }

  /** A page is in what the model is told. */
  private pageIs(page: PagePart, says: (page: PagePart) => string, as: Omit<OllamaMessage, 'content'>, read: Omit<PageRead, 'page' | 'says'> = {}): void {
    const message = { ...as, content: says(page) };
    this.messages.push(message);
    this.reads.set(message, { page, says, ...read });
  }

  /**
   * The tabs attached to the message, read by Chord as the model would have, each read the chat's own tool call with its
   * scope and cards. For any model (#817): one with tools reads on from there with read_tab (`more`).
   */
  private async giveAttached(asked: string, more: boolean, signal: AbortSignal): Promise<void> {
    for (const ref of attachedRefs(asked)) {
      const read = await this.readOn({ tab_id: ref }, signal);
      signal.throwIfAborted();
      // A page's text is in what the model is told from here on: it may not have the tabs listed (hostile-pages.md, 1).
      if ('range' in read || !read.isError) this.pageSeen = true;
      if ('range' in read) this.pageIs(read, (page) => pageMessage(page, asked, restOfPage(page, more)), { role: 'user', page: true }, { before: (page) => pageMessage(page, asked, earlierPart(page)), more });
      else this.messages.push({ role: 'user', page: true, content: read.isError ? `(Chord couldn't read tab ${ref}: ${read.text ?? ''})` : [withoutLinks(read.text ?? ''), afterPage(asked)].join('\n\n') });
    }
  }

  /**
   * A reply to what fits, with room for the answer. Each request is the last answered one and what's new, whole: nothing goes, and no
   * page is cut, until Ollama has said that it's too long. Where it may be, Ollama counts it first (`count`). Then it's `fit` by that count.
   */
  private async fitted(model: ModelAbilities, signal: AbortSignal, specs: readonly AssistantToolSpec[]): ReturnType<OllamaSession['reply']> {
    const tools = specs.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));
    const own = JSON.stringify(tools);
    const limit = model.context - REPLY_TOKENS;
    const page = this.messages.findLast((m) => this.reads.has(m));
    const read = page && this.reads.get(page);
    // What this question read of the same page before it, as it's said when it has to be shorter (#886).
    const earlier = this.messages.slice(this.asked + 1).flatMap((m) => {
      const it = this.reads.get(m);
      if (!read?.before || !it?.before || m === page || !samePage(it.page, read.page)) return [];
      const before = { page: it.page, says: it.before };
      return [{ message: m, part: (n: number) => partOf(before, limit / 8, n, false, read.more) }];
    });
    // Till that's no shorter than what's too long: nothing is left before the page.
    let whole = page !== undefined;
    // And so may all this question read, till that's too long too: then only the page, and then that's cut.
    let others = whole;
    const inRoom = (room: number): OllamaMessage[] => fit(this.messages, room - own.length, { page, whole, others, earlier, part: (n, least) => partOf(read!, limit / 8, n, least, read!.more) });
    let messages = this.messages.flatMap((m) => {
      const content = this.given.get(m);
      return content === null ? [] : [copyOf(m, content)];
    });
    // The longest that fits so far, and the shortest that doesn't (with no tokens when Ollama didn't say how many).
    let fits = null as { messages: OllamaMessage[]; bytes: number; tokens: number } | null;
    let not: { bytes: number; tokens: number } | null = null;
    const next = (): number => {
      if (fits) return Math.min((fits.bytes * limit) / fits.tokens, (fits.bytes + 3 * not!.bytes) / 4);
      if (not!.tokens > 0) return (not!.bytes * limit) / not!.tokens;
      // Ollama didn't say: by what the last one had, and then by half.
      const learned = this.counted ? (this.counted.bytes * limit) / this.counted.tokens : Infinity;
      return learned < not!.bytes ? learned : not!.bytes / 2;
    };
    for (let tries = 1; ; tries++) {
      const bytes = sizeOf(messages) + own.length;
      try {
        if (not || this.atMost(messages, own) > limit) {
          const tokens = await this.count(model, signal, tools, messages);
          if (tokens > limit) throw new OllamaError('too-long', '', tokens);
          // More was cut than had to be: what's left out has more bytes to a token, or Ollama hadn't said how many it was.
          if (not && tokens > 0 && tokens < limit * 0.85 && tries < FIT_TRIES) {
            fits = { messages, bytes, tokens };
            const more = inRoom(next());
            if (sizeOf(more) + own.length > bytes) {
              messages = more;
              continue;
            }
          }
        }
        const reply = await this.reply(model, signal, tools, messages, own);
        const sent = new Map(messages.map((m) => [isOf.get(m)!, m.content]));
        this.given = new Map(this.messages.map((m) => [m, sent.get(m) ?? null]));
        return reply;
      } catch (error) {
        if (!(error instanceof OllamaError && error.kind === 'too-long')) throw error;
        // Not when it named only its limit, or counted what it left of it.
        const known = error.tokens > limit && Math.abs(error.tokens - model.context) > ABOUT;
        not = { bytes, tokens: known ? error.tokens : 0 };
        if (fits && fits.bytes >= bytes) fits = null;
        const room = !fits && tries >= FIT_TRIES ? 0 : next();
        let less = inRoom(room);
        while (whole && sizeOf(less) + own.length >= bytes) {
          if (others) others = false;
          else whole = false;
          less = inRoom(room);
        }
        if (sizeOf(less) + own.length < bytes && !(fits && tries >= FIT_TRIES)) messages = less;
        else if (fits) messages = fits.messages;
        // Nothing more can go.
        else throw error;
      }
    }
  }

  /** The most tokens a request can have: what the last one counted had, and a token for each byte of what wasn't in it. */
  private atMost(messages: readonly OllamaMessage[], own: string): number {
    const had = new Map(this.counted?.had);
    const added = (key: string, bytes: number): number => {
      const left = had.get(key) ?? 0;
      had.set(key, left - 1);
      return left > 0 ? 0 : bytes;
    };
    return messages.reduce((n, m) => n + added(keyOf(m), mostOf(m)), (this.counted?.tokens ?? 0) + added(own, own.length));
  }

  private noteCount(tokens: number, messages: readonly OllamaMessage[], own: string): void {
    if (tokens <= 0) return;
    const had = new Map([[own, 1]]);
    for (const m of messages) had.set(keyOf(m), (had.get(keyOf(m)) ?? 0) + 1);
    this.counted = { tokens, bytes: sizeOf(messages) + own.length, had };
  }

  /**
   * How many tokens a request is, by Ollama: asked for one token of an answer. It reads the prompt for that, and goes on from there
   * when it's asked for the whole answer, so that costs a fraction of a second. It may also say no. Some engines take more than the
   * context, and an Ollama from before 0.12.6 drops the start of what's too long in silence: then it counts just the context.
   */
  private async count(model: ModelAbilities, signal: AbortSignal, tools: readonly object[], messages: readonly OllamaMessage[]): Promise<number> {
    const answer = await json(this.options.base, 'POST', '/api/chat', { ...this.request(model, tools, messages, 1), stream: false }, (this.options.waits ?? { first: LOAD_MS }).first, signal);
    if (isRemote(answer)) throw new OllamaError('sent');
    return Number(answer['prompt_eval_count']) || 0;
  }

  /** What's asked of the model. */
  private request(model: ModelAbilities, tools: readonly object[], messages: readonly OllamaMessage[], longest: number): Record<string, unknown> {
    return {
      model: this.asLocal,
      messages: messages.map(({ page: _page, note: _note, ...m }) => m),
      ...(tools.length ? { tools } : {}),
      stream: true,
      // Drafts need it: without it small models make facts up from a headline, or repeat the request (S21's runs).
      ...(model.thinking ? { think: true } : {}),
      // Never cut to fit by Ollama (it drops the start without a word): Chord makes the room itself, above.
      truncate: false,
      shift: false,
      options: { num_ctx: model.context, num_predict: longest },
    };
  }

  /** An answer's lines; one that breaks off says so in plain words. */
  private async *read(res: IncomingMessage, signal: AbortSignal): AsyncGenerator<string> {
    try {
      for await (const line of linesOf(res)) {
        signal.throwIfAborted();
        yield line;
      }
    } catch (error) {
      if (signal.aborted || error instanceof OllamaError) throw error;
      throw new OllamaError('other', STOPPED_MIDWAY);
    }
  }

  /** One request: what the model writes, as it writes it, and the tools it calls. */
  private async reply(model: ModelAbilities, signal: AbortSignal, tools: readonly object[], messages: readonly OllamaMessage[], own: string): Promise<{ text: string; thinking: string; calls: OllamaToolCall[]; written: boolean; cut: boolean }> {
    const waits = this.options.waits ?? { first: LOAD_MS, next: SILENT_MS };
    // Ollama answers once it has the first word: loading the model, reading the pages, waiting for another app's turn.
    const res = await call(this.options.base, 'POST', '/api/chat', this.request(model, tools, messages, REPLY_TOKENS), waits.first, signal);
    res.socket.setTimeout(waits.next);
    let text = '';
    let shown = 0;
    let thinking = '';
    const calls: OllamaToolCall[] = [];
    let finished = false;
    let cut = false;
    /** Only a model with tools writes a call out: from any other, text that starts like one is an answer. */
    const mayWriteCalls = this.options.readsPages && model.tools;
    for await (const line of this.read(res, signal)) {
      if (!line.trim()) continue;
      let chunk: Chunk;
      try {
        chunk = JSON.parse(line) as Chunk;
      } catch {
        throw new OllamaError('other', STOPPED_MIDWAY);
      }
      if (chunk.error) {
        const error = ollamaError(500, chunk.error);
        // It wrote till its context was full. What shows isn't asked for again.
        if (error.kind !== 'too-long' || shown === 0) throw error;
        finished = true;
        cut = true;
        this.events.onText(LONGEST);
        break;
      }
      if (isRemote(chunk as Record<string, unknown>)) throw new OllamaError('sent');
      thinking += chunk.message?.thinking ?? '';
      for (const c of (chunk.message?.tool_calls ?? []).slice(0, CALLS_MAX - calls.length)) {
        const args = c.function?.arguments;
        calls.push({ function: { name: String(c.function?.name ?? ''), arguments: args && typeof args === 'object' ? (args as Record<string, unknown>) : {} } });
      }
      text += chunk.message?.content ?? '';
      const tooLong = text.length + thinking.length > REPLY_MAX;
      if (tooLong) text = text.slice(0, Math.max(shown, REPLY_MAX - thinking.length));
      // Once any of it has shown, it isn't a call.
      if (text.length > shown && (shown > 0 || !mayWriteCalls || !looksLikeCall(text))) {
        this.events.onText(text.slice(shown));
        shown = text.length;
      }
      if (tooLong) {
        // Ollama ends an answer at its tokens: one that doesn't end is let go of, and what there is stays.
        res.destroy();
        finished = true;
        cut = true;
        if (shown > 0) this.events.onText(LONGEST);
        break;
      }
      if (chunk.done) {
        finished = true;
        cut = chunk.done_reason === 'length';
        const read = chunk.prompt_eval_count ?? 0;
        this.noteCount(read, messages, own);
        // It left no room for the answer after all (a model thinks first): the same again, with less.
        if (cut && shown === 0 && (read || this.atMost(messages, own)) > model.context - REPLY_TOKENS) throw new OllamaError('too-long', '', read);
        if (read > 0) this.events.onUsage?.({ used: read + (chunk.eval_count ?? 0), window: model.context });
        if (cut && shown > 0) this.events.onText(LONGEST);
      }
    }
    signal.throwIfAborted();
    if (!finished) throw new OllamaError('other', STOPPED_MIDWAY);
    // Held back to the end, and an answer after all.
    if (shown === 0 && text.trim() && !isWrittenCall(text)) {
      this.events.onText(text);
      shown = text.length;
    }
    return { text: shown ? text : '', thinking, calls, written: shown === 0 && text.trim() !== '', cut };
  }
}
