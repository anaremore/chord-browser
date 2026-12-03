/**
 * The assistant's store (migration 9; ARCHITECTURE.md §11): threads and their
 * messages, retention, and the command bar's @chats search. Chord's transcript
 * is the source of truth; `provider_session_id` only caches the provider's
 * side, so losing it costs a summary, never the conversation.
 */
import { assistantMessageText, fromOf, isAssistantProvider, isAssistantScope, plantedFrom, replyBlocks, savedApps, type AssistantApp, type AssistantHit, type AssistantImage, type AssistantMessage, type AssistantMessageBody, type AssistantThread } from '@chord/core';
import type { StatementSync } from 'node:sqlite';

export type AssistantOp =
  /** A chord's threads, most recently used first. */
  | { op: 'threads'; chordId: string; limit: number }
  /** One thread and every message in it, oldest first. */
  | { op: 'thread'; threadId: string }
  | { op: 'saveThread'; thread: AssistantThread }
  /** What's about to be given to an app (S23), all or nothing: the chat, with its apps, and the messages' marks. Nothing is given if it fails. */
  | { op: 'saveGiven'; thread: AssistantThread; messages: AssistantMessage[] }
  /** Insert or replace (a streamed reply is saved as it finishes; approvals change when answered). */
  | { op: 'saveMessage'; message: AssistantMessage }
  | { op: 'deleteThread'; threadId: string }
  /** Every thread (Settings → Assistant → Clear all chats). */
  | { op: 'deleteAll' }
  /** Threads unused since `before` (Keep chats). */
  | { op: 'prune'; before: number }
  | { op: 'search'; query: string; limit: number };

/** Deleted threads come back so main can delete the provider's copy too, and their images. */
export interface AssistantResult {
  threads?: AssistantThread[];
  thread?: AssistantThread | null;
  messages?: AssistantMessage[];
  removed?: AssistantThread[];
  images?: AssistantImage[];
  hits?: AssistantHit[];
}

type Row = Record<string, unknown>;
type Sql = (text: string) => StatementSync;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' ? v : typeof v === 'bigint' ? Number(v) : 0);

/** Which app a chat is with; one this Chord doesn't know makes it `newer`, with nothing of that app's taken for another's. */
const appOf = (r: Row): Pick<AssistantThread, 'provider' | 'model' | 'providerSessionId' | 'newer'> => {
  const provider = r['provider'];
  if (!isAssistantProvider(provider)) return { provider: 'claude', model: null, providerSessionId: null, newer: true };
  return {
    provider,
    model: typeof r['model'] === 'string' ? r['model'] : null,
    providerSessionId: typeof r['provider_session_id'] === 'string' ? r['provider_session_id'] : null,
  };
};

export const threadOf = (r: Row): AssistantThread => ({
  id: str(r['id']),
  chordId: str(r['chord_id']),
  title: str(r['title']),
  ...appOf(r),
  scope: isAssistantScope(r['scope']) ? r['scope'] : 'ask',
  createdAt: num(r['created_at']),
  updatedAt: num(r['updated_at']),
  lastUsedAt: num(r['last_used_at']),
  ...(r['imported_at'] === null || r['imported_at'] === undefined ? {} : { importedAt: num(r['imported_at']) }),
  ...(r['left_here'] === 0 ? { left: false as const } : {}),
});

/** A list as JSON, or no value for one that isn't known: what can't be read isn't known either (core's `fromOf`). */
const listOf = (v: unknown): AssistantApp['told'] => {
  try {
    return typeof v === 'string' ? fromOf(JSON.parse(v)) : 'unknown';
  } catch {
    return 'unknown';
  }
};
const listText = (list: AssistantApp['told']): string | null => (list === 'unknown' ? null : JSON.stringify(list));

