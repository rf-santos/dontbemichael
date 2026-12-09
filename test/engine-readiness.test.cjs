'use strict';

/**
 * The readiness bar for an engine in BUILD_ENGINES (TODOS.md, Engines: "Make a
 * second engine (Codex first) ready for an office").
 *
 * An engine can be offered to an owner only if its preset can do the jobs an
 * office member needs from any CLI: start, take the hive seed prompt, report
 * lifecycle events, receive inbox mail at a safe idle, resume after a restart,
 * run unattended, take a model, and be installed when missing. This test
 * checks that bar on every engine in BUILD_ENGINES, so adding an id there
 * fails here first if its preset is not ready. It also checks Codex and
 * Gemini CLI, the two engines closest to being offered, so a change to their
 * presets cannot quietly lose one of these.
 *
 * OpenCode is the exception that proves the bar, not a hole in it: it was
 * offered as a WORKERS-ONLY engine (docs/designs/opencode.md), so it had
 * to pass every check except the two that need the Phase 3 lifecycle bridge —
 * receiving inbox mail, and resuming via a CLI flag (it resumes through the
 * serve API session id instead). Phase 3 landed the bridge on 2026-12-09,
 * so the inbox gap is closed and the bar counts the serve API session id
 * as resume — OpenCode now passes the whole bar. A god-eligible engine
 * (canReceiveInbox) must still pass the whole bar — Michael cannot run on
 * a worker.
 *
 * It covers the preset only. Runtime wiring (MCP servers, writable folders,
 * usage and context data, memory tidy up) is tracked in TODOS.md.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const loadTs = require('./load-ts.cjs');

const ap = loadTs('src/shared/agentProvider.ts');

// Each check returns '' when the preset passes, else a short reason.
const BAR = {
  'has a command to start it': (p) => (p.defaultCommand ? '' : 'no defaultCommand'),
  'can take the hive seed prompt': (p) =>
    p.hiveAware || p.initialPromptFlag || p.positionalInitialPrompt || p.seedDelivery
      ? '' : 'no hiveAware, initialPromptFlag, positionalInitialPrompt or seedDelivery',
  'reports lifecycle events': (p) =>
    p.hiveAware || ap.bridgeOf(p.id) ? '' : 'no hiveAware flag and no hook or proxy bridge',
  'can receive inbox mail': (p) => (p.canReceiveInbox ? '' : 'canReceiveInbox is false'),
  'can resume a session after a restart': (p) =>
    p.resumeFlag || p.resumeSubcommand || (p.bridge && p.bridge.kind === 'server')
      ? '' : 'no resumeFlag or resumeSubcommand',
  // A `server` bridge resumes through the serve API session id (`ses_...`,
  // stored in the registry by recordSession and reused by the watcher on
  // respawn) instead of a CLI flag — Phase 3 proved that path, so it counts
  // as resume here. The preset still carries no resumeFlag/resumeSubcommand,
  // and the opencode test below pins that.
  'can run unattended': (p) => (p.autoModeFlag ? '' : 'no autoModeFlag'),
  'takes a model': (p) =>
    !p.supportsModel ? 'supportsModel is false' : p.modelFlag ? '' : 'supportsModel without a modelFlag',
  'can be installed when missing': (p) => (p.installCommand ? '' : 'no installCommand'),
  'survives compaction and resume': (p) =>
    p.instructionsDelivery === 'system-level' ||
    p.instructionsDelivery === 're-injected on compact'
      ? ''
      : 'no instructionsDelivery of system-level or re-injected on compact'
};

function gaps(id) {
  const preset = ap.providerPreset(id);
  return Object.entries(BAR)
    .map(([name, check]) => [name, check(preset)])
    .filter(([, reason]) => reason)
    .map(([name, reason]) => `${name} (${reason})`);
}

test('every engine this build offers meets the preset readiness bar', () => {
  for (const id of ap.BUILD_ENGINES) {
    if (!ap.providerPreset(id).canReceiveInbox) continue; // workers-only: see the test below
    assert.deepEqual(gaps(id), [], `${id} is in BUILD_ENGINES but its preset is not ready`);
  }
});

test('OpenCode meets the whole bar: inbox via the Phase 3 bridge, resume via the serve API', () => {
  // Value: protects=OpenCode is offered with inbox drain since the Phase 3 bridge, and its resume is the serve API session id, not a CLI flag; fails_when=it loses start/seed/lifecycle/unattended/model/install/inbox, or gains a resume flag without the serve resume going away; why_new=opencode branch Phase 3 2026-12-09, docs/designs/opencode.md §5; seam=pure; no_claim=the bridge itself (see test/opencode-bridge.test.cjs) or a live serve
  assert.deepEqual(
    gaps('opencode'),
    [],
    'OpenCode must miss nothing — inbox drain is Phase 3 (done), resume is the serve API session id'
  );
  // And the two it does have, by the serve architecture, not by accident:
  assert.equal(ap.providerPreset('opencode').seedDelivery, 'agent-file', 'seed prompt rides in the generated agent file');
  assert.deepEqual(ap.bridgeOf('opencode'), { kind: 'server' }, 'lifecycle is reported over the serve API');
  assert.equal(ap.providerPreset('opencode').canReceiveInbox, true, 'Phase 3 bridge drains the inbox');
  // Still no CLI resume: the session id is the resume key (the watcher
  // reuses the recorded id on respawn), never a --resume flag.
  assert.equal(ap.providerPreset('opencode').resumeFlag, undefined, 'resume is via the serve API session id, not a flag');
  assert.equal(ap.providerPreset('opencode').resumeSubcommand, undefined);
});

for (const id of ['codex', 'gemini']) {
  test(`${id} keeps meeting the preset readiness bar`, () => {
    assert.deepEqual(gaps(id), [], `${id} preset lost something an office member needs`);
  });
}

test('the readiness bar rejects a preset that cannot resume or receive mail', () => {
  const preset = { ...ap.providerPreset('codex'), resumeFlag: undefined, resumeSubcommand: undefined, canReceiveInbox: false };
  const failed = Object.entries(BAR).filter(([, check]) => check(preset)).map(([name]) => name);
  assert.deepEqual(failed, ['can receive inbox mail', 'can resume a session after a restart']);
});

test('the readiness bar counts serve-API resume as resume, and only for a server bridge', () => {
  const opencode = ap.providerPreset('opencode');
  assert.equal(BAR['can resume a session after a restart'](opencode), '');
  assert.equal(
    BAR['can resume a session after a restart']({ ...opencode, bridge: undefined }),
    'no resumeFlag or resumeSubcommand',
    'without the server bridge the missing flag is a gap again'
  );
});

test('the model check names why it failed', () => {
  const codex = ap.providerPreset('codex');
  assert.equal(BAR['takes a model']({ ...codex, supportsModel: false }), 'supportsModel is false');
  assert.equal(BAR['takes a model']({ ...codex, modelFlag: undefined }), 'supportsModel without a modelFlag');
});

test('the readiness bar rejects a preset with no instructionsDelivery', () => {
  const codex = ap.providerPreset('codex');
  assert.equal(
    BAR['survives compaction and resume']({ ...codex, instructionsDelivery: undefined }),
    'no instructionsDelivery of system-level or re-injected on compact'
  );
});

