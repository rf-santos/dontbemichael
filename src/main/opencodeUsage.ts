import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { OPENCODE_DEFAULT_CONTEXT_LIMIT } from './opencodeConfig';
import { estimateCostUsd, normalizeModel } from './pricing';
import type { AgentUsage } from './transcript';

/**
 * Token usage for an OpenCode agent, read from the server's own database —
 * the OpenCode counterpart of readAgentUsage, which only knows the default
 * engine's transcript layout, and of readCodexUsage, which reads rollout
 * transcripts.
 *
 * What the real 2.2.7 server actually stores (probed live 2026-12-09, see
 * `docs/opencode-phase8-evidence.md` §1 — the plan's first guess was wrong
 * on both counts, so this is written from the probe, not from it):
 *
 *   - There is NO `message.updated` event in 2.2.7. The usage event is
 *     `session.usage.updated`, `{sessionID, cost, tokens: {input, output,
 *     reasoning, cache: {read, write}}}`, and it is the session's CUMULATIVE
 *     total — the latest one wins, exactly like Codex's `total_token_usage`.
 *     The same cumulative `{cost, tokens}` comes back from
 *     `GET /api/session/{id}`, next to `model: {id, providerID, variant}`.
 *   - There are NO session files under `.opencode/` (or anywhere else).
 *     Sessions live only in one SQLite database per machine,
 *     `<dataDir>/opencode.db` (WAL mode), table `session_v2`, one row per
 *     session with plain columns: `cost`, `tokens_input`, `tokens_output`,
 *     `tokens_reasoning`, `tokens_cache_read`, `tokens_cache_write`, and
 *     `model` as JSON `{"id": "...", "providerID": "..."}` (NULL when the
 *     session was created with no model). Per-message rows live in
 *     `session_message` (`data` is the message JSON; assistant rows carry
 *     their own per-turn `tokens`).
 *
 * So the reader is a single indexed lookup on `session_v2` by id — no
 * summing across rows, no file walk. It reads the database read-only
 * (better-sqlite3, lazily required: the plain-node test runner has no
 * binding for it, and the module must stay importable there), and it
 * works while the server is down, which the serve-API alternative would
 * not. Summing the assistant messages instead would UNDERCOUNT: the
 * probe's two prompts drove three model calls (an extra one, almost
 * certainly the session-title call, has no assistant message), and only
 * the session row counts all three (666 in / 88 out vs 555 / 66 summed).
 *
 * Cost: a local (`local/*`) model is $0 — there is no per-token bill —
 * but its tokens still count. Any other provider is priced from
 * `pricing.ts` by its `providerID/id` ref (Anthropic/OpenAI families
 * resolve there). When the row names no model at all, the server's own
 * `cost` column is used as-is (0 for the local stub); that is the only
 * place the server's figure is trusted.
 *
 * `tokens.input` is the prompt-token total the provider reported, which
 * INCLUDES the cached portion (the OpenAI usage shape), so — as with
 * Codex — fresh input is input − cache read. Reasoning has no field of
 * its own in AgentUsage, so it folds into output, again as Codex does.
 */

export interface OpencodeSessionRow {
  cost: number;
  tokens_input: number;
  tokens_output: number;
  tokens_reasoning: number;
  tokens_cache_read: number;
  tokens_cache_write: number;
  /** JSON `{"id": "...", "providerID": "..."}` or null. */
  model: string | null;
}

/** Minimal handle over the server's database, so tests can substitute a
 *  fake without a SQLite driver (plain node has no better-sqlite3 binding
 *  for its ABI — see the module header). */
export interface OpencodeDb {
  session(sessionId: string): OpencodeSessionRow | null;
  /** The `data` JSON of the newest assistant message, or null. */
  lastAssistantMessage(sessionId: string): string | null;
  close(): void;
}

export type OpencodeDbOpener = (file: string) => OpencodeDb;

