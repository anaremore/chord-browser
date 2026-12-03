// The words while you talk, simulated: real passes of the real engine over the sound there'd be by then, with a stated cost for each pass.
import { createRequire } from 'node:module'; import fs from 'node:fs'; import { load } from './proper.mjs'; import { toText } from '../proper/words.mjs';
const ort = createRequire(process.cwd() + '/apps/desktop/package.json')('onnxruntime-web'); const W = import.meta.dirname + '/..', read = (f) => fs.readFileSync(W + '/' + f), model = (f) => fs.readFileSync(process.cwd() + '/speech-model/' + f); ort.env.wasm.numThreads = 4;
const p = await load(ort, { encoder: model('encoder.onnx'), decoder: model('decoder.int8.onnx'), joiner: model('joiner.int8.onnx'), tokens: model('tokens.txt').toString('utf8') }, { externalData: [{ path: 'encoder.data', data: model('encoder.data') }], extra: { session: { disable_prepacking: '1' } } });
const R = 16000, G = 0.1; // seconds, the grid of what the microphone sends
const wav = (f) => { const b = read(f), q = b.subarray(b.indexOf('data') + 8); return new Int16Array(q.buffer.slice(q.byteOffset, q.byteOffset + (q.length & ~1))); };
const every = JSON.parse(read('q/every.json')); const of = (set, n) => every.filter((m) => m.set === set).slice(0, n);
const clips = [...of('command', 40), ...of('accent', 40), ...of('read', 25), ...of('babble5', 20)].map((m) => ({ name: m.file, set: m.set, ref: m.ref, x: wav('q/clips/' + m.file) }));
// Long ones: five sentences each, with the pauses of someone thinking.
const all = [...of('read', 60), ...of('accent', 80)];
for (let i = 0; i < 10; i++) { const parts = [], refs = []; for (let j = 0; j < 5; j++) { const m = all[((i * 5 + j) * 11) % all.length]; refs.push(m.ref); parts.push(wav('q/clips/' + m.file)); parts.push(Int16Array.from({ length: Math.round(R * [0.3, 0.6, 1, 0.45, 0.8][j]) }, (_, k) => ((k * 7919) % 13) - 6)); } const x = new Int16Array(parts.reduce((s, q) => s + q.length, 0)); let at = 0; for (const q of parts) { x.set(q, at); at += q.length; } clips.push({ name: `long${i}`, set: 'long', ref: refs.join(' '), x: x.slice(0, 110 * R) }); }
const COST = { fast: (s) => 0.06 + 0.055 * s, runner: (s) => 0.15 + 0.2 * s, slow: (s) => 0.3 + 0.4 * s };
const norm = (w) => w.toLowerCase().replace(/[^\p{L}\p{N}']/gu, '');
/** Words with the second each ends at, in a pass over from..to. */
async function pass(c, from, to) {
  const key = `${Math.round(from * 10)}-${Math.round(to * 10)}`; c.memo ??= new Map(); if (c.memo.has(key)) return c.memo.get(key);
  const at = []; let last = null; const x = c.x.subarray(Math.round(from * R), Math.round(to * R));
  const r = x.length < 1600 ? { said: [] } : await p.write(x, (place, n, l) => { let b = 0; for (let i = 1; i <= p.blank; i++) if (l[i] > l[b]) b = i; if (b !== p.blank) at.push(place); });
  const words = []; r.said.forEach((id, i) => { const t = p.tokens[id]; if (/^<.+>$/.test(t)) return; const end = from + (at[i] + 1) * 0.08; if (t.startsWith('▁') || !words.length) words.push({ w: t.replace('▁', ''), end }); else { words.at(-1).w += t; words.at(-1).end = end; } });
  const out = words.filter((w) => w.w); c.memo.set(key, out); return out;
}
const energy = (x, a, b) => { let e = 0, n = 0; for (let i = Math.max(0, Math.round(a * R)); i < Math.min(x.length, Math.round(b * R)); i += 4) { e += x[i] ** 2; n++; } return n ? Math.sqrt(e / n) : 0; };
/** Today's cut: past 10 s, at the quietest 0.2 s of the second half. */
function cutToday(x, from) { let q = Infinity, end = from + 10; for (let at = from + 5; at + 0.2 <= from + 10; at += 0.05) { const e = energy(x, at, at + 0.2); if (e < q) { q = e; end = at + 0.1; } } return Math.round(end * 10) / 10; }
/** A pause: 0.5 s much softer than the piece so far, once there's 3 s of it. */
function cutPause(x, from, now) { if (now - from < 3) return null; const loud = energy(x, from, now); return energy(x, now - 0.5, now) < loud * 0.12 ? Math.round((now - 0.25) * 10) / 10 : null; }
async function talk(c, cost, { pauses, agree }) {
  const end = Math.floor((c.x.length / R) * 10) / 10, done = [], shown = []; let from = 0, prev = null, now = 0, busy = 0, lastAudio = 0; const queue = []; let heard = 0; const spans = [];
  let cut = 0; // pieces found so far
  const show = (t, words) => shown.push({ t, words: words.map((w) => w.w) });
  const cuts = (t) => { for (;;) { let to = null; if (pauses) for (let s = Math.max(heard, cut + 3); s <= t + 1e-9; s += G) { if (s - cut > 10) break; to = cutPause(c.x, cut, s); if (to) break; } if (!to && t - cut > 10) to = cutToday(c.x, cut); if (!to) break; queue.push([cut, to]); cut = to; } heard = t; };
  while (now < end) {
    now = Math.round(now * 10) / 10; cuts(now);
    if (queue.length) { const [a, b] = queue.shift(); const w = await pass(c, a, b); const k = COST[cost](b - a); now += k; busy += k; done.push(...w); spans.push([a, b]); from = b; prev = null; show(now, done); continue; }
    if (now - from < 0.5 || now - lastAudio < 0.45 || Math.abs(now * 2 - Math.round(now * 2)) > 1e-6) { now += G; continue; }
    const w = await pass(c, from, now); const k = COST[cost](now - from); lastAudio = now; now += k; busy += k;
    let keep = w; if (agree) { let n = 0; while (prev && n < w.length && n < prev.length && norm(w[n].w) === norm(prev[n].w)) n++; keep = w.slice(0, n); prev = w; }
    show(now, [...done, ...keep]);
  }
  cuts(end); const left = [...queue, ...(end - cut > 0.05 ? [[cut, end]] : [])]; let wait = Math.max(0, now - end); for (const [a, b] of left) { wait += COST[cost](b - a); done.push(...(await pass(c, a, b))); }
  return { shown, final: done, busy, end, wait, lastPiece: left.length ? COST[cost](left.at(-1)[1] - left.at(-1)[0]) : 0 };
}
/** Index of each final word in what was shown, by longest common subsequence. */
function match(a, b) { const n = a.length, m = b.length, t = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1)); for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) t[i][j] = a[i] === b[j] ? t[i + 1][j + 1] + 1 : Math.max(t[i + 1][j], t[i][j + 1]); const out = new Set(); for (let i = 0, j = 0; i < n && j < m; ) if (a[i] === b[j]) { out.add(i); i++; j++; } else if (t[i + 1][j] >= t[i][j + 1]) i++; else j++; return out; }
const q = (v, f) => { const s = [...v].sort((a, b) => a - b); return s.length ? +s[Math.min(s.length - 1, Math.floor(f * s.length))].toFixed(2) : null; };
const rows = [], texts = {};
for (const pauses of [false, true]) for (const agree of [false, true]) for (const cost of Object.keys(COST)) {
  const by = {};
  for (const c of clips) {
    const r = await talk(c, cost, { pauses, agree }), g = (by[c.set] ??= { delay: [], words: 0, live: 0, changed: 0, shownWords: 0, busy: 0, sec: 0, wait: [] });
    const fin = r.final.map((w) => norm(w.w)); const first = new Map();
    let before = []; for (const s of r.shown) { const now = s.words.map(norm); for (const i of match(fin, now)) if (!first.has(i)) first.set(i, s.t); let same = 0; while (same < before.length && before[same] === now[same]) same++; g.changed += before.length - same; g.shownWords += Math.max(0, now.length - same); before = now; }
    r.final.forEach((w, i) => { g.words++; if (first.has(i) && first.get(i) <= r.end) { g.live++; g.delay.push(first.get(i) - w.end); } });
    g.busy += r.busy; g.sec += r.end; g.wait.push(r.wait); (texts[`${pauses}`] ??= {})[c.name] = r.final.map((w) => w.w).join(' ');
  }
  for (const [set, g] of Object.entries(by)) rows.push({ cut: pauses ? 'pauses' : 'today', show: agree ? 'agreed' : 'all', cost, set, delay50: q(g.delay, 0.5), delay90: q(g.delay, 0.9), live: Math.round((100 * g.live) / g.words), changedPer100: Math.round((100 * g.changed) / Math.max(1, g.words)), busy: Math.round((100 * g.busy) / g.sec), wait50: q(g.wait, 0.5), wait90: q(g.wait, 0.9) });
  fs.writeFileSync(W + '/live/rows.json', JSON.stringify({ rows, texts, refs: Object.fromEntries(clips.map((c) => [c.name, { set: c.set, ref: c.ref }])) }, null, 1)); console.log(pauses, agree, cost, new Date().toISOString(), JSON.stringify(rows.slice(-Object.keys(by).length)));
}
process.exit(0);
