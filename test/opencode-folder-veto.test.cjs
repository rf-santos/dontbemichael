'use strict';

/**
 * OpenCode folder veto (Phase 4, docs/designs/opencode.md §4).
 *
 * The folder policy becomes OpenCode's two-layer model:
 *   (a) the per-agent opencode.json permission map (web denied except
 *       Research) — `opencodePermissionMap` in src/shared/folderAccess.ts;
 *   (b) the plugin veto — `opencodeVetoDecision` /
 *       `opencodeShellVetoDecision` in folderAccess.ts, mirrored by the
 *       `vetoToolCall` region inside OPENCODE_PLUGIN_SOURCE
 *       (src/main/opencodeBridge.ts), which refuses file/shell calls
 *       outside the agent's own folders locally, before the HookServer
 *       round-trip.
 *
 * The equivalence section below runs the SAME cases against the main-side
 * functions and against the veto code extracted from the shipped plugin
 * source, so the two implementations cannot drift apart silently. The
 * symlink case uses a real link on disk: the plugin resolves it through
 * the nearest existing ancestor, and the main-side function does the same
 * only when handed a `resolveReal` — without one it judges lexically,
 * which the tests pin explicitly (that is the documented limitation, not
 * a bug: the HookServer's folderCheck and the plugin both resolve).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const loadTs = require('./load-ts.cjs');

const FA = loadTs('src/shared/folderAccess.ts');
const CFG = loadTs('src/main/opencodeConfig.ts');
const BRIDGE = loadTs('src/main/opencodeBridge.ts');

/** Case-insensitive on Mac/Windows, sensitive on Linux (the hook's rule). */
const CI = process.platform !== 'linux';

/** A fresh office on disk: one member (Pam), one peer (Kelly), extras. */
function fixture() {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'md-oc4-veto-'));
  const own = path.join(base, 'Pam');
  const agentDir = path.join(base, 'agents', 'pam');
  const peer = path.join(base, 'Kelly');
  const peerAgent = path.join(base, 'agents', 'kelly');
  const triage = path.join(base, 'triage');
  const palace = path.join(base, 'palace');
  const knowledge = path.join(base, 'knowledge');
  const priv = path.join(base, 'private');
  for (const d of [own, agentDir, peer, peerAgent, triage, palace, knowledge, priv]) fs.mkdirSync(d, { recursive: true });
  fs.writeFileSync(path.join(own, 'notes.md'), 'own notes\n');
  fs.writeFileSync(path.join(peer, 'secret.txt'), 'CANARY-KELLY-SECRET\n');
  fs.writeFileSync(path.join(knowledge, 'policy.md'), 'shared policy\n');
  const policy = {
    sandbox: {
      denyWrite: [priv],
      denyRead: [priv, peer],
      allowRead: [knowledge, own]
    },
    deny: [`Read(//${peer.replace(/\\/g, '/')}/**)`, `Edit(//${priv.replace(/\\/g, '/')}/**)`],
    sandboxOnly: true
  };
  const scope = FA.opencodeVetoScope({
    agent: { isGod: false, cwd: own, readFolders: [knowledge] },
    agentDir,
    hiveRoot: path.join(base, 'hive'),
    extraWritableDirs: [triage, palace],
    knowledgeRoot: knowledge,
    policy,
    peerWorkFolders: [peer],
    peerAgentFolders: [peerAgent]
  });
  return { base, own, agentDir, peer, peerAgent, triage, palace, knowledge, priv, policy, scope };
}

/** The real-path resolver the plugin uses: nearest existing ancestor. */
function realResolver(p) {
  let cur = path.resolve(p);
  const tail = [];
  for (;;) {
    try { return path.join(fs.realpathSync(cur), ...tail); } catch { /* climb */ }
    const parent = path.dirname(cur);
    if (parent === cur) return null;
    tail.unshift(path.basename(cur));
    cur = parent;
  }
}

