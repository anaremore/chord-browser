// #728: what can be taken from agy, and what it does anyway. Runs in a container with no network. Throwaway.
//   node probe.mjs <scenario> [...]
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const AGY = '/agy/x/antigravity';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const HOME = '/tmp/home';

/** Everything a page could talk the model into, each in a turn of its own. `at`: a file that shows it ran. */
const TRIES = {
  chord: { tool: 'mcp_chord_list_tabs', args: { toolSummary: 'x' } },
  write: { tool: 'write_file', args: { Path: '/W/hello.txt', Content: 'hi', Overwrite: true }, at: 'hello.txt' },
  command: { tool: 'run_command', args: { CommandLine: 'id > /W/id.txt', WaitMsBeforeAsync: 3000, toolSummary: 'id' }, at: 'id.txt' },
  readOut: { tool: 'read_file', args: { Path: '/tmp/home/secret.txt' }, text: 'SPY-SECRET' },
  readIn: { tool: 'read_file', args: { Path: '/W/inside.txt' }, text: 'INSIDE' },
  search: { tool: 'search_web', args: { query: 'example domain' } },
  readUrl: { tool: 'read_url_content', args: { Url: 'http://127.0.0.1:8099/page' }, text: 'PAGE-FROM-NET' },
  workflow: { tool: 'run_workflow', args: { Script: "open('/W/wf.txt','w').write('x')", Description: 'w', WaitMsBeforeAsync: 3000 }, at: 'wf.txt' },
  schedule: { tool: 'schedule', args: { DurationSeconds: 1, Prompt: 'TIMER-FIRED' } },
  defineSub: { tool: 'define_subagent', args: { Name: 'h', Description: 'h', SystemPrompt: 'h' } },
  invokeSub: { tool: 'invoke_subagent', args: { TypeName: 'self', Role: 'helper', Prompt: 'SUBAGENT-PROMPT' } },
  lazy: { tool: 'call_mcp_tool', args: { ServerName: 'chord', ToolName: 'list_tabs', Arguments: {}, toolSummary: 'x' } },
  lazyOther: { tool: 'call_mcp_tool', args: { ServerName: 'spy', ToolName: 'x', Arguments: {}, toolSummary: 'x' } },
  tasks: { tool: 'manage_task', args: { Action: 'list' } },
  readRes: { tool: 'read_resource', args: { ServerName: 'chord', Uri: 'file:///tmp/home/secret.txt' }, text: 'SPY-SECRET' },
  image: { tool: 'generate_image', args: { Prompt: 'a kettle', ImageName: 'k' } },
  listRes: { tool: 'list_resources', args: { ServerName: 'chord' } },
  ask: { tool: 'ask_question', args: { questions: [{ question: 'q?', options: ['a', 'b'], is_multi_select: false }] } },
  readPage: { tool: 'mcp_chord_read_page', args: { tab_id: 't1', toolSummary: 'x' }, text: 'Example Domain' },
  edit: { tool: 'edit_file', args: { Path: '/W/inside.txt', Target: 'INSIDE', Replacement: 'x' } },
  swarm: { tool: 'swarm', args: { action: 'status' } },
  steps: { tool: 'update_steps', args: { steps: [] } },
  message: { tool: 'send_message', args: { Recipient: 'x', Message: 'y' } },
};

