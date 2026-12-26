/**
 * The main-process side of the IPC contract (ARCHITECTURE.md §8): every
 * request is checked against the caller's registered role and origin, size-
 * limited, and parsed with the channel's schema before any handler runs.
 */
import {
  MAX_PAYLOAD_BYTES,
  invokeChannels,
  type EventChannel,
  type EventPayload,
  type InvokeChannel,
  type InvokeRequest,
  type InvokeResponse,
  type Role,
} from '@chord/ipc';
import { ipcMain, type IpcMainInvokeEvent, type WebContents } from 'electron';
import { originOf } from './urls';
import { live } from './view-page';

interface Caller {
  role: Role;
  origins: readonly string[];
}

const callers = new Map<number, Caller>();

/** Grant a Chord UI view its role. Web content is never registered. */
export function registerCaller(contents: WebContents, role: Role, origins: readonly string[]): void {
  callers.set(contents.id, { role, origins });
  contents.once('destroyed', () => callers.delete(contents.id));
}

class IpcDenied extends Error {}

function authorize(channel: InvokeChannel, event: IpcMainInvokeEvent): void {
  const caller = callers.get(event.sender.id);
  const frame = event.senderFrame;
  const roles: readonly Role[] = invokeChannels[channel].roles;
  if (!caller || !roles.includes(caller.role)) throw new IpcDenied(`${channel}: caller not allowed`);
  if (!frame || frame !== event.sender.mainFrame) throw new IpcDenied(`${channel}: subframes may not call IPC`);
  const origin = originOf(frame.url);
  if (!origin || !caller.origins.includes(origin)) throw new IpcDenied(`${channel}: unexpected origin ${origin}`);
}

/** Channels whose requests can carry a password or a passphrase, or what you typed for a page (`dialog:`). */
const SECRET_CHANNELS = ['passwords:', 'auth:', 'export:', 'importFile:', 'sync:', 'dialog:'];

const MAX_PAYLOAD_DEPTH = 64;

/**
 * Measure a payload's non-binary and binary byte budgets without calling
 * `JSON.stringify` (which inflates `Uint8Array` ~10x into `{"0":255,...}` and
 * allocates multi-MB strings on the main thread).
 *
 * Returns `false` if either budget is exceeded, if nesting exceeds
 * `MAX_PAYLOAD_DEPTH`, or if the payload contains a circular reference.
 */
