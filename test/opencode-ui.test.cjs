'use strict';

/**
 * Phase 10 — OpenCode UI (docs/designs/opencode.md).
 *
 * The engine picker / model selector / resume button surfacing, the
 * `--session` resume branch (serve API session id, not a CLI flag), the
 * session event stream view model, the OpenCode house-rule wording, the
 * MCP-grant restart sig, and the Settings renames. Renderer components
 * cannot run under plain node (no DOM), so their wiring is pinned as
 * source — the precedent test/opencode-setup-ipc.test.cjs uses for main's
 * dispatch — and the pure logic is tested directly.
 *
 * The feed fixture below is the real 2.2.7 message JSON from the live
 * probe (docs/opencode-phase10-evidence.md §2, session
 * `ses_da46f9075ffezhz6bWzRSncVgU`, stub provider only): the API returns
 * messages NEWEST FIRST.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const P = loadTs('src/shared/agentProvider.ts');
const FEED = loadTs('src/shared/opencodeSessionFeed.ts');
const USAGE = loadTs('src/main/opencodeUsage.ts');
const MCP = loadTs('src/main/opencodeMcp.ts');
const SRV = loadTs('src/main/opencodeServer.ts');
const HIVE = loadTs('src/main/hive.ts');
const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));

// ─── the preset: resume is the serve session id ─────────────────────────────

test('OpenCode resumes via the serve session id, not a flag or subcommand', () => {
  // Value: protects=Restart & Continue works for OpenCode (the watcher reuses
  // the recorded ses_ id) without anyone ever passing --resume to `serve`;
  // fails_when=the preset gains a CLI resume flag or loses the session branch;
  // why_new=Phase 10 resume; seam=pure; no_claim=a live serve
  const preset = P.providerPreset('opencode');
  assert.equal(preset.resumeViaSession, true);
  assert.equal(preset.resumeFlag, undefined);
  assert.equal(preset.resumeSubcommand, undefined);
  for (const id of ['claude', 'codex', 'gemini']) {
    assert.equal(P.providerPreset(id).resumeViaSession, undefined, `${id} keeps its own resume`);
  }
  assert.equal(P.providerPreset('claude').resumeFlag, '--resume');
  assert.equal(P.providerPreset('codex').resumeSubcommand, 'resume');
});

// ─── the feed mapper: the probed 2.2.7 shapes ───────────────────────────────

/** The probe's session, verbatim in shape, newest first as the API returns. */
const PROBED_MESSAGES = [
  { id: 'msg_idle', type: 'idle', time: { created: 1796832535191 } },
  {
    id: 'msg_text', type: 'assistant', agent: 'worker',
    model: { id: 'qwen4-opencode', providerID: 'local' },
    content: [{ type: 'text', text: 'all done' }],
    time: { created: 1796832535150, streamed: 1796832535183, completed: 1796832535186 }
  },
  {
    id: 'msg_shell', type: 'assistant', agent: 'worker',
    model: { id: 'qwen4-opencode', providerID: 'local' },
    content: [{
      type: 'tool', id: 'call_shell_1', name: 'shell', executed: false,
      state: {
        status: 'completed', input: { command: 'echo hello-from-shell' },
        content: [{ type: 'text', text: 'hello-from-shell\n' }],
        metadata: { status: 'completed', truncated: false, exit: 0 }
      },
      time: { created: 1796832535104, ran: 1796832535109, completed: 1796832535128 }
    }],
    time: { created: 1796832535095, streamed: 1796832535112, completed: 1796832535131 }
  },
  {
    id: 'msg_read', type: 'assistant', agent: 'worker',
    model: { id: 'qwen4-opencode', providerID: 'local' },
    content: [{
      type: 'tool', id: 'call_read_1', name: 'read', executed: false,
      state: {
        status: 'completed', input: { path: '/tmp/oc10/canary.txt' },
        content: [{ type: 'text', text: 'Read file /tmp/oc10/canary.txt, lines 1-1\n1: canary-content-123' }],
        metadata: { truncated: false }
      },
      time: { created: 1796832535031, ran: 1796832535040, completed: 1796832535072 }
    }],
    time: { created: 1796832534994, streamed: 1796832535043, completed: 1796832535076 }
  },
  { id: 'msg_user', type: 'user', text: 'Read the canary file at /tmp/oc10/canary.txt and then run echo hello-from-shell.', time: { created: 1796832534878 } }
];

