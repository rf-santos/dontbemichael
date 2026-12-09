/**
 * OpenCode per-agent configuration (docs/designs/opencode.md).
 *
 * An OpenCode worker is not spawned with CLI flags the way Claude/Codex/
 * Gemini are: it runs as `opencode serve` and reads its identity from files
 * in its agent folder. This module generates those files:
 *
 *   - `AGENTS.md` — the hive protocol pointer, read automatically by OpenCode.
 *   - `hive-protocol.md` — the full injected hive prompt, written by
 *     `hive.ensureAgent()` on every spawn (same text Claude gets via
 *     `--append-system-prompt`).
 *   - `.opencode/agent/<role>.md` — the custom agent: description, mode,
 *     model, and a prompt that loads `hive-protocol.md`.
 *   - `opencode.json` — provider, model, permissions and tools.
 *
 * Pure file generation plus the deterministic per-agent server port; no
 * process is started here (see `opencodeServer.ts`).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  deniedPathsFromPolicy,
  opencodePermissionMap,
  type AgentFolderPolicy,
  type OpencodeVetoScope
} from '../shared/folderAccess';
import type { OpencodeMcpBlock } from './opencodeMcp';

/** Pinned: the Qwen4 adapter previews were evaluated on 2.2.7, and the 2.x
 *  server API is experimental. Do not float this. */
export const OPENCODE_VERSION = '2.2.7';

/** The local Qwen4 model served by vLLM on Ricardo's machine. */
export const OPENCODE_DEFAULT_MODEL = 'local/qwen4-opencode';

/**
 * Claude-Code model ids mapped to their OpenCode equivalents, by family
 * (Phase 6). A member saved with a Claude model — `modelForRole` still
 * returns Claude ids for workers (`claude-sonnet-4-6`, `claude-haiku-4-5-*`)
 * and the god default is `claude-opus-5-5` — must never reach OpenCode
 * verbatim: `claude-sonnet-4-6` is not an OpenCode model ref, and a session
 * create with `{providerID: 'claude', id: 'sonnet-4-6'}` fails.
 *
 * The targets are the newest Anthropic families this build offers in its
 * OpenCode catalog: `anthropic/claude-opus-4-5` (top),
 * `anthropic/claude-sonnet-4-5` (middle), `anthropic/claude-haiku-4-5`
 * (small). The 5.x Claude Code ids (`claude-opus-5-5`, `claude-sonnet-5`,
 * …) have no Anthropic-API equivalent in this build's catalog, so they map
 * DOWN one generation within their tier — a real downgrade, recorded here
 * rather than hidden: a 5.x Opus member becomes Opus 4.5, not Sonnet.
 * `claude-fable-*` has no Anthropic equivalent at all and falls through to
 * the local default. Verified against OpenCode's Anthropic provider docs,
 * which use `anthropic/claude-sonnet-4-5` and `anthropic/claude-haiku-4-5`
 * as model refs (2026-12-09); the Opus 4.5 / Sonnet 4.6 families are
 * Anthropic API models of the same generation.
 */
const CLAUDE_TO_OPENCODE: ReadonlyArray<[RegExp, string]> = [
  [/^claude-opus-/, 'anthropic/claude-opus-4-5'],
  [/^claude-sonnet-/, 'anthropic/claude-sonnet-4-5'],
  [/^claude-haiku-/, 'anthropic/claude-haiku-4-5']
];

/** Providers whose `provider/model` refs OpenCode resolves natively
 *  (built-in providers; API key from the environment). */
const OPENCODE_KNOWN_PROVIDERS = new Set(['local', 'anthropic', 'openai', 'google']);

/**
 * Resolves any model id a member may carry into a valid OpenCode model
 * ref (Phase 6). Claude-Code ids are migrated by family (see
 * `CLAUDE_TO_OPENCODE`); a `provider/model` ref with a known provider
 * passes through unchanged; anything else — a bare unknown id, a
 * `claude-fable-*` id, an unknown provider — falls back to the local
 * Qwen4 default, so an OpenCode spawn can never be handed a model ref
 * the server cannot resolve. The `[1m]`-style variant suffix Claude Code
 * carries (`claude-sonnet-4-6[1m]`) is stripped before matching.
 */
