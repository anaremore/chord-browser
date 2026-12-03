/**
 * Random turns in one chat, from a seed (S23 slice 1a), through the real service: asking, answering, reading, stopping, switching
 * between Claude Code, Codex and a model here, queueing, retrying, editing an earlier question, sessions dropped and gone, saves
 * that fail, a relaunch, an import, a chat from a file, and turns an older Chord wrote. Beside it, a plain model of what each app was really given and told.
 *
 * After every step:
 * - **No cloud app has anything that was asked or answered on this computer** (#711's stopgap, which stays on until there's a
 *   card), nor anything the chat doesn't say it was given.
 * - **No answer, and no app's row, is missing an address behind what that app was told:** unknown counts as all of them.
 * - **The chat never says that nothing has left when something has,** and no item says it went to fewer than it did.
 * - What's on the disk says the same as what's in memory: a relaunch reads it back.
 */
import { addressesOf, appOf, marksOf, stayedHere, type AssistantMessage, type AssistantProvider, type AssistantThread } from '@chord/core';
import { describe, expect, it } from 'vitest';
import { atRestSoon as settle, made, setup, started, tool, type Fake } from './assistant-chat-kit';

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

async function run(seed: number, steps: number): Promise<{ problems: string[]; trace: string[]; did: Set<string> }> {
  const rng = new Rng(seed);
  const trace: string[] = [];
  const problems: string[] = [];
  const did = new Set<string>();
  const first = rng.pick(['claude', 'codex', 'ollama'] as const);
  // Some begin with a chat from a file, whose turns say nothing of themselves (G8).
  const fromFile = rng.chance(0.25);
  const turns = (['user', 'assistant'] as const).map((role, i): AssistantMessage => ({ id: `f${i}`, threadId: 'file', createdAt: i, body: role === 'user' ? { role, text: 'file-user-', attachments: [] } : { role, text: 'file-answer-', citations: [], status: 'done' } }));
  const file: AssistantThread = { id: 'file', chordId: 'c1', title: 'From a file', provider: first, model: first === 'ollama' ? 'm:1b' : null, providerSessionId: null, scope: 'ask', createdAt: 1, updatedAt: 1, lastUsedAt: Date.now(), importedAt: 5 };
  const t = setup(fromFile ? [{ thread: file, messages: turns }] : [], first);
  let app = t.start();
  await app.inner.opened;
  let n = 0;
  /** Each session's id, as its app says it once. */
  const named = new Set<Fake>();
  /** Every address a session's model was really told of, also what it goes on with from its app's earlier sessions. */
  const told = new Map<string, Set<string>>();
  const toldOf = (chat: string, p: string) => told.get(`${chat} ${p}`) ?? told.set(`${chat} ${p}`, new Set()).get(`${chat} ${p}`)!;
  /** What was asked and answered where: a word of its own for each, the chat's it's in, and who was given it. */
  const words = new Map<string, { chat: string; here: boolean; by: string; given: Set<string>; behind: Set<string> }>();
  // Nobody knows where they were made, so a file's chat with a local model never goes to a cloud app (core's localPart).
  if (fromFile) for (const m of turns) words.set((m.body as { text: string }).text, { chat: 'file', here: first === 'ollama', by: first, given: new Set(), behind: new Set(['https://file.example/']) });
  const shownChat = async () => (await app.view()).thread?.id ?? null;
  const saved = (id: string) => t.threads.get(id)!;
  /** A retry is another message with the same words. */
  const messagesOf = (id: string, word: string) => (saved(id)?.messages ?? []).filter((m) => (m.body.role === 'user' || m.body.role === 'assistant') && m.body.text.includes(word));
  const seen = new Map<Fake, number>();
  let failing = false;
  const store = () => (app.service as unknown as { persistence: { assistant(op: { op: string }): Promise<unknown> } }).persistence;
  const real = store().assistant;
  store().assistant = async (op) => (failing && (op.op === 'saveGiven' || op.op === 'saveThread') ? Promise.reject(new Error('disk full')) : real(op));

  /** Whatever the sessions were given since last looked: noted, and checked against what the chat says. */
  const look = async () => {
    const chat = await shownChat();
    for (const s of made as Fake[]) {
      for (const text of s.sent.slice(seen.get(s) ?? 0)) {
        const of = [...words].filter(([word]) => text.includes(word));
        const where = of.at(-1)?.[1].chat ?? chat!;
        for (const [word, w] of of) {
          // A question that waited is where it went, not where it was asked.
          if (!w.by && w.chat !== 'file') w.here = messagesOf(w.chat, word).some((m) => m.body.role === 'user' && m.body.local);
          if (s.provider !== 'ollama' && w.here) problems.push(`${s.provider} was given ${word}, which stayed here`);
          w.given.add(s.provider);
          for (const a of w.behind) toldOf(where, s.provider).add(a);
          const sent = messagesOf(w.chat, word).map((m) => marksOf(m).sent);
          if (s.provider !== 'ollama' && !sent.some((x) => x === 'unknown' || x.some((g) => g.app === s.provider))) problems.push(`${word} went to ${s.provider}, and says ${JSON.stringify(sent)}`);
        }
        if (/Attached: /.test(text)) toldOf(where, s.provider).add('https://on-screen.example/');
      }
      seen.set(s, s.sent.length);
    }
  };
  const check = async () => {
    await look();
    for (const [id, { thread, messages }] of t.threads) {
      const gone = [...words.values()].some((w) => w.chat === id && [...w.given].some((p) => p !== 'ollama'));
      if ((gone || id === 'file') && stayedHere(thread, messages)) problems.push(`${id} says that nothing has left`);
      for (const p of ['claude', 'codex', 'ollama'] as const) {
        const row = appOf(thread, p);
        for (const a of toldOf(id, p)) if (row.told !== 'unknown' && !row.told.includes(a)) problems.push(`${p} was told of ${a}, and its row has ${JSON.stringify(row.told)}`);
      }
      for (const m of messages) {
        const word = m.body.role === 'assistant' ? [...words].find(([w]) => (m.body as { text: string }).text.includes(w)) : undefined;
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
  const ask = async () => {
    const word = `asked-${++n}-`;
    const before = await shownChat();
    const p = await provider();
    words.set(word, { chat: before ?? '', here: p === 'ollama', by: '', given: new Set(), behind: new Set() });
    await app.act({ do: 'send', text: word });
    await settle();
    const w = words.get(word)!;
    w.chat = (await shownChat())!;
  };

  for (let i = 0; i < steps && problems.length === 0; i++) {
    const busy = await live();
    const roll = rng.next();
    failing = rng.chance(0.06);
    if (failing) did.add('a save that fails');
    const say = (what: string) => {
      did.add(what);
      trace.push(`${what}${failing ? ', and nothing can be saved' : ''}`);
    };
    if (busy && !named.has(busy) && busy.provider !== 'ollama') {
      named.add(busy);
      busy.events.onSessionId(busy.resumeId ?? `${busy.provider}-session-${named.size}`);
    }
    if (roll < 0.28 && busy) {
      const word = `answer-${++n}-`;
      const id = (await shownChat())!;
      say(`${busy.provider} answers ${word}`.replace(/ answer-.*/, ' answers'));
      words.set(word, { chat: id, here: busy.provider === 'ollama', by: busy.provider, given: new Set([busy.provider]), behind: new Set(toldOf(id, busy.provider)) });
      busy.events.onText(word);
      busy.busy = false;
      busy.events.onTurnEnd(rng.chance(0.85) ? { status: 'done' } : { status: 'error', error: { kind: 'other', message: 'no' } });
      await settle();
    } else if (roll < 0.5 && busy) {
      say('reads');
      const urls = Array.from({ length: 1 + rng.int(2) }, () => `https://site-${rng.int(6)}.example/`);
      const known = rng.chance(0.9);
      tool.answer = () => ({ text: `words of ${urls.join(' ')}`, ...(known ? { from: addressesOf(urls) } : {}) });
      const id = (await shownChat())!;
      const out = await busy.events.onTool('read_tab', { tab_id: 't1' });
      if (out.text?.includes('words of')) for (const a of urls) toldOf(id, busy.provider).add(a);
    } else if (roll < 0.56 && busy) {
      say('stops');
      await app.act({ do: 'stop' });
      await settle();
    } else if (roll < 0.72) {
      say(busy ? 'queues' : 'asks');
      await ask();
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
      busy.alive = false;
      busy.events.onExit({ kind: 'resume-failed', message: 'gone' });
      await settle();
    } else if (roll < 0.91) {
      say('retries');
      await app.act({ do: 'retry' });
      await settle();
    } else if (roll < 0.94) {
      const id = await shownChat();
      const asked = id ? saved(id)?.messages.filter((m) => m.body.role === 'user') : [];
      if (!asked?.length) continue;
      say('edits an earlier question');
      await app.act({ do: 'reuseImages', messageId: rng.pick(asked).id });
    } else if (roll < 0.95) {
      say('an import lands');
      await app.service.importChanged();
    } else if (roll < 0.97) {
      failing = false;
      say('relaunches');
      await settle();
      await app.service.quit();
      await settle();
      // What was queued in the one before goes with it.
      started.length = 0;
      app = t.start();
      store().assistant = async (op) => (failing && (op.op === 'saveGiven' || op.op === 'saveThread') ? Promise.reject(new Error('disk full')) : real(op));
      await app.inner.opened;
    } else {
      // The profile was opened in an older Chord meanwhile: turns with no marks, and it may have sent them anywhere.
      const id = await shownChat();
      // (Nor one whose own save failed: there's nothing on the disk to go on with.)
      if (!id || busy || !saved(id) || (await provider()) === 'ollama') continue;
      failing = false;
      say('an older Chord goes on with it');
      await app.service.quit();
      const { messages } = saved(id);
      const old = (role: 'user' | 'assistant'): AssistantMessage => {
        const word = `${role}-${++n}-`;
        words.set(word, { chat: id, here: false, by: saved(id).thread.provider, given: new Set([saved(id).thread.provider]), behind: new Set(['https://older.example/']) });
        return { id: `z${String(n).padStart(6, '0')}`, threadId: id, createdAt: Date.now(), body: role === 'user' ? { role, text: word, attachments: [] } : { role, text: word, citations: [], status: 'done' } };
      };
      messages.push(old('user'), old('assistant'));
      // It resumed that app's session, and wrote its id as it does: another one.
      const thread = saved(id).thread as AssistantThread;
      thread.providerSessionId = `older-session-${n}`;
      const p = thread.provider;
      // As chord-data reads such a row back (core's savedApps): nothing is known of that session.
      thread.apps = (thread.apps ?? []).map((a) => (a.app === p ? { ...a, sessionId: thread.providerSessionId, told: 'unknown', asked: null } : a));
      // What was queued in the one before goes with it.
      started.length = 0;
      app = t.start();
      store().assistant = async (op) => (failing && (op.op === 'saveGiven' || op.op === 'saveThread') ? Promise.reject(new Error('disk full')) : real(op));
      await app.inner.opened;
    }
    failing = false;
    await settle();
    await check();
  }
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