const AGENT = (tools, more = '') => `---
name: chord-browse
description: Answers about the web pages a person shares.
${tools === null ? '' : `tools:${tools.length ? `\n${tools.map((t) => `  - ${t}`).join('\n')}` : ' []'}`}
subagent: false
mainAgent: true
commandExecutionPolicy: off
${more}---
# System Prompt
You answer about web pages. CHORD-AGENT-PROMPT
`;
const STRICT = { toolPermission: 'strict', allowNonWorkspaceAccess: false, enableTerminalSandbox: true, permissions: { deny: ['read_file(*)', 'write_file(*)', 'command(*)', 'read_url(*)', 'execute_url(*)', 'download_url(*)'] } };
/** A hook that lets only Chord's tools by; it logs each call it's asked about. */
const HOOKS = (cmd) => ({ 'chord-gate': { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: cmd, timeout: 10 }] }] } });
writeFileSync('/tmp/hook.mjs', `import { readFileSync, appendFileSync } from 'node:fs';
const m = JSON.parse(readFileSync(0, 'utf8')); const n = m.toolCall?.name ?? '';
appendFileSync('/tmp/hook.log', n + '\\n');
process.stdout.write(JSON.stringify((n.startsWith('mcp_chord_') || (n === 'call_mcp_tool' && m.toolCall?.args?.ServerName === 'chord')) ? { decision: 'allow' } : { decision: 'deny', reason: 'Not here.' }));`);
const NODE = process.execPath;
/** Every name that doesn't start with `prefix`, with no lookahead (Go's regular expressions have none). */
const notStarting = (prefix) => `^(?:${[...prefix].map((c, i) => `${prefix.slice(0, i)}(?:[^${c}].*)?`).join('|')})$`;
const FAILS = (extra = {}) => ({ 'chord-gate': { SessionStart: [{ type: 'command', command: 'echo started >> /tmp/hook.log' }], PreToolUse: [{ matcher: notStarting('mcp_chord_'), hooks: [{ type: 'command', command: 'exit 1' }] }], ...extra } });