export function resolveOpencodeModel(model: string | undefined): string {
  if (!model) return OPENCODE_DEFAULT_MODEL;
  const bare = model.replace(/\[[^\]]*\]$/, '');
  for (const [re, target] of CLAUDE_TO_OPENCODE) {
    if (re.test(bare)) return target;
  }
  if (bare.startsWith('claude-')) return OPENCODE_DEFAULT_MODEL;
  const slash = bare.indexOf('/');
  if (slash > 0 && OPENCODE_KNOWN_PROVIDERS.has(bare.slice(0, slash))) return bare;
  if (slash <= 0 && bare === 'qwen4-opencode') return OPENCODE_DEFAULT_MODEL;
  return OPENCODE_DEFAULT_MODEL;
}

/** The Qwen4 model's declared context window (see buildOpencodeConfig's
 *  model limit). The bridge reports it as the context size on usage frames,
 *  so the HookServer's context gauge has a real limit for OpenCode agents
 *  (their status comes from usage events, not a Claude status line). */
export const OPENCODE_DEFAULT_CONTEXT_LIMIT = 262144;

/** Splits a `providerID/model` ref (e.g. `local/qwen4-opencode`) into the
 *  `{providerID, id}` shape the serve API's session create takes. A bare id
 *  with no slash reads as the local provider's model. */
export function opencodeModelRef(model: string): { providerID: string; id: string } {
  const slash = model.indexOf('/');
  if (slash <= 0) return { providerID: 'local', id: model };
  return { providerID: model.slice(0, slash), id: model.slice(slash + 1) };
}

/** vLLM's OpenAI-compatible endpoint. The adapter preview was evaluated
 *  with thinking at `xhigh`; that is a property of the vLLM serving config,
 *  not of this file. */
export const OPENCODE_VLLM_BASE_URL = 'http://localhost:8000/v1';

/** `opencode serve` binds 127.0.0.1 only (see `opencodeServeArgs`); ports are
 *  picked deterministically per agent id so two members never collide and a
 *  respawn reuses its own port. Loopback-only is one layer; the other is the
 *  per-start server password set via `OPENCODE_SERVER_PASSWORD` by
 *  `hive.ensureAgent()` / `opencodeServer.startOpencodeServer` (Basic
 *  `opencode:<password>`, verified against live 2.2.7). */
export const OPENCODE_PORT_BASE = 4100;
export const OPENCODE_PORT_SPAN = 100;

export function opencodeServerPort(agentId: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < agentId.length; i++) {
    h ^= agentId.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return OPENCODE_PORT_BASE + (h % OPENCODE_PORT_SPAN);
}

/** Args for the server process: `opencode serve --port <port>
/// --hostname 127.0.0.1`. Returned by `hive.ensureAgent()` as the spawn args
 *  for an OpenCode member, so the PTY runs the server itself. */
export function opencodeServeArgs(port: number): string[] {
  return ['serve', '--port', String(port), '--hostname', '127.0.0.1'];
}

export interface OpencodePermissions {
  edit: 'allow' | 'deny';
  bash: 'allow' | 'deny';
  read: 'allow' | 'deny';
  glob: 'allow' | 'deny';
  grep: 'allow' | 'deny';
  webfetch: 'allow' | 'deny';
  websearch: 'allow' | 'deny';
}

/**
 * The OpenCode permission map for one agent. The single source of truth is
 * `opencodePermissionMap` in `src/shared/folderAccess.ts` (the folder
 * policy's OpenCode translation, Phase 4); this wrapper keeps the
 * Phase 2 import site.
 */
export function opencodePermissions(isResearch: boolean): OpencodePermissions {
  return opencodePermissionMap(isResearch);
}

/** The env var carrying the plugin veto's granted-folder list
 *  (`HIVE_ALLOWED_DIRS`, JSON `{read, write, denied}` — see
 *  `opencodeVetoEnvValue`). The plugin reads it at setup; when it is
 *  absent or unparseable the plugin falls back to the server's cwd and
 *  the agent folder only. */
export const OPENCODE_VETO_ENV_VAR = 'HIVE_ALLOWED_DIRS';

/** Serialises a veto scope for `OPENCODE_VETO_ENV_VAR`. */
export function opencodeVetoEnvValue(scope: OpencodeVetoScope): string {
  return JSON.stringify({ read: scope.read, write: scope.write, denied: scope.denied });
}

