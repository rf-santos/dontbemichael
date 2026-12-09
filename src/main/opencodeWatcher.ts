/**
 * OpencodeWatcher — the polling fallback for the OpenCode lifecycle bridge
 * (Phase 3, docs/designs/opencode.md §5).
 *
 * The plugin (opencodeBridge.ts) is the fast path: it hears a turn end and
 * re-prompts with the inbox drain at once. This watcher is the mandatory
 * fallback for when the plugin is disabled, unloaded, or unreachable: every
 * 2 s it asks the server whether the agent's session is idle, and when it is
 * idle with unread inbox mail it sends the drain text as a new prompt.
 * It mirrors `workerWake.ts` (same guards: never prompt a busy agent, never
 * prompt one parked at a permission/HITL prompt, never prompt a paused or
 * halted agent), adapted for OpenCode — there is no PTY to type into, so
 * the prompt goes over HTTP, and idleness comes from the session object,
 * not from PTY output.
 *
 * Idleness, verified live against 2.2.7 (docs/opencode-phase3-evidence.md):
 * there is NO `/api/session/status` route in 2.2.7 — `GET /api/session/status`
 * is routed as `/api/session/:sessionID` with `sessionID="status"` and
 * answers 400. `GET /api/session/{id}` instead returns
 * `time: {created, updated, busy?, idle?}` plus `outcome`: while a turn
 * runs `busy` is set and `idle` is absent; once it ends `idle >= busy`
 * (and `outcome` is `succeeded`, `failed` or `interrupted`). A session
 * that never ran has neither stamp and is NOT idle — it is bootstrapped,
 * not drained.
 *
 * The watcher also owns session bootstrap: Phase 2 left no session driver
 * (the PTY only runs the server), so the first beat creates the session —
 * with the role's agent (`agent: <role>`, so its permission map applies;
 * without it the session runs the default `build` agent) — and sends the
 * on-shift prompt. A missing session id after that means the session is
 * gone (404), and the next beat re-bootstraps.
 *
 * The breaker is deliberately NOT re-implemented here: the plugin's
 * PostToolUse frames already feed `breaker.recordToolUse` through the
 * shared HookServer path, and the existing breaker beat stops a looping
 * agent by killing its PTY (the server) — the same enforcement Claude
 * gets. The watcher only notices the server is gone (health false) and
 * stops prompting.
 */
import { OpencodeClient, type OpencodeSession } from './opencodeServer';
import { opencodeModelRef, resolveOpencodeModel } from './opencodeConfig';
import { classifyHook } from './workerWake';
import { ON_SHIFT_PROMPT } from '../shared/agentProvider';

/** How often the watcher asks the server whether the session is idle. */
export const OPENCODE_WATCHER_POLL_MS = 2_000;
/** How long after a failed bootstrap the watcher tries creating a session again. */
export const OPENCODE_WATCHER_BOOTSTRAP_RETRY_MS = 30_000;

/** The session shape the watcher reads: `getSession`'s `{data}` payload. */
export interface OpencodeSessionStatus {
  id?: string;
  outcome?: string;
  time?: { created?: number; updated?: number; busy?: number; idle?: number };
}

/**
 * True when a session is parked between turns: it finished a turn
 * (`idle` stamped at or after the turn's `busy` stamp). A running turn has
 * no `idle` stamp; a session that never ran has neither.
 */
export function isSessionIdle(session: OpencodeSessionStatus | null | undefined): boolean {
  if (!session || typeof session !== 'object') return false;
  const time = session.time;
  if (!time || typeof time !== 'object') return false;
  return typeof time.idle === 'number' && time.idle >= (time.busy ?? 0);
}

export interface OpencodeWatcherDeps {
  agentId: string;
  /** The role slug, used as the session's agent so its permission map applies. */
  role: string;
  /** The model ref string (`local/qwen4-opencode`), or undefined for the default. */
  model?: string;
  client: OpencodeClient;
  /** The live session id (registry `sessionId`, written by recordSession),
   *  or undefined when no session exists yet. */
  sessionId: () => string | undefined;
  /** Persists a session id the watcher created (hive.recordSession). */
  setSessionId: (id: string) => void;
  /** The shared inbox drain (hive.drainForStop): advances its cursor, so a
   *  prompt the watcher sends is never re-drained by the plugin, and
   *  vice versa. */
  drain: () => { block: boolean; reason?: string };
  /** True while the agent is paused, halted, or delivery-paused (ControlRegistry). */
  isPaused?: () => boolean;
  /** How long since the last beat, for tests. Defaults to Date.now. */
  now?: () => number;
  /** Beat interval in ms. Defaults to OPENCODE_WATCHER_POLL_MS. */
  intervalMs?: number;
  /** Called with a human-readable note when the watcher does something
   *  worth tracing (bootstrap, drain prompt, skipped beat). Never throws
   *  into the beat. */
  log?: (message: string) => void;
}

export class OpencodeWatcher {
  private timer: ReturnType<typeof setInterval> | null = null;
  /** agentId → timestamp of the last needsHuman notification. */
  private lastHumanNeedsAt = 0;
  /** agentId → timestamp the agent last moved past a prompt. */
  private lastMovedOnAt = 0;
  private bootstrapAt = 0;
  private bootstrapping = false;
  private prompting = false;
  private lastBeatAt = 0;
  private readonly now: () => number;

  constructor(private deps: OpencodeWatcherDeps) {
    this.now = deps.now ?? Date.now;
  }