test('the feed reads the probed session oldest-first, tools with their target', () => {
  // Value: protects=the Work tab shows prompts, tool calls and replies in
  // order from the real 2.2.7 message JSON; fails_when=the order flips, a
  // tool loses its file/command, or the idle marker renders as a line;
  // why_new=Phase 10 stream view; seam=pure; no_claim=a live serve
  const entries = FEED.opencodeSessionFeedEntries(PROBED_MESSAGES);
  assert.equal(entries.length, 4);
  assert.equal(entries[0].kind, 'user');
  assert.match(entries[0].text, /Read the canary file/);
  assert.equal(entries[1].kind, 'tool');
  assert.equal(entries[1].tool, 'read');
  assert.equal(entries[1].detail, '/tmp/oc10/canary.txt');
  assert.equal(entries[1].status, 'completed');
  assert.match(entries[1].text, /canary-content-123/);
  assert.equal(entries[2].kind, 'tool');
  assert.equal(entries[2].tool, 'shell');
  assert.equal(entries[2].detail, 'echo hello-from-shell');
  assert.match(entries[2].text, /hello-from-shell/);
  assert.equal(entries[3].kind, 'assistant');
  assert.equal(entries[3].text, 'all done');
});

test('the feed skips idle markers and unknown shapes, and truncates', () => {
  assert.deepEqual(FEED.opencodeSessionFeedEntries([]), []);
  assert.deepEqual(FEED.opencodeSessionFeedEntries(null), []);
  assert.deepEqual(FEED.opencodeSessionFeedEntries([{ type: 'idle', time: { created: 1 } }]), []);
  assert.deepEqual(FEED.opencodeSessionFeedEntries([{ type: 'weird', text: 'x' }, null, 'nope']), []);
  const long = 'x'.repeat(500);
  const entries = FEED.opencodeSessionFeedEntries([
    { type: 'user', text: long, time: { created: 2 } },
    { type: 'assistant', content: [{ type: 'text', text: long }], time: { created: 1 } }
  ]);
  assert.equal(entries.length, 2);
  assert.ok(entries[0].text.length <= 301, 'assistant text truncated');
  assert.ok(entries[1].text.length <= 301, 'user text truncated');
  // A tool whose input names nothing still renders under its own name.
  const bare = FEED.opencodeSessionFeedEntries([
    { type: 'assistant', content: [{ type: 'tool', name: 'glob', state: { status: 'running', input: {} } }], time: { created: 1 } }
  ]);
  assert.equal(bare.length, 1);
  assert.equal(bare[0].tool, 'glob');
  assert.equal(bare[0].detail, undefined);
  assert.equal(bare[0].status, 'running');
  // `execute` carries its payload as `code`, file tools as `filePath`.
  assert.equal(FEED.opencodeToolDetail('execute', { code: 'ls /tmp' }), 'ls /tmp');
  assert.equal(FEED.opencodeToolDetail('edit', { filePath: '/a/b.txt' }), '/a/b.txt');
});

// ─── the resume check: the session row in opencode.db ───────────────────────

const SID = 'ses_da46f9075ffezhz6bWzRSncVgU';

/** A fake database handle: rows by session id. */
function fakeDb(sessions = {}) {
  const opener = () => ({
    session: (id) => sessions[id] ?? null,
    lastAssistantMessage: () => null,
    close: () => {}
  });
  return { opener };
}

function makeDataDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-ui-'));
  fs.writeFileSync(path.join(dir, 'opencode.db'), '');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

