/**
 * OpenCode lifecycle bridge — Phase 3 (docs/designs/opencode.md §5).
 *
 * The plugin (`OPENCODE_PLUGIN_SOURCE`, installed by `installOpencodePlugin`
 * at `<agentDir>/.opencode/plugin/hive.js`) runs inside `opencode serve`
 * and forwards lifecycle events to the app's HookServer on HIVE_SOCK, with
 * the same per-start HIVE_HOOK_SEAL the other engines' shims carry. The
 * translation from OpenCode shapes to the HookPayloads hooks.ts already
 * expects lives HERE, in the main process (`translateOpencodeEvent`), so it
 * is unit-testable without a server; the plugin itself only forwards raw
 * events and acts on the HookServer's answer.
 *
 * Everything below was verified live against OpenCode 2.2.7 on 2026-12-09
 * (see docs/opencode-phase3-evidence.md):
 *   - The plugin API is `Plugin.define` from `@opencode/plugin`
 *     (`ctx.event.subscribe`, `ctx.tool.hook("execute.before"/"after")`,
 *     `ctx.permission.hook("evaluate")`). The v1 style (a bare exported
 *     function, `.opencode/plugin/` named export or default export) is
 *     evaluated but never called by 2.2.7.
 *   - The event stream has NO `session.created` / `session.idle`: a turn
 *     starts with `session.execution.started` and ends with
 *     `session.execution.succeeded` / `session.execution.failed`; token and
 *     cost accounting arrives as `session.usage.updated`.
 *   - `tool.execute.before` carries the tool's real input (when the call is
 *     valid); `permission.evaluate` reports the evaluated effect
 *     (`allow` / `deny` / `ask`) per call.
 *   - There is NO `/api/session/status` route in 2.2.7 (see
 *     opencodeWatcher.ts): idleness comes from `GET /api/session/{id}`.
 *   - A session created with `{"agent": "<role>"}` runs that role's agent
 *     file, so its permission map applies; without it the session runs the
 *     default `build` agent and the role's map never applies.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { HookPayload } from './hooks';
import { OPENCODE_DEFAULT_CONTEXT_LIMIT } from './opencodeConfig';

/** One frame the hive plugin posts to the HookServer. `kind` is the raw
 *  OpenCode signal; everything else is that signal's fields, untranslated. */
export interface OpencodeBridgeFrame {
  /** Always `'opencode'` — the socket dispatch routes on it. */
  source: 'opencode';
  kind:
    | 'session-start'
    | 'prompt-submit'
    | 'stop'
    | 'tool-before'
    | 'tool-after'
    | 'tool-failed'
    | 'permission-ask'
    | 'usage'
    | 'compact';
  agent_id?: string;
  hook_token?: string;
  session_id?: string;
  cwd?: string;
  /** `stop`: the execution outcome (`succeeded` / `failed`). */
  outcome?: string;
  /** `tool-before` / `tool-after`: the OpenCode tool id (`read`, `shell`, …). */
  tool?: string;
  /** `tool-before` / `tool-after`: the call's arguments, as parsed. */
  tool_input?: unknown;
  /** `tool-before` / `tool-after` / `tool-failed`: the call id. */
  tool_use_id?: string;
  /** `tool-after`: true unless the call completed. */
  tool_is_error?: boolean;
  /** `tool-failed`: the failure text. */
  error?: string;
  /** `permission-ask`: the human-readable permission text. */
  message?: string;
  /** `usage`: the session's reported cost (0 on the local vLLM). */
  cost?: number;
  /** `usage`: `{input, output, reasoning, cache:{read, write}}`. */
  tokens?: {
    input?: number;
    output?: number;
    reasoning?: number;
    cache?: { read?: number; write?: number };
  };
  /** `usage`: the model's context window, from OPENCODE_CONTEXT_LIMIT. */
  context_limit?: number;
}

