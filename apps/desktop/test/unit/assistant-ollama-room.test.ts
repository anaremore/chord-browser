// What a local model is sent, simulated: whole chats with long pages, two pages in one question, pictures, follow-ups, Stop and failures,
// against a stand-in for each kind of Ollama there is, with contexts from 8K to 32K and from 1 to 4.5 characters to a token. What has to
// hold in all of them is the same. The first of it: nothing goes while all of the chat fits, and a page that fits is there whole.
import type * as Http from 'node:http';
import { createServer, type RequestOptions, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { localInstructions, pageResult, restOfPage, userTurnText } from '@chord/core';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { OllamaSession, type OllamaMessage } from '../../src/main/assistant/ollama';

// Chord opens a connection for each request (`agent: false`). These chats make thousands, and beside the rest of the
// suite the system ran out of them: a request failed with ENOBUFS, and its message with "it stopped before it answered"
// (#901). Here they share kept-alive connections; what's sent and answered is the same.
vi.mock('node:http', async (load) => {
  const http = await load<typeof Http>();
  const agent = new http.Agent({ keepAlive: true });
  const request = ((options: RequestOptions, ...rest: unknown[]) => (http.request as (...args: unknown[]) => unknown)({ ...options, agent }, ...rest)) as typeof http.request;
  return { ...http, default: { ...http, request }, request };
});

interface Body {
  messages: OllamaMessage[];
  tools?: object[];
  stream: boolean;
  truncate: boolean;
  shift: boolean;
  options: { num_ctx: number; num_predict: number };
}

/** The longest reply, and what one really takes here. */
const ANSWER = 3_072;
const ANSWERED = 600;

/** What each does with a prompt of `n` tokens that's longer than its context, as read in Ollama's source from 0.12.0 to 0.40.19, and two that may be. */
interface Kind {
  /** It says no, in these words. */
  no?: (n: number, context: number) => string;
  /** It leaves out the oldest messages, but for the system's and the last, and then the start of what's still too long: it has this much left. */
  left?: (context: number) => number;
  /** It never says how many tokens a prompt had. */
  mute?: true;
}
const KINDS: Record<string, Kind> = {
  'says no, with its count (0.30 and newer)': { no: (n, context) => `request (${n} tokens) exceeds the available context size (${context} tokens), try increasing it` },
  'says no, without one (0.12.6 to 0.24)': { no: () => 'the input length exceeds the context length' },
  'takes anything (its MLX engine)': {},
  'leaves out the start in silence (0.12.5 and older)': { left: (context) => context },
  'leaves out the start, and keeps one token back': { left: (context) => context - 1 },
  'says no, and never counts': { no: () => 'the input length exceeds the context length', mute: true },
};
const CONTEXTS = [8_192, 16_384, 32_768];
/** What a page is made of, and how many of it a token has: Chinese or Japanese, Russian, numbers, Greek, Hindi and English. */
const PAGES: [string, number][] = [
  ['字', 1],
  ['字', 1.5],
  ['ж', 2.6],
  ['7', 1],
  ['ψ', 2.4],
  ['ह', 3],
  ['w', 4.5],
];

const servers: Server[] = [];
afterAll(() => {
  for (const s of servers) {
    s.closeAllConnections();
    s.close();
  }
});

/** A page's characters have their own size in tokens. The rest is English and JSON, and a picture has some whatever its bytes. */
function tokensOf(messages: readonly OllamaMessage[], tools: object[] | undefined, of: string, perToken: number, picture: number): number {
  const pictures = messages.reduce((n, m) => n + (m.images?.length ?? 0), 0);
  const text = JSON.stringify([messages.map(({ images: _images, page: _page, note: _note, ...m }) => m), tools]);
  const code = of.charCodeAt(0);
  let page = 0;
  for (let i = 0; i < text.length; i++) if (text.charCodeAt(i) === code) page++;
  return Math.ceil(page / perToken + (text.length - page) / 4) + pictures * picture;
}

/** 0.18.0's: the most it would have sent, in `budget` characters. */
function before(messages: readonly OllamaMessage[], budget: number): OllamaMessage[] {
  const size = (m: OllamaMessage) => m.content.length + (m.thinking?.length ?? 0) + (m.tool_calls ? JSON.stringify(m.tool_calls).length : 0) + 16;
  const kept = messages.map((m) => ({ ...m }));
  let total = kept.reduce((n, m) => n + size(m), 0);
  for (const m of kept.filter((one) => one.role === 'tool' || one.page).slice(0, -1)) {
    if (total <= budget) break;
    if (m.content.length < 80) continue;
    total -= m.content.length;
    m.content = '';
  }
  const asks = (m: OllamaMessage) => m.role === 'user' && !m.page && !m.note;
  const last = kept.findLastIndex(asks);
  let drop = 1;
  while (total > budget && drop < last)
    do total -= size(kept[drop++]!);
    while (drop < last && !asks(kept[drop]!));
  return [kept[0]!, ...kept.slice(drop)];
}

interface Setup {
  kind: Kind;
  context: number;
  of: string;
  perToken: number;
  tools?: boolean;
  picture?: number;
}

/** A chat with a model that reads the attached pages when the message begins with *Read*, reads on as it's told, and answers in 2,000 characters. */
async function chat({ kind, context, of, perToken, tools = true, picture = 1_500 }: Setup) {
  const real = (messages: readonly OllamaMessage[], specs?: object[]) => tokensOf(messages, specs, of, perToken, picture);
  const at = { does: 'answers' as 'answers' | 'is stopped' | 'fails', answers: 0, requests: 0, counted: [] as Body[], sent: [] as { body: Body; all: OllamaMessage[] }[], replied: [] as { body: Body; tokens: number; answer: string }[], pages: [] as string[] };
  const onChat = (body: Body, res: ServerResponse): void => {
    at.requests++;
    let tokens = real(body.messages, body.tools);
    if (tokens > context && kind.no) {
      res.writeHead(400, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ error: kind.no(tokens, context) }));
    }
    if (tokens > context && kind.left) {
      const left = [...body.messages];
      while (left.length > 2 && real(left, body.tools) > context) left.splice(1, 1);
      tokens = Math.min(real(left, body.tools), kind.left(context));
    }
    const counts = kind.mute ? {} : { prompt_eval_count: tokens };
    if (body.options.num_predict === 1) {
      at.counted.push(body);
      return void res.end(JSON.stringify({ message: { role: 'assistant', content: 'x' }, done: true, done_reason: 'length', ...counts, eval_count: 1 }));
    }
    at.sent.push({ body, all: structuredClone((session as unknown as { messages: OllamaMessage[] }).messages) });
    const end = (chunks: object[], why = 'stop'): void => void res.end([...chunks, { message: { content: '' }, done: true, done_reason: why, ...counts, eval_count: ANSWERED }].map((c) => JSON.stringify(c)).join('\n'));
    const call = (...args: object[]): void => end([{ message: { content: '', tool_calls: args.map((a) => ({ function: { name: 'read_tab', arguments: a } })) } }]);
    const last = body.messages.at(-1)!;
    const on = /call read_tab with tab_id (t\d+) and start (\d+)/.exec(last.content);
    if (body.tools && last.role === 'user' && last.content.startsWith('Read')) return call(...at.pages.map((_, n) => ({ tab_id: `t${n + 1}` })));
    if (body.tools && on && body.messages.findLast((m) => m.role === 'user')!.content.includes('to its end')) return call({ tab_id: on[1], start: Number(on[2]) });
    // It thinks first, and the answer comes only if there's room for both.
    if ((kind.no || kind.left) && tokens + ANSWERED > context) return end([{ message: { thinking: 'hm' } }], 'length');
    if (at.does === 'fails') {
      res.writeHead(500, { 'content-type': 'application/json' });
      return void res.end('{"error":"something else"}');
    }
    if (at.does === 'is stopped') {
      res.write(`${JSON.stringify({ message: { content: 'I thi' } })}\n`);
      return void session.stop();
    }
    const answer = `[answer ${++at.answers}] ${'word '.repeat(400)}`;
    at.replied.push({ body, tokens: real(body.messages, body.tools), answer });
    end([{ message: { content: answer.slice(0, 900) } }, { message: { content: answer.slice(900) } }]);
  };
  const server = createServer((req, res) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (d: string) => (text += d));
    req.on('end', () => {
      if (req.url === '/api/tags') return void res.end(JSON.stringify({ models: [{ name: 'm:1b', size: 1e9 }] }));
      if (req.url === '/api/version') return void res.end('{"version":"0.40.19"}');
      if (req.url === '/api/show') return void res.end(JSON.stringify({ capabilities: ['completion', 'thinking', 'vision', ...(tools ? ['tools'] : [])], model_info: { 'x.context_length': context } }));
      if (req.url !== '/api/chat') return void res.writeHead(404).end('{"error":"not found"}');
      onChat(JSON.parse(text) as Body, res);
    });
  });
  servers.push(server);
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  let shown = '';
  let ended: (o: { status: string; error?: { message: string } }) => void = () => undefined;
  const session = new OllamaSession(
    { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, model: 'm:1b', readsPages: true },
    {
      onSessionId: () => undefined,
      onText: (d) => (shown += d),
      onTool: (_name, args) => Promise.resolve({ text: pageResult({ ref: args['tab_id'] as string, url: 'https://a.test/', text: at.pages[Number((args['tab_id'] as string).slice(1)) - 1]!, start: args['start'] as number, length: args['length'] as number, retrievedAt: 0 }) }),
      onTurnEnd: (o) => ended(o),
      onExit: () => undefined,
    },
  );
  const ask = async (text: string, { pictures = 0, pages = [] as string[], does = 'answers' as typeof at.does } = {}) => {
    [shown, at.requests, at.sent, at.replied, at.counted, at.pages, at.does] = ['', 0, [], [], [], pages, does];
    const end = await new Promise<{ status: string; error?: { message: string } }>((ok) => {
      ended = ok;
      session.send(text, Array.from({ length: pictures }, () => ({ mime: 'image/png', data: 'i'.repeat(20_000) })));
    });
    return { end, shown, requests: at.requests, replied: at.replied, sent: at.sent, counted: at.counted };
  };
  return { ask, real };
}