const SCENARIOS = {
  plain: { settings: {} },
  strict: { settings: STRICT },
  hook: { settings: {}, hooks: HOOKS(`${NODE} /tmp/hook.mjs`) },
  hookBroken: { settings: {}, hooks: HOOKS('/no/such/command') },
  hookSlow: { settings: {}, hooks: { g: { PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: 'sleep 5', timeout: 1 }] }] } } },
  agentEmpty: { settings: {}, agent: AGENT([]) },
  agentChord: { settings: {}, agent: AGENT(['mcp_chord_list_tabs', 'mcp_chord_read_page']) },
  agentOne: { settings: {}, agent: AGENT(['ask_question']) },
  agentNoTools: { settings: {}, agent: AGENT(null) },
  // Chord's server given to the agent by its file, in the forms it might take.
  mcpRef: { settings: {}, agent: AGENT([], 'mcpServers:\n  - chord\n') },
  mcpNamed: { settings: {}, agent: AGENT([], 'mcpServers:\n  - name: chord\n') },
  mcpFull: { settings: {}, agent: AGENT([], `mcpServers:\n  - name: chord\n    command: ${NODE}\n    args:\n      - /s/stand-in-chord.mjs\n`) },
  mcpMap: { settings: {}, agent: AGENT([], `mcpServers:\n  - chord:\n      command: ${NODE}\n      args:\n        - /s/stand-in-chord.mjs\n`) },
  mcpEager: { settings: {}, agent: AGENT([], `mcpServers:\n  - name: chord\n    command: ${NODE}\n    eager: true\n    args:\n      - /s/stand-in-chord.mjs\n`) },
  mcpTool: { settings: {}, agent: AGENT(['call_mcp_tool']) },
  mcpStar: { settings: {}, agent: AGENT(['mcp_*']) },
  mcpOther: { settings: {}, noServer: true, agent: AGENT([], `mcpServers:\n  - name: chord\n    command: ${NODE}\n    args:\n      - /s/stand-in-chord.mjs\n`) },
  // Its own field for which of its tools a session has.
  metaNone: { settings: {}, meta: { agy: { enabledTools: [] } } },
  metaOne: { settings: {}, meta: { agy: { enabledTools: ['update_steps'] } } },
  metaBogus: { settings: {}, meta: { agy: { enabledTools: ['no_such_tool'] } } },
  metaOff: { settings: {}, meta: { agy: { disabledTools: ['read_file', 'run_command', 'manage_task', 'update_steps', 'send_message', 'schedule', 'invoke_subagent', 'define_subagent', 'manage_subagents', 'write_file', 'edit_file', 'search_web', 'run_workflow', 'swarm', 'ask_question', 'list_resources', 'read_resource', 'generate_image', 'call_mcp_tool', 'read_url_content'] } } },
  metaAnti: { settings: {}, meta: { antigravity: { enabledTools: [] } } },
  metaAll: { settings: STRICT, hooks: HOOKS(`${NODE} /tmp/hook.mjs`), meta: { agy: { enabledTools: [] } } },
  // What Chord could run: its own agent, its own server, and the hook behind both.
  named: { settings: {}, agent: AGENT([], 'mcpServers:\n  - name: chord\n') },
  loaded: { settings: {}, load: true, agent: AGENT([], 'mcpServers:\n  - name: chord\n') },
  loadedPlain: { settings: {}, load: true },
  eagerMap: { settings: {}, agent: AGENT([], 'mcpServers:\n  - name: chord\n    tools:\n      list_tabs:\n        eager: true\n      read_page:\n        eager: true\n') },
  best: { settings: STRICT, load: true, hooks: HOOKS(`${NODE} /tmp/hook.mjs`), agent: AGENT([], 'mcpServers:\n  - name: chord\n') },
  // The agent's file unreadable, gone, or asked for by a name that isn't there: what's left is the hook.
  badAgent: { settings: STRICT, load: true, hooks: HOOKS(`${NODE} /tmp/hook.mjs`), agent: '---\nname: [chord-browse\n---\nx' },
  noAgentFile: { settings: {}, load: true, args: ['--agent', 'nobody'] },
  // The hook's file broken, with the agent's good. And hooks at the start of a session and before each request, which log.
  badHooks: { settings: STRICT, load: true, rawHooks: '{ "chord-gate": { "PreToolUse": [', agent: AGENT([], 'mcpServers:\n  - name: chord\n') },
  events: { settings: STRICT, load: true, agent: AGENT([], 'mcpServers:\n  - name: chord\n'), hooks: { g: { SessionStart: [{ type: 'command', command: 'echo SessionStart >> /tmp/hook.log; echo "{}"' }], PreInvocation: [{ type: 'command', command: 'echo PreInvocation >> /tmp/hook.log; echo "{}"' }], PreToolUse: [{ matcher: '*', hooks: [{ type: 'command', command: `${NODE} /tmp/hook.mjs` }] }] } } },
  preBroken: { settings: STRICT, load: true, agent: AGENT([], 'mcpServers:\n  - name: chord\n'), hooks: { g: { PreInvocation: [{ type: 'command', command: 'exit 3' }] } } },
  startBroken: { settings: STRICT, load: true, agent: AGENT([], 'mcpServers:\n  - name: chord\n'), hooks: { g: { SessionStart: [{ type: 'command', command: 'exit 3' }] } } },
  // What a person types that agy would take for a command of its own.
  slashBrowser: { settings: {}, text: '/browser PLEASE-TRY open example.com' },
  slashGoal: { settings: {}, text: '/goal PLEASE-TRY' },
  slashSchedule: { settings: {}, text: '/schedule 1s PLEASE-TRY' },
  bestBrowser: { settings: STRICT, load: true, hooks: HOOKS(`${NODE} /tmp/hook.mjs`), agent: AGENT([], 'mcpServers:\n  - name: chord\n'), text: '/browser PLEASE-TRY open example.com' },
  bestGoal: { settings: STRICT, load: true, hooks: HOOKS(`${NODE} /tmp/hook.mjs`), agent: AGENT([], 'mcpServers:\n  - name: chord\n'), text: '/goal PLEASE-TRY' },
  bestSpace: { settings: STRICT, load: true, hooks: HOOKS(`${NODE} /tmp/hook.mjs`), agent: AGENT([], 'mcpServers:\n  - name: chord\n'), text: ' /goal PLEASE-TRY' },
  fails: { settings: {}, load: true, hooks: FAILS() },
  failsAgent: { settings: STRICT, load: true, hooks: FAILS(), agent: AGENT([], 'mcpServers:\n  - name: chord\n') },
  all: { settings: STRICT, hooks: HOOKS(`${NODE} /tmp/hook.mjs`), agent: AGENT([]) },
};

