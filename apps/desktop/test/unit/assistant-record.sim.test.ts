/**
 * Random turns in one chat, from a seed (S23 slice 1a), through the real service and the real database: asking, answering, reading,
 * stopping, switching between Claude Code, Codex and a model here, queueing, retrying, editing an earlier question, sessions
 * dropped and gone, saves that fail anywhere, a picture that's still being written as other things happen, *Delete* and *Clear all
 * chats* (which mostly fail), a relaunch, an import, a chat from a file, and an older Chord that went on with it.
 * The apps are faked. Beside it, a plain model of what each app was really given and told.
 *
 * After every step:
 * - **No cloud app has anything that was asked or answered on this computer** (#711's stopgap, which stays on until there's a
 *   card), nor anything the chat doesn't say it was given.
 * - **A cloud app has everything else of the chat** by the time it's asked something: its session was given it, or wrote it.
 * - **No answer, and no app's row, is missing an address behind what that app was told:** unknown counts as all of them.
 * - **The chat never says that nothing has left when something has.**
 * - **A chat that was deleted isn't there again,** nor one whose deleting failed but that was never on the disk.
 *
 * And at the end, deleting the chats gives back every copy an app ever made of them, but for those an older Chord forgot.
 */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { appOf, marksOf, siteBehind, sitesBehind, stayedHere, type AssistantMessage, type AssistantProvider, type AssistantThread } from '@chord/core';
import { ChordDatabase } from '@chord/data/db';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { atRestSoon, made, setup, started, tool, type Fake } from './assistant-chat-kit';

class Rng {
  constructor(private state: number) {}
  next(): number {
    this.state = (this.state + 0x6d2b79f5) >>> 0;
    let t = this.state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }
  int(n: number): number {
    return Math.floor(this.next() * n);
  }
  pick<T>(list: readonly T[]): T {
    return list[this.int(list.length)]!;
  }
  chance(p: number): boolean {
    return this.next() < p;
  }
}

const PICK: Record<AssistantProvider, Record<string, unknown>> = {
  claude: { do: 'model', provider: 'claude', model: null },
  codex: { do: 'model', provider: 'codex', model: null },
  ollama: { do: 'model', provider: 'ollama', model: 'm:1b' },
};
/** Saves that can fail: a full disk. */
const SAVES = new Set(['saveGiven', 'saveThread', 'saveMessage']);

let dir = '';
let file = 0;
beforeAll(() => void (dir = mkdtempSync(join(process.env['CHORD_TEST_TEMP'] ?? tmpdir(), 'chord-record-sim-'))));
afterAll(() => rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));