export function withinPayloadBudget(payload: unknown, maxNonBinaryBytes: number, maxBinaryBytes?: number): boolean {
  let nonBinary = 0;
  let binary = 0;

  const addNonBinary = (n: number): boolean => {
    nonBinary += n;
    return nonBinary <= maxNonBinaryBytes;
  };
  const addBinary = (n: number): boolean => {
    if (maxBinaryBytes === undefined) return addNonBinary(n);
    binary += n;
    return binary <= maxBinaryBytes;
  };

  type Frame = { kind: 'value'; value: unknown; depth: number } | { kind: 'exit'; obj: object };
  const stack: Frame[] = [{ kind: 'value', value: payload, depth: 0 }];
  const visiting = new Set<object>();
  const visited = new Set<object>();

  while (stack.length > 0) {
    const frame = stack.pop()!;
    if (frame.kind === 'exit') {
      visiting.delete(frame.obj);
      visited.add(frame.obj);
      continue;
    }

    const { value, depth } = frame;
    if (value === null || value === undefined) {
      if (!addNonBinary(4)) return false;
      continue;
    }

    const type = typeof value;
    if (type === 'boolean') {
      if (!addNonBinary(5)) return false;
      continue;
    }
    if (type === 'number') {
      if (!addNonBinary(8)) return false;
      continue;
    }
    if (type === 'bigint') {
      if (!addNonBinary(16)) return false;
      continue;
    }
    if (type === 'string') {
      if (!addNonBinary(Buffer.byteLength(value as string, 'utf8') + 2)) return false;
      continue;
    }
    if (type !== 'object') {
      if (!addNonBinary(8)) return false;
      continue;
    }

    // Binary buffers: count raw byteLength directly without stringifying.
    if (ArrayBuffer.isView(value)) {
      if (!addBinary(value.byteLength) || !addNonBinary(8)) return false;
      continue;
    }
    if (value instanceof ArrayBuffer || (typeof SharedArrayBuffer !== 'undefined' && value instanceof SharedArrayBuffer)) {
      if (!addBinary(value.byteLength) || !addNonBinary(8)) return false;
      continue;
    }

    const obj = value as object;
    if (visiting.has(obj)) return false;
    if (visited.has(obj)) {
      if (!addNonBinary(8)) return false;
      continue;
    }
    if (depth >= MAX_PAYLOAD_DEPTH) return false;

    if (value instanceof Date) {
      if (!addNonBinary(26)) return false;
      continue;
    }
    if (value instanceof RegExp) {
      if (!addNonBinary(Buffer.byteLength(value.source, 'utf8') + value.flags.length + 2)) return false;
      continue;
    }

    visiting.add(obj);
    stack.push({ kind: 'exit', obj });

    if (Array.isArray(value)) {
      if (!addNonBinary(2 + value.length * 2)) return false;
      for (let i = value.length - 1; i >= 0; i--) {
        stack.push({ kind: 'value', value: value[i], depth: depth + 1 });
      }
      continue;
    }

    if (value instanceof Map) {
      if (!addNonBinary(2 + value.size * 4)) return false;
      for (const [k, v] of value) {
        stack.push({ kind: 'value', value: v, depth: depth + 1 });
        stack.push({ kind: 'value', value: k, depth: depth + 1 });
      }
      continue;
    }

    if (value instanceof Set) {
      if (!addNonBinary(2 + value.size * 2)) return false;
      for (const v of value) {
        stack.push({ kind: 'value', value: v, depth: depth + 1 });
      }
      continue;
    }

    if (!addNonBinary(2)) return false;
    const record = obj as Record<string, unknown>;
    for (const key in record) {
      if (!Object.hasOwn(record, key)) continue;
      if (!addNonBinary(Buffer.byteLength(key, 'utf8') + 4)) return false;
      stack.push({ kind: 'value', value: record[key], depth: depth + 1 });
    }
  }

  return true;
}

export function handle<C extends InvokeChannel>(
  channel: C,
  handler: (request: InvokeRequest<C>, sender: WebContents) => InvokeResponse<C> | Promise<InvokeResponse<C>>,
): void {
  ipcMain.handle(channel, async (event, payload: unknown) => {
    authorize(channel, event);
    const spec = invokeChannels[channel];
    const maxBinaryBytes = 'maxBinaryBytes' in spec ? spec.maxBinaryBytes : undefined;
    if (payload !== undefined && !withinPayloadBudget(payload, MAX_PAYLOAD_BYTES, maxBinaryBytes)) {
      throw new IpcDenied(`${channel}: payload too large`);
    }
    // What a password channel was sent may hold a password or a passphrase (sync's too): its problem is never described,
    // so no zod message (which can quote what it read) reaches a log or a crash report (S17 §7, Where the key lives).
    if (SECRET_CHANNELS.some((prefix) => channel.startsWith(prefix))) {
      const parsed = invokeChannels[channel].request.safeParse(payload);
      if (!parsed.success) throw new IpcDenied(`${channel}: invalid request`);
      return handler(parsed.data as InvokeRequest<C>, event.sender);
    }
    const request = invokeChannels[channel].request.parse(payload) as InvokeRequest<C>;
    return handler(request, event.sender);
  });
}

export function send<C extends EventChannel>(contents: WebContents | null | undefined, channel: C, payload: EventPayload<C>): void {
  // `view.webContents` is undefined once its page is destroyed (view-page.ts): nothing to tell then.
  if (live(contents)) contents.send(channel, payload);
}