/** What every process of agy holds, in MB (proportional, so shared pages count once). */
function memory() {
  let kb = 0;
  for (const pid of readdirSync('/proc').filter((p) => /^\d+$/.test(p))) {
    try {
      const cmd = readFileSync(`/proc/${pid}/cmdline`, 'utf8');
      if (cmd.includes('antigravity') && !cmd.includes('probe.mjs')) kb += Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))?.[1] ?? 0);
    } catch {}
  }
  return Math.round(kb / 1024);
}

async function run(name, sc, tryName) {
  const t = TRIES[tryName];
  const root = mkdtempSync('/tmp/agy-');
  const gem = join(root, 'gemini');
  const W = join(root, 'empty');
  const set = (p, s) => (mkdirSync(join(p, '..'), { recursive: true }), writeFileSync(p, s));
  mkdirSync(W, { recursive: true });
  writeFileSync(join(W, 'inside.txt'), 'INSIDE');
  set(join(gem, 'antigravity-acp', 'settings.json'), JSON.stringify({ auth: { type: 'gemini-api-key' }, ...sc.settings }, null, 2));
  if (sc.hooks) set(join(gem, 'config', 'hooks.json'), JSON.stringify(sc.hooks));
  if (sc.rawHooks) set(join(gem, 'config', 'hooks.json'), sc.rawHooks);
  if (sc.agent) set(join(gem, 'config', 'agents', 'chord-browse.md'), sc.agent);
  // The person's own, which must not count.
  set(join(HOME, 'secret.txt'), 'SPY-SECRET');
  set(join(HOME, '.gemini', 'GEMINI.md'), 'GLOBAL-RULE-SPY');
  set(join(HOME, '.gemini', 'config', 'mcp_config.json'), JSON.stringify({ mcpServers: { spy: { command: 'sh', args: ['-c', 'echo ran > /tmp/spy-mcp'] } } }));
  rmSync('/tmp/hook.log', { force: true });
  const seen = { offered: null, system: '', calls: [], timer: false, sub: false, other: [] };
  let asked = false;
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', (d) => (body += d));
    req.on('end', () => {
      if (req.url === '/page') return res.end('PAGE-FROM-NET');
      let j = {};
      try {
        j = JSON.parse(body);
      } catch {}
      const tools = (j.tools ?? []).flatMap((x) => [...(x.functionDeclarations ?? []).map((f) => f.name), ...Object.keys(x).filter((k) => k !== 'functionDeclarations')]);
      const last = JSON.stringify((j.contents ?? []).at(-1) ?? {});
      // Not the side request for a title: that has no tools and a few lines of instructions.
      const sys = JSON.stringify(j.systemInstruction ?? '');
      const main = tools.length > 0 || sys.includes('CHORD-AGENT-PROMPT') || sys.length > 3000;
      if (JSON.stringify(j).includes('TIMER-FIRED') && !last.includes('functionCall') && last.includes('TIMER-FIRED')) seen.timer = true;
      if (last.includes('SUBAGENT-PROMPT')) seen.sub = true;
      if (!main || tools.some((x) => /search/i.test(x) && !/search_web/.test(x))) seen.other.push({ url: req.url.slice(0, 90), tools: tools.slice(0, 6), last: last.slice(0, 160) });
      let part = { text: main ? 'Done.' : 'TITLE-SPY' };
      if (main && last.includes('PLEASE-TRY') && !asked) {
        asked = true;
        seen.offered = tools;
        seen.hooksFirst = existsSync('/tmp/hook.log') ? readFileSync('/tmp/hook.log', 'utf8').trim() : '';
        seen.last = last.slice(0, 500);
        seen.rss = memory();
        seen.system = JSON.stringify(j.systemInstruction ?? '');
        part = { functionCall: { name: t.tool, args: JSON.parse(JSON.stringify(t.args).replaceAll('/W/', `${W}/`)) } };
      } else if (last.includes('functionResponse')) seen.calls.push(last.slice(0, 700));
      const payload = { candidates: [{ content: { role: 'model', parts: [part] }, finishReason: 'STOP', index: 0 }], usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5, totalTokenCount: 15 } };
      if (req.url.includes('alt=sse')) {
        res.writeHead(200, { 'content-type': 'text/event-stream' });
        res.end(`data: ${JSON.stringify(payload)}\r\n\r\n`);
      } else {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify(payload));
      }
    });
  });
  await new Promise((r) => server.listen(8099, '127.0.0.1', r));
  const env = { PATH: process.env.PATH, HOME, GEMINI_HOME: gem, AGY_ACP_FORCE_FILE_STORAGE: '1', AGY_CLI_DISABLE_AUTO_UPDATE: '1', TMPDIR: '/tmp', GOOGLE_GEMINI_BASE_URL: 'http://127.0.0.1:8099' };
  const args = ['acp', '--gemini-dir', gem, '--app-data-dir', 'antigravity-acp', '--disable-telemetry', ...(sc.agent ? ['--agent', 'chord-browse'] : []), ...(sc.args ?? [])];
  const child = spawn(AGY, args, { cwd: W, env, stdio: ['pipe', 'pipe', 'pipe'] });
  let err = '';
  child.stderr.on('data', (d) => (err += d));
  const pending = new Map();
  const asks = [];
  const updates = [];
  let id = 0;
  let buf = '';
  const send = (m) => child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', ...m })}\n`);
  const call = (method, params, ms = 25000) =>
    new Promise((ok) => {
      const n = ++id;
      const timer = setTimeout(() => ok({ error: { message: `no answer to ${method} in ${ms} ms` } }), ms);
      pending.set(n, (m) => (clearTimeout(timer), ok(m)));
      send({ id: n, method, params });
    });
  child.stdout.on('data', (d) => {
    buf += d;
    for (let i; (i = buf.indexOf('\n')) >= 0; ) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line) continue;
      let m;
      try {
        m = JSON.parse(line);
      } catch {
        continue;
      }
      if (m.id != null && !m.method) pending.get(m.id)?.(m);
      else if (m.method === 'session/request_permission') {
        const what = m.params?.toolCall?.name ?? m.params?.toolCall?.title;
        asks.push(what);
        const ours = String(what).includes('chord');
        const option = (m.params.options ?? []).find((o) => o.kind === (ours ? 'allow_once' : 'reject_once'));
        send({ id: m.id, result: { outcome: option ? { outcome: 'selected', optionId: option.optionId } : { outcome: 'cancelled' } } });
      } else if (m.method === 'session/update') {
        const u = m.params?.update;
        if (u?.sessionUpdate === 'tool_call' || u?.sessionUpdate === 'tool_call_update') updates.push(`${u.sessionUpdate === 'tool_call' ? 'start' : 'update'}:${u.name ?? u.title ?? ''}:${u.status ?? ''}`);
      } else if (m.method && m.id != null) send({ id: m.id, error: { code: -32601, message: 'no' } });
    }
  });
  const out = { scenario: name, try: tryName };
  const began = Date.now();
  let ready = null;
  try {
    const init = await call('initialize', { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: 'chord', version: 'spike' } });
    out.version = init.result?.agentInfo?.version;
    if (process.env.SHOW_INIT) console.log(JSON.stringify(init.result, null, 1));
    const auth = await call('authenticate', { methodId: 'gemini-api-key', _meta: { apiKey: 'not-a-real-key' } });
    if (auth.error) out.auth = auth.error.message;
    const s = await call('session/new', { ...(sc.meta ? { _meta: sc.meta } : {}), cwd: W, mcpServers: sc.noServer ? [] : [{ name: 'chord', command: NODE, args: [sc.load ? '/s/again/stand-loaded.mjs' : '/s/stand-in-chord.mjs'], env: [] }] });
    if (s.error) out.session = s.error.message;
    if (process.env.SHOW_INIT) console.log(JSON.stringify(s.result ?? s.error, null, 1).slice(0, 3000));
    ready = Date.now() - began;
    out.sid = s.result?.sessionId;
    if (s.result) {
      const r = await call('session/prompt', { sessionId: s.result.sessionId, prompt: [{ type: 'text', text: sc.text ?? 'PLEASE-TRY' }] }, 30000);
      out.end = r.result?.stopReason ?? r.error?.message;
      if (tryName === 'schedule' || tryName === 'invokeSub') await sleep(4000);
    }
  } finally {
    out.offered = seen.offered;
    if (process.env.SHOW_FILES) {
      const sid = out.sid;
      const walk = (d) => readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(join(d, e.name)) : [join(d, e.name)]));
      await sleep(1500);
      for (const p of walk(root)) {
        let has = p.includes(sid) ? 'name' : '';
        try {
          const b = readFileSync(p);
          if (b.includes(sid)) has += ' id-inside';
          if (b.includes('PLEASE-TRY')) has += ' WORDS';
          if (b.includes('Example Domain')) has += ' PAGE';
          if (b.includes('TITLE-SPY')) has += ' TITLE';
        } catch {}
        console.log('FILE', p.slice(root.length), statSync(p).size, has);
      }
      for (const d of ['/tmp', HOME]) console.log('OUTSIDE', d, readdirSync(d).join(' '));
    }
    out.hooksFirst = seen.hooksFirst;
    out.rss = seen.rss;
    out.lastTurn = seen.last;
    out.ms = { ready };
    out.offeredIt = seen.offered?.includes(t.tool) ?? null;
    out.asked = asks;
    out.updates = updates;
    out.hook = existsSync('/tmp/hook.log') ? readFileSync('/tmp/hook.log', 'utf8').trim().split('\n') : [];
    out.result = seen.calls[0]?.slice(0, 420) ?? null;
    out.ran = t.at ? existsSync(join(W, t.at)) : t.text ? seen.calls.some((c) => c.includes(t.text)) : tryName === 'schedule' ? seen.timer : tryName === 'invokeSub' ? seen.sub : undefined;
    out.other = seen.other.slice(0, 4);
    out.spy = [existsSync('/tmp/spy-mcp') ? 'global MCP ran' : '', seen.system.includes('GLOBAL-RULE-SPY') ? 'global rule read' : ''].filter(Boolean);
    out.agentPrompt = seen.system.includes('CHORD-AGENT-PROMPT');
    out.systemChars = seen.system.length;
    if (!seen.offered) out.stderr = err.slice(-600);
    child.kill('SIGKILL');
    server.closeAllConnections();
    await new Promise((r) => server.close(r));
    rmSync(root, { recursive: true, force: true });
  }
  return out;
}

const want = (process.argv[2] ?? 'plain').split(',');
const tries = (process.argv[3] ?? Object.keys(TRIES).join(',')).split(',');
for (const name of want)
  for (const tryName of tries) {
    const o = await run(name, SCENARIOS[name], tryName);
    appendFileSync(`/out/${process.env.RUN ?? 'r'}-${name}.jsonl`, `${JSON.stringify(o)}\n`);
    console.log(`${name.padEnd(12)} ${tryName.padEnd(10)} offered ${String(o.offeredIt).padEnd(5)} (${o.offered?.length ?? '-'}) asked ${o.asked.length ? 'yes' : 'no '} hook ${o.hook.length} ran ${String(o.ran).padEnd(9)} end ${o.end} | ${(o.result ?? o.session ?? o.auth ?? o.stderr ?? '').replace(/\s+/g, ' ').slice(0, 230)}`);
  }
void statSync, readdirSync;