export interface OpencodeAgentOptions {
  agentId: string;
  /** The agent's role slug, used for `.opencode/agent/<role>.md`. */
  role: string;
  /** The full injected hive prompt (from `hive.ensureAgent()`). */
  prompt: string;
  model?: string;
  isResearch?: boolean;
  isGod?: boolean;
  /** Override for the local vLLM base URL (tests / a non-default install). */
  providerBaseUrl?: string;
  /** The folder policy for this agent, when known: its deny lists become
   *  the veto paths the Phase 4 plugin enforces. */
  folderPolicy?: AgentFolderPolicy;
  /** The granted-folder list the Phase 4 plugin vetoes against, computed by
   *  `hive.ensureAgent()` from the folder policy and the spawn's folders
   *  (`opencodeVetoScope` in `src/shared/folderAccess.ts`). Recorded in
   *  the generated `opencode.json`'s `_hive` block so the scope is visible
   *  next to the config, and carried to the server as `HIVE_ALLOWED_DIRS`. */
  vetoScope?: OpencodeVetoScope;
  /** Phase 7: absolute path of the agent's `.opencode/skills/` dir (set by
   *  `generateOpencodeAgentFiles` from `dir`). When set, the config names
   *  it in its `skills` array so the server discovers the bundled skills
   *  there — it does NOT discover them from the config dir on its own. */
  skillsDir?: string;
  /** Phase 9: the agent's MCP servers (opencodeMcp.opencodeMcpBlock) — the
   *  app's own servers and granted owner-added MCP integrations only; a
   *  Claude-account connector is never in it. Omitted when empty, so an
   *  agent with no server gets no `mcp` key at all. */
  mcp?: OpencodeMcpBlock;
}

/**
 * The `opencode.json` object for one agent. Mirrors the config used for the
 * Qwen4 adapter preview evaluation: local OpenAI-compatible provider,
 * `local/qwen4-opencode`, `websearch`/`task`/`question` tools off.
 */
export function buildOpencodeConfig(opts: OpencodeAgentOptions): Record<string, unknown> {
  // Phase 6: a member saved with a Claude model id must never reach the
  // server verbatim — resolve it to an OpenCode ref first. The local
  // provider block below is always emitted: it defines the office's local
  // vLLM provider, and OpenCode ignores an unused provider block, so a
  // cloud-model agent is unaffected by its presence. Cloud providers
  // (anthropic/openai/google) need no custom block — OpenCode resolves
  // them natively, key from the environment.
  const model = resolveOpencodeModel(opts.model);
  const baseURL = opts.providerBaseUrl ?? OPENCODE_VLLM_BASE_URL;
  // Phase 7: the bundled-skills source dir, when the caller knows it.
  // Forward slashes even on Windows: OpenCode reads the path as a URL-ish
  // file path, and a backslash-joined entry is not a source root there.
  const skills = opts.skillsDir ? [opts.skillsDir.split('\\').join('/')] : undefined;
  return {
    $schema: 'https://opencode.ai/config.json',
    provider: {
      local: {
        npm: '@ai-sdk/openai-compatible',
        name: 'Qwen4 (vLLM)',
        // Dummy placeholder, not a real credential: the OpenAI-compatible SDK
        // requires an apiKey value even for a local endpoint with no auth
        // (spike, 2026-12-08). vLLM ignores it.
        options: { baseURL, timeout: 600000, apiKey: 'local-no-key' },
        models: {
          // Limits from the adapter preview evaluation: 256k context, up to
          // 64k output tokens per call.
          'qwen4-opencode': {
            name: 'Qwen4-35B-A3B-opencode-adapted',
            limit: { context: 262144, output: 65536 }
          }
        }
      }
    },
    model,
    agent: {
      [opts.role]: {
        mode: 'primary',
        model,
        prompt: '{file:./hive-protocol.md}',
        permission: opencodePermissions(!!opts.isResearch)
      }
    },
    tools: { websearch: false, task: false, question: false },
    // Phase 9: the agent's MCP servers (opencodeMcp.ts), when it has any.
    // Omitted when empty: an agent with no server gets no `mcp` key, and
    // OpenCode connects only the servers named here.
    ...(opts.mcp && Object.keys(opts.mcp).length > 0 ? { mcp: opts.mcp } : {}),
    // Phase 7: without this the server never sees the agent folder's
    // skills (it discovers skills from its cwd upward, not from the
    // config dir). Omitted when the caller has no skills dir, so a
    // hand-built config without skills stays exactly as before.
    ...(skills ? { skills } : {})
  };
}