/**
 * OpenCode tool ids → the Claude Code names the hook gates already check
 * (`FOLDER_READ_TOOLS`, `FOLDER_WRITE_TOOLS`, `WEB_TOOLS`, `ASK_TOOL`).
 * `question` is OpenCode's AskUserQuestion: mapping it reuses the refusal
 * that files a team member's question for Michael instead of asking the
 * owner in a terminal nobody reads. Tools with no Claude equivalent
 * (`skill`, and anything new) pass through under their own name: no gate
 * fires for them, which the folder/web gates treat as "not their tool"
 * rather than as allowed — the permission map in `opencode.json` is still
 * the first wall.
 */
export const OPENCODE_TOOL_NAMES: Readonly<Record<string, string>> = {
  read: 'Read',
  edit: 'Edit',
  write: 'Write',
  shell: 'Bash',
  execute: 'Bash',
  glob: 'Glob',
  grep: 'Grep',
  webfetch: 'WebFetch',
  websearch: 'WebSearch',
  question: 'AskUserQuestion'
};

export function mapOpencodeToolName(tool: string | undefined): string {
  if (!tool) return '';
  return OPENCODE_TOOL_NAMES[tool] ?? tool;
}

function base(frame: OpencodeBridgeFrame): HookPayload {
  return {
    agent_id: frame.agent_id ?? undefined,
    session_id: frame.session_id ?? undefined,
    cwd: frame.cwd ?? undefined
  };
}

/**
 * Translates one bridge frame into the HookPayload the shared `handle()`
 * already consumes for the other engines. Returns null for a frame with no
 * hook meaning (an unknown kind is ignored, never thrown — a future
 * OpenCode event must not break the bridge).
 *
 * The Stop decision is NOT made here: `handle()` with `{opencode: true}`
 * calls `drainForStop()` and answers `{decision:'block', reason}` when
 * there is unread inbox mail, exactly the shape Codex's Stop hook returns.
 * Usage frames become `Status` (the context-gauge path) carrying the
 * cumulative token counts, so the cost/context accounting is the same code
 * Claude's status line feeds.
 */
export function translateOpencodeEvent(frame: OpencodeBridgeFrame | null | undefined): HookPayload | null {
  if (!frame || typeof frame !== 'object' || frame.source !== 'opencode') return null;
  switch (frame.kind) {
    case 'session-start':
      return { ...base(frame), hook_event_name: 'SessionStart', source: 'opencode' };
    case 'prompt-submit':
      return { ...base(frame), hook_event_name: 'UserPromptSubmit' };
    case 'stop':
      return { ...base(frame), hook_event_name: 'Stop' };
    case 'tool-before':
      return {
        ...base(frame),
        hook_event_name: 'PreToolUse',
        tool_name: mapOpencodeToolName(frame.tool),
        tool_input: frame.tool_input,
        tool_use_id: frame.tool_use_id
      };
    case 'tool-after':
      return {
        ...base(frame),
        hook_event_name: 'PostToolUse',
        tool_name: mapOpencodeToolName(frame.tool),
        tool_input: frame.tool_input,
        tool_use_id: frame.tool_use_id,
        tool_is_error: frame.tool_is_error === true
      };
    case 'tool-failed':
      return {
        ...base(frame),
        hook_event_name: 'PostToolUseFailure',
        tool_name: undefined,
        tool_input: undefined,
        tool_use_id: frame.tool_use_id,
        tool_is_error: true
      };
    case 'permission-ask':
      // `permission_prompt` is one of TERMINAL_PROMPT_TYPES, so the shared
      // stuck detection treats this exactly like a Claude permission prompt:
      // restart once, then Michael asks the owner.
      return {
        ...base(frame),
        hook_event_name: 'Notification',
        notification_type: 'permission_prompt',
        message: frame.message ?? 'OpenCode needs your permission.'
      };
    case 'usage': {
      const tokens = frame.tokens ?? {};
      const input = typeof tokens.input === 'number' ? tokens.input : 0;
      const output = typeof tokens.output === 'number' ? tokens.output : 0;
      const cache = tokens.cache ?? {};
      return {
        ...base(frame),
        hook_event_name: 'Status',
        context_window: {
          total_input_tokens: input + output,
          context_window_size:
            typeof frame.context_limit === 'number' && frame.context_limit > 0
              ? frame.context_limit
              : OPENCODE_DEFAULT_CONTEXT_LIMIT
        },
        opencode_usage: {
          cost: typeof frame.cost === 'number' ? frame.cost : 0,
          input,
          output,
          cacheRead: typeof cache.read === 'number' ? cache.read : 0,
          cacheWrite: typeof cache.write === 'number' ? cache.write : 0
        }
      };
    }
    case 'compact':
      return { ...base(frame), hook_event_name: 'SessionStart', source: 'compact' };
    default:
      return null;
  }
}

