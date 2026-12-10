/**
 * OpenCode server lifecycle + HTTP client (docs/designs/opencode.md).
 *
 * One `opencode serve` process per agent, bound to 127.0.0.1 on the agent's
 * deterministic port (`opencodeConfig.opencodeServerPort`). This module
 * starts/stops that process and speaks its HTTP API: info, session
 * create/prompt/read/messages/interrupt, event subscribe. It is the "server"
 * side of the preset's `bridge: { kind: 'server' }` — lifecycle status comes
 * from the server, not from CLI hooks.
 *
 * Endpoints and auth were verified against a live 2.2.7 server on 2026-12-08
 * (see `docs/opencode-evidence.md`):
 *   - All `/api/*` routes live under `/api` (there is NO JSON health
 *     endpoint; `/global/health` serves the web UI). Liveness is
 *     `GET /api/info` → 200 JSON `{version, pid, ...}`.
 *   - Auth is HTTP Basic `opencode:<password>` (Bearer does NOT work).
 *     The password is set by the app per start via the
 *     `OPENCODE_SERVER_PASSWORD` environment variable (verified: with it set,
 *     the server prints no generated password and accepts that value); when
 *     it is not set the server prints a random ephemeral password on stdout
 *     and `startOpencodeServer` generates a random one instead and passes it
 *     the same way — the server is never left to print a password nobody
 *     holds. Either way the password is held in memory only, never written to disk.
 *   - Session create takes a model ref `{providerID, id}` and answers
 *     `{data: {id: 'ses_...', ...}}`. Prompt takes `{"text": "..."}` and
 *     streams JSON event lines; the reply is read back with
 *     `GET /api/session/{id}/message`. Interrupt is
 *     `POST /api/session/{id}/interrupt`.
 *
 * If a later OpenCode version moves these, update `OPENCODE_API` here and
 * only here, and re-run the spike.
 */
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { opencodeServeArgs } from './opencodeConfig';

export const OPENCODE_API = {
  /** Liveness: 200 JSON `{version, pid, ...}`. There is no JSON health route. */
  info: '/api/info',
  createSession: '/api/session',
  session: (id: string): string => `/api/session/${encodeURIComponent(id)}`,
  messages: (id: string): string => `/api/session/${encodeURIComponent(id)}/message`,
  prompt: (id: string): string => `/api/session/${encodeURIComponent(id)}/prompt`,
  interrupt: (id: string): string => `/api/session/${encodeURIComponent(id)}/interrupt`,
  events: '/api/event'
} as const;

export interface OpencodeModelRef {
  providerID: string;
  id: string;
}

export interface OpencodeSession {
  id: string;
  title?: string;
  model?: OpencodeModelRef;
}

export interface OpencodePromptResult {
  /** Text of the latest assistant message, read back from the session. */
  text: string;
  /** Raw prompt-stream body, kept so a caller can see exactly what the server sent. */
  raw: string;
}

/** Minimal HTTP surface over `fetch`, injectable for tests. */
export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;

/** Unwraps the `{data: ...}` envelope the 2.2.7 API puts around payloads. */
function unwrap<T>(body: unknown): T {
  if (body && typeof body === 'object' && 'data' in (body as Record<string, unknown>)) {
    return (body as Record<string, unknown>).data as T;
  }
  return body as T;
}

export class OpencodeClient {
  readonly baseUrl: string;
  private readonly fetchFn: FetchFn;
  private readonly password: string | undefined;