test('opencodeSessionExists reads the row, never throws', (t) => {
  // Value: protects=Restart & Continue only claims a resume the server can
  // still honour; fails_when=a missing session reads as present, or a bad
  // id throws into the spawn path; why_new=Phase 10 resume branch; seam=fake db
  const { opener } = fakeDb({ [SID]: { cost: 0, tokens_input: 1, tokens_output: 0, tokens_reasoning: 0, tokens_cache_read: 0, tokens_cache_write: 0, model: null } });
  const dir = makeDataDir(t);
  assert.equal(USAGE.opencodeSessionExists(dir, SID, { openDb: opener }), true);
  assert.equal(USAGE.opencodeSessionExists(dir, 'ses_nosuchsession1', { openDb: opener }), false);
  assert.equal(USAGE.opencodeSessionExists(dir, 'not a session id!', { openDb: opener }), false);
  assert.equal(USAGE.opencodeSessionExists(dir, '', { openDb: opener }), false);
  assert.equal(USAGE.opencodeSessionExists(path.join(os.tmpdir(), 'oc-ui-no-such-dir'), SID, { openDb: opener }), false);
});

// ─── the MCP grant restart sig ───────────────────────────────────────────────

test('the OpenCode MCP grant sig changes only when the grants change', () => {
  // Value: protects=a grant change after spawn asks for a restart to apply
  // it, and a respawn with the same grants does not; fails_when=the sig
  // ignores a grant, or the per-spawn token leaks into it; why_new=Phase 10
  // restart card; seam=pure; no_claim=the watcher firing
  const base = { wantsMail: true, wantsIntegrations: false, wantsGit: true, wantsWhatsApp: false, mcpIntegrationIds: ['zeta', 'alpha'] };
  const sig = MCP.opencodeMcpGrantSig(base);
  assert.equal(sig, MCP.opencodeMcpGrantSig({ ...base, mcpIntegrationIds: ['alpha', 'zeta'] }), 'id order does not matter');
  assert.notEqual(sig, MCP.opencodeMcpGrantSig({ ...base, wantsMail: false }), 'dropping mail changes it');
  assert.notEqual(sig, MCP.opencodeMcpGrantSig({ ...base, mcpIntegrationIds: ['alpha'] }), 'dropping an integration changes it');
  assert.notEqual(sig, MCP.opencodeMcpGrantSig({ ...base, wantsWhatsApp: true }), 'adding WhatsApp changes it');
  assert.equal(MCP.opencodeMcpGrantSig({ wantsMail: false, wantsIntegrations: false, wantsGit: false, wantsWhatsApp: false, mcpIntegrationIds: [] }), '#', 'no grants is the empty sig');
  assert.doesNotMatch(sig, /Bearer|token/i, 'no token in the sig');
});

// ─── the house rule: OpenCode never points at the Claude account ────────────