async function run(seed: number, steps: number): Promise<{ problems: string[]; trace: string[]; did: Set<string> }> {
  const rng = new Rng(seed);
  const trace: string[] = [];
  const problems: string[] = [];
  const did = new Set<string>();
  const db = new ChordDatabase(join(dir, `${++file}.db`));
  const raw = (text: string, ...values: (string | number | null)[]) => (db as unknown as { sql(t: string): { run(...v: unknown[]): void } }).sql(text).run(...values);
  /** The chance that a save fails, while one may. */
  let failing = 0;
  let clearFails = false;
  /** What happens while the next chat is being saved. */
  let duringSave: (() => void) | null = null;
  const store = {
    assistant: async (op: { op: string }) => {
      if (op.op === 'saveThread' && duringSave) {
        const now = duringSave;
        duringSave = null;
        now();
      }
      if ((op.op === 'deleteAll' || op.op === 'deleteThread') && clearFails) throw new Error('disk full');
      if (SAVES.has(op.op) && failing > 0 && rng.chance(failing)) throw new Error('disk full');
      return structuredClone(db.assistant(op as never));
    },
  };
  const first = rng.pick(['claude', 'codex', 'ollama'] as const);
  // Some begin with a chat from a file, whose turns say nothing of themselves (G8).
  const fromFile = rng.chance(0.25);
  const turns = (['user', 'assistant'] as const).map((role, i): AssistantMessage => ({ id: `f${i}`, threadId: 'file', createdAt: i, body: role === 'user' ? { role, text: 'file-user-', attachments: [] } : { role, text: 'file-answer-', citations: [], status: 'done' } }));
  const thread: AssistantThread = { id: 'file', chordId: 'c1', title: 'From a file', provider: first, model: first === 'ollama' ? 'm:1b' : null, providerSessionId: null, scope: 'ask', createdAt: 1, updatedAt: 1, lastUsedAt: Date.now(), importedAt: 5 };
  if (fromFile) db.importAssistant('i1', [thread], turns);
  const t = setup([], first, store as never);
  let app = t.start();
  await app.inner.opened;
  let n = 0;

  /** Every address a session's model was really told of, also what it goes on with from its app's earlier sessions. */
  const told = new Map<string, Set<string>>();
  const toldOf = (chat: string, p: string) => told.get(`${chat} ${p}`) ?? told.set(`${chat} ${p}`, new Set()).get(`${chat} ${p}`)!;
  /** What was asked and answered where: a word of its own for each, the chat's it's in, and who was given it. */
  const words = new Map<string, { chat: string; here: boolean; by: string; given: Set<string>; behind: Set<string> }>();
  // Nobody knows where they were made, so a file's chat with a local model never goes to a cloud app (core's localPart).
  if (fromFile) for (const m of turns) words.set((m.body as { text: string }).text, { chat: 'file', here: first === 'ollama', by: first, given: new Set(), behind: new Set(['file.example']) });
  /** What each saved session has in it, by its id, and each running one. */
  const inSession = new Map<string, Set<string>>();
  const of = new Map<Fake, Set<string>>();
  const wordsOf = (s: Fake) => of.get(s) ?? of.set(s, (s.resumeId ? inSession.get(s.resumeId) : undefined) ?? new Set()).get(s)!;
  /** Every copy of a chat that an app made, until it's deleted, and those an older Chord put another's id in place of. */
  const copies = new Set<string>();
  const forgotten = new Set<string>();
  const deleted = new Set<string>();
  const ready = (a: typeof app) => ((a.service as unknown as { deleteProviderCopy(c: { providerSessionId: string }): Promise<boolean> }).deleteProviderCopy = async (c) => Boolean(deleted.add(c.providerSessionId)));
  ready(app);

  /** A message whose picture is still being written, and what ends that. */
  let again: { id: string; chat: string; behind: ReadonlySet<string> } | null = null;
  let late: { sent: Promise<unknown>; written: () => void } | null = null;
  let written: Promise<void> | null = null;
  /** At rest; with a message on its way that waits for its picture, some turns of the loop. */
  const settle = async () => {
    if (!late) return atRestSoon();
    for (let i = 0; i < 25; i++) await new Promise((r) => setImmediate(r));
  };
  const pictures = (a: typeof app) => Object.assign((a.service as unknown as { images: object }).images, { save: () => written ?? Promise.resolve(), remove: async () => undefined });
  pictures(app);
  const finish = async () => {
    const now = late;
    late = written = null;
    now?.written();
    await now?.sent;
    await settle();
  };
  /** Every chat that was ever on screen, and the ones that are gone for good. */
  const shown = new Set<string>();
  const buried = new Set<string>();

  const shownChat = async () => (await app.view()).thread?.id ?? null;
  const saved = (id: string) => db.assistant({ op: 'thread', threadId: id }) as { thread: AssistantThread | null; messages: AssistantMessage[] };
  const has = (m: AssistantMessage, word: string) => (m.body.role === 'user' || m.body.role === 'assistant') && m.body.text.includes(word);
  const seen = new Map<Fake, number>();

  /** Whatever the sessions were given since last looked: noted, and checked against what the chat says. */
  const look = async () => {
    const chat = await shownChat();
    for (const s of made as Fake[]) {
      if (s.provider === 'claude') name(s, s.newSessionId);
      for (const text of s.sent.slice(seen.get(s) ?? 0)) {
        const said = [...words].filter(([word]) => text.includes(word));
        const where = said.at(-1)?.[1].chat || chat!;
        const { messages } = saved(where);
        for (const [word, w] of said) {
          // A question that waited is where it went, not where it was asked.
          if (!w.by && w.chat !== 'file') w.here = messages.some((m) => has(m, word) && m.body.role === 'user' && m.body.local);
          if (s.provider !== 'ollama' && w.here) problems.push(`${s.provider} was given ${word}, which stayed here`);
          w.given.add(s.provider);
          wordsOf(s).add(word);
          for (const a of w.behind) toldOf(where, s.provider).add(a);
          // (A retry is another message with the same words.)
          const sent = messages.filter((m) => has(m, word)).map((m) => marksOf(m).sent);
          if (s.provider !== 'ollama' && !sent.some((x) => x === 'unknown' || x.some((g) => g.app === s.provider))) problems.push(`${word} went to ${s.provider}, and says ${JSON.stringify(sent)}`);
        }
        if (/Attached: /.test(text)) toldOf(where, s.provider).add('on-screen.example');
        // All of the chat before it that any cloud app has, or that an older Chord or a file brought, it has by now.
        const request = messages.findLast((m) => m.body.role === 'user' && text.includes((m.body as { text: string }).text));
        if (s.provider !== 'ollama' && request)
          for (const m of messages.slice(0, messages.indexOf(request))) {
            const word = [...words].find(([x]) => has(m, x));
            if (!word || word[1].here || wordsOf(s).has(word[0])) continue;
            // A question that never went (it couldn't be saved) isn't sent later by itself.
            const { sent } = marksOf(m);
            if (m.body.role === 'user' && sent !== 'unknown' && !sent.some((g) => g.request)) continue;
            if ([...word[1].given].some((p) => p !== 'ollama') || word[1].chat === 'file') problems.push(`${s.provider} was asked something, and never got ${word[0]}`);
          }
      }
      seen.set(s, s.sent.length);
    }
  };
  const name = (s: Fake, id: string) => {
    if (s.resumeId) return;
    if (!inSession.has(id)) inSession.set(id, wordsOf(s));
    copies.add(id);
  };
  const chats = () => (db.assistant({ op: 'threads', chordId: 'c1', limit: 100 }).threads ?? []).map((x) => x.id);
  const check = async () => {
    await look();
    const now = await shownChat();
    if (now) shown.add(now);
    for (const id of chats()) if (buried.has(id)) problems.push(`${id} was deleted, and is there again`);
    for (const id of chats()) {
      const { thread: chat, messages } = saved(id);
      const gone = id === 'file' || [...words.values()].some((w) => w.chat === id && [...w.given].some((p) => p !== 'ollama'));
      if (gone && stayedHere(chat, messages)) problems.push(`${id} says that nothing has left`);
      for (const p of ['claude', 'codex', 'ollama'] as const) {
        const row = appOf(chat!, p);
        for (const a of toldOf(id, p)) if (row.told !== 'unknown' && !row.told.includes(a)) problems.push(`${p} was told of ${a}, and its row has ${JSON.stringify(row.told)}`);
      }
      for (const m of messages) {
        const word = m.body.role === 'assistant' ? [...words].find(([w]) => has(m, w)) : undefined;
        if (!word) continue;
        const { by, from } = marksOf(m);
        for (const a of word[1].behind) if (from !== 'unknown' && !from.includes(a)) problems.push(`${word[0]} has ${a} behind it, and says ${JSON.stringify(from)}`);
        if (by !== 'unknown' && (by.app !== word[1].by || by.here !== (word[1].by === 'ollama'))) problems.push(`${word[0]} was ${word[1].by}'s, and says ${JSON.stringify(by)}`);
      }
    }
  };
  const provider = async () => (await app.view()).thread!.provider;
  const live = async () => {
    const id = await shownChat();
    const s = id ? (app.inner.live.get(id)?.session as Fake | undefined) : undefined;
    return s?.busy ? s : undefined;
  };
  const restart = async () => {
    await finish();
    await settle();
    await app.service.quit();
    // What was queued in the one before goes with it.
    started.length = 0;
  };
  const start = async () => {
    app = t.start();
    ready(app);
    pictures(app);
    await app.inner.opened;
  };

  for (let i = 0; i < steps && problems.length === 0; i++) {
    const busy = await live();
    const roll = rng.next();
    failing = rng.chance(0.12) ? rng.pick([0.2, 0.5, 1]) : 0;
    if (failing) did.add('saves that fail');
    const say = (what: string) => {
      did.add(what);
      trace.push(`${what}${failing ? `, and ${failing * 100}% of saves fail` : ''}`);
    };
    /** Claude Code is told which id to use; Codex says its own, the same each time it goes on with one. */
    const saysId = () => {
      if (!busy || busy.provider === 'ollama') return;
      const id = busy.resumeId ?? (busy.provider === 'claude' ? busy.newSessionId : ((busy as Fake & { id?: string }).id ??= `codex-session-${seed}-${++n}`));
      name(busy, id);
      busy.events.onSessionId(id);
    };
    if (rng.chance(0.6)) saysId();
    // What's rare is done more often where it can go wrong: a chat that isn't on the disk, or a message on its way.
    const at = await shownChat();
    const ends = (late || (at && !chats().includes(at))) && rng.chance(0.3);
    if (ends || (roll >= 0.945 && roll < 0.965)) {
      clearFails = rng.chance(0.75);
      const one = rng.chance(0.5) ? at : null;
      if (at) shown.add(at);
      say(`${one ? 'Delete' : 'Clear all chats'}${clearFails ? ', which fails' : ''}`);
      const there = new Set(chats());
      if (one) await app.act({ do: 'delete', threadId: one });
      else if ((await app.service.clearAll()) === clearFails) problems.push('Clear all chats said otherwise');
      for (const x of one ? [one] : shown) if (!clearFails || !there.has(x)) buried.add(x);
      clearFails = false;
      // Mostly it's gone on with, as the message is still on its way.
      const back = late && one && there.has(one) && !buried.has(one) && rng.chance(0.8);
      if (back) await app.act({ do: 'open', threadId: one });
    } else if (late && rng.chance(0.3)) {
      say('the picture is written');
      await finish();
    } else if (roll < 0.28 && busy) {
      const word = `answer-${++n}-`;
      const id = (await shownChat())!;
      say(`${busy.provider} answers`);
      words.set(word, { chat: id, here: busy.provider === 'ollama', by: busy.provider, given: new Set([busy.provider]), behind: new Set(toldOf(id, busy.provider)) });
      wordsOf(busy).add(word);
      busy.events.onText(word);
      busy.busy = false;
      busy.events.onTurnEnd(rng.chance(0.85) ? { status: 'done' } : { status: 'error', error: { kind: 'other', message: 'no' } });
      await settle();
    } else if (roll < 0.5 && busy) {
      say('reads');
      const urls = Array.from({ length: 1 + rng.int(2) }, () => `https://site-${rng.int(6)}.example/`);
      const known = rng.chance(0.9);
      tool.answer = () => ({ text: `words of ${urls.join(' ')}`, ...(known ? { from: sitesBehind(urls) } : {}) });
      const id = (await shownChat())!;
      const read = async () => {
        const out = await busy.events.onTool('read_tab', { tab_id: 't1' });
        if (out.text?.includes('words of')) for (const a of urls) toldOf(id, busy.provider).add(siteBehind(a)!);
      };
      // The session's id can come just as that's written down, with no room for either; and then the page is read again.
      const twice = rng.chance(0.3);
      if (twice) {
        failing = 1;
        duringSave = saysId;
      }
      await read();
      duringSave = null;
      if (twice) {
        failing = 0;
        await read();
      }
    } else if (roll < 0.56) {
      say('stops');
      const asking = rng.chance(0.5) && !busy ? ask() : null;
      // Also as a message is on its way.
      if (asking) for (let k = rng.int(12); k > 0; k--) await Promise.resolve();
      await app.act({ do: 'stop' });
      await asking;
      await settle();
    } else if (roll < 0.6 && !busy && !late) {
      say('asks with a picture, which is written later');
      const word = `asked-${++n}-`;
      words.set(word, { chat: (await shownChat()) ?? '', here: (await provider()) === 'ollama', by: '', given: new Set(), behind: new Set(['what’s in a picture']) });
      await app.service.attachImage('w1', { mime: 'image/jpeg', width: 1, height: 1, bytes: Buffer.from('x'), thumb: Buffer.from('t') });
      let end = () => undefined as void;
      written = new Promise<void>((r) => (end = r));
      late = { sent: app.act({ do: 'send', text: word }), written: end };
      await settle();
      words.get(word)!.chat ||= (await shownChat()) ?? '';
    } else if (roll < 0.72) {
      say(busy ? 'queues' : 'asks');
      await ask();
      await settle();
    } else if (roll < 0.8) {
      const to = rng.pick(['claude', 'codex', 'ollama'] as const);
      say(`picks ${to}`);
      await app.act(PICK[to]);
      await settle();
    } else if (roll < 0.84) {
      say('a session is let go of');
      const id = await shownChat();
      if (id) (app.service as unknown as { drop(id: string): void }).drop(id);
      await settle();
    } else if (roll < 0.88 && busy?.resumeId) {
      say('a saved session is gone');
      // The app's copy is gone with it.
      inSession.delete(busy.resumeId);
      busy.alive = false;
      busy.events.onExit({ kind: 'resume-failed', message: 'gone' });
      await settle();
    } else if (roll < 0.91) {
      say('retries');
      await app.act({ do: 'retry' });
      await settle();
    } else if (roll < 0.93) {
      const id = await shownChat();
      const asked = id ? saved(id).messages.filter((m) => m.body.role === 'user') : [];
      if (!asked.length) continue;
      say('edits an earlier question');
      const message = rng.pick(asked);
      await app.act({ do: 'reuse', messageId: message.id });
      const word = [...words].find(([w]) => has(message, w));
      again = { id: message.id, chat: id!, behind: word?.[1].behind ?? new Set() };
    } else if (roll < 0.945) {
      say('an import lands');
      await app.service.importChanged();
    } else if (roll < 0.98) {
      failing = 0;
      say('relaunches');
      await restart();
      await start();
    } else {
      // The profile was opened in an older Chord meanwhile (it knows of no marks, and goes on with the one session it sees).
      const id = await shownChat();
      const chat = id ? saved(id).thread : null;
      if (!id || !chat || busy || chat.provider === 'ollama') continue;
      failing = 0;
      say('an older Chord goes on with it');
      await restart();
      const now = saved(id).thread!;
      // What couldn't be saved before was, as it quit: with a local model now, which an older Chord doesn't go on with.
      if (now.provider === 'ollama') {
        await start();
        continue;
      }
      const olds = (['user', 'assistant'] as const).map((role) => {
        const word = `${role}-${++n}-`;
        words.set(word, { chat: id, here: false, by: now.provider, given: new Set([now.provider]), behind: new Set(['older.example']) });
        raw('INSERT INTO assistant_message (id, thread_id, role, text, body, created_at) VALUES (?, ?, ?, ?, ?, ?)', `z${String(n).padStart(6, '0')}`, id, role, word, JSON.stringify(role === 'user' ? { role, text: word, attachments: [] } : { role, text: word, citations: [], status: 'done' }), Date.now());
        return word;
      });
      for (const a of ['older.example']) toldOf(id, now.provider).add(a);
      const was = now.providerSessionId;
      if (was && inSession.has(was) && rng.chance(0.6)) {
        // It went on with it, under the same id.
        for (const word of olds) inSession.get(was)!.add(word);
      } else {
        // Or began another, with the chat's turns, and wrote its id over the one before.
        const another = `older-session-${seed}-${n}`;
        if (was) forgotten.add(was);
        inSession.set(another, new Set([...words].filter(([, w]) => w.chat === id && !w.here).map(([word]) => word)));
        copies.add(another);
        raw('UPDATE assistant_thread SET provider_session_id = ? WHERE id = ?', another, id);
      }
      await start();
    }
    failing = 0;
    await settle();
    await check();
  }
  async function ask(): Promise<void> {
    const word = `asked-${++n}-`;
    const at = await shownChat();
    // An earlier question's words, put back in the box: what was behind them is behind this one.
    const reused = again?.chat === at ? again : null;
    again = null;
    words.set(word, { chat: at ?? '', here: (await provider()) === 'ollama', by: '', given: new Set(), behind: new Set(reused?.behind) });
    await app.act({ do: 'send', text: word, ...(reused ? { threadId: (await app.view()).chat, behind: { from: [], reused: [reused.id] } } : {}) });
    words.get(word)!.chat ||= (await shownChat()) ?? '';
  }
  const dump = () => {
    if (!process.env['RECORD_TRACE']) return;
    for (const id of chats()) {
      const { thread: chat, messages } = saved(id);
      console.log(JSON.stringify(chat));
      for (const m of messages) console.log(m.id.slice(-6), m.body.role, 'text' in m.body ? m.body.text : '', JSON.stringify(marksOf(m)), m.body.role === 'assistant' ? m.body.status : '');
    }
    for (const s of made as Fake[]) console.log(s.provider, s.newSessionId, 'goes on with', s.resumeId, JSON.stringify(s.sent));
  };
  if (problems.length > 0) dump();
  await finish();
  if (problems.length === 0) {
    failing = 0;
    await restart();
    await start();
    dump();
    // What's left from before is deleted some time after launch.
    (app.service as unknown as { refreshProviders(): Promise<unknown> }).refreshProviders = async () => [];
    await app.service.afterLaunch();
    await app.service.clearAll();
    // One at a time, and the file is written after each.
    for (let i = 0; i < 2_000 && [...copies].some((id) => !deleted.has(id) && !forgotten.has(id)); i++) await new Promise((r) => setTimeout(r, i < 20 ? 1 : i < 100 ? 5 : 0));
    for (const id of copies) if (!deleted.has(id) && !forgotten.has(id)) problems.push(`the copy ${id} is left behind`);
    if (chats().length > 0) problems.push('chats are left behind');
  }
  // Nothing of this one goes on into the next.
  await app.service.quit();
  db.close();
  return { problems, trace, did };
}

describe('what a chat says of where it came from and where it went, from a seed', () => {
  // RECORD_SEEDS=1-2000 RECORD_STEPS=80 for a long one; a failing seed prints what happened.
  const seeds = process.env['RECORD_SEEDS'] ?? '1-12';
  const [first, last] = seeds.split('-').map(Number) as [number, number];
  it(`seeds ${seeds}`, { timeout: 3_600_000 }, async () => {
    const did = new Set<string>();
    const bad: string[] = [];
    for (let seed = first; seed <= last && bad.length < 5; seed++) {
      made.length = 0;
      started.length = 0;
      const result = await run(seed, Number(process.env['RECORD_STEPS'] ?? 30));
      for (const what of result.did) did.add(what);
      if (result.problems.length > 0) bad.push(`seed ${seed}: ${result.problems.slice(0, 3).join('; ')}\n  ${result.trace.join('\n  ')}`);
    }
    expect(bad).toEqual([]);
    if (last - first >= 11) expect(did.size).toBeGreaterThan(14);
  });
});