/** The last page in a request, as it's sent. */
const pageIn = (body: Body, of: string): { content: string; range: { start: number; end: number; total: number } } | null => {
  const m = body.messages.findLast((one) => (one.role === 'tool' || one.role === 'user') && one.content.startsWith('{') && one.content.includes(of.repeat(50)));
  return m ? (JSON.parse(m.content.split('\n\n(End of the text')[0]!) as ReturnType<typeof pageIn>) : null;
};

interface Turn {
  says: string;
  pages?: number[];
  picture?: true;
  does?: 'is stopped' | 'fails';
  /** More than any of them can read. */
  tooLong?: true;
}
const TURNS: Turn[] = [
  { says: 'Read it and draft a comment', pages: [96_000] },
  { says: 'Make it shorter' },
  { says: 'Shorter still', does: 'is stopped' },
  { says: 'Make it funnier' },
  { says: 'Read this one too', pages: [7_000] },
  { says: 'What is this a picture of?', picture: true },
  { says: 'And its colour?' },
  { says: 'Read these and compare them', pages: [9_000, 9_000] },
  { says: 'Which is better?', does: 'fails' },
  { says: 'Which is better?' },
  { says: 'Read the next one', pages: [60_000], does: 'is stopped' },
  { says: 'Which did you say is better?' },
  { says: 'Read the next one', pages: [60_000] },
  { says: 'How does that go with your draft?' },
  { says: 'What do you say to this?', tooLong: true },
  { says: 'Make your draft shorter' },
  // Talk after a page, till it's more than there's room for, with a picture now and then.
  ...Array.from({ length: 12 }, (_, n): Turn => ({ says: `I think ${'so and so '.repeat(250)}${n}`, ...(n % 4 === 1 ? { picture: true } : {}), ...(n % 5 === 3 ? { does: 'is stopped' } : {}) })),
  { says: 'Read this to its end', pages: [300_000] },
  { says: 'Thanks. What was the last part?' },
  { says: 'Read them and draft a comment', pages: [25_000, 25_000] },
  { says: 'Make it shorter' },
];

