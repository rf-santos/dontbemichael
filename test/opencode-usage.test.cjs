'use strict';

/**
 * readOpencodeUsage / readOpencodeContext: an OpenCode agent's token usage
 * from the server's opencode.db (session_v2 row + last assistant message).
 * Row values below mirror the live 2.2.7 probe (docs/opencode-phase8-evidence.md
 * §1): two prompts drove three model calls, 666 in / 88 out cumulative, and
 * only the session row counts all three.
 *
 * Plain node has no better-sqlite3 binding for its ABI, so the mapping tests
 * run against a fake database handle injected through the reader's `openDb`
 * option (or the `__setOpencodeDbOpenerForTest` seam for the telemetry-level
 * test); the last test reruns itself under Electron's Node — the pattern
 * test/cost-ledger-store.test.cjs uses — and reads a REAL fixture database
 * built with better-sqlite3 there.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const loadTs = require('./load-ts.cjs');

const {
  readOpencodeUsage,
  readOpencodeContext,
  opencodeUsageFromSessionRow,
  opencodeContextFromMessageJson,
  opencodeModelRef,
  opencodeDataDir,
  opencodeDbFile,
  __setOpencodeDbOpenerForTest
} = loadTs('src/main/opencodeUsage.ts');

const SID = 'ses_da4d1118cffe86K6JtIaAkgZCa';

const LOCAL_MODEL = JSON.stringify({ id: 'qwen4-opencode', providerID: 'local' });
const SONNET_MODEL = JSON.stringify({ id: 'claude-sonnet-4-5', providerID: 'anthropic' });
const GPT5_MODEL = JSON.stringify({ id: 'gpt-5', providerID: 'openai' });

function row(over = {}) {
  return {
    cost: 0,
    tokens_input: 666,
    tokens_output: 88,
    tokens_reasoning: 0,
    tokens_cache_read: 0,
    tokens_cache_write: 0,
    model: LOCAL_MODEL,
    ...over
  };
}

/** A fake database handle: rows by session id, last assistant message by id. */
function fakeDb(sessions = {}, messages = {}) {
  let opened = 0;
  let closed = 0;
  const opener = (file) => {
    opened += 1;
    return {
      session: (id) => sessions[id] ?? null,
      lastAssistantMessage: (id) => messages[id] ?? null,
      close: () => { closed += 1; }
    };
  };
  return { opener, get opened() { return opened; }, get closed() { return closed; } };
}

/** A data dir whose opencode.db file exists (empty — the fake opener ignores
 *  its bytes), so the reader's exists-check passes. */
function makeDataDir(t) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-usage-'));
  fs.writeFileSync(path.join(dir, 'opencode.db'), '');
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
}

// ─── The row mapping ─────────────────────────────────────────────────────────

test('a local session counts tokens and costs $0', (t) => {
  // Value: protects=a local Qwen4 hour shows its tokens in Pulse at $0; fails_when=tokens are dropped or the local model is priced as Sonnet; why_new=Phase 8 reader; seam=fake db; no_claim=live server behaviour
  const { opener } = fakeDb({ [SID]: row() });
  const dir = makeDataDir(t);
  const u = readOpencodeUsage(dir, SID, { openDb: opener });
  assert.equal(u.inputTokens, 666);
  assert.equal(u.outputTokens, 88);
  assert.equal(u.cacheReadTokens, 0);
  assert.equal(u.cacheWriteTokens, 0);
  assert.equal(u.estimatedCostUsd, 0);
  assert.equal(u.model, 'local/qwen4-opencode');
});

test('cached input is split out and reasoning folds into output', (t) => {
  const { opener } = fakeDb({
    [SID]: row({ tokens_input: 100000, tokens_cache_read: 60000, tokens_output: 5000, tokens_reasoning: 500, tokens_cache_write: 2000, model: SONNET_MODEL })
  });
  const dir = makeDataDir(t);
  const u = readOpencodeUsage(dir, SID, { openDb: opener });
  assert.equal(u.inputTokens, 40000);
  assert.equal(u.cacheReadTokens, 60000);
  assert.equal(u.outputTokens, 5500);
  assert.equal(u.cacheWriteTokens, 2000);
  // Sonnet 4.5 prices (pricing.ts SONNET_4): 3 / 15 / 0.3 / 3.75 per M.
  const expected = (40000 * 3 + 5500 * 15 + 60000 * 0.3 + 2000 * 3.75) / 1_000_000;
  assert.ok(Math.abs(u.estimatedCostUsd - expected) < 1e-12, `got ${u.estimatedCostUsd}, want ${expected}`);
  assert.equal(u.model, 'anthropic/claude-sonnet-4-5');
});

