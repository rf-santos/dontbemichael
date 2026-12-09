'use strict';

/**
 * Phase 5 follow-up — OpenCode setup IPC (docs/designs/opencode.md).
 *
 * Phase 5 landed the OpenCode setup helpers and generalised the renderer,
 * but main's engineSetup:status / :install still answered Claude only, so
 * the Ready step could not surface OpenCode status. This wires the dispatch:
 * the resolved provider picks the Claude or the OpenCode path, the OpenCode
 * status is mapped into the shape the rows already speak, and the install
 * runs the provider's script in the same install terminal. This VM has no
 * `opencode` binary and no vLLM, so the live half is proven with the same
 * seams as Phase 5 (a stub HTTP server for the probe, a fake npm for the
 * install script) and the real binary / clean machine are recorded in
 * docs/opencode-phase5-evidence.md, not claimed here.
 *
 * Value: protects=the Ready step and the Ask me card report live OpenCode
 * status (CLI, version, provider reachability) and install the right engine,
 * without changing any Claude behaviour; fails_when=an OpenCode office gets
 * the Claude status or installer, an unknown provider stops answering
 * Claude, a blocked provider reads as ready, or the renderer offers a
 * Claude sign-in for OpenCode; why_new=Phase 5 follow-up; seam=none (the
 * mapping and kind helpers are pure; main's dispatch is pinned as source,
 * main has no harness for Electron IPC).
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
const setup = loadTs('src/main/engineSetup.ts');
const shared = loadTs('src/shared/engineSetup.ts');
const { inferAgentProvider } = loadTs('src/shared/agentProvider.ts');
const en = JSON.parse(read('src/renderer/src/i18n/locales/en.json'));

const OC = (over = {}) => ({
  applies: true, installed: true, version: '2.2.7', versionOk: true,
  provider: 'local', providerConfigured: true, providerReachable: true, needed: false,
  ...over
});

// ─── the god model names the provider ────────────────────────────────────────

test('the god model’s provider/model ref names the OpenCode provider kind', () => {
  assert.equal(setup.opencodeProviderKindForModel('local/qwen4-opencode'), 'local');
  assert.equal(setup.opencodeProviderKindForModel('anthropic/claude-sonnet-4-5'), 'anthropic');
  assert.equal(setup.opencodeProviderKindForModel('openai/gpt-5'), 'openai');
  assert.equal(setup.opencodeProviderKindForModel('google/gemini-2.5-pro'), 'other', 'no stored-key path yet: unconfigured, never assumed');
  assert.equal(setup.opencodeProviderKindForModel('qwen4-opencode'), 'local', 'a bare id is the local vLLM');
  assert.equal(setup.opencodeProviderKindForModel(undefined), 'local', 'no model is the local default');
});

// ─── the mapping into the rows’ shape ───────────────────────────────────────

test('an OpenCode status maps onto the rows’ shape, and a blocked provider never reads as signed in', () => {
  assert.deepEqual(setup.opencodeStatusToEngineStatus(OC()), {
    applies: true, provider: 'opencode', installed: true, signedIn: true, needed: false
  });
  assert.deepEqual(setup.opencodeStatusToEngineStatus(OC({ installed: false, versionOk: false, providerReachable: null, needed: true, detail: 'missing' })), {
    applies: true, provider: 'opencode', installed: false, signedIn: false, needed: true
  }, 'a missing CLI needs no detail: installed: false already says so');
  assert.deepEqual(setup.opencodeStatusToEngineStatus(OC({ version: undefined, versionOk: false, providerReachable: null, needed: true, detail: 'version-unreadable' })), {
    applies: true, provider: 'opencode', installed: true, signedIn: false, needed: true, detail: 'version-unreadable'
  });
  assert.deepEqual(setup.opencodeStatusToEngineStatus(OC({ providerReachable: false, needed: true, detail: 'provider-unreachable' })), {
    applies: true, provider: 'opencode', installed: true, signedIn: false, needed: true, detail: 'provider-unreachable'
  });
  assert.deepEqual(setup.opencodeStatusToEngineStatus(OC({ provider: 'openai', providerConfigured: false, providerReachable: null, needed: true, detail: 'provider-unconfigured' })), {
    applies: true, provider: 'opencode', installed: true, signedIn: false, needed: true, detail: 'provider-unconfigured'
  });
  const team = setup.opencodeStatusToEngineStatus(OC({ applies: true, forTeam: true, installed: false, versionOk: false, providerReachable: null, needed: true, detail: 'missing' }));
  assert.equal(team.forTeam, true, 'a team member on OpenCode makes the step apply for the team');
  assert.ok(!('signedIn' in OC()) && !('method' in OC()), 'the OpenCode status itself carries no sign-in at all');
});

test('the mapped statuses drive the right phase: ready opens the office, blocked does not', () => {
  const f = { installing: false, installFailed: false, browser: false };
  const ready = setup.opencodeStatusToEngineStatus(OC());
  assert.equal(shared.engineSetupPhase(ready, f), 'ready');
  assert.equal(shared.engineSetupPhaseOpensOffice('ready'), true);
  for (const detail of ['version-unreadable', 'provider-unconfigured', 'provider-unreachable']) {
    const blocked = setup.opencodeStatusToEngineStatus(OC({ providerReachable: false, needed: true, detail }));
    assert.equal(shared.engineSetupPhase(blocked, f), 'signin', `${detail}: blocks, like a signed-out Claude`);
    assert.equal(shared.engineSetupPhaseOpensOffice('signin'), false, detail);
  }
  const missing = setup.opencodeStatusToEngineStatus(OC({ installed: false, versionOk: false, providerReachable: null, needed: true, detail: 'missing' }));
  assert.equal(shared.engineSetupPhase(missing, f), 'missing');
  assert.equal(shared.engineSetupPhaseOpensOffice('missing'), false);
});

// ─── main’s dispatch (source pins — no Electron IPC harness) ─────────────────

test('engineSetup:status answers OpenCode with the live probe, and Claude exactly as before', () => {
  const main = read('src/main/index.ts');
  const at = main.indexOf("ipcMain.handle('engineSetup:status'");
  const handler = main.slice(at, main.indexOf('\n});', at));
  assert.match(handler, /const resolved = inferAgentProvider\('claude', p\);/, 'the resolved provider picks the path');
  assert.match(handler, /if \(resolved === 'opencode' && !teamNeedsClaude\) \{/, 'OpenCode, unless a Claude team member is blocked');
  assert.match(handler, /const oc = await readOpencodeSetupStatus\(\{\s*isOpencode: true,\s*opencodePath: opencodePathFast\(\),\s*versionOf: opencodeVersionOf,/);
  assert.match(handler, /fetchFn: net\.fetch as unknown as ModelsFetch/, 'the probe follows the system proxy');
  assert.match(handler, /hasKey: kind === 'anthropic'\s*\? \(\) => integrations\.hasSecret\(providerKeyRef\('anthropic'\)\)\s*: kind === 'openai'\s*\? \(\) => integrations\.hasSecret\(providerKeyRef\('openai'\)\)/, 'a cloud provider is judged by its stored key');
  assert.match(handler, /return opencodeStatusToEngineStatus\(oc\);/, 'mapped into the rows’ shape');
  // The Claude path below is untouched: same reader call, same restart rule.
  assert.match(handler, /const status = await readEngineSetupStatus\(\{[\s\S]*?claudeAuth: cfg\.claudeAuth,\s*hasKey: \(\) => integrations\.hasSecret\(providerKeyRef\('anthropic'\)\),/);
  assert.match(handler, /if \(status\.applies && !status\.needed && claudeBlocked\.size\) return \{ \.\.\.status, provider: 'claude', restart: \[\.\.\.claudeBlocked\.keys\(\)\] \};/);
  assert.match(handler, /return \{ \.\.\.status, provider: 'claude' \};/, 'the status names its engine, so the card’s dialog shows Claude’s rows');
  assert.match(main, /import \{[^}]*\bopencodeStatusToEngineStatus\b[^}]*\} from '\.\/engineSetup';/);
  assert.match(main, /import \{[^}]*\breadOpencodeSetupStatus\b[^}]*\} from '\.\/engineSetup';/);
});

test('an unknown or missing provider still answers Claude, the existing default', () => {
  assert.equal(inferAgentProvider('claude', 'opencode'), 'opencode');
  assert.equal(inferAgentProvider('claude', 'claude'), 'claude');
  assert.equal(inferAgentProvider('claude', 'nonsense'), 'claude', 'an unknown provider reads as Claude');
  assert.equal(inferAgentProvider('claude', undefined), 'claude', 'no provider reads as Claude');
  assert.equal(inferAgentProvider('claude', ''), 'claude');
  const main = read('src/main/index.ts');
  assert.match(main, /const p = typeof provider === 'string' && provider \? provider : \(cfg\.godProvider \?\? 'claude'\);/, 'no provider passed means the saved engine');
});

test('engineSetup:install runs the provider’s script in the install terminal, under /bin/sh', () => {
  const main = read('src/main/index.ts');
  const at = main.indexOf("ipcMain.handle('engineSetup:install'");
  const handler = main.slice(at, main.indexOf('\n});', at));
  assert.match(handler, /ipcMain\.handle\('engineSetup:install', \(e, provider\?: unknown\)/);
  assert.match(handler, /if \(inferAgentProvider\('claude', p\) === 'opencode'\) \{/);
  assert.match(handler, /installed: !!opencodePathFast\(\)/, 'no reinstall of a working OpenCode');
  assert.match(handler, /const script = opencodeInstallScript\(process\.platform\);/);
  assert.match(handler, /command: 'opencode', cols: 100, rows: 12, shellScript: script/, 'Windows runs the script, not a bare command');
  assert.match(handler, /command: '\/bin\/sh', args: \['-c', script\]/, 'macOS and Linux run it under /bin/sh, not the owner’s shell');
  // The Claude branch below is byte-for-byte the old handler.
  assert.match(handler, /installed: !!claudePathFast\(\)/);
  assert.match(handler, /const script = claudeInstallScript\(process\.platform\);/);
  assert.match(handler, /command: 'claude', cols: 100, rows: 12, shellScript: script/);
});

// ─── the install script really runs npm ─────────────────────────────────────

test('the OpenCode install script runs the pinned npm command and passes its exit code back', { skip: process.platform === 'win32' }, () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-opencode-install-'));
  const bin = path.join(dir, 'bin');
  fs.mkdirSync(bin);
  const log = path.join(dir, 'npm-args');
  fs.writeFileSync(path.join(bin, 'npm'), `#!/bin/sh\nprintf '%s\\n' "$@" >> "${log}"\nexit "\${FAKE_NPM_EXIT:-0}"\n`, { mode: 0o755 });
  try {
    const run = (exit) => spawnSync('/bin/sh', ['-c', setup.opencodeInstallScript('darwin')], {
      encoding: 'utf8', env: { PATH: `${bin}:/usr/bin:/bin`, FAKE_NPM_EXIT: String(exit) }
    });
    const ok = run(0);
    assert.equal(ok.status, 0, 'a good install ends cleanly');
    assert.match(ok.stdout, /Installing OpenCode with npm/);
    assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').join(' '), 'install -g @opencode/cli@2.2.7', 'npm gets exactly the pinned command');
    fs.rmSync(log);
    const failed = run(7);
    assert.equal(failed.status, 7, 'the installer’s own failure comes back');
    assert.equal(fs.readFileSync(log, 'utf8').trim().split('\n').join(' '), 'install -g @opencode/cli@2.2.7');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ─── the renderer passes the selected engine, and never signs OpenCode in ───

test('the install call carries the provider across the bridge, and the step passes its own', () => {
  const preload = read('src/preload/index.ts');
  assert.match(preload, /engineSetupInstall: \(provider\?: AgentProvider\): Promise<\{ ok: boolean; error\?: string \}> => ipcRenderer\.invoke\('engineSetup:install', provider\),/);
  const step = read('src/renderer/src/components/GetMichaelReady.tsx');
  assert.match(step, /const res = await window\.cth\.engineSetupInstall\(provider\)\.catch\(\(\) => \(\{ ok: false \}\)\);/);
  assert.match(step, /const s = await window\.cth\.engineSetupStatus\(provider\);/, 'status already carried it; install now does too');
});

test('the provider row reports the live probe, and the card names the engine it is about', () => {
  const step = read('src/renderer/src/components/GetMichaelReady.tsx');
  assert.match(step, /if \(isOpencode && status\?\.detail === 'provider-unreachable'\) return \(/);
  assert.match(step, /if \(isOpencode && status\?\.detail === 'provider-unconfigured'\) return \(/);
  assert.match(step, /if \(isOpencode && status\?\.detail === 'version-unreadable'\) \{/);
  assert.match(step, /if \(isOpencode && status\?\.detail === 'version-unreadable'\) return \(/);
  assert.match(step, /\{isOpencode \? providerRow : accountRow\}/, 'the account/key rows never render for OpenCode');
  assert.equal(en.engineSetup.providerUnreachable, "The local model server isn't answering. Start it, then try again.");
  assert.equal(en.engineSetup.providerUnconfigured, 'No API key saved for this provider. Add it in Settings, then try again.');
  assert.equal(en.engineSetup.versionUnreadable, 'OpenCode is installed, but its version could not be read.');
  const card = read('src/renderer/src/components/EngineSetupCard.tsx');
  assert.match(card, /<GetMichaelReady provider=\{status\.provider\} onReadyChange=\{setReady\} \/>/, 'the dialog shows the engine the status is about');
  assert.match(card, /status\.provider === 'opencode'/, 'the card never calls a blocked OpenCode office a signed-out Claude account');
  assert.match(card, /t\('engineSetup\.cardNotInstalledOpencode'\)/);
  assert.equal(en.engineSetup.cardNotInstalledOpencode, "OpenCode isn't set up on this computer.");
});