/** A chat with each app it has been with, as main wants it: the column an older Chord writes counts (core's `savedApps`). */
export function threadWithApps(sql: Sql, r: Row): AssistantThread {
  const thread = threadOf(r);
  const rows = (sql('SELECT * FROM assistant_app WHERE thread_id = ? ORDER BY app').all(thread.id) as Row[]).flatMap((a): AssistantApp[] => {
    const app = a['app'];
    if (!isAssistantProvider(app)) return [];
    return [{ app, sessionId: typeof a['session_id'] === 'string' ? a['session_id'] : null, held: listOf(a['held']), asked: typeof a['asked'] === 'string' ? a['asked'] : null, told: listOf(a['told']) }];
  });
  // (A body that can't be read says nothing: it never keeps its chat from being opened or deleted.)
  const local = sql(`SELECT 1 FROM assistant_message WHERE thread_id = ? AND role = 'user' AND CASE WHEN json_valid(body) THEN json_extract(body, '$.local') END = 1 LIMIT 1`).get(thread.id) !== undefined;
  // An older Chord goes on with an app's session without a word here, under the same id for Codex: a turn with no marks is all there is
  // to see of it. (Also one from before the marks, or from a file: what those were told isn't known either.)
  const unmarked = sql(
    `SELECT id FROM assistant_message WHERE thread_id = ? AND role IN ('user', 'assistant') AND text <> ''
       AND CASE WHEN json_valid(body) THEN json_extract(body, '$.sent') END IS NULL ORDER BY created_at DESC, rid DESC LIMIT 1`,
  ).get(thread.id) as { id: string } | undefined;
  return { ...thread, apps: savedApps(thread, rows, { local, unmarked: unmarked?.id ?? null }) };
}

function saveThread(sql: Sql, t: AssistantThread): void {
  if (t.newer) {
    // Its app, model and session stay as the newer Chord wrote them.
    sql('UPDATE assistant_thread SET chord_id = ?, title = ?, scope = ?, updated_at = ?, last_used_at = ? WHERE id = ?').run(t.chordId, t.title, t.scope, t.updatedAt, t.lastUsedAt, t.id);
    return;
  }
  // Whether it came from a file is set once, by the import (db.ts, importAssistant), and stays. What has left stays left,
  // whoever says otherwise later.
  sql(
    `INSERT INTO assistant_thread (id, chord_id, title, provider, model, provider_session_id, scope, created_at, updated_at, last_used_at, left_here)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET chord_id = excluded.chord_id, title = excluded.title, provider = excluded.provider,
       model = excluded.model, provider_session_id = excluded.provider_session_id, scope = excluded.scope,
       updated_at = excluded.updated_at, last_used_at = excluded.last_used_at,
       left_here = CASE WHEN left_here = 0 AND excluded.left_here = 0 THEN 0 ELSE 1 END`,
  ).run(t.id, t.chordId, t.title, t.provider, t.model, t.providerSessionId, t.scope, t.createdAt, t.updatedAt, t.lastUsedAt, t.left === false ? 0 : 1);
  for (const a of t.apps ?? [])
    sql(
      `INSERT INTO assistant_app (thread_id, app, session_id, held, asked, told) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(thread_id, app) DO UPDATE SET session_id = excluded.session_id, held = excluded.held, asked = excluded.asked, told = excluded.told`,
    ).run(t.id, a.app, a.sessionId, listText(a.held), a.asked, listText(a.told));
}

function saveMessage(sql: Sql, m: AssistantMessage): void {
  sql(
    `INSERT INTO assistant_message (id, thread_id, role, text, body, created_at) VALUES (?, ?, ?, ?, ?, ?)
     ON CONFLICT(id) DO UPDATE SET text = excluded.text, body = excluded.body`,
  ).run(m.id, m.threadId, m.body.role, assistantMessageText(m.body), JSON.stringify(m.body), m.createdAt);
}

/** The images in the messages of the threads `where` picks (a condition on `t`), read before they're deleted. */
function imagesIn(sql: Sql, where: string, ...params: (string | number)[]): AssistantImage[] {
  const rows = sql(`SELECT m.body FROM assistant_message m JOIN assistant_thread t ON t.id = m.thread_id WHERE ${where} AND m.body LIKE '%"images":%'`).all(...params) as Row[];
  return rows.flatMap((r) => {
    try {
      const body = JSON.parse(str(r['body'])) as AssistantMessageBody;
      return body.role === 'user' || body.role === 'assistant' ? (body.images ?? []) : [];
    } catch {
      return [];
    }
  });
}