test('an OpenAI model via OpenCode is priced from pricing.ts', (t) => {
  const { opener } = fakeDb({
    [SID]: row({ tokens_input: 20000, tokens_cache_read: 0, tokens_output: 1000, tokens_reasoning: 0, tokens_cache_write: 0, model: GPT5_MODEL })
  });
  const dir = makeDataDir(t);
  const u = readOpencodeUsage(dir, SID, { openDb: opener });
  // GPT-5 prices: 1.25 / 10 per M.
  assert.ok(Math.abs(u.estimatedCostUsd - 0.035) < 1e-12);
  assert.equal(u.model, 'openai/gpt-5');
});

test('a row with no model falls back to the server cost column', (t) => {
  const { opener } = fakeDb({ [SID]: row({ model: null, cost: 1.25 }) });
  const dir = makeDataDir(t);
  const u = readOpencodeUsage(dir, SID, { openDb: opener });
  assert.equal(u.estimatedCostUsd, 1.25);
  assert.equal(u.model, undefined);
});

test('the row IS the cumulative total — nothing is summed across rows', (t) => {
  // The probe's two prompts drove three model calls; the session row (666/88)
  // already holds all three, so the reader must take it as-is.
  const u = opencodeUsageFromSessionRow(row({ tokens_input: 666, tokens_output: 88 }));
  assert.equal(u.inputTokens, 666);
  assert.equal(u.outputTokens, 88);
});

test('a missing session, a path-like id, or a missing database reads as zero', (t) => {
  const fake = fakeDb({});
  const { opener } = fake;
  const dir = makeDataDir(t);
  assert.deepEqual(readOpencodeUsage(dir, 'ses_doesnotexist123', { openDb: opener }), {
    inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUsd: 0
  });
  assert.equal(readOpencodeUsage(dir, '../../etc', { openDb: opener }).inputTokens, 0);
  // No database file at all: the opener is never called, the native binding
  // is never touched (plain node has none).
  const empty = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-usage-empty-'));
  t.after(() => fs.rmSync(empty, { recursive: true, force: true }));
  assert.equal(readOpencodeUsage(empty, SID, { openDb: opener }).inputTokens, 0);
  assert.equal(fake.opened, 1);
});

test('an unreadable database reads as zero, never throws', (t) => {
  const dir = makeDataDir(t);
  const boom = () => { throw new Error('locked'); };
  assert.equal(readOpencodeUsage(dir, SID, { openDb: boom }).inputTokens, 0);
  assert.equal(readOpencodeContext(dir, SID, { openDb: boom }), null);
});

// ─── Model refs and data dir ─────────────────────────────────────────────────

test('opencodeModelRef parses the session row model JSON', () => {
  assert.equal(opencodeModelRef(LOCAL_MODEL), 'local/qwen4-opencode');
  assert.equal(opencodeModelRef(SONNET_MODEL), 'anthropic/claude-sonnet-4-5');
  assert.equal(opencodeModelRef(null), null);
  assert.equal(opencodeModelRef('not json'), null);
  assert.equal(opencodeModelRef(JSON.stringify({ id: 'x' })), null);
  assert.equal(opencodeModelRef(JSON.stringify({ providerID: 'local' })), null);
});

test('opencodeDataDir honours XDG on Linux, and the platform layouts', () => {
  assert.equal(opencodeDataDir({ homedir: '/home/u', platform: 'linux', env: { XDG_DATA_HOME: '/x/d' } }), path.join('/x/d', 'opencode'));
  assert.equal(opencodeDataDir({ homedir: '/home/u', platform: 'linux', env: {} }), path.join('/home/u', '.local', 'share', 'opencode'));
  assert.equal(opencodeDataDir({ homedir: '/Users/u', platform: 'darwin', env: {} }), path.join('/Users/u', 'Library', 'Application Support', 'opencode'));
  assert.equal(opencodeDataDir({ homedir: 'C:\\Users\\u', platform: 'win32', env: { LOCALAPPDATA: 'C:\\Users\\u\\AppData\\Local' } }), path.join('C:\\Users\\u\\AppData\\Local', 'opencode'));
  assert.equal(opencodeDbFile('/d'), path.join('/d', 'opencode.db'));
});

