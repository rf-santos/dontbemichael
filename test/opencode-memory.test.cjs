'use strict';

/**
 * OpenCode Phase 7 — memory, skills and reset.
 *
 * Skills: OpenCode discovers skills from the server's cwd upward, NOT
 * from OPENCODE_CONFIG_DIR — probed live on 2.2.7 (see
 * docs/opencode-phase7-evidence.md §1): skills under the agent folder
 * alone are invisible. So the spawn copies the bundled skills to
 * `<agentDir>/.opencode/skills/` (as well as the existing `.claude`
 * copy, whose `$AGENT_DIR/.claude/skills/...` script paths the skill
 * bodies reference) and the generated `opencode.json` names that dir in
 * its `skills` array, which the server DOES honour.
 *
 * Reset: a member reset removes `<agentDir>/.opencode/` whole (all of it
 * is regenerated on the next spawn) and `forgetSessions()` already
 * clears every recorded `sessionId` from the registry, so the next
 * spawn bootstraps a brand-new session. OpenCode sessions themselves
 * live in the server's SQLite database — no per-member file to delete —
 * and `~/.config/opencode/` (the user's global config) is never a
 * reset target.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const loadTs = require('./load-ts.cjs');

const CFG = loadTs('src/main/opencodeConfig.ts');
const RESET = loadTs('src/main/memoryReset.ts');

test('buildOpencodeConfig names the skills dir only when the caller knows it', () => {
  // Value: protects=the server discovers the agent folder's skills through the config's skills array; fails_when=the array is missing on a spawn config or appears with a backslash path on Windows; why_new=Phase 7; seam=pure; no_claim=a live serve
  const withSkills = CFG.buildOpencodeConfig({
    agentId: 'kelly', role: 'sales', prompt: 'P',
    skillsDir: '/home/u/hive/agents/kelly/.opencode/skills'
  });
  assert.deepEqual(withSkills.skills, ['/home/u/hive/agents/kelly/.opencode/skills']);
  const plain = CFG.buildOpencodeConfig({ agentId: 'kelly', role: 'sales', prompt: 'P' });
  assert.equal('skills' in plain, false, 'a hand-built config without a skills dir stays as before');
  const windows = CFG.buildOpencodeConfig({
    agentId: 'kelly', role: 'sales', prompt: 'P',
    skillsDir: 'C:\\Users\\u\\hive\\agents\\kelly\\.opencode\\skills'
  });
  assert.deepEqual(windows.skills, ['C:/Users/u/hive/agents/kelly/.opencode/skills']);
});

test('generateOpencodeAgentFiles records the skills array for its own dir', () => {
  // Value: protects=every spawned OpenCode member's config points at its own skills copy; fails_when=the array points elsewhere or is missing; why_new=Phase 7; seam=filesystem; no_claim=a live serve
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'md-opencode-skills-'));
  try {
    CFG.generateOpencodeAgentFiles(dir, { agentId: 'kelly', role: 'sales', prompt: 'P' });
    const config = JSON.parse(fs.readFileSync(path.join(dir, 'opencode.json'), 'utf8'));
    assert.deepEqual(config.skills, [path.join(dir, '.opencode', 'skills').split(path.sep).join('/')]);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('hive.ensureAgent copies bundled skills to .opencode/skills for OpenCode members', () => {
  // Value: protects=an OpenCode member actually gets the bundled skills on spawn; fails_when=the copy is dropped or the .claude copy (whose script paths the skill bodies use) goes with it; why_new=Phase 7; seam=source pins; no_claim=a live spawn
  const hive = fs.readFileSync(path.resolve(__dirname, '../src/main/hive.ts'), 'utf8');
  const branch = hive.slice(hive.indexOf("if (meta.provider === 'opencode') {"));
  assert.match(branch, /copyBundledSkills\(opts\.skillsDir, join\(dir, '\.opencode', 'skills'\)/);
  assert.match(branch, /meta\.id === RESEARCH_ID/);
  // The shared .claude copy above the branch stays: skill bodies run
  // $AGENT_DIR/.claude/skills/temporal/when.mjs.
  assert.match(hive, /copyBundledSkills\(opts\.skillsDir, join\(dir, '\.claude', 'skills'\)/);
});

test('memoryResetTargets removes each member’s .opencode dir', () => {
  // Value: protects=a reset really starts an OpenCode member fresh instead of resuming its old agent files, plugin and skills; fails_when=the dir survives a reset; why_new=Phase 7; seam=pure; no_claim=an app-level reset
  const targets = RESET.memoryResetTargets({
    hiveRoot: '/hive',
    memberIds: ['kelly', 'pam'],
    folders: new Map([['kelly', ['/biz/sales']], ['pam', ['/biz/ops']]]),
    sessions: new Map([['kelly', new Set(['ses_aaa'])]]),
    projectDirsOf: () => [],
    gitTop: () => null
  });
  assert.ok(targets.includes(path.join('/hive', 'agents', 'kelly', '.opencode')));
  assert.ok(targets.includes(path.join('/hive', 'agents', 'pam', '.opencode')));
  // And the Claude half is untouched by the addition.
  assert.ok(targets.includes(path.join('/hive', 'agents', 'kelly', 'memory.md')));
  assert.ok(targets.includes(path.join('/hive', 'agents', 'kelly', 'inbox', '.done')));
});