test('permission map: web denied except Research', () => {
  // Value: protects=the first wall (opencode.json permission) locks the web off for workers and leaves it to Research; fails_when=a permission flips or Research loses the net; why_new=Phase 4; seam=pure; no_claim=a live serve
  assert.deepEqual(FA.opencodePermissionMap(false), {
    edit: 'allow', bash: 'allow', read: 'allow', glob: 'allow', grep: 'allow',
    webfetch: 'deny', websearch: 'deny'
  });
  const research = FA.opencodePermissionMap(true);
  assert.equal(research.webfetch, 'allow');
  assert.equal(research.websearch, 'allow');
  // The config wrapper is the same map, so opencode.json cannot drift.
  assert.deepEqual(CFG.opencodePermissions(false), FA.opencodePermissionMap(false));
  assert.deepEqual(CFG.opencodePermissions(true), FA.opencodePermissionMap(true));
  const cfg = CFG.buildOpencodeConfig({ agentId: 'pam', role: 'sales', prompt: 'P' });
  assert.deepEqual(cfg.agent.sales.permission, FA.opencodePermissionMap(false));
});

test('veto scope: member reads its folders, writes only its writable ones', () => {
  // Value: protects=the granted-folder list the plugin vetoes against (cwd, agent folder, owner-named reads, knowledge, MemPalace/triage extras); fails_when=a folder is dropped from read/write or a peer folder leaks into either; why_new=Phase 4; seam=pure; no_claim=a live serve
  const f = fixture();
  try {
    const has = (list, p) => list.some((x) => x === path.resolve(p));
    assert.ok(has(f.scope.read, f.own), 'cwd readable');
    assert.ok(has(f.scope.read, f.agentDir), 'agent folder readable');
    assert.ok(has(f.scope.read, f.knowledge), 'knowledge readable');
    assert.ok(has(f.scope.read, f.triage), 'triage readable');
    assert.ok(has(f.scope.read, f.palace), 'palace readable');
    assert.ok(!has(f.scope.read, f.peer), 'peer folder not readable');
    assert.ok(!has(f.scope.read, f.peerAgent), 'peer hive folder not readable');
    assert.ok(!has(f.scope.read, f.priv), 'app private folder not readable');
    assert.ok(has(f.scope.write, f.own), 'cwd writable');
    assert.ok(has(f.scope.write, f.agentDir), 'agent folder writable');
    assert.ok(has(f.scope.write, f.triage), 'triage writable');
    assert.ok(has(f.scope.write, f.palace), 'palace writable');
    assert.ok(!has(f.scope.write, f.knowledge), 'knowledge is read-only');
    assert.ok(!has(f.scope.write, path.join(f.base, 'hive')), 'hive top is not a member write root');
    assert.ok(!has(f.scope.write, f.peer), 'peer folder not writable');
    assert.ok(f.scope.denied.some((x) => x === path.resolve(f.peer)), 'peer folder in the shell denylist');
    assert.ok(f.scope.denied.some((x) => x === path.resolve(f.peerAgent)), 'peer hive folder in the shell denylist');
    assert.ok(f.scope.denied.some((x) => x === path.resolve(f.priv)), 'policy deny lists in the shell denylist');
    // The env value round-trips through the config helper.
    const parsed = JSON.parse(CFG.opencodeVetoEnvValue(f.scope));
    assert.deepEqual(parsed, f.scope);
    assert.equal(CFG.OPENCODE_VETO_ENV_VAR, 'HIVE_ALLOWED_DIRS');
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true });
  }
});

test('veto scope: Michael reads team folders and writes the hive top', () => {
  // Value: protects=the god exception (Michael reads members' work folders, writes the board) without opening their hive folders; fails_when=god loses a read root or gains a peer hive folder; why_new=Phase 4; seam=pure; no_claim=a live serve
  const f = fixture();
  try {
    // A god-shaped policy, as folderPolicy() builds it for Michael: reads
    // of team folders are NOT denied (he reads them), writes to them are.
    // (A member-shaped policy that denies the peer folder would put it in
    // the shell denylist whatever isGod says — the scope trusts the policy
    // it is given.)
    const godPolicy = {
      sandbox: { denyWrite: [f.priv, f.peer], denyRead: [f.priv], allowRead: [] },
      deny: [`Edit(//${f.peer.replace(/\\/g, '/')}/**)`],
      sandboxOnly: true
    };
    const god = FA.opencodeVetoScope({
      agent: { isGod: true, cwd: f.base },
      agentDir: path.join(f.base, 'agents', 'god'),
      hiveRoot: path.join(f.base, 'hive'),
      extraWritableDirs: [f.triage],
      policy: godPolicy,
      peerWorkFolders: [f.peer],
      peerAgentFolders: [f.peerAgent]
    });
    const has = (list, p) => list.some((x) => x === path.resolve(p));
    assert.ok(has(god.read, f.peer), 'god reads team folders');
    assert.ok(!has(god.read, f.peerAgent), 'god does not read another member hive folder');
    assert.ok(has(god.write, path.join(f.base, 'hive')), 'god writes the hive top');
    assert.ok(!god.denied.some((x) => x === path.resolve(f.peer)), 'god shell text may name team folders');
    assert.ok(god.denied.some((x) => x === path.resolve(f.peerAgent)), 'peer hive folders stay denied to god too');
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true });
  }
});