/** Where the plugin lives: `<agentDir>/.opencode/plugin/hive.js`. */
export function opencodePluginPath(agentDir: string): string {
  return join(agentDir, '.opencode', 'plugin', 'hive.js');
}

/**
 * The hive plugin, as a single JS file. It runs inside `opencode serve`
 * (Bun), so it uses only node builtins plus the `@opencode/plugin` SDK the
 * server resolves — no repo imports, no `node_modules` to install.
 *
 * Failure policy, by design: a HookServer round-trip that times out (4 s)
 * or errors resolves to `{}` — telemetry is dropped, never retried, and a
 * tool gate that cannot be reached FAILS OPEN (the call runs). Failing
 * closed would wedge every OpenCode worker whenever the app restarts; the
 * watcher (opencodeWatcher.ts) is the backstop for the drain, and the
 * permission map in `opencode.json` is the first wall for tools. The one
 * exception is the drain prompt itself: it is only sent when the
 * HookServer answered `decision:'block'`, so a missed answer loses
 * nothing — the watcher re-drains on its next beat.
 */
export const OPENCODE_PLUGIN_SOURCE = `// Hive lifecycle bridge (DontBeMichael, Phase 3).
// Runs inside \`opencode serve\` (OpenCode 2.2.7, Plugin.define API).
// Forwards server events + tool/permission hooks to the app's HookServer on
// HIVE_SOCK, under the same per-start HIVE_HOOK_SEAL the other engines use.
// On a Stop with unread inbox mail the HookServer answers
// {decision:'block', reason} and this plugin re-prompts the session with it;
// when the plugin is down the polling watcher (opencodeWatcher.ts) drains
// instead. Generated by src/main/opencodeBridge.ts — do not edit by hand.
import * as net from "node:net";
import { Plugin } from "@opencode/plugin";

const AGENT_ID = process.env.AGENT_ID || "";
const SOCK = process.env.HIVE_SOCK || "";
const SEAL = process.env.HIVE_HOOK_SEAL || "";
const PORT = process.env.OPENCODE_PORT || "";
const PASSWORD = process.env.OPENCODE_SERVER_PASSWORD || "";
const CONTEXT_LIMIT = Number(process.env.OPENCODE_CONTEXT_LIMIT || "262144") || 262144;
const DIR = process.env.AGENT_DIR || process.cwd();

function postFrame(frame) {
  return new Promise((resolve) => {
    if (!SOCK || !SEAL) return resolve({});
    let done = false;
    const finish = (value) => { if (!done) { done = true; resolve(value); } };
    let sock = null;
    const timer = setTimeout(() => { try { if (sock) sock.destroy(); } catch (e) { /* gone */ } finish({}); }, 4000);
    timer.unref && timer.unref();
    try {
      sock = net.connect(SOCK);
    } catch (e) { clearTimeout(timer); return finish({}); }
    let buf = "";
    sock.on("data", (chunk) => { buf += chunk.toString("utf8"); });
    sock.on("error", () => { clearTimeout(timer); finish({}); });
    sock.on("end", () => { clearTimeout(timer); try { finish(JSON.parse(buf || "{}")); } catch (e) { finish({}); } });
    try { sock.write(JSON.stringify(frame) + "\\n"); } catch (e) { clearTimeout(timer); finish({}); }
  });
}

function post(kind, fields) {
  const frame = { source: "opencode", kind: kind, agent_id: AGENT_ID, hook_token: SEAL, cwd: DIR };
  for (const key of Object.keys(fields || {})) frame[key] = fields[key];
  return postFrame(frame);
}

async function promptSession(sessionId, text) {
  if (!PORT || !PASSWORD || !sessionId || !text) return false;
  try {
    const res = await fetch("http://127.0.0.1:" + PORT + "/api/session/" + encodeURIComponent(sessionId) + "/prompt", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Basic " + Buffer.from("opencode:" + PASSWORD, "utf8").toString("base64")
      },
      body: JSON.stringify({ text: text })
    });
    return res.ok;
  } catch (e) { return false; }
}

export default Plugin.define({
  id: "hive",
  async setup(ctx) {
    const seenSessions = new Set();
    const controller = new AbortController();
    (async () => {
      try {
        for await (const event of ctx.event.subscribe({ signal: controller.signal })) {
          const data = (event && event.data) || {};
          const sessionID = data.sessionID || "";
          if (!sessionID) continue;
          if (event.type === "session.execution.started") {
            if (!seenSessions.has(sessionID)) {
              seenSessions.add(sessionID);
              await post("session-start", { session_id: sessionID });
            }
            await post("prompt-submit", { session_id: sessionID });
          } else if (event.type === "session.execution.succeeded" || event.type === "session.execution.failed") {
            const res = await post("stop", { session_id: sessionID, outcome: event.type === "session.execution.succeeded" ? "succeeded" : "failed" });
            if (res && res.decision === "block" && typeof res.reason === "string" && res.reason) {
              await promptSession(sessionID, res.reason);
            }
          } else if (event.type === "session.usage.updated") {
            await post("usage", { session_id: sessionID, cost: typeof data.cost === "number" ? data.cost : 0, tokens: data.tokens || {}, context_limit: CONTEXT_LIMIT });
          } else if (event.type === "session.compacted") {
            await post("compact", { session_id: sessionID });
          } else if (event.type === "session.tool.failed") {
            await post("tool-failed", { session_id: sessionID, tool_use_id: data.id || "", error: (data.error && data.error.message) || "" });
          }
          // session.tool.called / session.tool.success carry the same input the
          // tool hooks already report; they are not forwarded (no double count).
        }
      } catch (e) { /* subscribe ended (server stopping); the watcher covers drain */ }
    })();
    await ctx.tool.hook("execute.before", async (event) => {
      const res = await post("tool-before", {
        session_id: event.sessionID || "",
        tool: event.tool || "",
        tool_input: event.input || {},
        tool_use_id: event.id || ""
      });
      const out = res && res.hookSpecificOutput;
      if (out && out.permissionDecision === "deny") {
        throw new Error(typeof out.permissionDecisionReason === "string" && out.permissionDecisionReason ? out.permissionDecisionReason : "Denied by the office.");
      }
    });
    await ctx.tool.hook("execute.after", async (event) => {
      await post("tool-after", {
        session_id: event.sessionID || "",
        tool: event.tool || "",
        tool_input: event.input || {},
        tool_use_id: event.id || "",
        tool_is_error: event.status !== "completed"
      });
    });
    await ctx.permission.hook("evaluate", async (event) => {
      if (event.effect === "ask") {
        const resources = event.resources && event.resources.length ? " on " + event.resources.join(", ") : "";
        await post("permission-ask", {
          session_id: event.sessionID || "",
          message: "OpenCode needs your permission to run " + (event.action || "a tool") + resources + "."
        });
      }
    });
    return () => { try { controller.abort(); } catch (e) { /* gone */ } };
  }
});
`;

/**
 * Installs (or refreshes) the hive plugin for one agent. Overwrites on
 * every spawn, like the other generated agent files: a respawn always rides
 * with the current bridge. Returns the path written.
 */
export function installOpencodePlugin(agentDir: string): string {
  const path = opencodePluginPath(agentDir);
  mkdirSync(join(agentDir, '.opencode', 'plugin'), { recursive: true });
  writeFileSync(path, OPENCODE_PLUGIN_SOURCE, 'utf8');
  return path;
}