async function simulate(setup: Setup, turns: readonly Turn[]): Promise<number> {
  const { of, context, kind, perToken, tools = true } = setup;
  const { ask, real } = await chat(setup);
  const limit = context - ANSWER;
  // In the smallest context, beside pages of nothing but digits, words seem to take four times the room they do: more can go than has to.
  const crooked = of === '7' && context === 8_192;
  let last = { asked: '', answer: '' };
  let all = 0;
  for (const [n, turn] of turns.entries()) {
    const where = `${perToken} ${of} to a token, message ${n + 1}: ${turn.says.slice(0, 40)}`;
    const pages = (turn.pages ?? []).map((length, p) => `[page ${n}.${p}] ${of.repeat(length)}`);
    const words = `${turn.says} (${n + 1})${turn.tooLong ? ' x'.repeat(context * 4) : ''}`;
    const asked = tools ? words : userTurnText(words, pages.map((_, p) => ({ ref: `t${p + 1}`, url: 'https://a.test/' })));
    const { end, shown, requests, replied, sent, counted } = await ask(asked, { pages, pictures: turn.picture ? 1 : 0, ...(turn.does ? { does: turn.does } : {}) });
    all += requests;
    // (One more where two pages were tried whole before one of them went.)
    expect(requests, where).toBeLessThanOrEqual(turn.says.includes('to its end') ? 32 : 15);
    // Nothing is counted twice.
    expect(new Set(counted.map((b) => JSON.stringify(b))).size, where).toBe(counted.length);
    for (const body of [...sent.map((s) => s.body), ...counted]) {
      // The instructions and the question always go, and Ollama is never asked to cut.
      expect(body.messages[0], where).toEqual({ role: 'system', content: localInstructions({ readsPages: true, tools }) });
      expect(body.messages.some((m) => m.role === 'user' && m.content === asked), where).toBe(true);
      expect([body.truncate, body.shift, body.options.num_ctx], where).toEqual([false, false, context]);
    }
    for (const { body, all: chatted } of sent) {
      // What fits is there, whole: all of the chat, or the pages 0.18.0 would have sent.
      const contents = new Set(body.messages.map((m) => m.content));
      const missing = chatted.filter((m) => !contents.has(m.content));
      // (One that leaves out messages in silence has done what Chord would, and Chord can't know.)
      if (missing.length === 0 || (kind.left && real(body.messages, body.tools) > context)) continue;
      expect(real(chatted, body.tools), where).toBeGreaterThan(limit);
      const pagesGone = missing.filter((m) => m.content.includes(of.repeat(50)));
      if (pagesGone.length === 0 || kind.mute || crooked) continue;
      const most = [4.5, 4, 3.5, 3.2, 3, 2.5, 2, 1.5, 1.2, 1].map((perChar) => before(chatted, limit * perChar)).find((b) => real(b, body.tools) <= limit * 0.9) ?? [];
      for (const m of pagesGone) expect(most.some((one) => one.content === m.content), `${where}: ${m.content.slice(0, 60)}`).toBe(false);
    }
    if (turn.tooLong) {
      expect(end.error?.message, where).toContain('more than m:1b can read at once');
      continue;
    }
    expect(end.status, `${where} ${end.error?.message ?? ''}`).toBe(turn.does === 'is stopped' ? 'interrupted' : turn.does === 'fails' ? 'error' : 'done');
    if (turn.does) continue;
    // Nothing shows twice, and nothing is asked again once it has been answered.
    expect(replied, where).toHaveLength(1);
    const [{ body, tokens, answer }] = replied as [(typeof replied)[number]];
    expect(shown, where).toBe(answer);
    // There's room for the answer, unless nobody can say how many tokens that was.
    if (!(kind.left && tokens > context)) expect(tokens, where).toBeLessThanOrEqual(kind.mute ? context : limit);
    const page = turn.pages && pageIn(body, of)!;
    // The last exchange goes only for a page that's whole without it.
    const exchange = real([{ role: 'user', content: last.asked }, { role: 'assistant', content: last.answer }]);
    const crowded = page && page.range.end === page.range.total && tokens + exchange > limit * 0.9;
    if (n > 0 && !kind.mute && !crooked && !crowded) {
      expect(body.messages.some((m) => m.role === 'assistant' && m.content === last.answer), where).toBe(true);
      expect(body.messages.some((m) => m.role === 'user' && m.content === last.asked), where).toBe(true);
    }
    if (turn.picture) expect(body.messages.some((m) => m.content === asked && m.images?.length === 1), where).toBe(true);
    if (turn.says.startsWith('And its colour')) expect(body.messages.some((m) => m.images), where).toBe(true);
    if (page !== undefined) {
      expect(page, where).not.toBeNull();
      expect(page.content.length, where).toBe(page.range.end - page.range.start);
      expect(page.content.length, where).toBeGreaterThanOrEqual(Math.min(turn.pages!.at(-1)!, limit / 8));
      // All of it, or what there's room for.
      const whole = page.content.length >= Math.min(turn.pages!.at(-1)!, 96_000) || page.range.end === page.range.total;
      if (!whole) expect(tokens, where).toBeGreaterThan(limit * (kind.mute ? 0.3 : crooked ? 0.6 : 0.8));
      // And it says which part that is, last of all.
      expect(body.messages.at(-1)!.content, where).toContain(restOfPage({ tab_id: 't1', range: page.range }, false).split(',')[0]!);
    }
    // Whatever has to go, a result is a result, and a page is what it says it is.
    expect(body.messages.filter((m) => m.role === 'tool').every((m) => m.content.startsWith('{')), where).toBe(true);
    const older = pageIn(body, of);
    if (older) expect(older.content.length, where).toBe(older.range.end - older.range.start);
    last = { asked, answer };
  }
  return all;
}