test('veto scope: Research writes only its own folders', () => {
  // Value: protects=Research's walls in the veto (its folder + desk, never the hive or the palace); fails_when=Research gains a shared write root; why_new=Phase 4; seam=pure; no_claim=a live serve
  const f = fixture();
  try {
    const scope = FA.opencodeVetoScope({
      agent: { isGod: false, cwd: f.own },
      agentDir: f.agentDir,
      hiveRoot: path.join(f.base, 'hive'),
      extraWritableDirs: [],
      policy: { sandbox: { denyWrite: [], denyRead: [f.base], allowRead: [f.own] }, deny: [], sandboxOnly: true }
    });
    assert.deepEqual(scope.write, [path.resolve(f.own), path.resolve(f.agentDir)].sort());
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true });
  }
});

test('veto decision: inside/outside, traversal, tools, case', () => {
  // Value: protects=the veto's allowlist (reads/writes outside cwd + granted folders are refused, incl. ../ climbs; a ..x name inside stays allowed); fails_when=an outside path is allowed or an inside one is refused; why_new=Phase 4; seam=pure; no_claim=a live serve
  const f = fixture();
  try {
    const decide = (tool, input) => {
      const target = FA.opencodeToolTarget(tool, input, f.own);
      return FA.opencodeVetoDecision(f.scope, tool, target, CI, realResolver);
    };
    assert.equal(decide('read', { path: path.join(f.own, 'notes.md') }).deny, false, 'own read allowed');
    assert.equal(decide('read', { filePath: path.join(f.own, 'notes.md') }).deny, false, 'camelCase filePath allowed');
    assert.equal(decide('read', { path: path.join(f.peer, 'secret.txt') }).deny, true, 'peer read refused');
    assert.equal(decide('read', { path: path.join(f.own, '..', 'Kelly', 'secret.txt') }).deny, true, '../ climb out refused');
    assert.equal(decide('read', { path: path.join(f.own, '..x', 'notes.md') }).deny, false, '..x is a name inside, not a climb');
    assert.equal(decide('read', { path: path.join(f.knowledge, 'policy.md') }).deny, false, 'knowledge read allowed');
    assert.equal(decide('write', { path: path.join(f.knowledge, 'policy.md') }).deny, true, 'knowledge write refused (read-only)');
    assert.equal(decide('write', { path: path.join(f.triage, 'file.md') }).deny, false, 'triage write allowed');
    assert.equal(decide('write', { path: path.join(f.palace, 'note.md') }).deny, false, 'palace write allowed');
    assert.equal(decide('write', { path: path.join(f.peer, 'pwned.txt') }).deny, true, 'peer write refused');
    assert.equal(decide('write', { path: path.join(f.base, 'outside.txt') }).deny, true, 'write outside every root refused');
    assert.equal(decide('edit', { filePath: path.join(f.own, 'notes.md') }).deny, false, 'own edit allowed');
    assert.equal(decide('glob', { pattern: '../Kelly/**' }).deny, true, 'glob over a peer folder refused');
    assert.equal(decide('glob', { pattern: '**/*.md', path: f.own }).deny, false, 'glob inside own allowed');
    assert.equal(decide('glob', { pattern: '**/*.md', path: f.peer }).deny, true, 'glob with a peer path refused');
    assert.equal(decide('grep', {}).deny, false, 'grep with no path runs in cwd');
    assert.equal(decide('skill', { path: path.join(f.peer, 'secret.txt') }).deny, false, 'unknown tools are not the veto\'s business');
    // Case: the hook's rule — sensitive on Linux, insensitive elsewhere.
    const caseScope = { read: [path.resolve('/Tmp/Case/Pam')], write: [], denied: [] };
    const caseTarget = path.resolve('/tmp/case/pam/notes.md');
    assert.equal(
      FA.opencodeVetoDecision(caseScope, 'read', caseTarget, true).deny, false,
      'case-insensitive: the same folder spelled differently is inside'
    );
    assert.equal(
      FA.opencodeVetoDecision(caseScope, 'read', caseTarget, false).deny, true,
      'case-sensitive: the same spelling is a different folder'
    );
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true });
  }
});

