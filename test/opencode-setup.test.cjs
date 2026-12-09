'use strict';

/**
 * Phase 5 — OpenCode setup/onboarding (docs/designs/opencode.md).
 *
 * A clean-ish machine path installs OpenCode, configures the local provider,
 * and starts Michael without asking for a Claude login. This VM has no GPU
 * and no local Qwen4/vLLM, so the live half is proven with a labelled stub:
 * a local HTTP server on 127.0.0.1 standing in for vLLM's GET /v1/models.
 * What still needs Ricardo's Mac / a clean machine is recorded in
 * docs/opencode-phase5-evidence.md, not claimed here.
 *
 * Value: protects=the OpenCode setup parallel (find/install/status) and the
 * onboarding generalisation (provider rows, OpenCode model list, Michael's
 * default model, no shared/own Claude account choice for OpenCode);
 * fails_when=findOpencodeFast misses an npm-installed binary, the install
 * script floats the version or reaches for a native installer that does not
 * exist, the status reader calls a missing CLI ready, mistakes an unreachable
 * vLLM for configured, or asks for a Claude sign-in on an OpenCode office;
 * why_new=Phase 5; seam=none (helpers take PATH/exec/fetch as inputs; the
 * vLLM probe runs against a real local stub HTTP server).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const root = path.resolve(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');
const setup = loadTs('src/main/engineSetup.ts');
const { installInfoForProvider, providerPreset } = loadTs('src/shared/agentProvider.ts');
const { chooseInstallRung, buildMissingCliScript } = loadTs('src/main/cliInstall.ts');
const config = loadTs('src/renderer/src/store/config.ts');
const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));

const LOCAL = { isOpencode: true, opencodePath: '/usr/local/bin/opencode', versionOf: async () => '2.2.7', provider: { kind: 'local' } };

// ─── findOpencodeFast ────────────────────────────────────────────────────────

test('findOpencodeFast finds an npm-installed binary in PATH, then in the known bins', () => {
  const have = ['/Users/o/.npm-global/bin/opencode'];
  const found = setup.findOpencodeFast({
    platform: 'darwin', pathEnv: '/usr/bin:/bin', home: '/Users/o',
    exists: (p) => have.includes(p), listDir: () => []
  });
  assert.equal(found, '/Users/o/.npm-global/bin/opencode');
  const viaPath = setup.findOpencodeFast({
    platform: 'darwin', pathEnv: '/opt/homebrew/bin:/usr/bin', home: '/Users/o',
    exists: (p) => p === '/opt/homebrew/bin/opencode', listDir: () => []
  });
  assert.equal(viaPath, '/opt/homebrew/bin/opencode');
});

test('findOpencodeFast searches nvm bins newest first and never finds Claude', () => {
  const asked = [];
  const found = setup.findOpencodeFast({
    platform: 'darwin', pathEnv: '', home: '/Users/o',
    exists: (p) => { asked.push(p); return p === '/Users/o/.nvm/versions/node/v22.1.0/bin/opencode'; },
    listDir: (p) => p.endsWith('/.nvm/versions/node') ? ['v20.10.0', 'v22.1.0'] : []
  });
  assert.equal(found, '/Users/o/.nvm/versions/node/v22.1.0/bin/opencode');
  assert.ok(asked.some((p) => p.includes('v22.1.0')), 'newest nvm first');
  assert.ok(!asked.some((p) => p.endsWith('/claude')), 'an opencode search never asks for claude');
  assert.equal(setup.findOpencodeFast({
    platform: 'darwin', pathEnv: '', home: '/Users/o',
    exists: (p) => p === '/Users/o/.local/bin/claude', listDir: () => []
  }), null, 'a Claude install is not an OpenCode install');
});

test('findOpencodeFast on Windows looks for the .exe/.cmd shims', () => {
  const found = setup.findOpencodeFast({
    platform: 'win32', pathEnv: '', home: String.raw`C:\Users\o`, appData: String.raw`C:\Users\o\AppData\Roaming`,
    exists: (p) => p === String.raw`C:\Users\o\AppData\Roaming\npm\opencode.cmd`, listDir: () => []
  });
  assert.equal(found, String.raw`C:\Users\o\AppData\Roaming\npm\opencode.cmd`);
});

// ─── opencodeInstallScript ───────────────────────────────────────────────────

test('OpenCode installs with the pinned npm command, and nothing else', () => {
  const unix = setup.opencodeInstallScript('darwin');
  assert.match(unix, /npm install -g @opencode\/cli@2\.2\.7/);
  assert.doesNotMatch(unix, /curl|sudo|claude\.ai|install\.sh|install\.ps1|powershell|native/);
  assert.match(unix, /exit \$__rc/, 'the installer exit code is what the caller judges');
  const win = setup.opencodeInstallScript('win32');
  assert.match(win, /npm install -g @opencode\/cli@2\.2\.7/);
  assert.doesNotMatch(win, /"/, 'no double quotes: pty.ts wraps it in /d /s /c "..."');
  assert.doesNotMatch(win, /powershell|irm /);
});

// ─── version ─────────────────────────────────────────────────────────────────

test('opencode --version parses, and garbage does not', () => {
  assert.deepEqual(setup.parseOpencodeVersion('2.2.7\n'), { version: '2.2.7' });
  assert.deepEqual(setup.parseOpencodeVersion('opencode version 2.2.7'), { version: '2.2.7' });
  assert.equal(setup.parseOpencodeVersion('command not found: opencode'), null);
  assert.equal(setup.parseOpencodeVersion(''), null);
});

test('opencode --version goes through cmd.exe for a Windows .cmd shim', () => {
  assert.deepEqual(
    setup.opencodeVersionCommand('win32', String.raw`C:\Users\o\AppData\Roaming\npm\opencode.cmd`),
    { file: 'cmd.exe', args: ['/d', '/s', '/c', `""C:\\Users\\o\\AppData\\Roaming\\npm\\opencode.cmd" --version"`], verbatim: true }
  );
  assert.deepEqual(
    setup.opencodeVersionCommand('darwin', '/usr/local/bin/opencode'),
    { file: '/usr/local/bin/opencode', args: ['--version'], verbatim: false }
  );
});

// ─── readOpencodeSetupStatus ─────────────────────────────────────────────────

test('a non-OpenCode office does not apply, and a missing CLI blocks', async () => {
  assert.deepEqual(
    await setup.readOpencodeSetupStatus({ ...LOCAL, isOpencode: false }),
    { applies: false, installed: true, versionOk: true, provider: 'local', providerConfigured: true, providerReachable: null, needed: false }
  );
  assert.deepEqual(
    await setup.readOpencodeSetupStatus({ ...LOCAL, opencodePath: null }),
    { applies: true, installed: false, versionOk: false, provider: 'local', providerConfigured: true, providerReachable: null, needed: true, detail: 'missing' }
  );
  // A team member on OpenCode makes the step apply for the team, not Michael.
  assert.deepEqual(
    await setup.readOpencodeSetupStatus({ ...LOCAL, isOpencode: false, teamNeedsOpencode: true, opencodePath: null }),
    { applies: true, forTeam: true, installed: false, versionOk: false, provider: 'local', providerConfigured: true, providerReachable: null, needed: true, detail: 'missing' }
  );
});

test('a CLI that does not answer --version blocks, and never asks for a sign-in', async () => {
  const got = await setup.readOpencodeSetupStatus({ ...LOCAL, versionOf: async () => null });
  assert.equal(got.needed, true);
  assert.equal(got.detail, 'version-unreadable');
  assert.ok(!('signedIn' in got) && !('method' in got), 'no account sign-in exists for OpenCode');
});

test('a local vLLM that answers GET /v1/models is ready; one that does not blocks', async () => {
  const seen = [];
  const server = http.createServer((req, res) => {
    seen.push(req.url);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'local/qwen4-opencode', object: 'model' }] }));
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const baseUrl = `http://127.0.0.1:${server.address().port}/v1`;
    const ready = await setup.readOpencodeSetupStatus({ ...LOCAL, provider: { kind: 'local', baseUrl } });
    assert.deepEqual(ready, {
      applies: true, installed: true, version: '2.2.7', versionOk: true,
      provider: 'local', providerConfigured: true, providerReachable: true, needed: false
    });
    assert.deepEqual(seen, ['/v1/models'], 'the probe is GET /v1/models, nothing else');
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
  // The same office with vLLM down (connection refused) cannot start.
  const down = await setup.readOpencodeSetupStatus({
    ...LOCAL, provider: { kind: 'local', baseUrl: 'http://127.0.0.1:9/v1' }
  });
  assert.equal(down.needed, true);
  assert.equal(down.detail, 'provider-unreachable');
  assert.equal(down.providerReachable, false);
});

test('a cloud provider is configured by its stored key, and unconfigured without one', async () => {
  const withKey = await setup.readOpencodeSetupStatus({
    ...LOCAL, provider: { kind: 'anthropic', hasKey: () => true }
  });
  assert.equal(withKey.needed, false);
  assert.equal(withKey.providerConfigured, true);
  assert.equal(withKey.providerReachable, null, 'the key is the check; no live probe here');
  const withoutKey = await setup.readOpencodeSetupStatus({
    ...LOCAL, provider: { kind: 'openai', hasKey: () => false }
  });
  assert.equal(withoutKey.needed, true);
  assert.equal(withoutKey.detail, 'provider-unconfigured');
});

// ─── cliInstall wiring (already generic — pinned, not rewritten) ─────────────

test('the missing-CLI ladder installs OpenCode with the preset command, and has no native rung to fall back to', () => {
  const info = installInfoForProvider('opencode');
  assert.equal(info.command, 'npm install -g @opencode/cli@2.2.7');
  assert.equal(info.nativeCommand, undefined, 'OpenCode ships no node-free installer');
  assert.equal(info.label, 'OpenCode');
  assert.equal(chooseInstallRung(info, true).kind, 'npm');
  assert.equal(chooseInstallRung(info, false).kind, 'manual', 'no npm and no Node installer: an honest hint, never a doomed command');
  const script = buildMissingCliScript('opencode', 'opencode', true, 'darwin');
  assert.match(script, /npm install -g @opencode\/cli@2\.2\.7/);
});

// ─── models + Michael's default ──────────────────────────────────────────────

test('the OpenCode picker lists provider/model refs, and Michael defaults to the local Qwen4', () => {
  assert.deepEqual(
    config.modelsForProvider('opencode').map((m) => m.id),
    [undefined, 'local/qwen4-opencode', 'anthropic/claude-opus-4-5', 'anthropic/claude-sonnet-4-5', 'anthropic/claude-haiku-4-5', 'openai/gpt-5', 'google/gemini-2.5-pro']
  );
  assert.equal(config.defaultGodModel('opencode'), 'local/qwen4-opencode');
  assert.equal(config.defaultGodModel('claude'), 'claude-opus-5-5');
  assert.equal(providerPreset('opencode').recommendedOrchestratorModel, 'local/qwen4-opencode');
  assert.ok(
    config.modelsForProvider('opencode').some((m) => m.id === config.defaultGodModel('opencode')),
    'the recommended manager model is one of the choices'
  );
});

// ─── onboarding / Get Michael ready generalisation ───────────────────────────

test('the orchestrator step shows an OpenCode blurb and no Claude plan warning for it', () => {
  const wizard = read('src/renderer/src/components/OnboardingWizard.tsx');
  assert.match(wizard, /opencode: 'onboarding\.providerBlurb\.opencode'/, 'the blurb map has OpenCode');
  assert.equal(
    en.onboarding.providerBlurb.opencode,
    'Use your own model, local or in the cloud, with no Claude subscription.'
  );
  assert.match(wizard, /i18nKey="onboarding\.orchestrator\.cliAgentOpencode"/);
  assert.match(en.onboarding.orchestrator.cliAgentOpencode, /no Claude subscription/);
  assert.doesNotMatch(en.onboarding.orchestrator.cliAgentOpencode, /\bMac\b/);
  assert.match(wizard, /isClaudeProvider\(godProvider\) && \(\s*<div[\s\S]*?onboarding\.orchestrator\.maxPlan/, 'the Max plan box is Claude-only');
  assert.match(wizard, /setGodModel\(defaultGodModel\(p\.id\)\)/, 'picking an engine resets the model to that engine’s recommended pick');
});

test('the shared/own Claude account choice is hidden when the engine is OpenCode', () => {
  const wizard = read('src/renderer/src/components/OnboardingWizard.tsx');
  assert.match(
    wizard,
    /\{step === 'ready' && add && isClaudeProvider\(godProvider\) && \(\s*<ClaudeAccountChoice/,
    'the choice only renders for a Claude office'
  );
  assert.match(wizard, /<GetMichaelReadyInfo provider=\{godProvider\} \/>/);
});

test('Get Michael ready names the engine and the provider for OpenCode, and never signs it in', () => {
  const step = read('src/renderer/src/components/GetMichaelReady.tsx');
  assert.match(step, /const isOpencode = provider === 'opencode'/);
  assert.match(step, /const cliLabel = isOpencode \? providerPreset\('opencode'\)\.label : t\('engineSetup\.claude'\)/);
  assert.match(step, /t\('engineSetup\.provider'\)/);
  assert.match(step, /t\('engineSetup\.providerOpencode'\)/);
  assert.match(step, /t\('engineSetup\.notFoundOpencode'\)/);
  assert.match(step, /!isOpencode\) \{/, 'the Claude auto-install never runs for OpenCode');
  assert.match(step, /\{isOpencode \? providerRow : accountRow\}/, 'the account/key rows never render for OpenCode');
  assert.equal(en.engineSetup.provider, 'Provider');
  assert.match(en.engineSetup.providerOpencode, /No Claude sign-in needed/);
  assert.match(en.engineSetup.notFoundOpencode, /installs itself when the team starts/);
  assert.match(en.engineSetup.infoOpencode, /No Claude sign-in needed/);
});