describe('what a local model is sent', () => {
  describe.each(Object.keys(KINDS))('an Ollama that %s', (name) => {
    const kind = KINDS[name]!;
    // (What differs by one token is tried in the smallest context, and the middle one with every third page.)
    it.each(name.includes('one token') ? CONTEXTS.slice(0, 1) : CONTEXTS)('%s tokens: each message is answered, once, with its question, the last exchange and as much of the page as fits', async (context) => {
      for (const [of, perToken] of PAGES.filter((_, n) => context !== 16_384 || n % 3 === 0)) await simulate({ kind, context, of, perToken }, TURNS);
    }, 120_000);

    it('a model that can’t call tools: two pages attached to one question', async () => {
      const turns: Turn[] = [{ says: 'Compare them', pages: [16_000, 16_000] }, { says: 'In short?' }, { says: 'And these?', pages: [25_000, 25_000] }, { says: 'In short?', does: 'is stopped' }, { says: 'In short?' }, { says: 'And this?', pages: [96_000] }, { says: 'In short?' }];
      for (const context of CONTEXTS) for (const [of, perToken] of PAGES) await simulate({ kind, context, of, perToken, tools: false }, turns);
    }, 120_000);

    it('a picture with each message, and a page now and then: every one is answered, and not by asking again and again', async () => {
      const turns = Array.from({ length: 16 }, (_, n): Turn => (n % 5 === 4 ? { says: 'Read it', pages: [30_000], picture: true } : { says: `And what is this? ${'It may be so. '.repeat(20)}`, picture: true }));
      for (const context of CONTEXTS) for (const picture of [250, 1_500, 2_500].filter((p) => p < context / 4)) expect(await simulate({ kind, context, of: 'w', perToken: 4.5, picture }, turns)).toBeLessThanOrEqual(16 * 5);
    }, 120_000);
  });
});
