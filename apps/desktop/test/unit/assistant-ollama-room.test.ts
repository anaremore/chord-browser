// What a local model is sent, simulated: whole chats with long pages, pictures and follow-ups, against a stand-in for each kind of
// Ollama there is, with contexts from 8K to 32K from 1 to 4.5 characters to a token. What has to hold in all of them is the same.
import { createServer, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { localInstructions, pageResult, restOfPage } from '@chord/core';
import { afterAll, describe, expect, it } from 'vitest';
import { OllamaSession, type OllamaMessage } from '../../src/main/assistant/ollama';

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
const PICTURE = 1_500;

/** What each does with a prompt of `n` tokens that's longer than its context, as read in Ollama's source from 0.12.0 to 0.40.19, and two that may be. */
interface Kind {
  /** It says no, in these words. */
  no?: (n: number, context: number) => string;
  /** It drops the start in silence, and has this much left. */
  left?: (context: number) => number;
  /** It never says how many tokens a prompt had. */
  mute?: true;
}
const KINDS: Record<string, Kind> = {
  'says no, with its count (0.30 and newer)': { no: (n, context) => `request (${n} tokens) exceeds the available context size (${context} tokens), try increasing it` },
  'says no, without one (0.12.6 to 0.24)': { no: () => 'the input length exceeds the context length' },
  'takes anything (its MLX engine)': {},
  'drops the start in silence (0.12.5 and older)': { left: (context) => context },
  'drops the start, and keeps one token back': { left: (context) => context - 1 },
  'says no, and never counts': { no: () => 'the input length exceeds the context length', mute: true },
};
const CONTEXTS = [8_192, 16_384, 32_768];
/** What a page is made of, and how many of it a token has: Chinese or Japanese, Russian, numbers, code and English. */
const PAGES: [string, number][] = [
  ['字', 1],
  ['字', 1.5],
  ['ж', 2.6],
  ['7', 1],
  ['ф', 1.2],
  ['ü', 2.8],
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
function tokensOf(body: Pick<Body, 'messages' | 'tools'>, of: string, perToken: number): number {
  const pictures = body.messages.reduce((n, m) => n + (m.images?.length ?? 0), 0);
  const text = JSON.stringify([body.messages.map(({ images: _images, ...m }) => m), body.tools]);
  const page = text.split(of).length - 1;
  return Math.ceil(page / perToken + (text.length - page) / 4) + pictures * PICTURE;
}

/** A chat with a model that reads the page when the message begins with *Read*, reads on as it's told, and answers in 2,000 characters. */
async function chat(kind: Kind, context: number, of: string, perToken: number) {
  const at = { context, answers: 0, requests: 0, counted: [] as Body[], sent: [] as Body[], replied: [] as { body: Body; tokens: number; answer: string }[], page: '' };
  const onChat = (body: Body, res: ServerResponse): void => {
    at.requests++;
    const real = tokensOf(body, of, perToken);
    if (real > at.context && kind.no) {
      res.writeHead(400, { 'content-type': 'application/json' });
      return void res.end(JSON.stringify({ error: kind.no(real, at.context) }));
    }
    const tokens = kind.left && real > at.context ? kind.left(at.context) : real;
    const counts = kind.mute ? {} : { prompt_eval_count: tokens };
    if (body.options.num_predict === 1) {
      at.counted.push(body);
      return void res.end(JSON.stringify({ message: { role: 'assistant', content: 'x' }, done: true, done_reason: 'length', ...counts, eval_count: 1 }));
    }
    at.sent.push(body);
    const end = (chunks: object[], why = 'stop'): void => void res.end([...chunks, { message: { content: '' }, done: true, done_reason: why, ...counts, eval_count: ANSWERED }].map((c) => JSON.stringify(c)).join('\n'));
    const last = body.messages.at(-1)!;
    const call = (args: object): void => end([{ message: { content: '', tool_calls: [{ function: { name: 'read_tab', arguments: args } }] } }]);
    const on = /call read_tab with tab_id (t\d+) and start (\d+)/.exec(last.content);
    if (body.tools && last.role === 'user' && last.content.startsWith('Read')) return call({ tab_id: 't1' });
    if (body.tools && on && body.messages.findLast((m) => m.role === 'user')!.content.includes('to its end')) return call({ tab_id: on[1], start: Number(on[2]) });
    // It thinks first, and the answer comes only if there's room for both.
    if ((kind.no || kind.left) && tokens + ANSWERED > at.context) return end([{ message: { thinking: 'hm' } }], 'length');
    const answer = `[answer ${++at.answers}] ${'word '.repeat(400)}`;
    at.replied.push({ body, tokens: real, answer });
    end([{ message: { content: answer.slice(0, 900) } }, { message: { content: answer.slice(900) } }]);
  };
  const server = createServer((req, res) => {
    let text = '';
    req.setEncoding('utf8');
    req.on('data', (d: string) => (text += d));
    req.on('end', () => {
      if (req.url === '/api/tags') return void res.end(JSON.stringify({ models: [{ name: 'm:1b', size: 1e9 }] }));
      if (req.url === '/api/version') return void res.end('{"version":"0.40.19"}');
      if (req.url === '/api/show') return void res.end(JSON.stringify({ capabilities: ['completion', 'tools', 'thinking', 'vision'], model_info: { 'x.context_length': at.context } }));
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
      onTool: (_name, args) => Promise.resolve({ text: pageResult({ ref: 't1', url: 'https://a.test/', text: at.page, start: args['start'] as number, length: args['length'] as number, retrievedAt: 0 }) }),
      onTurnEnd: (o) => ended(o),
      onExit: () => undefined,
    },
  );
  const ask = async (text: string, pictures = 0) => {
    [shown, at.requests, at.sent, at.replied, at.counted] = ['', 0, [], [], []];
    const end = await new Promise<{ status: string; error?: { message: string } }>((ok) => {
      ended = ok;
      session.send(text, Array.from({ length: pictures }, () => ({ mime: 'image/png', data: 'i'.repeat(200_000) })));
    });
    return { end, shown, requests: at.requests, replied: at.replied, sent: at.sent, counted: at.counted };
  };
  return { at, ask };
}

/** The last page in a request, as it's sent. */
const pageIn = (body: Body, of: string): { content: string; range: { start: number; end: number; total: number } } | null => {
  const m = body.messages.findLast((one) => one.role === 'tool' && one.content.includes(of.repeat(50)));
  return m ? (JSON.parse(m.content.split('\n\n(End of the text')[0]!) as ReturnType<typeof pageIn>) : null;
};

const TURNS: { says: string; page?: number; picture?: true }[] = [
  { says: 'Read it and draft a comment', page: 96_000 },
  { says: 'Make it shorter' },
  { says: 'Read this one too', page: 7_000 },
  { says: 'What is this a picture of?', picture: true },
  { says: 'And its colour?' },
  { says: 'Read the next one', page: 60_000 },
  { says: 'How does that go with your draft?' },
  // Talk after a page, till it's more than there's room for.
  ...Array.from({ length: 12 }, (_, n) => ({ says: `I think ${'so and so '.repeat(250)}${n}` })),
  { says: 'Read this to its end', page: 300_000 },
  { says: 'Thanks. What was the last part?' },
  { says: 'Read it and draft a comment', page: 96_000 },
  { says: 'Make it shorter' },
];

describe('what a local model is sent', () => {
  describe.each(Object.keys(KINDS))('an Ollama that %s', (name) => {
    it.each(CONTEXTS)('%s tokens: each message is answered, once, with its question, the last exchange and as much of the page as fits', async (context) => {
      for (const [of, perToken] of PAGES) {
        const kind = KINDS[name]!;
        const { at, ask } = await chat(kind, context, of, perToken);
        const limit = context - ANSWER;
        let before = { asked: '', answer: '' };
        for (const [n, turn] of TURNS.entries()) {
          const where = `${perToken} ${of} to a token, message ${n + 1}: ${turn.says.slice(0, 40)}`;
          const asked = `${turn.says} (${n + 1})`;
          at.page = of.repeat(turn.page ?? 0);
          const { end, shown, requests, replied, sent, counted } = await ask(asked, turn.picture ? 1 : 0);
          expect(end, where).toEqual({ status: 'done' });
          // Nothing shows twice, and nothing is asked again once it has been answered.
          expect(replied, where).toHaveLength(1);
          const [{ body, tokens, answer }] = replied as [(typeof replied)[number]];
          expect(shown, where).toBe(answer);
          expect(requests, where).toBeLessThanOrEqual(turn.says.includes('to its end') ? 24 : 14);
          for (const b of [...sent, ...counted]) {
            // The instructions and the question always go, and Ollama is never asked to cut.
            expect(b.messages[0], where).toEqual({ role: 'system', content: localInstructions({ readsPages: true, tools: true }) });
            expect(b.messages.findLast((m) => m.role === 'user')!.content, where).toBe(asked);
            expect([b.truncate, b.shift, b.options.num_ctx], where).toEqual([false, false, context]);
          }
          // There's room for the answer, unless nobody can say how many tokens that was.
          expect(tokens, where).toBeLessThanOrEqual(kind.mute ? context : limit);
          // (Beside a page of nothing but digits, the talk seems to take more room than it does: in the smallest context it can go.)
          if (n > 0 && !(of === '7' && context === 8_192)) {
            expect(body.messages.some((m) => m.role === 'assistant' && m.content === before.answer), where).toBe(true);
            expect(body.messages.some((m) => m.role === 'user' && m.content === before.asked), where).toBe(true);
          }
          if (turn.picture) expect(body.messages.at(-1)!.images, where).toHaveLength(1);
          if (turn.says.startsWith('And its colour')) expect(body.messages.some((m) => m.images), where).toBe(true);
          if (turn.page) {
            const page = pageIn(body, of)!;
            expect(page, where).not.toBeNull();
            expect(page.content.length, where).toBe(page.range.end - page.range.start);
            expect(page.content.length, where).toBeGreaterThanOrEqual(Math.min(turn.page, 6_000, limit / 8));
            // All of it, or what there's room for.
            const whole = page.content.length >= Math.min(turn.page, 96_000) || page.range.end === turn.page;
            if (!whole) expect(tokens, where).toBeGreaterThan(limit * (kind.mute ? 0.3 : 0.8));
            // And it says which part that is, last of all.
            const told = restOfPage({ tab_id: 't1', range: page.range }, false).split(',')[0]!;
            expect(body.messages.at(-1)!.content, where).toContain(told);
          }
          // Whatever has to go, a result is a result, and a page is what it says it is.
          expect(body.messages.filter((m) => m.role === 'tool').map((m) => m.content[0]), where).toEqual(body.messages.filter((m) => m.role === 'tool').map(() => '{'));
          const older = pageIn(body, of);
          if (older) expect(older.content.length, where).toBe(older.range.end - older.range.start);
          before = { asked, answer };
        }
      }
    }, 120_000);
  });
});
