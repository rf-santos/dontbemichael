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
 * OpenCode is the exception that proves the bar, not a hole in it: it is
 * offered as a WORKERS-ONLY engine (docs/designs/opencode.md), so it must
 * pass every check except the two that need the Phase 3 lifecycle bridge —
 * receiving inbox mail, and resuming via a CLI flag (it resumes through the
 * serve API session id instead). Those two gaps are pinned exactly below:
 * if OpenCode loses anything else, or gains inbox drain without the bridge,
 * this test fails. A god-eligible engine (canReceiveInbox) must still pass
 * the whole bar — Michael cannot run on a worker.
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
    p.resumeFlag || p.resumeSubcommand ? '' : 'no resumeFlag or resumeSubcommand',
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

test('OpenCode, the workers-only engine, meets the bar except the two named Phase 3 gaps', () => {
  // Value: protects=OpenCode is offered only as a worker, with its two missing jobs named and nothing else missing; fails_when=it loses start/seed/lifecycle/unattended/model/install, or gains inbox/resume without the bridge; why_new=opencode branch 2026-12-08, docs/designs/opencode.md §5; seam=pure; no_claim=the bridge itself (Phase 3) or a live serve
  assert.deepEqual(
    gaps('opencode'),
    [
      'can receive inbox mail (canReceiveInbox is false)',
      'can resume a session after a restart (no resumeFlag or resumeSubcommand)'
    ],
    'OpenCode must miss exactly these two — inbox drain and CLI resume are Phase 3'
  );
  // And the two it does have, by the serve architecture, not by accident:
  assert.equal(ap.providerPreset('opencode').seedDelivery, 'agent-file', 'seed prompt rides in the generated agent file');
  assert.deepEqual(ap.bridgeOf('opencode'), { kind: 'server' }, 'lifecycle is reported over the serve API');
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