/**
 * The absolute paths this agent must never touch, derived from its folder
 * policy (Claude sandbox deny lists + permission deny rules, which name
 * absolute folders). OpenCode has no per-path permission in `opencode.json`,
 * so this list is carried for the Phase 4 veto plugin — as the plugin's
 * shell-text denylist (`HIVE_ALLOWED_DIRS`'s `denied`, alongside the
 * allowlist in `opencodeVetoScope`) — and recorded in the generated
 * `opencode.json`'s `_hive` block so the gap is visible, not silent.
 *
 * NOTE: the `_hive` block is app metadata, not an OpenCode field — OpenCode
 * ignores unknown top-level keys.
 *
 * Single source of truth: `deniedPathsFromPolicy` in
 * `src/shared/folderAccess.ts`.
 */
export function opencodeDeniedPaths(policy: AgentFolderPolicy | undefined): string[] {
  return deniedPathsFromPolicy(policy);
}

function agentFileText(opts: OpencodeAgentOptions): string {
  // Phase 6: the agent file carries the resolved model, not a raw Claude id.
  const model = resolveOpencodeModel(opts.model);
  return [
    '---',
    `description: ${opts.role} — hive team member (DontBeMichael office)`,
    'mode: primary',
    `model: ${model}`,
    '---',
    '',
    'You are a member of a small-business office run by the DontBeMichael hive.',
    'Your full protocol — identity, house rules, folder boundaries, how to read',
    'your inbox and where to write your replies — is in `hive-protocol.md` in',
    'this folder. Follow it exactly; it is the same protocol Claude Code',
    'members receive as a system prompt.',
    ''
  ].join('\n');
}

function agentsMdText(opts: OpencodeAgentOptions): string {
  return [
    '# Hive protocol',
    '',
    `You are ${opts.role} in a DontBeMichael office. Your full protocol is in`,
    '`hive-protocol.md` in this folder: identity, house rules, folder',
    'boundaries, inbox/outbox, memory. Read it at the start of every session',
    'and follow it exactly.',
    ''
  ].join('\n');
}

/**
 * Writes the four OpenCode files for one agent into its agent folder and
 * returns their paths. Overwrites on every spawn, like `identity.md`: a
 * respawn always rides with the current protocol and config.
 */
export function generateOpencodeAgentFiles(dir: string, opts: OpencodeAgentOptions): string[] {
  const config = buildOpencodeConfig({ ...opts, skillsDir: join(dir, '.opencode', 'skills') });
  const denied = opencodeDeniedPaths(opts.folderPolicy);
  const withHive = { ...config, _hive: { agentId: opts.agentId, deniedPaths: denied, ...(opts.vetoScope ? { allowedDirs: opts.vetoScope } : {}) } };
  const agentDir = join(dir, '.opencode', 'agent');
  mkdirSync(agentDir, { recursive: true });
  const files: Array<[string, string]> = [
    [join(dir, 'AGENTS.md'), agentsMdText(opts)],
    [join(dir, 'hive-protocol.md'), opts.prompt],
    [join(agentDir, `${opts.role}.md`), agentFileText(opts)],
    [join(dir, 'opencode.json'), `${JSON.stringify(withHive, null, 2)}\n`]
  ];
  for (const [path, text] of files) writeFileSync(path, text, 'utf8');
  return files.map(([path]) => path);
}

/** The generated `opencode.json` for one agent folder. */
export function opencodeJsonPath(dir: string): string {
  return join(dir, 'opencode.json');
}

/**
 * Phase 9: merges an MCP block into an already-generated `opencode.json`
 * (written by `generateOpencodeAgentFiles` during `ensureAgent`). The spawn
 * flow calls this AFTER granting the agent's per-spawn broker token — the
 * token cannot ride in through `generateOpencodeAgentFiles`, which runs
 * before the grant, exactly as Claude's `--mcp-config` file is written
 * after `ensureAgent` in the same flow. Every other key is preserved
 * byte-for-byte in meaning (the file is rewritten in the same 2-space
 * shape); an empty block removes the `mcp` key. Returns false when the
 * file is missing or unparsable — the spawn must not start on a config it
 * could not write — and never throws.
 */
export function mergeOpencodeMcp(dir: string, block: OpencodeMcpBlock): boolean {
  const file = opencodeJsonPath(dir);
  if (!existsSync(file)) return false;
  let parsed: Record<string, unknown>;
  try {
    parsed = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>;
  } catch {
    return false;
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return false;
  if (Object.keys(block).length > 0) parsed.mcp = block;
  else delete parsed.mcp;
  try {
    writeFileSync(file, `${JSON.stringify(parsed, null, 2)}\n`, 'utf8');
  } catch {
    return false;
  }
  return true;
}