  /** Feed hook events (from HookServer's observer, the same feed
   *  workerWake gets) so a permission/HITL prompt blocks prompts until the
   *  agent moves on. */
  noteHook(event: string | undefined, message: string | undefined, at = this.now()): void {
    if (classifyHook(event, message) === 'needsHuman') {
      this.lastHumanNeedsAt = at;
      return;
    }
    if (event && ['SessionStart', 'PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'Stop'].includes(event)) {
      this.lastMovedOnAt = at;
    }
  }

  /** True while the agent is parked at a prompt only a person can answer. */
  get atPrompt(): boolean {
    return this.lastHumanNeedsAt > this.lastMovedOnAt;
  }

  get running(): boolean {
    return this.timer !== null;
  }

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      void this.beat().catch((e) => this.deps.log?.(`[opencode-watcher] beat failed for ${this.deps.agentId}: ${e instanceof Error ? e.message : String(e)}`));
    }, this.deps.intervalMs ?? OPENCODE_WATCHER_POLL_MS);
    if (typeof this.timer === 'object' && this.timer !== null && 'unref' in this.timer) {
      (this.timer as { unref?: () => void }).unref?.();
    }
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  /** One poll beat. Pure decision + HTTP, step by step so a failure in one
   *  step skips the beat instead of throwing into the timer. */
  async beat(): Promise<'bootstrapped' | 'prompted' | 'idle-no-mail' | 'busy' | 'skipped' | 'no-server'> {
    const { agentId } = this.deps;
    this.lastBeatAt = this.now();
    if (this.deps.isPaused?.()) return 'skipped';
    if (this.atPrompt) return 'skipped';
    // The server is gone (the breaker killed the PTY, or the agent stopped):
    // nothing to poll and nothing to prompt. The spawn path restarts the
    // watcher with a live server; this one stays quiet.
    let healthy = false;
    try {
      healthy = await this.deps.client.health();
    } catch {
      healthy = false;
    }
    if (!healthy) return 'no-server';

    let sessionId = this.deps.sessionId();
    if (!sessionId) {
      return this.bootstrap();
    }

    let session: OpencodeSessionStatus;
    try {
      session = (await this.deps.client.getSession(sessionId)) as OpencodeSessionStatus;
    } catch (e) {
      // A session the server no longer knows (404): re-bootstrap next beat.
      // Anything else (a blip) is skipped, not retried, so a wedged server
      // does not spin session creates.
      if (e instanceof Error && /HTTP 404/.test(e.message)) {
        this.bootstrapAt = 0;
        this.deps.log?.(`[opencode-watcher] session ${sessionId} for ${agentId} is gone; re-bootstrapping`);
        return this.bootstrap();
      }
      return 'skipped';
    }
    if (!isSessionIdle(session)) return 'busy';
    // Idle — but only drain when the server answers first: drainForStop
    // advances its cursor, so a prompt that then fails to send would lose
    // those messages from every future drain. Health was just checked.
    let drain: { block: boolean; reason?: string };
    try {
      drain = this.deps.drain();
    } catch {
      return 'skipped';
    }
    if (!drain.block || !drain.reason) return 'idle-no-mail';
    if (this.prompting) return 'skipped';
    this.prompting = true;
    try {
      await this.deps.client.promptOnly(sessionId, drain.reason);
    } catch (e) {
      this.deps.log?.(
        `[opencode-watcher] drain prompt for ${agentId} failed after the drain cursor advanced: ${e instanceof Error ? e.message : String(e)} — reason was: ${drain.reason.slice(0, 200)}`
      );
      return 'skipped';
    } finally {
      this.prompting = false;
    }
    this.deps.log?.(`[opencode-watcher] drained ${agentId} (session ${sessionId})`);
    return 'prompted';
  }

  /** Creates the session (role agent + model) and sends the on-shift
   *  prompt. At most one attempt in flight; a failure retries after
   *  OPENCODE_WATCHER_BOOTSTRAP_RETRY_MS, never every beat. */
  private async bootstrap(): Promise<'bootstrapped' | 'skipped' | 'no-server'> {
    const { agentId, role } = this.deps;
    const now = this.now();
    if (this.bootstrapping) return 'skipped';
    if (this.bootstrapAt > 0 && now - this.bootstrapAt < OPENCODE_WATCHER_BOOTSTRAP_RETRY_MS) return 'skipped';
    this.bootstrapping = true;
    this.bootstrapAt = now;
    try {
      // Phase 6: the model a member carries may be a Claude id
      // (modelForRole's worker/god defaults) — resolve it to an OpenCode
      // ref before the session create, or the server rejects the model.
      const model = resolveOpencodeModel(this.deps.model);
      const session: OpencodeSession = await this.deps.client.createSession({
        title: `${agentId} on shift`,
        model: opencodeModelRef(model),
        agent: role
      });
      this.deps.setSessionId(session.id);
      this.deps.log?.(`[opencode-watcher] created session ${session.id} for ${agentId} (agent ${role})`);
      try {
        await this.deps.client.promptOnly(session.id, ON_SHIFT_PROMPT);
      } catch (e) {
        this.deps.log?.(`[opencode-watcher] on-shift prompt for ${agentId} failed: ${e instanceof Error ? e.message : String(e)}`);
      }
      return 'bootstrapped';
    } catch (e) {
      this.deps.log?.(`[opencode-watcher] session bootstrap for ${agentId} failed: ${e instanceof Error ? e.message : String(e)}`);
      return 'skipped';
    } finally {
      this.bootstrapping = false;
    }
  }

  /** When the last beat ran (0 = never) — diagnostics for a member that
   *  stops taking mail. */
  lastBeat(): number {
    return this.lastBeatAt;
  }
}
