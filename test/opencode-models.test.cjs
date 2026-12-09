'use strict';

/**
 * OpenCode Phase 6 — models and providers.
 *
 * A member saved with a Claude model id (`modelForRole` still returns
 * Claude ids for workers, and the god default is `claude-opus-5-5`) must
 * never reach OpenCode verbatim: `claude-sonnet-4-6` is not an OpenCode
 * model ref. `resolveOpencodeModel` migrates Claude ids by family to the
 * Anthropic models this build offers, passes valid `provider/model` refs
 * through, and falls back to the local Qwen4 default for anything it
 * cannot map — so a spawn can never be handed a model the server cannot
 * resolve. The migration is applied at every place a model reaches the
 * server: the generated `opencode.json` and agent file, the watcher's
 * session bootstrap, and the setup card's provider-kind detection.
 * (Live cloud-provider session creates are NOT proven here — no keys on
 * this VM; see docs/opencode-phase6-evidence.md.)
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const CFG = loadTs('src/main/opencodeConfig.ts');
const WATCHER = loadTs('src/main/opencodeWatcher.ts');
const SETUP = loadTs('src/main/engineSetup.ts');

test('resolveOpencodeModel migrates every Claude catalog id by family', () => {
  // Value: protects=a saved Claude member keeps a working model on OpenCode instead of a dead ref; fails_when=a family maps to the wrong tier or a 5.x id slips through verbatim; why_new=Phase 6; seam=pure; no_claim=a live Anthropic session
  // Top tier → Opus 4.5 (a one-generation downgrade, recorded in opencodeConfig.ts).
  for (const id of ['claude-opus-5-5', 'claude-opus-5', 'claude-opus-4-8', 'claude-opus-4-8[1m]']) {
    assert.equal(CFG.resolveOpencodeModel(id), 'anthropic/claude-opus-4-5', id);
  }
  // Middle tier → Sonnet 4.5; the [1m] variant suffix is stripped first.
  for (const id of ['claude-sonnet-5-5', 'claude-sonnet-5', 'claude-sonnet-4-6', 'claude-sonnet-4-6[1m]']) {
    assert.equal(CFG.resolveOpencodeModel(id), 'anthropic/claude-sonnet-4-5', id);
  }
  // Small tier → Haiku 4.5.
  for (const id of ['claude-haiku-5-5', 'claude-haiku-4-5-20251001']) {
    assert.equal(CFG.resolveOpencodeModel(id), 'anthropic/claude-haiku-4-5', id);
  }
  // Fable has no Anthropic equivalent: the local default, not a guess.
  assert.equal(CFG.resolveOpencodeModel('claude-fable-5-2'), 'local/qwen4-opencode');
  assert.equal(CFG.resolveOpencodeModel('claude-fable-5'), 'local/qwen4-opencode');
});

test('resolveOpencodeModel passes valid OpenCode refs through and defaults the rest', () => {
  // Value: protects=an explicit OpenCode choice is never rewritten, and garbage never reaches the server; fails_when=a catalog ref is remapped or an unknown id is passed through; why_new=Phase 6; seam=pure; no_claim=a live session
  for (const id of [
    'local/qwen4-opencode', 'anthropic/claude-opus-4-5', 'anthropic/claude-sonnet-4-5',
    'anthropic/claude-haiku-4-5', 'openai/gpt-5', 'google/gemini-2.5-pro'
  ]) {
    assert.equal(CFG.resolveOpencodeModel(id), id, id);
  }
  assert.equal(CFG.resolveOpencodeModel(undefined), 'local/qwen4-opencode');
  assert.equal(CFG.resolveOpencodeModel(''), 'local/qwen4-opencode');
  assert.equal(CFG.resolveOpencodeModel('qwen4-opencode'), 'local/qwen4-opencode', 'bare local id');
  assert.equal(CFG.resolveOpencodeModel('foo/bar'), 'local/qwen4-opencode', 'unknown provider');
  assert.equal(CFG.resolveOpencodeModel('gpt-5'), 'local/qwen4-opencode', 'bare cloud id is not a ref');
});

test('buildOpencodeConfig resolves a Claude model in the config and the agent file', () => {
  // Value: protects=the files ensureAgent writes for a Claude-saved member name a model the server knows; fails_when=the raw Claude id lands in opencode.json or the agent frontmatter; why_new=Phase 6; seam=filesystem; no_claim=a live serve
  const cfg = CFG.buildOpencodeConfig({ agentId: 'kelly', role: 'sales', prompt: 'P', model: 'claude-sonnet-4-6[1m]' });
  assert.equal(cfg.model, 'anthropic/claude-sonnet-4-5');
  assert.equal(cfg.agent.sales.model, 'anthropic/claude-sonnet-4-5');
  // The local provider block is still emitted (the office's local vLLM
  // definition; OpenCode ignores an unused provider) with the base URL.
  assert.equal(cfg.provider.local.options.baseURL, 'http://localhost:8000/v1');

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-opencode-models-'));
  try {
    CFG.generateOpencodeAgentFiles(dir, {
      agentId: 'pam', role: 'sales', prompt: 'PROTOCOL', model: 'claude-opus-5-5'
    });
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8'));
    assert.equal(config.model, 'anthropic/claude-opus-4-5');
    const agentFile = fs.readFileSync(path.join(dir, '.opencode', 'agent', 'sales.md'), 'utf8');
    assert.match(agentFile, /model: anthropic\/claude-opus-4-5/);
    assert.doesNotMatch(agentFile, /claude-opus-5-5/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('opencodeProviderKindForModel resolves a Claude god model before classifying it', () => {
  // Value: protects=the setup card does not report an OpenCode office "unconfigured" just because Michael's saved model is a Claude id; fails_when=a Claude id reads as provider "other"; why_new=Phase 6; seam=pure; no_claim=a live provider probe
  assert.equal(SETUP.opencodeProviderKindForModel('claude-opus-5-5'), 'anthropic');
  assert.equal(SETUP.opencodeProviderKindForModel('claude-sonnet-4-6'), 'anthropic');
  assert.equal(SETUP.opencodeProviderKindForModel('claude-haiku-4-5-20251001'), 'anthropic');
  assert.equal(SETUP.opencodeProviderKindForModel('local/qwen4-opencode'), 'local');
  assert.equal(SETUP.opencodeProviderKindForModel(undefined), 'local');
});

test('watcher bootstrap creates the session with the migrated model', async () => {
  // Value: protects=the session the watcher bootstraps for a Claude-saved member is created with a resolvable model; fails_when=the raw Claude id reaches createSession as provider "claude"; why_new=Phase 6; seam=fake client; no_claim=a live server
  const calls = { createSession: [], promptOnly: [] };
  const client = {
    async health() { return true; },
    async getSession() { throw Object.assign(new Error('HTTP 404'), {}); },
    async promptOnly(id, text) { calls.promptOnly.push({ id, text }); },
    async createSession(opts) { calls.createSession.push(opts); return { id: 'ses_migrated' }; }
  };
  let sessionId;
  const watcher = new WATCHER.OpencodeWatcher({
    agentId: 'pam',
    role: 'sales',
    model: 'claude-sonnet-4-6',
    client,
    sessionId: () => sessionId,
    setSessionId: (id) => { sessionId = id; },
    drain: () => ({ block: false }),
    isPaused: () => false,
    log: () => {}
  });
  assert.equal(await watcher.beat(), 'bootstrapped');
  assert.deepEqual(calls.createSession, [
    { title: 'pam on shift', model: { providerID: 'anthropic', id: 'claude-sonnet-4-5' }, agent: 'sales' }
  ]);
  assert.equal(sessionId, 'ses_migrated');
});

test('the migration targets are in the OpenCode picker catalogs', () => {
  // Value: protects=a migrated member's model is one the UI itself offers, not a hidden id; fails_when=the baked and remote catalogs drift apart; why_new=Phase 6; seam=files; no_claim=a live picker
  const baked = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../src/shared/modelCatalog.json'), 'utf8'));
  const docs = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../docs/model-catalog.json'), 'utf8'));
  const ids = (c) => c.providers.opencode.map((m) => m.id);
  assert.deepEqual(ids(baked), ids(docs), 'baked and docs catalogs stay in sync');
  for (const id of ['anthropic/claude-opus-4-5', 'anthropic/claude-haiku-4-5']) {
    assert.ok(ids(baked).includes(id), id);
  }
});
