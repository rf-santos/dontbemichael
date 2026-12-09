'use strict';

/**
 * OpenCode lifecycle bridge — Phase 3 (docs/designs/opencode.md §5,
 * docs/opencode-phase3-evidence.md).
 *
 * The plugin (opencodeBridge.ts) forwards OpenCode server events to the
 * HookServer, which translates them and runs the SAME handle() the other
 * engines get; the watcher (opencodeWatcher.ts) is the polling fallback
 * that drains the inbox when the plugin is down. The live 2.2.7 server
 * proof is in docs/opencode-phase3-evidence.md, not in this file: these
 * tests pin the translation, the watcher decisions, and the hook reuse
 * (drain, stuck relay, tool gates, breaker feed, usage snapshot) with
 * fakes, plus the plugin source itself.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const electron = require.resolve('electron');
require.cache[electron] ??= {
  id: electron, filename: electron, loaded: true,
  exports: { Notification: class { show() {} static isSupported() { return false; } } }
};

const BRIDGE = loadTs('src/main/opencodeBridge.ts');
const WATCHER = loadTs('src/main/opencodeWatcher.ts');
const SRV = loadTs('src/main/opencodeServer.ts');
const { HiveManager } = loadTs('src/main/hive.ts');
const { HookServer } = loadTs('src/main/hooks.ts');

const frame = (kind, extra = {}) => ({
  source: 'opencode', kind, agent_id: 'pam', session_id: 'ses_test1', cwd: '/tmp/agents/pam', ...extra
});

test('translation: session lifecycle events map to the shared hook names', () => {
  // Value: protects=the bridge speaks the hook names HookServer already handles; fails_when=an event maps to the wrong hook or to nothing; why_new=Phase 3; seam=pure; no_claim=a live server (see docs/opencode-phase3-evidence.md)
  assert.deepEqual(BRIDGE.translateOpencodeEvent(frame('session-start')), {
    agent_id: 'pam', session_id: 'ses_test1', cwd: '/tmp/agents/pam',
    hook_event_name: 'SessionStart', source: 'opencode'
  });
  assert.equal(BRIDGE.translateOpencodeEvent(frame('prompt-submit')).hook_event_name, 'UserPromptSubmit');
  assert.equal(BRIDGE.translateOpencodeEvent(frame('stop', { outcome: 'succeeded' })).hook_event_name, 'Stop');
  assert.equal(BRIDGE.translateOpencodeEvent(frame('stop', { outcome: 'failed' })).hook_event_name, 'Stop');
  assert.deepEqual(BRIDGE.translateOpencodeEvent(frame('compact')), {
    agent_id: 'pam', session_id: 'ses_test1', cwd: '/tmp/agents/pam',
    hook_event_name: 'SessionStart', source: 'compact'
  });
  assert.equal(BRIDGE.translateOpencodeEvent(frame('bogus-kind')), null, 'unknown kind is ignored, never thrown');
  assert.equal(BRIDGE.translateOpencodeEvent(null), null);
  assert.equal(BRIDGE.translateOpencodeEvent({ source: 'claude', kind: 'stop' }), null, 'not an opencode frame');
});

test('translation: tool calls map to Claude tool names the gates check', () => {
  // Value: protects=the folder/web/question gates see OpenCode tools under the names they check; fails_when=a tool keeps its OpenCode id and slips a gate; why_new=Phase 3; seam=pure; no_claim=a live tool call
  const before = (tool, input) => BRIDGE.translateOpencodeEvent(frame('tool-before', { tool, tool_input: input, tool_use_id: 'call_1' }));
  assert.deepEqual(before('read', { path: '/a/b.txt' }), {
    agent_id: 'pam', session_id: 'ses_test1', cwd: '/tmp/agents/pam',
    hook_event_name: 'PreToolUse', tool_name: 'Read', tool_input: { path: '/a/b.txt' }, tool_use_id: 'call_1'
  });
  assert.equal(before('shell', { command: 'ls' }).tool_name, 'Bash');
  assert.equal(before('shell', { command: 'ls' }).tool_name, 'Bash', 'the live shell tool id is shell in 2.2.7 (Phase 4)');
  assert.equal(before('bash', { command: 'ls' }).tool_name, 'Bash', 'bash is the permission-map key / alias, mapped the same way');
  assert.equal(before('execute', { code: 'x' }).tool_name, 'Bash');
  assert.equal(before('edit', {}).tool_name, 'Edit');
  assert.equal(before('write', {}).tool_name, 'Write');
  assert.equal(before('glob', {}).tool_name, 'Glob');
  assert.equal(before('grep', {}).tool_name, 'Grep');
  assert.equal(before('webfetch', { url: 'https://x' }).tool_name, 'WebFetch');
  assert.equal(before('question', {}).tool_name, 'AskUserQuestion', 'the question tool hits the ASK_TOOL refusal');
  assert.equal(before('skill', { id: 's' }).tool_name, 'skill', 'no Claude equivalent: passes through unnamed to the gates');
  const after = BRIDGE.translateOpencodeEvent(frame('tool-after', { tool: 'read', tool_input: { path: '/a' }, tool_use_id: 'call_1', tool_is_error: true }));
  assert.equal(after.hook_event_name, 'PostToolUse');
  assert.equal(after.tool_is_error, true);
  const failed = BRIDGE.translateOpencodeEvent(frame('tool-failed', { tool_use_id: 'call_1' }));
  assert.equal(failed.hook_event_name, 'PostToolUseFailure');
  assert.equal(failed.tool_is_error, true);
});

test('translation: a permission ask becomes a terminal prompt; usage becomes Status + snapshot', () => {
  // Value: protects=a stalled permission request reaches stuck detection, and token counts reach the context gauge; fails_when=the ask maps to a plain note, or usage is dropped; why_new=Phase 3; seam=pure; no_claim=a live permission request
  const ask = BRIDGE.translateOpencodeEvent(frame('permission-ask', { message: 'OpenCode needs your permission to run webfetch on https://x.' }));
  assert.equal(ask.hook_event_name, 'Notification');
  assert.equal(ask.notification_type, 'permission_prompt', 'one of TERMINAL_PROMPT_TYPES, so stuck detection fires');
  assert.match(ask.message, /needs your permission/);
  const usage = BRIDGE.translateOpencodeEvent(frame('usage', {
    cost: 0, tokens: { input: 1200, output: 300, cache: { read: 100, write: 0 } }, context_limit: 262144
  }));
  assert.equal(usage.hook_event_name, 'Status');
  assert.deepEqual(usage.context_window, { total_input_tokens: 1500, context_window_size: 262144 });
  assert.deepEqual(usage.opencode_usage, { cost: 0, input: 1200, output: 300, cacheRead: 100, cacheWrite: 0 });
  const noLimit = BRIDGE.translateOpencodeEvent(frame('usage', { tokens: { input: 1, output: 2 } }));
  assert.equal(noLimit.context_window.context_window_size, 262144, 'the Qwen4 window is the default limit');
});

test('plugin source: Plugin.define API, socket post, Stop drain prompt — and it parses', () => {
  // Value: protects=the installed plugin is the 2.2.7 Plugin.define shape (the v1 bare-function shape is evaluated but never called), posts to HIVE_SOCK under the seal, and re-prompts on a block decision; fails_when=the shape regresses to v1, the seal/socket wiring is lost, or the drain prompt goes missing; why_new=Phase 3, verified live 2026-12-09; seam=source pins + syntax; no_claim=a loaded plugin (see docs/opencode-phase3-evidence.md)
  const src = BRIDGE.OPENCODE_PLUGIN_SOURCE;
  assert.match(src, /import \{ Plugin \} from "@opencode\/plugin"/);
  assert.match(src, /Plugin\.define\(\{/);
  assert.match(src, /id: "hive"/);
  assert.match(src, /ctx\.event\.subscribe/);
  assert.match(src, /session\.execution\.succeeded/);
  assert.match(src, /session\.execution\.failed/);
  assert.match(src, /ctx\.tool\.hook\("execute\.before"/);
  assert.match(src, /ctx\.tool\.hook\("execute\.after"/);
  assert.match(src, /ctx\.permission\.hook\("evaluate"/);
  assert.match(src, /process\.env\.HIVE_SOCK/);
  assert.match(src, /process\.env\.HIVE_HOOK_SEAL/);
  assert.match(src, /decision === "block"/);
  assert.match(src, /promptSession\(sessionID, res\.reason\)/);
  assert.match(src, /permissionDecision === "deny"/);
  // Phase 4: frames carry the server's working directory (where the tools
  // resolve relative paths), not the agent folder — the HookServer judges
  // relative targets against it.
  assert.match(src, /cwd: process\.cwd\(\)/);
  assert.doesNotMatch(src, /export const Hive/);
  // It parses as a module: a syntax slip in the template string would ship
  // a plugin the server evaluates and drops silently.
  const ts = require('typescript');
  const out = ts.transpileModule(src, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } });
  assert.ok(out.outputText.includes('Plugin.define'), 'transpiled output keeps the define call');
});

test('installer writes the plugin under plugin/ (global layout) and refreshes it', () => {
  // Value: protects=ensureAgent's OpenCode branch installs the bridge where the server discovers it; fails_when=the path moves or a respawn keeps a stale plugin; why_new=Phase 3, corrected in Phase 4: 2.2.7 loads <configDir>/plugin/ under OPENCODE_CONFIG_DIR and does NOT load <configDir>/.opencode/plugin/ (proved live: .opencode/plugin only -> 0 frames, plugin/ only -> frames); seam=filesystem; no_claim=a loaded plugin
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-opencode-plugin-'));
  try {
    const written = BRIDGE.installOpencodePlugin(dir);
    assert.equal(written, path.join(dir, 'plugin', 'hive.js'));
    assert.equal(fs.readFileSync(written, 'utf8'), BRIDGE.OPENCODE_PLUGIN_SOURCE);
    fs.writeFileSync(written, 'stale', 'utf8');
    assert.equal(fs.readFileSync(BRIDGE.installOpencodePlugin(dir), 'utf8'), BRIDGE.OPENCODE_PLUGIN_SOURCE, 'respawn refreshes it');
    // A stale plugin at the pre-Phase-4 location is removed: it never
    // loads under OPENCODE_CONFIG_DIR, and leaving it would keep an old
    // veto (or a dead file) masquerading as the live one.
    const stale = path.join(dir, '.opencode', 'plugin', 'hive.js');
    fs.mkdirSync(path.dirname(stale), { recursive: true });
    fs.writeFileSync(stale, 'old plugin', 'utf8');
    BRIDGE.installOpencodePlugin(dir);
    assert.equal(fs.existsSync(stale), false, 'stale .opencode/plugin copy is removed');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('isSessionIdle reads the 2.2.7 session stamps, not a status endpoint', () => {
  // Value: protects=the watcher prompts only a session parked between turns; fails_when=a running or never-started session is prompted; why_new=Phase 3 — there is NO /api/session/status route in 2.2.7 (it 400s as sessionID="status"); seam=pure; no_claim=a live session
  assert.equal(WATCHER.isSessionIdle({ time: { busy: 100, idle: 120 } }), true);
  assert.equal(WATCHER.isSessionIdle({ time: { busy: 100, idle: 100 } }), true, 'idle stamped at the busy stamp counts');
  assert.equal(WATCHER.isSessionIdle({ time: { busy: 100 } }), false, 'running: no idle stamp');
  assert.equal(WATCHER.isSessionIdle({ time: { created: 1, updated: 2 } }), false, 'never ran: bootstrapped, not drained');
  assert.equal(WATCHER.isSessionIdle({ time: { busy: 120, idle: 100 } }), false, 'idle older than busy: a turn started since');
  assert.equal(WATCHER.isSessionIdle(null), false);
  assert.equal(WATCHER.isSessionIdle({}), false);
});

function fakeClient(overrides = {}) {
  const calls = { health: 0, getSession: 0, promptOnly: [], createSession: [] };
  return {
    calls,
    session: { id: 'ses_live', time: { busy: 100, idle: 120 } },
    healthy: true,
    async health() { calls.health += 1; return this.healthy; },
    async getSession() {
      calls.getSession += 1;
      if (this.getSessionError) throw this.getSessionError;
      return this.session;
    },
    async promptOnly(id, text) { calls.promptOnly.push({ id, text }); },
    async createSession(opts) {
      calls.createSession.push(opts);
      return { id: 'ses_new1' };
    },
    ...overrides
  };
}

function watcherWith(client, deps = {}) {
  // 'sessionId' in deps distinguishes "no session" (undefined, passed
  // explicitly) from the default live session.
  let sessionId = 'sessionId' in deps ? deps.sessionId : 'ses_live';
  const set = [];
  return {
    watcher: new WATCHER.OpencodeWatcher({
      agentId: 'pam',
      role: 'sales',
      client,
      sessionId: () => sessionId,
      setSessionId: (id) => { sessionId = id; set.push(id); },
      drain: deps.drain ?? (() => ({ block: false })),
      isPaused: deps.isPaused ?? (() => false),
      log: () => {},
      ...deps.extra
    }),
    get sessionId() { return sessionId; },
    set
  };
}

test('watcher: idle + unread mail prompts with the drain text; busy or empty inbox does not', async () => {
  // Value: protects=the polling fallback drains exactly when the session is idle with mail; fails_when=it prompts mid-turn or stays silent on an idle inbox; why_new=Phase 3; seam=fake client; no_claim=a live server
  const client = fakeClient();
  const { watcher } = watcherWith(client, {
    drain: () => ({ block: true, reason: 'You have 1 new hive message(s) in your inbox. Address them before finishing:\n- [from god, request] Do the thing' })
  });
  assert.equal(await watcher.beat(), 'prompted');
  assert.equal(client.calls.promptOnly.length, 1);
  assert.equal(client.calls.promptOnly[0].id, 'ses_live');
  assert.match(client.calls.promptOnly[0].text, /Do the thing/);

  const empty = watcherWith(fakeClient(), { drain: () => ({ block: false }) });
  assert.equal(await empty.watcher.beat(), 'idle-no-mail');


  const busyClient = fakeClient();
  busyClient.session = { id: 'ses_live', time: { busy: 200 } };
  const busy = watcherWith(busyClient, { drain: () => ({ block: true, reason: 'x' }) });
  assert.equal(await busy.watcher.beat(), 'busy');
  assert.equal(busyClient.calls.promptOnly.length, 0, 'never prompts mid-turn');
});

test('watcher: paused, at-a-prompt, or server-down beats never prompt', async () => {
  // Value: protects=the watcher mirrors workerWake's guards (paused, HITL prompt, dead server); fails_when=a prompt lands in a permission dialog or a dead server spins; why_new=Phase 3; seam=fake client; no_claim=a live server
  const paused = watcherWith(fakeClient(), {
    drain: () => ({ block: true, reason: 'x' }), isPaused: () => true
  });
  assert.equal(await paused.watcher.beat(), 'skipped');

  const atPrompt = watcherWith(fakeClient(), { drain: () => ({ block: true, reason: 'x' }) });
  atPrompt.watcher.noteHook('Notification', 'Claude needs your permission to run bash');
  assert.equal(atPrompt.watcher.atPrompt, true);
  assert.equal(await atPrompt.watcher.beat(), 'skipped', 'a permission prompt blocks drain prompts');
  atPrompt.watcher.noteHook('PostToolUse', undefined);
  assert.equal(atPrompt.watcher.atPrompt, false, 'moving on clears the hold');
  assert.equal(await atPrompt.watcher.beat(), 'prompted');

  const down = fakeClient();
  down.healthy = false;
  const downW = watcherWith(down, { drain: () => ({ block: true, reason: 'x' }) });
  assert.equal(await downW.watcher.beat(), 'no-server');
  assert.equal(down.calls.promptOnly.length, 0);
});

test('watcher: no session bootstraps one with the role agent, then reuses it', async () => {
  // Value: protects=Phase 2 left no session driver, so the watcher creates the session (role agent, so its permission map applies) and sends the on-shift prompt; fails_when=it creates a build-agent session, or a new session every beat; why_new=Phase 3; seam=fake client; no_claim=a live server
  const client = fakeClient();
  const { watcher, set } = watcherWith(client, { sessionId: undefined });
  assert.equal(await watcher.beat(), 'bootstrapped');
  assert.deepEqual(client.calls.createSession, [{ title: 'pam on shift', model: { providerID: 'local', id: 'qwen4-opencode' }, agent: 'sales' }]);
  assert.deepEqual(set, ['ses_new1'], 'the id is recorded for resume');
  assert.equal(client.calls.promptOnly.length, 1);
  assert.match(client.calls.promptOnly[0].text, /on shift; check your inbox/);
  // Second beat reuses the recorded session instead of creating another.
  assert.equal(await watcher.beat(), 'idle-no-mail');
  assert.equal(client.calls.createSession.length, 1);
});

test('watcher: a gone session (404) re-bootstraps; other errors skip the beat', async () => {
  // Value: protects=a session the server forgot is recreated instead of wedging the watcher; fails_when=a 404 is retried forever or a blip creates sessions; why_new=Phase 3; seam=fake client; no_claim=a live server
  const client = fakeClient();
  client.getSessionError = new Error('opencode get session failed: HTTP 404');
  const { watcher } = watcherWith(client, { sessionId: 'ses_gone' });
  assert.equal(await watcher.beat(), 'bootstrapped');
  assert.equal(client.calls.createSession.length, 1);

  const blip = fakeClient();
  blip.getSessionError = new Error('socket hang up');
  const blipW = watcherWith(blip, { sessionId: 'ses_live' });
  assert.equal(await blipW.watcher.beat(), 'skipped');
  assert.equal(blip.calls.createSession.length, 0);
});

function office(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'md-ocbridge-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  return { home, hive: new HiveManager(() => home) };
}

async function opencodeOffice(t) {
  const { home, hive } = office(t);
  await hive.ensureAgent({ id: 'god', name: 'Michael', provider: 'claude', cwd: home, role: 'Manager', isGod: true });
  await hive.ensureAgent({ id: 'pam', name: 'Pam', provider: 'opencode', cwd: home, role: 'Sales' });
  const calls = { toolUses: [] };
  const breaker = { recordToolUse: (agentId, tool, input) => { calls.toolUses.push({ agentId, tool, input }); } };
  const server = new HookServer(hive, () => null, () => ({}), undefined, breaker);
  const seal = hive.mintHookToken('pam');
  return { home, hive, server, seal, calls };
}

test('hook reuse: an OpenCode Stop drains the inbox; a Claude Stop does not', async (t) => {
  // Value: protects=the Stop decision {decision:'block', reason} drives inbox drain for OpenCode (no PTY to type into) while Claude keeps its guarded renderer path; fails_when=the drain runs for Claude, or OpenCode stops without draining; why_new=Phase 3; seam=real hive + HookServer; no_claim=a live server
  const { hive, server, seal } = await opencodeOffice(t);
  hive.send({ to: 'pam', act: 'request', subject: 'Do the thing', body: 'please file the report' }, 'god');
  const res = server.handleOpencodeEvent({
    source: 'opencode', kind: 'stop', agent_id: 'pam', hook_token: seal, session_id: 'ses_live'
  });
  assert.equal(res.decision, 'block');
  assert.match(res.reason, /Do the thing/);
  assert.match(res.reason, /move each handled one by its own file name/);
  // The drain cursor advanced: a second Stop finds nothing left to drain.
  const again = server.handleOpencodeEvent({
    source: 'opencode', kind: 'stop', agent_id: 'pam', hook_token: seal, session_id: 'ses_live'
  });
  assert.equal(again.decision, undefined, 'drained once — no infinite re-prompt loop');

  // And the Claude path, through the same socket dispatch, still returns {}
  // for the same agent with fresh mail (the renderer wakes it later).
  hive.send({ to: 'pam', act: 'request', subject: 'Second task', body: 'another one' }, 'god');
  const claudeSeal = hive.mintHookToken('pam');
  server.start();
  await server.whenOpen(2000);
  try {
    const sock = hive.sockPath();
    const reply = await new Promise((resolve, reject) => {
      const conn = net.connect(sock);
      let buf = '';
      conn.on('data', (c) => { buf += c.toString('utf8'); });
      conn.on('end', () => resolve(JSON.parse(buf || '{}')));
      conn.on('error', reject);
      conn.write(JSON.stringify({ hook_event_name: 'Stop', agent_id: 'pam', hook_token: claudeSeal, session_id: 'ses_live' }) + '\n');
    });
    assert.deepEqual(reply, {}, 'Claude Stop still returns {} — no forced continuation');
  } finally {
    server.stop();
  }
});

test('hook reuse: the question tool is refused for OpenCode, and tool uses feed the breaker', async (t) => {
  // Value: protects=the shared gates (AskUserQuestion refusal, breaker loop feed) apply to OpenCode frames without a second copy; fails_when=an OpenCode question reaches the owner, or its tool calls never reach the breaker; why_new=Phase 3; seam=real hive + HookServer; no_claim=a live server
  const { server, seal, calls } = await opencodeOffice(t);
  const refused = server.handleOpencodeEvent({
    source: 'opencode', kind: 'tool-before', agent_id: 'pam', hook_token: seal,
    session_id: 'ses_live', tool: 'question', tool_input: { questions: [{ question: 'Which vendor?' }] }, tool_use_id: 'call_q'
  });
  assert.equal(refused.hookSpecificOutput.permissionDecision, 'deny');
  assert.match(refused.hookSpecificOutput.permissionDecisionReason, /triage folder/);

  const ok = server.handleOpencodeEvent({
    source: 'opencode', kind: 'tool-after', agent_id: 'pam', hook_token: seal,
    session_id: 'ses_live', tool: 'read', tool_input: { path: '/tmp/x' }, tool_use_id: 'call_1', tool_is_error: false
  });
  assert.deepEqual(ok, {});
  assert.deepEqual(calls.toolUses, [{ agentId: 'pam', tool: 'Read', input: { path: '/tmp/x' } }]);

  // A frame with the wrong seal reaches no consumer.
  const bad = server.handleOpencodeEvent({
    source: 'opencode', kind: 'stop', agent_id: 'pam', hook_token: 'not-a-seal', session_id: 'ses_live'
  });
  assert.deepEqual(bad, {});
});

test('hook reuse: a permission ask reaches Michael as a stuck report; usage lands on the context gauge', async (t) => {
  // Value: protects=Michael hears when an OpenCode member stalls on a permission prompt, and token counts are visible without a transcript; fails_when=the ask is silent, or usage never reaches the gauge; why_new=Phase 3; seam=real hive + HookServer; no_claim=a live server
  const { hive, server, seal } = await opencodeOffice(t);
  server.restartStuck = () => false; // no window can restart them
  const res = server.handleOpencodeEvent({
    source: 'opencode', kind: 'permission-ask', agent_id: 'pam', hook_token: seal,
    session_id: 'ses_live', message: 'OpenCode needs your permission to run webfetch on https://example.com.'
  });
  assert.deepEqual(res, {});
  const godMail = hive.inbox('god');
  assert.ok(godMail.length >= 1, 'Michael was told');
  assert.match(JSON.stringify(godMail), /stuck/i);

  const usage = server.handleOpencodeEvent({
    source: 'opencode', kind: 'usage', agent_id: 'pam', hook_token: seal,
    session_id: 'ses_live', cost: 0, tokens: { input: 900, output: 100, cache: { read: 0, write: 0 } }, context_limit: 262144
  });
  assert.deepEqual(usage, {});
  assert.deepEqual(server.contextFor('pam'), { tokens: 1000, limit: 262144, ts: server.contextFor('pam').ts });
  assert.equal(server.usageFor('pam').input, 900);
  assert.equal(server.usageFor('pam').output, 100);
});

test('ensureAgent OpenCode branch installs the plugin and shares one seal', async (t) => {
  // Value: protects=a spawned OpenCode agent gets the bridge file and ONE secret for both the server password and the hook seal (a second mint retires the seal); fails_when=the plugin is missing, or the seal in env is retired; why_new=Phase 3 (the double-mint was a Phase 2 bug); seam=real hive; no_claim=a live spawn
  const { home, hive } = office(t);
  const inj = await hive.ensureAgent({ id: 'pam', name: 'Pam', provider: 'opencode', cwd: home, role: 'Sales' });
  const dir = path.join(home, 'hive', 'agents', 'pam');
  assert.ok(fs.existsSync(path.join(dir, 'plugin', 'hive.js')), 'plugin installed on spawn (global layout, Phase 4)');
  assert.equal(inj.env.OPENCODE_SERVER_PASSWORD, inj.env.HIVE_HOOK_SEAL, 'one secret, shared');
  assert.equal(hive.hookTokenFor('pam'), inj.env.HIVE_HOOK_SEAL, 'the watcher can build its client from it');
  assert.ok(inj.env.HIVE_SOCK, 'the plugin knows the HookServer socket');
  assert.equal(inj.env.OPENCODE_CONTEXT_LIMIT, '262144');
});

test('OpencodeClient.promptOnly posts without waiting, and createSession takes an agent', async () => {
  // Value: protects=the watcher can fire a drain prompt without blocking its beat, and sessions run the role agent; fails_when=promptOnly polls for a reply, or the agent is dropped; why_new=Phase 3; seam=stub HTTP server; no_claim=a live serve
  const http = require('node:http');
  const seen = [];
  const stub = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      seen.push({ url: req.url, body });
      if (req.url === '/api/session' && req.method === 'POST') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: { id: 'ses_agent1' } }));
        return;
      }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end('{"data":{"id":"msg_1"}}\n');
    });
  });
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  try {
    const port = stub.address().port;
    const client = new SRV.OpencodeClient(port, { password: 'pw' });
    const session = await client.createSession({ title: 't', model: { providerID: 'local', id: 'qwen4-opencode' }, agent: 'sales' });
    assert.equal(session.id, 'ses_agent1');
    assert.equal(JSON.parse(seen[0].body).agent, 'sales', 'the role agent rides in the create');
    const raw = await client.promptOnly('ses_agent1', 'hello');
    assert.match(raw, /msg_1/);
    assert.equal(JSON.parse(seen[1].body).text, 'hello');
  } finally {
    stub.close();
  }
});