function messageOf(r: Row): AssistantMessage | null {
  try {
    const body = JSON.parse(str(r['body'])) as AssistantMessageBody;
    // A reply's updates, kept only when well formed: a corrupt row shows as one message, never breaks the chat.
    if (body.role === 'assistant' && 'blocks' in body) {
      const blocks = replyBlocks(body.blocks, body.text.length);
      if (blocks) body.blocks = blocks;
      else delete body.blocks;
    }
    // The passages a local model's answer came with, the same.
    if (body.role === 'assistant' && 'planted' in body) {
      const planted = plantedFrom(body.planted);
      if (planted) body.planted = planted;
      else delete body.planted;
    }
    // A note's count (#395), kept only when it's sound.
    if (body.role === 'tool' && 'times' in body && !(typeof body.times === 'number' && Number.isSafeInteger(body.times) && body.times > 1)) delete body.times;
    // A “more” row's count (#412), kept only when it's sound.
    if (body.role === 'tool' && 'more' in body && !(typeof body.more === 'number' && Number.isSafeInteger(body.more) && body.more > 0)) delete body.more;
    return { id: str(r['id']), threadId: str(r['thread_id']), createdAt: num(r['created_at']), body };
  } catch {
    return null;
  }
}

/** Every word as a prefix, quoted so FTS syntax in what was typed stays text. */
const ftsQuery = (query: string) =>
  query
    .split(/\s+/)
    .map((w) => w.replace(/["*^():]/g, ''))
    .filter((w) => w.length > 0)
    .map((w) => `"${w}"*`)
    .join(' ');

export function runAssistant(sql: Sql, op: AssistantOp): AssistantResult {
  switch (op.op) {
    case 'threads':
      return { threads: (sql('SELECT * FROM assistant_thread WHERE chord_id = ? ORDER BY last_used_at DESC LIMIT ?').all(op.chordId, op.limit) as Row[]).map(threadOf) };
    case 'thread': {
      const row = sql('SELECT * FROM assistant_thread WHERE id = ?').get(op.threadId) as Row | undefined;
      if (!row) return { thread: null, messages: [] };
      const rows = sql('SELECT * FROM assistant_message WHERE thread_id = ? ORDER BY created_at, rid').all(op.threadId) as Row[];
      return { thread: threadWithApps(sql, row), messages: rows.map(messageOf).filter((m): m is AssistantMessage => m !== null) };
    }
    case 'saveThread':
      saveThread(sql, op.thread);
      return {};
    case 'saveGiven':
      saveThread(sql, op.thread);
      for (const m of op.messages) saveMessage(sql, m);
      return {};
    case 'saveMessage':
      saveMessage(sql, op.message);
      return {};
    case 'deleteThread': {
      const row = sql('SELECT * FROM assistant_thread WHERE id = ?').get(op.threadId) as Row | undefined;
      const images = imagesIn(sql, 't.id = ?', op.threadId);
      const gone = row ? [threadWithApps(sql, row)] : [];
      sql('DELETE FROM assistant_thread WHERE id = ?').run(op.threadId);
      return { removed: gone, images };
    }
    case 'deleteAll': {
      const removed = (sql('SELECT * FROM assistant_thread').all() as Row[]).map((r) => threadWithApps(sql, r));
      sql('DELETE FROM assistant_thread').run();
      return { removed };
    }
    case 'prune': {
      const removed = (sql('SELECT * FROM assistant_thread WHERE last_used_at < ?').all(op.before) as Row[]).map((r) => threadWithApps(sql, r));
      const images = imagesIn(sql, 't.last_used_at < ?', op.before);
      sql('DELETE FROM assistant_thread WHERE last_used_at < ?').run(op.before);
      return { removed, images };
    }
    case 'search': {
      const match = ftsQuery(op.query);
      if (!match) return { hits: [] };
      const rows = sql(
        `SELECT m.id AS message_id, m.thread_id, m.created_at, t.chord_id, t.title,
                snippet(assistant_fts, 0, '', '', '…', 12) AS snippet
           FROM assistant_fts JOIN assistant_message m ON m.rid = assistant_fts.rowid JOIN assistant_thread t ON t.id = m.thread_id
          WHERE assistant_fts MATCH ? ORDER BY m.created_at DESC LIMIT ?`,
      ).all(match, op.limit) as Row[];
      return {
        hits: rows.map((r) => ({
          threadId: str(r['thread_id']),
          chordId: str(r['chord_id']),
          threadTitle: str(r['title']),
          messageId: str(r['message_id']),
          snippet: str(r['snippet']),
          createdAt: num(r['created_at']),
        })),
      };
    }
  }
}
