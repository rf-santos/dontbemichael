'use strict';

/**
 * OpenCode engine (opencode branch, 2026-12-08; docs/designs/opencode.md).
 *
 * Phase 1: the preset — OpenCode is a real engine again (un-retired), pinned
 * to 2.2.7, workers-only (no inbox drain, no CLI resume) until Phase 3.
 * Phase 2: the per-agent files (`AGENTS.md`, `hive-protocol.md`,
 * `.opencode/agent/<role>.md`, `opencode.json`), the folder-policy → veto
 * translation, the deterministic server port, and the serve HTTP client
 * (tested here against a local stub HTTP server; the live 2.2.7 server is
 * proven in docs/opencode-evidence.md, not in this file).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const loadTs = require('./load-ts.cjs');

const P = loadTs('src/shared/agentProvider.ts');
const CFG = loadTs('src/main/opencodeConfig.ts');
const SRV = loadTs('src/main/opencodeServer.ts');

const SAMPLE_POLICY = {
  sandbox: {
    denyWrite: ['/Users/a/Documents/Biz/Finance', '/Users/a/.config'],
    denyRead: ['/Users/a/Documents/Biz/Finance', '/Users/a/private'],
    allowRead: ['/Users/a/Documents/Biz/Sales']
  },
  deny: ['Read(//Users/a/Documents/Biz/Finance/**)', 'Edit(//Users/a/private/keys.txt)'],
  sandboxOnly: true
};

test('OpenCode preset: pinned, workers-only, server-bridged', () => {
  // Value: protects=the OpenCode preset is exactly the Phase 1/2 contract; fails_when=the version floats, it claims inbox/resume it does not have, or the seed/bridge changes; why_new=opencode branch 2026-12-08; seam=pure; no_claim=a live serve
  const preset = P.providerPreset('opencode');
  assert.equal(preset.id, 'opencode');
  assert.equal(preset.label, 'OpenCode');
  assert.equal(preset.defaultCommand, 'opencode');
  assert.equal(preset.installCommand, 'npm install -g @opencode/cli@2.2.7');
  assert.equal(preset.docsUrl, 'https://opencode.ai/docs');
  assert.equal(preset.autoModeFlag, '--auto');
  assert.equal(preset.supportsModel, true);
  assert.equal(preset.modelFlag, '--model');
  assert.equal(preset.hiveAware, false);
  assert.equal(preset.canReceiveInbox, true, 'Phase 3 bridge landed: plugin + watcher drain the inbox');
  assert.equal(preset.resumeFlag, undefined, 'resume is via the serve API session id, not a flag');
  assert.equal(preset.resumeSubcommand, undefined);
  assert.equal(preset.recommendedOrchestratorModel, 'local/qwen4-opencode');
  assert.equal(preset.seedDelivery, 'agent-file');
  assert.deepEqual(preset.bridge, { kind: 'server' });
  assert.deepEqual(P.bridgeOf('opencode'), { kind: 'server' });
  assert.ok(P.BUILD_ENGINES.includes('opencode'), 'offered at setup as a worker');
  assert.equal(P.isAgentProvider('opencode'), true);
  assert.equal(P.inferAgentProvider('opencode --model local/qwen4-opencode'), 'opencode');
  assert.equal(P.inferAgentProvider('/usr/local/bin/opencode --auto'), 'opencode');
  assert.equal(P.onRetiredEngine('opencode --model x', 'opencode'), false);
  const member = { provider: 'opencode', command: 'opencode --model local/qwen4-opencode --auto', model: 'local/qwen4-opencode' };
  assert.equal(P.moveOffRetiredEngine(member), member, 'an OpenCode member is left exactly as it is');
});

test('opencode.json: local vLLM provider, model, permissions, tools off', () => {
  // Value: protects=the generated config points at the local Qwen4 and locks the web off for non-Research members; fails_when=the provider URL, model or a permission changes; why_new=opencode branch 2026-12-08; seam=pure; no_claim=a live vLLM
  const cfg = CFG.buildOpencodeConfig({ agentId: 'kelly', role: 'sales', prompt: 'P' });
  assert.equal(cfg.$schema, 'https://opencode.ai/config.json');
  assert.equal(cfg.provider.local.options.baseURL, 'http://localhost:8000/v1');
  assert.equal(cfg.provider.local.npm, '@ai-sdk/openai-compatible');
  // Dummy placeholder, not a real credential: the OpenAI-compatible SDK
  // requires an apiKey value even for a local endpoint with no auth.
  assert.equal(cfg.provider.local.options.apiKey, 'local-no-key');
  assert.deepEqual(cfg.provider.local.models['qwen4-opencode'].limit, { context: 262144, output: 65536 });
  assert.equal(cfg.model, 'local/qwen4-opencode');
  assert.equal(cfg.agent.sales.model, 'local/qwen4-opencode');
  assert.equal(cfg.agent.sales.mode, 'primary');
  assert.equal(cfg.agent.sales.prompt, '{file:./hive-protocol.md}');
  assert.deepEqual(cfg.agent.sales.permission, {
    edit: 'allow', bash: 'allow', read: 'allow', glob: 'allow', grep: 'allow',
    webfetch: 'deny', websearch: 'deny'
  });
  assert.deepEqual(cfg.tools, { websearch: false, task: false, question: false });

  const research = CFG.buildOpencodeConfig({ agentId: 'research', role: 'research', prompt: 'P', isResearch: true });
  assert.equal(research.agent.research.permission.webfetch, 'allow');
  assert.equal(research.agent.research.permission.websearch, 'allow');

  const custom = CFG.buildOpencodeConfig({ agentId: 'kelly', role: 'sales', prompt: 'P', model: 'anthropic/claude-sonnet-4-5', providerBaseUrl: 'http://localhost:9999/v1' });
  assert.equal(custom.model, 'anthropic/claude-sonnet-4-5');
  assert.equal(custom.provider.local.options.baseURL, 'http://localhost:9999/v1');
});

test('folder policy translates to OpenCode veto paths', () => {
  // Value: protects=the folders a member may not touch are named for the Phase 4 veto plugin; fails_when=a deny list is dropped or a path is misread; why_new=opencode branch 2026-12-08; seam=pure; no_claim=the plugin itself (Phase 4)
  assert.deepEqual(CFG.opencodeDeniedPaths(SAMPLE_POLICY), [
    '/Users/a/.config',
    '/Users/a/Documents/Biz/Finance',
    '/Users/a/private',
    '/Users/a/private/keys.txt'
  ]);
  assert.deepEqual(CFG.opencodeDeniedPaths(undefined), []);
});

test('server ports are deterministic, in range, and distinct per agent', () => {
  // Value: protects=two members never share a serve port and a respawn reuses its own; fails_when=the port moves between starts or two agents collide; why_new=opencode branch 2026-12-08; seam=pure; no_claim=a live serve
  const a = CFG.opencodeServerPort('kelly');
  const b = CFG.opencodeServerPort('pam');
  assert.equal(a, CFG.opencodeServerPort('kelly'));
  assert.ok(a >= 4100 && a < 4200, `kelly port ${a} in 4100-4199`);
  assert.ok(b >= 4100 && b < 4200, `pam port ${b} in 4100-4199`);
  assert.notEqual(a, b);
  assert.deepEqual(CFG.opencodeServeArgs(a), ['serve', '--port', String(a), '--hostname', '127.0.0.1']);
});

test('agent files are generated: protocol, agent file, config', () => {
  // Value: protects=ensureAgent's OpenCode branch writes everything the server needs to read; fails_when=a file is missing, the prompt is not in it, or the config does not parse; why_new=opencode branch 2026-12-08; seam=filesystem; no_claim=a live serve
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-opencode-'));
  try {
    const written = CFG.generateOpencodeAgentFiles(dir, {
      agentId: 'kelly', role: 'sales', prompt: 'PROTOCOL TEXT', folderPolicy: SAMPLE_POLICY
    });
    assert.equal(written.length, 4);
    for (const f of written) assert.ok(fs.existsSync(f), f);
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8'));
    assert.equal(config.model, 'local/qwen4-opencode');
    assert.deepEqual(config._hive.deniedPaths, CFG.opencodeDeniedPaths(SAMPLE_POLICY));
    assert.equal(config._hive.agentId, 'kelly');
    assert.equal(fs.readFileSync(path.join(dir, 'hive-protocol.md'), 'utf8'), 'PROTOCOL TEXT');
    const agentFile = fs.readFileSync(path.join(dir, '.opencode', 'agent', 'sales.md'), 'utf8');
    assert.match(agentFile, /mode: primary/);
    assert.match(agentFile, /model: local\/qwen4-opencode/);
    assert.match(agentFile, /hive-protocol\.md/);
    assert.match(fs.readFileSync(path.join(dir, 'AGENTS.md'), 'utf8'), /hive-protocol\.md/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hive.ensureAgent has an OpenCode branch that generates files and serves', () => {
  // Value: protects=the spawn path actually wires OpenCode members to serve mode; fails_when=the branch is removed or stops generating files; why_new=opencode branch 2026-12-08; seam=source pins; no_claim=a live spawn
  const hive = fs.readFileSync(path.resolve(__dirname, '../src/main/hive.ts'), 'utf8');
  assert.match(hive, /if \(meta\.provider === 'opencode'\) \{/);
  assert.match(hive, /generateOpencodeAgentFiles\(dir, \{/);
  assert.match(hive, /installOpencodePlugin\(dir\)/);
  assert.match(hive, /opencodeServeArgs\(port\)/);
  assert.match(hive, /env\.OPENCODE_PORT = String\(port\)/);
  // One mint per start, shared by the seal and the server password: a second
  // mint would retire the seal the env already carries (Phase 3 fix).
  assert.match(hive, /env\.OPENCODE_SERVER_PASSWORD = env\.HIVE_HOOK_SEAL/);
  assert.doesNotMatch(hive, /env\.OPENCODE_SERVER_PASSWORD = this\.mintHookToken\(meta\.id\)/);
  // And it does NOT write Claude settings for these agents (the branch returns first).
  const branch = hive.slice(hive.indexOf("if (meta.provider === 'opencode') {"));
  assert.doesNotMatch(branch.slice(0, branch.indexOf('if (!isHiveAwareProvider')), /hookSettings\(/);
  // Phase 4 folder veto: the granted-folder list rides to the plugin as
  // HIVE_ALLOWED_DIRS and is recorded in opencode.json's _hive block, and
  // the HookServer's folderCheck is told the same write roots + member
  // wall so the two layers agree on the extras (MemPalace, triage).
  assert.match(branch, /opencodeVetoScope\(\{/);
  assert.match(branch, /vetoScope/);
  assert.match(branch, /env\[OPENCODE_VETO_ENV_VAR\] = opencodeVetoEnvValue\(vetoScope\)/);
  assert.match(branch, /this\.writableAtStart\.set\(meta\.id, vetoScope\.write\)/);
  assert.match(branch, /this\.walledAtStart\.set\(meta\.id, opts\.folderPolicy\.walledMembers\)/);
  // Phase 4: serve reads config only from its cwd + config dir, and the
  // PTY cwd is the member's working folder — without OPENCODE_CONFIG_DIR
  // the agent file, the role map and the plugin never load (probed live:
  // `Agent not found: "Sales"`).
  assert.match(branch, /env\.OPENCODE_CONFIG_DIR = dir/);
});

/** A stub OpenCode 2.2.7 server: the real `/api/*` shapes (see
 *  docs/opencode-evidence.md) — Basic `opencode:<password>` auth, `{data}`
 *  envelopes, prompt body `{"text": ...}`, messages read back separately. */