  constructor(port: number, opts: { password?: string; fetchFn?: FetchFn } = {}) {
    this.baseUrl = `http://127.0.0.1:${port}`;
    this.password = opts.password;
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private headers(): Record<string, string> {
    const h: Record<string, string> = {};
    if (this.password !== undefined) {
      // Basic `opencode:<password>` — Bearer does NOT work (spike, 2026-12-08).
      h.Authorization = `Basic ${Buffer.from(`opencode:${this.password}`, 'utf8').toString('base64')}`;
    }
    return h;
  }

  private async get(path: string): Promise<Response> {
    return this.fetchFn(`${this.baseUrl}${path}`, { method: 'GET', headers: this.headers() });
  }

  private async post(path: string, body: unknown): Promise<Response> {
    return this.fetchFn(`${this.baseUrl}${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...this.headers() },
      body: JSON.stringify(body)
    });
  }

  /** Liveness: `GET /api/info` answers 200 JSON. */
  async health(): Promise<boolean> {
    try {
      return (await this.get(OPENCODE_API.info)).ok;
    } catch {
      return false;
    }
  }

  /** The `/api/info` payload (`{version, pid, ...}`), or null when unreachable. */
  async info(): Promise<Record<string, unknown> | null> {
    try {
      const res = await this.get(OPENCODE_API.info);
      if (!res.ok) return null;
      return (await res.json()) as Record<string, unknown>;
    } catch {
      return null;
    }
  }

  async waitForHealthy(timeoutMs = 15_000, intervalMs = 250): Promise<boolean> {
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      if (await this.health()) return true;
      if (Date.now() >= deadline) return false;
      await new Promise((r) => setTimeout(r, intervalMs));
    }
  }

  /**
   * Creates a session; returns its `ses_...` id. `model` is the
   * `{providerID, id}` ref the API requires (e.g. `{providerID: 'local',
   * id: 'qwen4-opencode'}`); without it the server uses its configured
   * default model. `agent` is the role agent id (`.opencode/agent/<role>.md`):
   * without it the session runs the default `build` agent and the role's
   * permission map never applies (verified live, 2.2.7, 2026-12-09).
   */
  async createSession(opts: { title?: string; model?: OpencodeModelRef; agent?: string } = {}): Promise<OpencodeSession> {
    const res = await this.post(OPENCODE_API.createSession, {
      ...(opts.title ? { title: opts.title } : {}),
      ...(opts.model ? { model: opts.model } : {}),
      ...(opts.agent ? { agent: opts.agent } : {})
    });
    if (!res.ok) throw new Error(`opencode create session failed: HTTP ${res.status}`);
    const data = unwrap<{ id?: string; title?: string; model?: OpencodeModelRef }>(await res.json());
    if (!data.id) throw new Error('opencode create session returned no id');
    return { id: data.id, title: data.title, model: data.model };
  }

  /** Reads a session back by id — the resume check: a session created
   *  earlier must still be there with its history. */
  async getSession(id: string): Promise<unknown> {
    const res = await this.get(OPENCODE_API.session(id));
    if (!res.ok) throw new Error(`opencode get session failed: HTTP ${res.status}`);
    return unwrap(await res.json());
  }

  /** The session's messages, newest first (the 2.2.7 API returns them in
   *  reverse-chronological order — probed live, Phase 10: `time.created`
   *  descends down the array). */
  async listSessionMessages(id: string): Promise<unknown[]> {
    const res = await this.get(OPENCODE_API.messages(id));
    if (!res.ok) throw new Error(`opencode list messages failed: HTTP ${res.status}`);
    const data = unwrap<unknown>(await res.json());
    return Array.isArray(data) ? data : [];
  }

  /**
   * Sends a prompt to a session and returns the assistant's reply. The
   * prompt endpoint streams JSON event lines while the turn runs, but the
   * stream can close before the turn finishes (the turn runs server-side),
   * so the reply is polled from the session's messages until an assistant
   * message appears or the session reports an outcome. Throws when the turn
   * fails or when no reply arrives within `timeoutMs`.
   */
  async sendPrompt(sessionId: string, text: string, opts: { timeoutMs?: number } = {}): Promise<OpencodePromptResult> {
    const res = await this.post(OPENCODE_API.prompt(sessionId), { text });
    if (!res.ok) throw new Error(`opencode prompt failed: HTTP ${res.status}`);
    const raw = await res.text();
    const timeoutMs = opts.timeoutMs ?? 60_000;
    const deadline = Date.now() + timeoutMs;
    for (;;) {
      const messages = await this.listSessionMessages(sessionId);
      const reply = extractAssistantText(messages);
      if (reply) return { text: reply, raw };
      const session = (await this.getSession(sessionId).catch(() => null)) as { outcome?: string } | null;
      if (session && typeof session.outcome === 'string' && session.outcome) {
        if (session.outcome === 'failed') throw new Error(`opencode turn failed for session ${sessionId}`);
        return { text: reply, raw };
      }
      if (Date.now() >= deadline) {
        throw new Error(`opencode prompt timed out after ${timeoutMs}ms with no assistant reply (session ${sessionId})`);
      }
      await new Promise((r) => setTimeout(r, 500));
    }
  }

  /**
   * Sends a prompt to a session WITHOUT waiting for the reply. The prompt
   * endpoint only enqueues the turn (the turn runs server-side), so the
   * caller learns nothing by waiting — and the watcher must never block its
   * beat on a turn. The inbox-drain prompt goes through here; a caller that
   * needs the assistant's text uses `sendPrompt` instead.
   */
  async promptOnly(sessionId: string, text: string): Promise<string> {
    const res = await this.post(OPENCODE_API.prompt(sessionId), { text });
    if (!res.ok) throw new Error(`opencode prompt failed: HTTP ${res.status}`);
    return res.text();
  }

  /** Interrupts a running turn (the API calls it `interrupt`, not `abort`). */
  async abortSession(id: string): Promise<void> {
    const res = await this.post(OPENCODE_API.interrupt(id), {});
    if (!res.ok) throw new Error(`opencode interrupt failed: HTTP ${res.status}`);
  }
}

/**
 * Text of the latest assistant message in a message list. Messages carry
 * `content: [{type: 'text', text: '...'}]`; anything else (tool calls,
 * compaction notes, idle markers) is skipped. Returns '' when the session
 * has no assistant text yet.
 *
 * Order: the 2.2.7 API returns messages NEWEST FIRST (probed live, Phase
 * 10), so "latest" is by `time.created` when the messages carry one; a
 * list without times falls back to array order (last text wins), which is
 * what the old stub-shaped lists do. Taking the last text in array order
 * unconditionally returned the OLDEST turn once a session had two.
 */
export function extractAssistantText(messages: unknown[]): string {
  let latest = '';
  let latestScore = -Infinity;
  for (let i = 0; i < messages.length; i++) {
    const m = messages[i];
    if (!m || typeof m !== 'object') continue;
    const msg = m as Record<string, unknown>;
    if (msg.type !== 'assistant') continue;
    const content = Array.isArray(msg.content) ? msg.content : [];
    const text = content
      .filter((c): c is Record<string, unknown> => !!c && typeof c === 'object')
      .filter((c) => c.type === 'text' && typeof c.text === 'string')
      .map((c) => c.text as string)
      .join('');
    if (!text) continue;
    const time = msg.time && typeof msg.time === 'object'
      ? (msg.time as Record<string, unknown>).created : undefined;
    // A timed message scores by its clock; an untimed one by its place in
    // the list, so a timeless list still reads last-wins.
    const score = typeof time === 'number' && Number.isFinite(time) ? time : i;
    if (score >= latestScore) {
      latest = text;
      latestScore = score;
    }
  }
  return latest;
}

export interface OpencodeServerHandle {
  port: number;
  baseUrl: string;
  pid: number | undefined;
  client: OpencodeClient;
  /** The server process, for `stopOpencodeServer`. */
  child: ChildProcess;
  /** The password this server accepts (set by the app, or parsed from its
   *  stdout when the server generated one). Held in memory only. */
  password: string;
  /** Output captured while starting, for the error when health never comes up. */
  startLog: string;
}

export interface StartOpencodeServerOptions {
  agentId: string;
  /** The agent folder: the server's config dir, so it reads that agent's
   *  `opencode.json` and `.opencode/agent/`. Also the default cwd. */
  dir: string;
  /** Working directory for the server process; defaults to `dir`. The app
   *  runs the server with cwd = the member's working folder while
   *  `OPENCODE_CONFIG_DIR` (in `env`) points at the agent folder. */
  cwd?: string;
  /** Extra env for the server process — the plugin's `HIVE_SOCK`,
   *  `OPENCODE_CONFIG_DIR`, `HIVE_ALLOWED_DIRS` from `ensureAgent`.
   *  Merged under `OPENCODE_SERVER_PASSWORD`, which always wins. */
  env?: Record<string, string>;
  port: number;
  /**
   * The server password. When given, it is passed as
   * `OPENCODE_SERVER_PASSWORD` (verified against 2.2.7: the server then
   * prints no generated password and accepts this one). When omitted, a
   * random one is generated here and passed the same way — the server is
   * never left to print an ephemeral password nobody holds.
   */
  password?: string;
  /** Binary to run; default `opencode` from PATH. */
  command?: string;
  /** How long to wait for health before giving up. Default 15 s. */
  timeoutMs?: number;
}

/**
 * Starts `opencode serve` for one agent and waits until its health endpoint
 * answers. Throws (after killing the process) when the binary is missing or
 * health never comes up, with the captured output in the message.
 */
export async function startOpencodeServer(opts: StartOpencodeServerOptions): Promise<OpencodeServerHandle> {
  const port = opts.port;
  const password = opts.password ?? randomBytes(18).toString('base64url');
  const client = new OpencodeClient(port, { password });
  const child: ChildProcess = spawn(opts.command ?? 'opencode', opencodeServeArgs(port), {
    cwd: opts.cwd ?? opts.dir,
    env: { ...process.env, ...(opts.env ?? {}), OPENCODE_SERVER_PASSWORD: password },
    stdio: ['ignore', 'pipe', 'pipe']
  });
  let startLog = '';
  const capture = (d: Buffer): void => {
    startLog += d.toString('utf8');
    if (startLog.length > 8000) startLog = startLog.slice(-8000);
  };
  child.stderr?.on('data', capture);
  child.stdout?.on('data', capture);
  const spawnError = new Promise<never>((_, reject) => {
    child.once('error', (e) => reject(new Error(`opencode serve failed to start for ${opts.agentId}: ${e.message}`)));
  });
  const healthy = client.waitForHealthy(opts.timeoutMs ?? 15_000);
  const ok = await Promise.race([healthy, spawnError.then(() => false)]);
  if (!ok) {
    try { child.kill(); } catch { /* already gone */ }
    throw new Error(
      `opencode serve for ${opts.agentId} did not become healthy on port ${port}` +
      (startLog ? `: ${startLog.trim().slice(-2000)}` : '')
    );
  }
  return { port, baseUrl: client.baseUrl, pid: child.pid, client, child, password, startLog };
}

/** Stops a server started by `startOpencodeServer`. Best-effort: a dead
 *  process is not an error. */
export function stopOpencodeServer(handle: OpencodeServerHandle): void {
  stopOpencodeServerProcess(handle.child);
}

/** Stops a bare child process. Best-effort: a dead process is not an error. */
export function stopOpencodeServerProcess(child: ChildProcess): void {
  try {
    if (!child.killed) child.kill();
  } catch { /* already gone */ }
}
