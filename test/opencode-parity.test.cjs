'use strict';

/**
 * OpenCode Phase 11 — full test parity: the gaps the Phase 1–10 files
 * leave open, filled here and nowhere else.
 *
 * - spawn: `startOpencodeServer` had NO unit test at all (only source pins
 *   in test/opencode.test.cjs). It is exercised here against a fake
 *   `opencode` binary (a small node script) so the start / missing-binary /
 *   never-healthy / stop paths are real executions, not pins.
 * - opencode.json generation: the Phase 6 migration applied at the config
 *   level (both `model` and the agent file), not just `resolveOpencodeModel`.
 * - folderAccess translation: `deniedReadPathsFromPolicy` had no test, and
 *   the read-only vs write-only denial split it exists for was unpinned.
 * - usage parser: `extractAssistantText` edge cases (tool-only turns,
 *   equal timestamps, mixed timed/untimed scoring, non-object entries).
 * - memory reset: the god member's `.opencode` dir, the `human` exclusion,
 *   and a member whose reset names BOTH `.opencode` and session files.
 *
 * Deliberately NOT duplicated here: the preset (test/opencode.test.cjs +
 * test/opencode-ui.test.cjs, incl. `resumeViaSession`), the permission map
 * and veto decisions (test/opencode-folder-veto.test.cjs), the MCP block
 * and merge (test/opencode-mcp.test.cjs), the usage reader and context
 * gauge (test/opencode-usage.test.cjs), the skills/reset basics
 * (test/opencode-memory.test.cjs).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const SRV = loadTs('src/main/opencodeServer.ts');
const CFG = loadTs('src/main/opencodeConfig.ts');
const FA = loadTs('src/shared/folderAccess.ts');
const RESET = loadTs('src/main/memoryReset.ts');

// ─── spawn: startOpencodeServer against a fake binary ────────────────────────

/**
 * A fake `opencode` binary: a node script that parses
 * `serve --port <port> --hostname 127.0.0.1` from argv, serves
 * `GET /api/info` with the same Basic `opencode:<password>` auth the real
 * 2.2.7 server requires (password from `OPENCODE_SERVER_PASSWORD`), and
 * proves it received that password by writing it to the file named by
 * `FAKE_OC_PROOF`. Mode `sleep` never serves (for the unhealthy path);
 * mode `noisy` prints to stderr, then sleeps.
 */
function writeFakeOpencode(t, mode = 'serve') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc11-fakebin-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'opencode');
  const script = `#!/usr/bin/env node
'use strict';
const http = require('node:http');
const fs = require('node:fs');
const mode = ${JSON.stringify(mode)};
if (mode === 'noisy') process.stderr.write('fake opencode: something went wrong\\n');
if (mode !== 'serve') { setInterval(() => {}, 1000); return; }
const port = Number(process.argv[process.argv.indexOf('--port') + 1]);
const password = process.env.OPENCODE_SERVER_PASSWORD || '';
const proof = process.env.FAKE_OC_PROOF;
if (proof) fs.writeFileSync(proof, JSON.stringify({ password, sock: process.env.HIVE_SOCK || '', cwd: process.cwd() }), 'utf8');
const server = http.createServer((req, res) => {
  const want = 'Basic ' + Buffer.from('opencode:' + password, 'utf8').toString('base64');
  if (req.headers.authorization !== want) { res.writeHead(401); res.end(); return; }
  if (req.method === 'GET' && req.url === '/api/info') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ version: '2.2.7', pid: process.pid }));
    return;
  }
  res.writeHead(404); res.end();
});
server.listen(port, '127.0.0.1');
`;
  fs.writeFileSync(file, script, { mode: 0o755 });
  return file;
}

function freePort() {
  // A port the fake server can bind: the deterministic per-agent port for a
  // throwaway id, nudged off the 4100-4199 office range.
  return 43100 + Math.floor(Math.random() * 500);
}