function stubServer() {
  const PASSWORD = 'test-pw';
  const sessions = new Map();
  const server = http.createServer((req, res) => {
    const url = req.url ?? '';
    const authed = req.headers.authorization === `Basic ${Buffer.from(`opencode:${PASSWORD}`).toString('base64')}`;
    if (url.startsWith('/api/') && !authed) {
      res.writeHead(401, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ _tag: 'UnauthorizedError', message: 'Authentication required' }));
      return;
    }
    if (req.method === 'GET' && url === '/api/info') {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ version: '2.2.7', pid: 1 }));
      return;
    }
    let body = '';
    req.on('data', (c) => { body += c; });
    req.on('end', () => {
      if (req.method === 'POST' && url === '/api/session') {
        const parsed = body ? JSON.parse(body) : {};
        assert.equal(parsed.model.providerID, 'local');
        assert.equal(parsed.model.id, 'qwen4-opencode');
        const id = 'ses_test123';
        sessions.set(id, { id, title: parsed.title ?? 'Test' });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: { id, model: parsed.model } }));
        return;
      }
      const m = url.match(/^\/api\/session\/([^/]+)(\/(message|prompt|interrupt))?$/);
      if (m && sessions.has(decodeURIComponent(m[1]))) {
        const id = decodeURIComponent(m[1]);
        if (req.method === 'GET' && !m[2]) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: { id, title: 'Test', outcome: 'succeeded' } }));
          return;
        }
        if (req.method === 'GET' && m[3] === 'message') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [
            { id: 'msg_1', type: 'user', content: [{ type: 'text', text: 'ping' }] },
            { id: 'msg_2', type: 'assistant', content: [{ type: 'text', text: 'pong from stub' }] }
          ] }));
          return;
        }
        if (req.method === 'POST' && m[3] === 'prompt') {
          assert.equal(JSON.parse(body).text, 'ping');
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end('{"data":{"id":"msg_1","type":"user"}}\n');
          return;
        }
        if (req.method === 'POST' && m[3] === 'interrupt') {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ ok: true }));
          return;
        }
      }
      res.writeHead(404);
      res.end();
    });
  });
  return { server, sessions };
}