// ─── Context gauge ───────────────────────────────────────────────────────────

test('the context is the last assistant message, sized by the local window', (t) => {
  // Value: protects=an OpenCode member's gauge shows its current context; fails_when=the gauge reads the session total or a guessed limit; why_new=Phase 8 reader; seam=fake db; no_claim=renderer drawing
  const msg = JSON.stringify({ tokens: { input: 50000, output: 1200, reasoning: 300, cache: { read: 0, write: 0 } } });
  const { opener } = fakeDb({ [SID]: row() }, { [SID]: msg });
  const dir = makeDataDir(t);
  assert.deepEqual(readOpencodeContext(dir, SID, { openDb: opener }), { tokens: 51500, limit: 262144 });
});

test('a cloud model reports no limit rather than a guessed one', (t) => {
  const msg = JSON.stringify({ tokens: { input: 8000, output: 80, reasoning: 0 } });
  const { opener } = fakeDb({ [SID]: row({ model: SONNET_MODEL }) }, { [SID]: msg });
  const dir = makeDataDir(t);
  assert.deepEqual(readOpencodeContext(dir, SID, { openDb: opener }), { tokens: 8080 });
  assert.equal(opencodeContextFromMessageJson(JSON.stringify({ content: [] })), null);
  assert.equal(opencodeContextFromMessageJson('garbage'), null);
});

test('a fresh session reads 0, and no session reads null', (t) => {
  const { opener } = fakeDb({ [SID]: row() }, {});
  const dir = makeDataDir(t);
  assert.deepEqual(readOpencodeContext(dir, SID, { openDb: opener }), { tokens: 0, limit: 262144 });
  assert.equal(readOpencodeContext(dir, 'ses_nosuchsession1', { openDb: opener }), null);
  assert.equal(readOpencodeContext(dir, '../escape', { openDb: opener }), null);
});

// ─── Wiring: telemetry fallback, hive, index ─────────────────────────────────

test('the telemetry fallback reads an OpenCode agent from its data dir', (t) => {
  // Value: protects=an OpenCode member's tokens reach the breaker + Pulse through the same fallback Codex uses; fails_when=the fallback still reads Claude transcripts for an OpenCode agent; why_new=Phase 8 branch; seam=fake db via the module seam; no_claim=live server behaviour
  const { TelemetryCollector } = loadTs('src/main/telemetry.ts');
  const dir = makeDataDir(t);
  const fake = fakeDb({ [SID]: row() });
  __setOpencodeDbOpenerForTest(fake.opener);
  t.after(() => __setOpencodeDbOpenerForTest(null));
  const collector = new TelemetryCollector({
    resolveCwd: () => '/tmp/no-such-cwd',
    resolveSessionId: () => SID,
    resolveOpencodeHome: (id) => (id === 'pam' ? dir : null)
  });
  const sample = collector.getAgentUsage('pam');
  assert.ok(sample);
  assert.equal(sample.input, 666);
  assert.equal(sample.output, 88);
  assert.equal(sample.usd, 0);
  assert.equal(sample.model, 'local/qwen4-opencode');
  // The fallback sample carries no live session id, exactly like Codex:
  // the breaker beat must not write it to the durable ledger (#56).
  assert.equal(sample.sessionId, '');
  // An agent with no OpenCode home falls through to the Claude reader, which
  // finds no transcripts in the unknown cwd — and the OpenCode database is
  // opened exactly once, for Pam only.
  assert.equal(collector.getAgentUsage('claude-member'), null);
  assert.equal(fake.opened, 1);
});