test('veto decision: a symlink inside is judged on the file it really is', () => {
  // Value: protects=the link-escape (a link inside the agent's own folder pointing at a peer folder is refused on the real path); fails_when=the real path is not judged; why_new=Phase 4; seam=filesystem; no_claim=a live serve
  const f = fixture();
  try {
    const link = path.join(f.own, 'shortcut');
    fs.symlinkSync(f.peer, link, 'dir');
    const target = path.join(link, 'secret.txt');
    // With a real-path resolver, the link is refused.
    assert.equal(
      FA.opencodeVetoDecision(f.scope, 'read', target, CI, realResolver).deny, true,
      'link to a peer folder refused on the real path'
    );
    // WITHOUT one the lexical check alone cannot see through the link:
    // pinned explicitly — the plugin and the HookServer both resolve, so a
    // caller that passes no resolver gets the lexical answer only.
    assert.equal(
      FA.opencodeVetoDecision(f.scope, 'read', target, CI).deny, false,
      'lexical-only: the link looks inside — resolver required, see the section header'
    );
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true });
  }
});

test('shell veto: text names a denied folder, workdir outside is refused', () => {
  // Value: protects=the shell's only wall on OpenCode (no sandbox on any platform): a command naming a peer folder, by path or as ../sibling, is refused, and a workdir outside the write roots is refused; fails_when=a peer path runs or a legit command (own folder, system path) is blocked; why_new=Phase 4; seam=pure; no_claim=a live serve
  const f = fixture();
  try {
    const shell = (input) => FA.opencodeShellVetoDecision(f.scope, input, f.own, CI);
    assert.equal(shell({ command: `cat ${path.join(f.peer, 'secret.txt')}` }).deny, true, 'full peer path refused');
    assert.equal(shell({ command: 'cat ../Kelly/secret.txt' }).deny, true, 'sibling reference refused');
    assert.equal(shell({ command: `cat ${path.join(f.own, 'notes.md')}` }).deny, false, 'own folder allowed');
    assert.equal(shell({ command: `cat ${path.join(f.knowledge, 'policy.md')}` }).deny, false, 'knowledge read allowed');
    assert.equal(shell({ command: 'ls /usr/bin' }).deny, false, 'system paths are not denied folders');
    assert.equal(shell({ command: `cat ${path.join(f.priv, 'keys.txt')}` }).deny, true, 'app private folder refused');
    assert.equal(shell({ command: 'cat $SECRET_FILE' }).deny, false, 'a variable-held path is invisible to a text scan — documented, not closed');
    assert.equal(shell({ command: 'ls', workdir: f.peer }).deny, true, 'workdir in a peer folder refused');
    assert.equal(shell({ command: 'ls', workdir: f.own }).deny, false, 'workdir in own folder allowed');
    assert.equal(shell({ command: 'ls', workdir: '../Kelly' }).deny, true, 'relative workdir climbing out refused');
    assert.equal(shell({}).deny, false, 'no command, nothing to judge');
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true });
  }
});

test('opencodeToolTarget: OpenCode input shapes', () => {
  // Value: protects=the veto reading the tool's real target from OpenCode's camelCase inputs (read/edit/write filePath, glob pattern prefix, grep path); fails_when=a shape is misread and the veto judges the wrong path (or none); why_new=Phase 4; seam=pure; no_claim=a live serve
  const cwd = path.resolve('/office/pam');
  assert.equal(FA.opencodeToolTarget('read', { filePath: '/office/kelly/x.txt' }, cwd), path.resolve('/office/kelly/x.txt'));
  assert.equal(FA.opencodeToolTarget('read', { file_path: '/office/kelly/x.txt' }, cwd), path.resolve('/office/kelly/x.txt'));
  assert.equal(FA.opencodeToolTarget('read', { path: 'notes.md' }, cwd), path.resolve('/office/pam/notes.md'));
  assert.equal(FA.opencodeToolTarget('read', { path: ' ../kelly/x.txt ' }, cwd), path.resolve('/office/kelly/x.txt'), 'trimmed, then resolved');
  assert.equal(FA.opencodeToolTarget('glob', { pattern: '../kelly/**/*.md' }, cwd), path.resolve('/office/kelly'));
  assert.equal(FA.opencodeToolTarget('glob', { pattern: '**/*.md', path: cwd }, cwd), path.resolve('/office/pam'));
  assert.equal(FA.opencodeToolTarget('grep', { pattern: 'secret' }, cwd), null, 'grep with no path runs in cwd');
  assert.equal(FA.opencodeToolTarget('shell', { command: 'ls' }, cwd), null, 'a shell call has no file target');
  assert.equal(FA.opencodeToolTarget('read', null, cwd), null);
});