test('serve client: info, session create/read, prompt, interrupt (stub server)', async () => {
  // Value: protects=the client speaks the 2.2.7 server API the way the spike proved it; fails_when=an endpoint path, the auth scheme, the model ref, the `{data}` envelope, or the message read-back changes; why_new=opencode branch 2026-12-08; seam=stub HTTP server; no_claim=a live OpenCode server (see docs/opencode-evidence.md)
  const { server } = stubServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    // Without the password every /api/* call is 401: health is false.
    assert.equal(await new SRV.OpencodeClient(port).health(), false);
    const client = new SRV.OpencodeClient(port, { password: 'test-pw' });
    assert.equal(await client.health(), true);
    assert.equal(await client.waitForHealthy(2000), true);
    assert.equal((await client.info()).version, '2.2.7');
    const session = await client.createSession({ title: 'Test', model: { providerID: 'local', id: 'qwen4-opencode' } });
    assert.equal(session.id, 'ses_test123');
    const read = await client.getSession('ses_test123');
    assert.equal(read.id, 'ses_test123');
    assert.equal(read.outcome, 'succeeded');
    const reply = await client.sendPrompt('ses_test123', 'ping');
    assert.equal(reply.text, 'pong from stub');
    assert.match(reply.raw, /msg_1/);
    await client.abortSession('ses_test123');
    await assert.rejects(() => client.getSession('ses_nope'), /HTTP 404/);
  } finally {
    server.close();
  }
});

test('assistant text extraction reads the latest assistant message only', () => {
  assert.equal(SRV.extractAssistantText([]), '');
  assert.equal(
    SRV.extractAssistantText([
      { type: 'user', content: [{ type: 'text', text: 'ping' }] },
      { type: 'assistant', content: [{ type: 'text', text: 'first ' }] },
      { type: 'assistant', content: [{ type: 'text', text: 'second' }, { type: 'tool', text: 'ignored' }] },
      { type: 'idle', content: [] }
    ]),
    'second'
  );
});