test('the wiring is pinned in source: hive, telemetry, index', () => {
  // Value: protects=the OpenCode branch stays wired through hive + the collector + the gauge IPC; fails_when=a refactor drops the resolver or the IPC branch; why_new=new branch; seam=source pins like the neighbouring tests; no_claim=runtime display
  const read = (p) => fs.readFileSync(path.resolve(__dirname, '..', p), 'utf8');
  const hive = read('src/main/hive.ts');
  assert.match(hive, /opencodeHome\(agentId: string\): string \| null/);
  assert.match(hive, /agent\?\.provider !== 'opencode'\) return null;/);
  assert.match(hive, /return opencodeDataDir\(\);/);
  const telemetry = read('src/main/telemetry.ts');
  assert.match(telemetry, /resolveOpencodeHome\?: \(agentId: string\) => string \| null/);
  assert.match(telemetry, /readOpencodeUsage\(opencodeHome, sessionId\)/);
  const index = read('src/main/index.ts');
  assert.match(index, /resolveOpencodeHome: \(agentId\) => hive\.opencodeHome\(agentId\)/);
  assert.match(index, /ipcMain\.handle\('hive:agentContext'[\s\S]{0,900}hive\.opencodeHome\(agentId\)[\s\S]{0,200}readOpencodeContext\(opencodeHome, sessionId\)/);
  // Pulse keeps a non-Claude fallback sample under its own session key, so
  // OpenCode work folds per session and never into Claude's totals.
  assert.match(index, /\(a\.provider \?\? 'claude'\) !== 'claude'/);
  assert.match(index, /pulseTelemetry\.cost\(id, sample\.sessionId \|\| `transcript:\$\{hive\.lastSession\(id\) \?\? ''\}`/);
});

// ─── Real database, under Electron's Node ────────────────────────────────────

if (!process.env.OPENCODE_USAGE_UNDER_ELECTRON) {
  let bin = null;
  try { bin = require('electron'); } catch { bin = null; }
  const ok = typeof bin === 'string' && fs.existsSync(bin);
  test('the reader against a real opencode.db (run under Electron\'s Node)', { skip: ok ? false : 'no Electron binary' }, () => {
    const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1', OPENCODE_USAGE_UNDER_ELECTRON: '1' };
    delete env.NODE_TEST_CONTEXT;
    const r = spawnSync(bin, ['--test', __filename], { env, encoding: 'utf8', timeout: 300_000 });
    assert.equal(r.status, 0, `${r.stdout}\n${r.stderr}`);
  });
  return;
}

/** The real-database half: better-sqlite3 only opens a database under
 *  Electron's Node on this machine (no plain-node binding for its ABI). */
test('the reader against a real opencode.db', (t) => {
  // Value: protects=the SELECTs match the real 2.2.7 session_v2 / session_message schema; fails_when=a column is misspelled or the shape drifts; why_new=new reader; seam=fixture db built with the real driver; no_claim=live server behaviour
  const Database = require('better-sqlite3');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'oc-usage-real-'));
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
  db.exec(`CREATE TABLE session_message (
    id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL,
    seq integer NOT NULL, time_created integer NOT NULL,
    time_updated integer NOT NULL, data text NOT NULL
  )`);
  // The probe's session, verbatim: two prompts, three model calls, 666/88.
  db.prepare(`INSERT INTO session_v2
    (id, project_id, slug, directory, version, cost, tokens_input, tokens_output,
     tokens_reasoning, tokens_cache_read, tokens_cache_write, model, time_created, time_updated)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(SID, 'proj1', 'sunny-planet', '/tmp/oc8/work', '2.2.7', 0, 666, 88, 0, 0, 0, LOCAL_MODEL, 1, 2);
  const assistant = JSON.stringify({
    time: { created: 1 }, agent: 'build',
    model: { id: 'qwen4-opencode', providerID: 'local', variant: 'default' },
    content: [{ type: 'text', text: 'pong from stub' }],
    tokens: { input: 333, output: 33, reasoning: 0, cache: { read: 0, write: 0 } }
  });
  db.prepare(`INSERT INTO session_message
    (id, session_id, type, seq, time_created, time_updated, data)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run('msg_1', SID, 'user', 1, 1, 1, JSON.stringify({ text: 'ping one' }));
  db.prepare(`INSERT INTO session_message
    (id, session_id, type, seq, time_created, time_updated, data)
    VALUES (?, ?, ?, ?, ?, ?, ?)`)
    .run('msg_2', SID, 'assistant', 2, 1, 1, assistant);
  db.close();

  const u = readOpencodeUsage(dir, SID);
  assert.equal(u.inputTokens, 666);
  assert.equal(u.outputTokens, 88);
  assert.equal(u.estimatedCostUsd, 0);
  assert.equal(u.model, 'local/qwen4-opencode');
  assert.deepEqual(readOpencodeContext(dir, SID), { tokens: 366, limit: 262144 });
  assert.equal(readOpencodeUsage(dir, 'ses_nosuchsession1').inputTokens, 0);
  assert.equal(readOpencodeContext(dir, 'ses_nosuchsession1'), null);
});