test('spawn: startOpencodeServer starts, proves the password env, and stops', async (t) => {
  // Value: protects=an OpenCode member's server actually starts with the password the client then uses, and stop kills it; fails_when=the env is not passed, health is misread, or stop leaves the process behind; why_new=Phase 11 parity (no test existed); seam=fake binary; no_claim=a real opencode binary
  const bin = writeFakeOpencode(t, 'serve');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc11-agent-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const proof = path.join(dir, 'proof.txt');
  const port = freePort();
  process.env.FAKE_OC_PROOF = proof;
  t.after(() => { delete process.env.FAKE_OC_PROOF; });
  const workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc11-work-'));
  t.after(() => fs.rmSync(workDir, { recursive: true, force: true }));
  const handle = await SRV.startOpencodeServer({
    agentId: 'kelly', dir, cwd: workDir, port, password: 'phase11-test-pw', command: bin,
    env: { HIVE_SOCK: '/tmp/fake-hive.sock', OPENCODE_CONFIG_DIR: dir }
  });
  t.after(() => SRV.stopOpencodeServer(handle));
  assert.equal(handle.port, port);
  assert.equal(handle.baseUrl, `http://127.0.0.1:${port}`);
  assert.equal(handle.password, 'phase11-test-pw');
  assert.equal(typeof handle.pid, 'number');
  const seen = JSON.parse(fs.readFileSync(proof, 'utf8'));
  assert.equal(seen.password, 'phase11-test-pw', 'the server got the password via OPENCODE_SERVER_PASSWORD');
  assert.equal(seen.sock, '/tmp/fake-hive.sock', 'extra env (HIVE_SOCK) reaches the server');
  assert.equal(seen.cwd, workDir, 'cwd overrides dir for the server process');
  assert.equal(await handle.client.health(), true);
  assert.deepEqual(await handle.client.info(), { version: '2.2.7', pid: handle.pid });
  SRV.stopOpencodeServer(handle);
  await waitForExit(handle.child);
  assert.equal(handle.child.killed, true);
});

function waitForExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve();
  return new Promise((resolve) => {
    const timer = setTimeout(resolve, 5000);
    child.once('exit', () => { clearTimeout(timer); resolve(); });
  });
}

test('spawn: a missing binary rejects with a start failure, not a timeout', async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc11-agent-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(
    () => SRV.startOpencodeServer({ agentId: 'kelly', dir, port: freePort(), command: '/nonexistent/opencode-xyz' }),
    /opencode serve failed to start for kelly/
  );
});

test('spawn: a binary that never becomes healthy is killed and reported', async (t) => {
  // Value: protects=a wedged serve does not hang the spawn forever and does not leak its process; fails_when=the timeout is ignored or the child survives; why_new=Phase 11 parity; seam=fake binary
  const bin = writeFakeOpencode(t, 'sleep');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc11-agent-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const started = Date.now();
  await assert.rejects(
    () => SRV.startOpencodeServer({ agentId: 'kelly', dir, port: freePort(), timeoutMs: 800, command: bin }),
    /did not become healthy on port/
  );
  const elapsed = Date.now() - started;
  assert.ok(elapsed < 8000, `gave up promptly, took ${elapsed}ms`);
});

test('spawn: stderr is captured into the unhealthy error', async (t) => {
  const bin = writeFakeOpencode(t, 'noisy');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc11-agent-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  await assert.rejects(
    () => SRV.startOpencodeServer({ agentId: 'kelly', dir, port: freePort(), timeoutMs: 800, command: bin }),
    /fake opencode: something went wrong/
  );
});

test('spawn: waitForHealthy times out false, and health is false on a dead fetch', async () => {
  // Value: protects=the spawn's health wait gives up instead of hanging when the server never answers; fails_when=a failed poll throws or the wait never ends; why_new=Phase 11 parity; seam=injected fetch
  const dead = new SRV.OpencodeClient(49999, {
    fetchFn: async () => { throw new Error('ECONNREFUSED'); }
  });
  assert.equal(await dead.health(), false);
  const started = Date.now();
  assert.equal(await dead.waitForHealthy(600, 100), false);
  assert.ok(Date.now() - started < 5000, 'the wait ended promptly');
  const notOk = new SRV.OpencodeClient(49999, {
    fetchFn: async () => ({ ok: false, status: 500, json: async () => ({}) })
  });
  assert.equal(await notOk.waitForHealthy(500, 100), false);
});