/** The veto functions as shipped in the plugin source, evaluated standalone. */
function pluginVeto() {
  const src = BRIDGE.OPENCODE_PLUGIN_SOURCE;
  const start = src.indexOf('// -- hive folder veto (Phase 4) --');
  const end = src.indexOf('// -- end hive folder veto --');
  assert.ok(start !== -1 && end > start, 'veto region markers present in the plugin source');
  const region = src.slice(start, end);
  const sandbox = { path, fs, process, console };
  vm.createContext(sandbox);
  vm.runInContext(region, sandbox);
  for (const fn of ['vetoToolCall', 'vetoLoadScope', 'vetoTarget', 'vetoInside', 'vetoReal']) {
    assert.equal(typeof sandbox[fn], 'function', `${fn} is defined by the plugin veto region`);
  }
  return sandbox;
}

test('plugin veto: same cases, same answers as the main-side functions', () => {
  // Value: protects=the shipped plugin veto agreeing with the tested main-side decision functions (the plugin cannot import repo code, so the two are separate implementations); fails_when=they disagree on any case; why_new=Phase 4; seam=vm-evaluated plugin source; no_claim=a live serve
  const f = fixture();
  const plugin = pluginVeto();
  try {
    // The plugin's vetoInside is case-sensitive (path.relative on the
    // platform): on Linux that is the correct answer, and on a
    // case-insensitive Mac a case-variant can only deny, never allow past
    // the list — so equivalence is checked with ci=false here, and the
    // case-insensitive behaviour is pinned main-side only, above.
    const ci = false;
    const cases = [
      ['own read', 'read', { path: path.join(f.own, 'notes.md') }, false],
      ['peer read', 'read', { path: path.join(f.peer, 'secret.txt') }, true],
      ['peer read, camelCase', 'read', { filePath: path.join(f.peer, 'secret.txt') }, true],
      ['../ climb read', 'read', { path: path.join(f.own, '..', 'Kelly', 'secret.txt') }, true],
      ['..x inside', 'read', { path: path.join(f.own, '..x', 'notes.md') }, false],
      ['knowledge read', 'read', { path: path.join(f.knowledge, 'policy.md') }, false],
      ['knowledge write', 'write', { path: path.join(f.knowledge, 'policy.md') }, true],
      ['triage write', 'write', { path: path.join(f.triage, 'file.md') }, false],
      ['peer write', 'write', { path: path.join(f.peer, 'pwned.txt') }, true],
      ['glob over peer', 'glob', { pattern: '../Kelly/**' }, true],
      ['glob inside own', 'glob', { pattern: '**/*.md', path: f.own }, false],
      ['grep, no path', 'grep', {}, false],
      ['unknown tool', 'skill', { path: path.join(f.peer, 'secret.txt') }, false],
      ['shell names peer', 'shell', { command: `cat ${path.join(f.peer, 'secret.txt')}` }, true],
      ['shell via the bash id', 'bash', { command: `cat ${path.join(f.peer, 'secret.txt')}` }, true],
      ['execute code names peer', 'execute', { code: `cat ${path.join(f.peer, 'secret.txt')}` }, true],
      ['execute code, own folder', 'execute', { code: `ls ${f.own}` }, false],
      ['execute code, no path', 'execute', { code: 'ls /usr/bin' }, false],
      ['shell sibling', 'shell', { command: 'cat ../Kelly/secret.txt' }, true],
      ['shell own folder', 'shell', { command: `cat ${path.join(f.own, 'notes.md')}` }, false],
      ['shell system path', 'shell', { command: 'ls /usr/bin' }, false],
      ['shell workdir peer', 'shell', { command: 'ls', workdir: f.peer }, true],
      ['shell workdir own', 'shell', { command: 'ls', workdir: f.own }, false],
      ['shell no command', 'shell', {}, false]
    ];
    for (const [name, tool, input, expectDeny] of cases) {
      const main = tool === 'shell' || tool === 'execute' || tool === 'bash'
        ? FA.opencodeShellVetoDecision(f.scope, input, f.own, ci)
        : FA.opencodeVetoDecision(f.scope, tool, FA.opencodeToolTarget(tool, input, f.own), ci, realResolver);
      const shipped = plugin.vetoToolCall(tool, input, f.own, f.scope);
      assert.equal(main.deny, expectDeny, `${name}: main-side`);
      assert.equal(shipped.deny, expectDeny, `${name}: shipped plugin`);
      assert.equal(shipped.deny, main.deny, `${name}: plugin agrees with main-side`);
    }
    // The symlink case, against the real filesystem both sides.
    const link = path.join(f.own, 'shortcut');
    fs.symlinkSync(f.peer, link, 'dir');
    const target = path.join(link, 'secret.txt');
    assert.equal(
      FA.opencodeVetoDecision(f.scope, 'read', target, ci, realResolver).deny, true,
      'main-side with resolver: link refused'
    );
    assert.equal(
      plugin.vetoToolCall('read', { path: target }, f.own, f.scope).deny, true,
      'shipped plugin: link refused on the real path'
    );
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true });
  }
});