function num(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

function zero(): AgentUsage {
  return { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedCostUsd: 0 };
}

/** OpenCode session ids are `ses_` + base62; anything else never reaches a query. */
const VALID_SESSION_ID = /^[A-Za-z0-9_-]+$/;

/** The database file inside a data dir. */
export function opencodeDbFile(dataDir: string): string {
  return path.join(dataDir, 'opencode.db');
}

/**
 * OpenCode's per-machine data directory: where `opencode.db` lives. Linux
 * honours `$XDG_DATA_HOME` when set (probed live: the server created its
 * database under the XDG dir), else `~/.local/share/opencode`; macOS is
 * `~/Library/Application Support/opencode` (from OpenCode's documented
 * layout, not observed on this Linux VM); Windows is
 * `%LOCALAPPDATA%/opencode` (same caveat). One database for every project
 * on the machine — the session id, not the directory, scopes a read.
 */
export function opencodeDataDir(opts: { homedir?: string; platform?: NodeJS.Platform; env?: NodeJS.ProcessEnv } = {}): string {
  const home = opts.homedir ?? os.homedir();
  const platform = opts.platform ?? process.platform;
  const env = opts.env ?? process.env;
  if (platform === 'darwin') return path.join(home, 'Library', 'Application Support', 'opencode');
  if (platform === 'win32') return path.join(env.LOCALAPPDATA || path.join(home, 'AppData', 'Local'), 'opencode');
  const xdg = env.XDG_DATA_HOME;
  if (xdg && path.isAbsolute(xdg)) return path.join(xdg, 'opencode');
  return path.join(home, '.local', 'share', 'opencode');
}

/** The real opener: better-sqlite3, read-only, required lazily so importing
 *  this module never touches the native binding (plain node has none). */
function openOpencodeDb(file: string): OpencodeDb {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const Database = require('better-sqlite3') as new (file: string, opts?: { readonly?: boolean }) => {
    prepare: (sql: string) => { get: (...args: unknown[]) => Record<string, unknown> | undefined };
    close: () => void;
  };
  const db = new Database(file, { readonly: true });
  const byId = db.prepare(
    'SELECT cost, tokens_input, tokens_output, tokens_reasoning, tokens_cache_read, tokens_cache_write, model FROM session_v2 WHERE id = ?'
  );
  const lastAssistant = db.prepare(
    "SELECT data FROM session_message WHERE session_id = ? AND type = 'assistant' ORDER BY seq DESC LIMIT 1"
  );
  return {
    session(sessionId: string): OpencodeSessionRow | null {
      const r = byId.get(sessionId);
      if (!r) return null;
      return {
        cost: num(r.cost),
        tokens_input: num(r.tokens_input),
        tokens_output: num(r.tokens_output),
        tokens_reasoning: num(r.tokens_reasoning),
        tokens_cache_read: num(r.tokens_cache_read),
        tokens_cache_write: num(r.tokens_cache_write),
        model: typeof r.model === 'string' ? r.model : null
      };
    },
    lastAssistantMessage(sessionId: string): string | null {
      const r = lastAssistant.get(sessionId);
      return r && typeof r.data === 'string' ? r.data : null;
    },
    close(): void {
      try { db.close(); } catch { /* already closed */ }
    }
  };
}

/** Test seam: substitute the database opener (precedent:
 *  `__setUsageReadChunkForTest` in transcript.ts). Null restores the real one. */
let testOpener: OpencodeDbOpener | null = null;
export function __setOpencodeDbOpenerForTest(opener: OpencodeDbOpener | null): void {
  testOpener = opener;
}

export interface ReadOpencodeUsageOptions {
  openDb?: OpencodeDbOpener;
}

function openDb(file: string, opts: ReadOpencodeUsageOptions): OpencodeDb {
  return (opts.openDb ?? testOpener ?? openOpencodeDb)(file);
}

/** The `providerID/id` ref from a `session_v2.model` JSON value, or null
 *  when the row names no model (or the JSON is not a model ref). */
export function opencodeModelRef(modelJson: string | null): string | null {
  if (!modelJson) return null;
  try {
    const m = JSON.parse(modelJson) as { id?: unknown; providerID?: unknown };
    if (typeof m.id !== 'string' || !m.id || typeof m.providerID !== 'string' || !m.providerID) return null;
    return `${m.providerID}/${m.id}`;
  } catch {
    return null;
  }
}

/** An AgentUsage from one `session_v2` row. Pure, so tests can drive it
 *  without any database. */
export function opencodeUsageFromSessionRow(row: OpencodeSessionRow): AgentUsage {
  const fresh = Math.max(0, row.tokens_input - row.tokens_cache_read);
  const output = row.tokens_output + row.tokens_reasoning;
  const model = opencodeModelRef(row.model);
  const usage: AgentUsage = {
    inputTokens: fresh,
    outputTokens: output,
    cacheReadTokens: row.tokens_cache_read,
    cacheWriteTokens: row.tokens_cache_write,
    // Local models are $0 (pricing.ts); cloud models are priced there by
    // family. A row with no model falls back to the server's own cost
    // column — the only case the server's figure is trusted.
    estimatedCostUsd: model
      ? estimateCostUsd(model, { inputTokens: fresh, outputTokens: output, cacheReadTokens: row.tokens_cache_read, cacheWriteTokens: row.tokens_cache_write })
      : num(row.cost)
  };
  if (model) usage.model = normalizeModel(model);
  return usage;
}

/** Whether a session id still has a row in the server's database — the
 *  resume check for OpenCode (Phase 10): the watcher reuses the recorded
 *  id on respawn, so the spawn path only claims a resume when the row is
 *  still there, exactly as Claude's resume checks its transcript first.
 *  False when the database or the session isn't there or can't be read —
 *  never throws into the caller. */
export function opencodeSessionExists(dataDir: string, sessionId: string, opts: ReadOpencodeUsageOptions = {}): boolean {
  try {
    if (!sessionId || !VALID_SESSION_ID.test(sessionId)) return false;
    const file = opencodeDbFile(dataDir);
    if (!existsSync(file)) return false;
    const db = openDb(file, opts);
    try {
      return db.session(sessionId) !== null;
    } finally {
      db.close();
    }
  } catch {
    return false;
  }
}

/** Cumulative usage of one OpenCode session, priced by its model. Zeros
 *  when the database or the session isn't there (yet) or can't be read —
 *  never throws into the caller (the ~30 s breaker/cost beat). */
export function readOpencodeUsage(dataDir: string, sessionId: string, opts: ReadOpencodeUsageOptions = {}): AgentUsage {
  try {
    if (!sessionId || !VALID_SESSION_ID.test(sessionId)) return zero();
    const file = opencodeDbFile(dataDir);
    if (!existsSync(file)) return zero();
    const db = openDb(file, opts);
    try {
      const row = db.session(sessionId);
      if (!row) return zero();
      return opencodeUsageFromSessionRow(row);
    } finally {
      db.close();
    }
  } catch {
    return zero();
  }
}

/** An OpenCode session's context fill: tokens in the window, and the
 *  window's size when the model names one. */
export interface OpencodeContext {
  tokens: number;
  limit?: number;
}

/** The context from one assistant message's stored JSON: the turn's prompt
 *  tokens ARE the context at that turn (the whole prompt goes in), plus the
 *  output that joins the context next turn, reasoning included as Codex
 *  counts it. Null when the message carries no counted turn. */
export function opencodeContextFromMessageJson(data: string): OpencodeContext | null {
  let msg: { tokens?: Record<string, unknown> };
  try {
    msg = JSON.parse(data);
  } catch {
    return null;
  }
  const t = msg.tokens;
  if (!t) return null;
  const tokens = num(t.input) + num(t.output) + num(t.reasoning);
  return { tokens };
}

/** Current context of an OpenCode session, for the context gauge: the
 *  LAST assistant message's tokens (see opencodeContextFromMessageJson).
 *  Null when the session isn't there (yet) or can't be read; 0 tokens when
 *  it holds no counted turn, so a fresh session zeroes the gauge instead
 *  of leaving the last one's value up. The limit is the local Qwen4
 *  window, the one model this app declares itself; cloud models report
 *  no limit rather than a guessed one. */
export function readOpencodeContext(dataDir: string, sessionId: string, opts: ReadOpencodeUsageOptions = {}): OpencodeContext | null {
  try {
    if (!sessionId || !VALID_SESSION_ID.test(sessionId)) return null;
    const file = opencodeDbFile(dataDir);
    if (!existsSync(file)) return null;
    const db = openDb(file, opts);
    try {
      const row = db.session(sessionId);
      if (!row) return null;
      const data = db.lastAssistantMessage(sessionId);
      const ctx = data ? opencodeContextFromMessageJson(data) : null;
      const out: OpencodeContext = { tokens: ctx?.tokens ?? 0 };
      const model = opencodeModelRef(row.model);
      if (model === 'local/qwen4-opencode') out.limit = OPENCODE_DEFAULT_CONTEXT_LIMIT;
      return out;
    } finally {
      db.close();
    }
  } catch {
    return null;
  }
}