test('spawn: stopOpencodeServerProcess on a dead child does not throw', async (t) => {
  const bin = writeFakeOpencode(t, 'serve');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc11-agent-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const handle = await SRV.startOpencodeServer({
    agentId: 'kelly', dir, port: freePort(), password: 'pw', command: bin
  });
  SRV.stopOpencodeServer(handle);
  await waitForExit(handle.child);
  assert.doesNotThrow(() => SRV.stopOpencodeServer(handle));
  assert.doesNotThrow(() => SRV.stopOpencodeServerProcess(handle.child));
});

// ─── opencode.json generation: the Phase 6 migration at the config level ────

test('opencode.json: a Claude god id migrates in both the model and the agent file', (t) => {
  // Value: protects=a member saved with claude-opus-5-5 never reaches the server verbatim, in either place the ref appears; fails_when=the config migrates but the agent file does not (or vice versa); why_new=Phase 11 parity (resolveOpencodeModel alone was tested); seam=filesystem
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc11-migrate-'));
  try {
    CFG.generateOpencodeAgentFiles(dir, {
      agentId: 'michael', role: 'manager', prompt: 'P', model: 'claude-opus-5-5', isGod: true
    });
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8'));
    assert.equal(config.model, 'anthropic/claude-opus-4-5');
    assert.equal(config.agent.manager.model, 'anthropic/claude-opus-4-5');
    const agentFile = fs.readFileSync(path.join(dir, '.opencode', 'agent', 'manager.md'), 'utf8');
    assert.match(agentFile, /model: anthropic\/claude-opus-4-5/);
    assert.doesNotMatch(JSON.stringify(config) + agentFile, /claude-opus-5-5/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('opencode.json: the local provider block pins the vLLM timeout and placeholder key', () => {
  // Value: protects=the local provider keeps the 10-minute timeout a slow local model needs and the dummy key the SDK requires; fails_when=either drifts silently; why_new=Phase 11 parity; seam=pure
  const cfg = CFG.buildOpencodeConfig({ agentId: 'kelly', role: 'sales', prompt: 'P' });
  assert.equal(cfg.provider.local.options.timeout, 600000);
  assert.equal(cfg.provider.local.options.apiKey, 'local-no-key');
  assert.equal(cfg.provider.local.name, 'Qwen4 (vLLM)');
  assert.equal(cfg.agent.sales.prompt, '{file:./hive-protocol.md}');
});

// ─── folderAccess translation: read-only vs write-only denials ──────────────

const READ_WRITE_POLICY = {
  sandbox: {
    denyWrite: ['/biz/finance', '/biz/locked'],
    denyRead: ['/biz/finance', '/biz/secret'],
    allowRead: ['/biz/sales']
  },
  deny: ['Read(//biz/secret/keys.txt)', 'Edit(//biz/finance/report.md)', 'Edit(//biz/locked/plan.md)'],
  sandboxOnly: true
};

test('folderAccess: read denials exclude write-only folders by design', () => {
  // Value: protects=the shell-text denylist (built from READ denials) does not block naming a folder the agent may read; fails_when=a write-only denial leaks into the read list; why_new=Phase 11 parity (deniedReadPathsFromPolicy had no test); seam=pure
  assert.deepEqual(FA.deniedReadPathsFromPolicy(READ_WRITE_POLICY), [
    '/biz/finance', '/biz/secret', '/biz/secret/keys.txt'
  ]);
  assert.deepEqual(FA.deniedReadPathsFromPolicy(undefined), []);
  // The full denial list DOES include the write-only folders — the two
  // functions answer different questions, and the split is the point.
  assert.deepEqual(FA.deniedPathsFromPolicy(READ_WRITE_POLICY), [
    '/biz/finance', '/biz/finance/report.md', '/biz/locked', '/biz/locked/plan.md',
    '/biz/secret', '/biz/secret/keys.txt'
  ]);
});

test('folderAccess: the veto scope denies read-denied and peer folders, not write-only ones', () => {
  // Value: protects=the plugin's shell denylist matches the documented rule (read denials + peers), so a read-allowed folder is nameable in a shell command; fails_when=write-only denials creep into scope.denied; why_new=Phase 11 parity; seam=pure
  const scope = FA.opencodeVetoScope({
    agent: { id: 'kelly', role: 'sales', isGod: false },
    agentDir: '/hive/agents/kelly',
    policy: READ_WRITE_POLICY,
    peerAgentFolders: ['/hive/agents/pam'],
    peerWorkFolders: ['/biz/ops']
  });
  assert.ok(scope.denied.includes('/biz/finance'), 'read-denied');
  assert.ok(scope.denied.includes('/biz/secret'), 'read-denied');
  assert.ok(scope.denied.includes('/hive/agents/pam'), 'peer hive folder');
  assert.ok(scope.denied.includes('/biz/ops'), 'peer work folder');
  assert.ok(!scope.denied.includes('/biz/locked'), 'write-only: NOT in the shell denylist (documented gap)');
  assert.ok(scope.read.includes('/biz/sales'), 'allowRead grants are readable');
  assert.ok(scope.read.includes('/hive/agents/kelly'), 'own agent folder is readable');
});

// ─── usage parser: extractAssistantText edges ────────────────────────────────

test('usage parser: a tool-only turn has no assistant text', () => {
  assert.equal(
    SRV.extractAssistantText([
      { type: 'assistant', content: [{ type: 'tool', name: 'read', text: 'not text' }] },
      { type: 'user', content: [{ type: 'text', text: 'ping' }] }
    ]),
    ''
  );
  // Multiple text parts in one message join in order.
  assert.equal(
    SRV.extractAssistantText([
      { type: 'assistant', content: [{ type: 'text', text: 'all ' }, { type: 'text', text: 'done' }] }
    ]),
    'all done'
  );
});

test('usage parser: equal timestamps keep the later message, non-objects are skipped', () => {
  assert.equal(
    SRV.extractAssistantText([
      { type: 'assistant', content: [{ type: 'text', text: 'first' }], time: { created: 100 } },
      null,
      'junk',
      { type: 'assistant', content: [{ type: 'text', text: 'second' }], time: { created: 100 } }
    ]),
    'second'
  );
  // Mixed scoring: a timed message beats an earlier untimed one, but an
  // untimed message late in the list beats a small timestamp.
  assert.equal(
    SRV.extractAssistantText([
      { type: 'assistant', content: [{ type: 'text', text: 'untimed-first' }] },
      { type: 'assistant', content: [{ type: 'text', text: 'timed' }], time: { created: 50 } }
    ]),
    'timed'
  );
  assert.equal(
    SRV.extractAssistantText([
      { type: 'assistant', content: [{ type: 'text', text: 'timed-small' }], time: { created: 3 } },
      { type: 'assistant', content: [{ type: 'text', text: 'x' }] },
      { type: 'assistant', content: [{ type: 'text', text: 'x' }] },
      { type: 'assistant', content: [{ type: 'text', text: 'x' }] },
      { type: 'assistant', content: [{ type: 'text', text: 'x' }] },
      { type: 'assistant', content: [{ type: 'text', text: 'untimed-late' }] }
    ]),
    'untimed-late'
  );
});

// ─── memory reset: god, human, and sessions alongside .opencode ─────────────

function resetInput(memberIds, sessions = new Map()) {
  return {
    hiveRoot: '/hive',
    memberIds,
    folders: new Map(),
    sessions,
    projectDirsOf: () => [],
    gitTop: () => null
  };
}

test('memory reset: the god member resets .opencode too, and human is never a target', () => {
  // Value: protects=Michael on OpenCode also starts fresh on a reset, while the owner's own id is never treated as a member; fails_when=the god keeps stale agent files or human gains targets; why_new=Phase 11 parity; seam=pure
  const targets = RESET.memoryResetTargets(resetInput(['michael', 'kelly', 'human']));
  assert.ok(targets.includes(path.join('/hive', 'agents', 'michael', '.opencode')));
  assert.ok(targets.includes(path.join('/hive', 'agents', 'kelly', '.opencode')));
  assert.ok(!targets.some((t) => t.includes(`${path.sep}human${path.sep}`)), 'no human targets');
});

test('memory reset: a member with recorded sessions names both .opencode and its session files', () => {
  // Value: protects=a reset clears the generated agent folder AND the Claude-era session files for the same member; fails_when=one half is dropped; why_new=Phase 11 parity; seam=pure
  const targets = RESET.memoryResetTargets(resetInput(
    ['kelly'],
    new Map([['kelly', new Set(['ses_aaa'])]])
  ));
  assert.ok(targets.includes(path.join('/hive', 'agents', 'kelly', '.opencode')));
  assert.ok(targets.includes(path.join('/hive', 'agents', 'kelly', 'memory.md')));
});