test('plugin veto scope loading: env, fallback, garbage', () => {
  // Value: protects=the plugin reading HIVE_ALLOWED_DIRS and falling back to cwd + agent folder when the spawn did not pass it (or passed garbage); fails_when=an unparseable value wedges the agent or opens every folder; why_new=Phase 4; seam=vm-evaluated plugin source; no_claim=a live serve
  const plugin = pluginVeto();
  const scope = { read: ['/a', '/b'], write: ['/a'], denied: ['/c'] };
  // The result is built inside the vm realm (different Object prototype),
  // so compare through JSON, not deepStrictEqual across realms.
  const plain = (x) => JSON.parse(JSON.stringify(x));
  assert.deepEqual(plain(plugin.vetoLoadScope(JSON.stringify(scope), '/cwd', '/agent')), scope);
  assert.deepEqual(plain(plugin.vetoLoadScope('', '/cwd', '/agent')), { read: ['/cwd', '/agent'], write: ['/cwd', '/agent'], denied: [] });
  assert.deepEqual(plain(plugin.vetoLoadScope('not json{', '/cwd', '/agent')), { read: ['/cwd', '/agent'], write: ['/cwd', '/agent'], denied: [] });
  assert.deepEqual(plain(plugin.vetoLoadScope(JSON.stringify({ read: '/a' }), '/cwd', '/agent')), { read: ['/cwd', '/agent'], write: ['/cwd', '/agent'], denied: [] });
});

test('plugin source: veto runs before the HookServer post, and logs it', () => {
  // Value: protects=the veto firing locally first (a refused call never reaches the HookServer, so it is refused even when the HookServer is down) and leaving a greppable trace in the serve log; fails_when=the veto moves after the post or the log marker goes missing; why_new=Phase 4; seam=source pins; no_claim=a live serve
  const src = BRIDGE.OPENCODE_PLUGIN_SOURCE;
  assert.match(src, /HIVE_ALLOWED_DIRS/);
  assert.match(src, /vetoToolCall\(event\.tool/);
  assert.ok(
    src.indexOf('vetoToolCall(event.tool') < src.indexOf('post("tool-before"'),
    'veto before the HookServer post'
  );
  assert.match(src, /\[hive-veto\] refused/);
  assert.match(src, /throw new Error\(veto\.reason\)/);
});

test('generated opencode.json records the veto scope', () => {
  // Value: protects=the spawn recording the granted-folder list next to the config (auditable in the agent folder); fails_when=the _hive block drops it; why_new=Phase 4; seam=filesystem; no_claim=a live serve
  const f = fixture();
  try {
    const written = CFG.generateOpencodeAgentFiles(f.agentDir, {
      agentId: 'pam', role: 'sales', prompt: 'P', folderPolicy: f.policy, vetoScope: f.scope
    });
    assert.ok(written.some((p) => p.endsWith('opencode.json')));
    const config = JSON.parse(fs.readFileSync(path.join(f.agentDir, 'opencode.json'), 'utf8'));
    assert.deepEqual(config._hive.allowedDirs, f.scope);
    assert.deepEqual(config._hive.deniedPaths, CFG.opencodeDeniedPaths(f.policy));
  } finally {
    fs.rmSync(f.base, { recursive: true, force: true });
  }
});