test('rule 11 has an OpenCode wording with no Claude account in it', (t) => {
  // Value: protects=an OpenCode team is never told to connect a connector
  // on the owner's Claude account, which cannot reach it; fails_when=the
  // OpenCode wording names the Claude account or drops the GitHub
  // exception; why_new=Phase 10 house rule; seam=pure; no_claim=the agent
  // following it (needs a real model)
  const rule = HIVE.CONNECTOR_LOOKUP_HOUSE_RULE_OPENCODE;
  assert.match(rule, /^11\. When work needs an outside service/);
  assert.match(rule, /GitHub is the exception/);
  assert.match(rule, /Settings, Connections, Integrations/);
  assert.match(rule, /Never suggest a Claude connector/);
  assert.doesNotMatch(rule, /claude\.ai, Settings, Connectors/);
  assert.doesNotMatch(rule, /whether Claude has a connector/);
  assert.doesNotMatch(rule, /connect it on the owner's Claude account/);
  // The Claude wording is untouched: the pin in research-routing still holds.
  assert.match(HIVE.CONNECTOR_LOOKUP_HOUSE_RULE, /whether Claude has a connector for it/);
  assert.match(HIVE.CONNECTOR_LOOKUP_HOUSE_RULE, /connect it on the owner's Claude account/);

  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-ui-house-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const hive = new HIVE.HiveManager(() => home);
  assert.match(hive.houseRules('opencode'), /Never suggest a Claude connector/);
  assert.doesNotMatch(hive.houseRules('opencode'), /whether Claude has a connector for it/);
  assert.match(hive.houseRules(), /whether Claude has a connector for it/);
  assert.match(hive.houseRules('claude'), /whether Claude has a connector for it/);
  assert.match(HIVE.OFFICE_HOUSE_RULES_OPENCODE, /^11\. When work needs an outside service/m);
});

// ─── the client: latest text is by clock, not array order ───────────────────

test('assistant text extraction takes the newest turn on a newest-first list', () => {
  // Value: protects=sendPrompt (and any reader of the session) returns the
  // latest reply now the probe has shown the 2.2.7 API lists messages
  // newest first; fails_when=the oldest turn wins; why_new=Phase 10 probe
  // finding; seam=pure; no_claim=a live serve
  assert.equal(
    SRV.extractAssistantText([
      { type: 'assistant', content: [{ type: 'text', text: 'second' }], time: { created: 200 } },
      { type: 'assistant', content: [{ type: 'text', text: 'first' }], time: { created: 100 } }
    ]),
    'second'
  );
  // A list without times keeps last-wins, as the old stub-shaped lists do.
  assert.equal(
    SRV.extractAssistantText([
      { type: 'assistant', content: [{ type: 'text', text: 'first ' }] },
      { type: 'assistant', content: [{ type: 'text', text: 'second' }] }
    ]),
    'second'
  );
});

// ─── wiring pins (source: the renderer and main's dispatch have no harness) ─

test('main claims an OpenCode resume only when the session row is still there', () => {
  const index = read('src/main/index.ts');
  assert.match(index, /preset\.resumeViaSession/);
  assert.match(index, /opencodeSessionExists\(home, sid\)/);
  assert.match(index, /\[resume\] opencode session/);
  assert.match(index, /recordSession\(opts\.hive\.id, sid\)/);
  // The Claude and Codex branches are untouched.
  assert.match(index, /args\.push\('--resume', sid\)/);
  assert.match(index, /codex resume/);
});

test('main answers the session feed, the existence check and the port', () => {
  const index = read('src/main/index.ts');
  assert.match(index, /ipcMain\.handle\('opencode:sessionFeed'/);
  assert.match(index, /ipcMain\.handle\('opencode:sessionExists'/);
  assert.match(index, /ipcMain\.handle\('opencode:serverPort'/);
  assert.match(index, /opencodeSessionFeedEntries\(messages\)/);
  const preload = read('src/preload/index.ts');
  assert.match(preload, /opencodeSessionFeed: \(agentId: string\): Promise<OpencodeSessionFeed>/);
  assert.match(preload, /opencodeSessionExists: \(agentId: string, sessionId: string\): Promise<boolean>/);
  assert.match(preload, /opencodeServerPort: \(agentId: string\): Promise<number \| null>/);
});

test('main records an OpenCode MCP sig so grant changes ask for a restart', () => {
  const index = read('src/main/index.ts');
  assert.match(index, /opencodeConnectorStart\(readConfig\(\), opts\.hive\.id\)/);
  assert.match(index, /connectorSigFor\(cfg, rec\.agentId, rec\.provider\)/);
  assert.match(index, /sig: connectorPlan\.sig, provider \}/);
});

test('the Work tab shows the stream for OpenCode and the PTY for the rest', () => {
  for (const file of ['src/renderer/src/components/AgentDetailPanel.tsx', 'src/renderer/src/components/CommandCenterPanel.tsx']) {
    const src = read(file);
    assert.match(src, /OpencodeSessionStream agentId=\{agent\.id\}/);
    assert.match(src, /inferAgentProvider\(agent\.command, agent\.provider\) === 'opencode'/);
    assert.match(src, /<PtyTerminalView/);
  }
});

test('Restart & Continue is offered for OpenCode and pre-checks the session', () => {
  const src = read('src/renderer/src/components/CommandCenterPanel.tsx');
  assert.match(src, /agentPreset\.resumeViaSession/);
  assert.match(src, /opencodeSessionExists\(a\.id, resumeSessionId\)/);
  assert.match(src, /Session not found on the OpenCode server/);
});

test('Settings shows the OpenCode card for OpenCode offices, not the Claude sign-in', () => {
  const settings = read('src/renderer/src/components/SettingsModal.tsx');
  assert.match(settings, /<OpencodeSettings \/>/);
  const signIn = read('src/renderer/src/components/ClaudeSignInSettings.tsx');
  assert.match(signIn, /if \(engineSetup\.provider === 'opencode'\) return null;/);
  const card = read('src/renderer/src/components/EngineSetupCard.tsx');
  assert.doesNotMatch(card, /while Claude Code is missing or signed out/);
  assert.match(card, /while\n \* the engine is missing or signed out/);
  // The engine picker and model selector already surface OpenCode through
  // BUILD_ENGINES (verified, not changed here).
  assert.match(read('src/renderer/src/components/AddAgentModal.tsx'), /BUILD_ENGINES\.includes\(p\.id\)/);
  assert.match(read('src/renderer/src/components/EditAgentModal.tsx'), /BUILD_ENGINES\.includes\(p\.id\)/);
  // The OpenCode settings component names provider, model and port.
  const oc = read('src/renderer/src/components/OpencodeSettings.tsx');
  assert.match(oc, /settings\.opencode\.provider/);
  assert.match(oc, /settings\.opencode\.model/);
  assert.match(oc, /settings\.opencode\.serverPort/);
  assert.match(oc, /opencodeServerPort\(a\.id\)/);
  assert.match(oc, /Anthropic/);
  assert.match(oc, /Local \(vLLM\)/);
});

test('the English strings for the stream and the OpenCode settings exist', () => {
  assert.equal(en.opencodeStream.noSession, 'No session yet. This agent starts one when it comes on shift.');
  assert.equal(en.opencodeStream.working, 'working…');
  assert.equal(en.settings.opencode.title, 'OpenCode');
  assert.match(en.settings.opencode.serverPort, /127\.0\.0\.1/);
});

// ─── Real database, under Electron's Node ────────────────────────────────────
// Plain node has no better-sqlite3 binding for its ABI, so this half runs
// only in the second pass, under Electron's Node — the pattern
// test/opencode-usage.test.cjs uses. The `return` ends the first pass
// here, so this section must stay last in the file.

if (!process.env.OPENCODE_UI_UNDER_ELECTRON) {
  let bin = null;
  try { bin = require('electron'); } catch { bin = null; }
  const ok = typeof bin === 'string' && fs.existsSync(bin);
  test('opencodeSessionExists against a real opencode.db (run under Electron\'s Node)', { skip: ok ? false : 'no Electron binary' }, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', OPENCODE_UI_UNDER_ELECTRON: '1' };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(bin, ['--test', __filename], { env, encoding: 'utf8', timeout: 300_000 });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  });
  return;
}

/** The real-database half: the existence check against a real 2.2.7-shaped db. */
test('opencodeSessionExists against a real opencode.db', (t) => {
  // Value: protects=the existence check's SELECT matches the real session_v2
  // schema; fails_when=a column is misspelled or the shape drifts;
  // why_new=Phase 10 resume branch; seam=fixture db built with the real driver
  const Database = require('better-sqlite3');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-ui-real-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'opencode.db');
  const db = new Database(file);
  db.exec(`CREATE TABLE session_v2 (
    id text PRIMARY KEY, project_id text NOT NULL, slug text NOT NULL,
    directory text NOT NULL, version text NOT NULL, cost real DEFAULT 0 NOT NULL,
    tokens_input integer DEFAULT 0 NOT NULL, tokens_output integer DEFAULT 0 NOT NULL,
    tokens_reasoning integer DEFAULT 0 NOT NULL,
    tokens_cache_read integer DEFAULT 0 NOT NULL,
    tokens_cache_write integer DEFAULT 0 NOT NULL,
    model text, time_created integer NOT NULL, time_updated integer NOT NULL
  )`);
  // The reader prepares both SELECTs at open, so the fixture needs both
  // tables, as the real opencode.db has them.
  db.exec(`CREATE TABLE session_message (
    id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL,
    seq integer NOT NULL, time_created integer NOT NULL,
    time_updated integer NOT NULL, data text NOT NULL
  )`);
  db.prepare('INSERT INTO session_v2 (id, project_id, slug, directory, version, cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, model, time_created, time_updated) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(SID, 'proj1', 'sunny-planet', '/tmp/oc10/agent', '2.2.7', 0, 10, 5, 0, 0, 0, null, 1, 2);
  db.close();
  assert.equal(USAGE.opencodeSessionExists(dir, SID), true);
  assert.equal(USAGE.opencodeSessionExists(dir, 'ses_nosuchsession1'), false);
});
