/**
 * OpenCode MCP servers for one agent (Phase 9, docs/designs/opencode.md).
 *
 * Claude connectors are lost on OpenCode: the list of the Claude account's
 * connectors (HubSpot, Google Drive, Gmail, QuickBooks, ...) is read from
 * Claude itself, and the app holds no credential for them — their OAuth lives
 * in the Claude account, so there is no header value to put in an
 * `opencode.json` `mcp` entry. They are NEVER emitted here, whatever the
 * agent was granted on Claude. An OpenCode agent that needs one of those
 * services must use the app's own integration for it (a REST integration
 * through the broker, or an owner-added MCP integration below) or ask
 * Michael; mail connectors are never offered on either engine, mail goes
 * only through the app's own mailboxes (shared/claudeConnectors.ts).
 *
 * What DOES reach an OpenCode agent is the app's own MCP servers, as the
 * `mcp` block of its `opencode.json` (probed live on 2.2.7, see
 * docs/opencode-phase9-evidence.md §1: the server connects `local` and
 * `remote` entries eagerly at startup and offers their tools to the model):
 *
 *   - `md-mail`, `md-integrations`, `md-git`, `md-whatsapp` — the same
 *     bundled stdio servers Claude gets through `--mcp-config`, the same
 *     command (`node` + the bundled script) and the same per-spawn broker
 *     token in their environment. The broker checks every call against the
 *     agent's capabilities, exactly as it does for Claude.
 *   - `md-mcp-<id>` — an owner-added MCP integration (kind 'mcp') granted to
 *     this agent: a `remote` entry at the broker's `/mcp/<id>`, the broker
 *     adding the real token, with this agent's per-spawn token as the
 *     `Authorization` header. This is the `{"type": "remote", "url": ...,
 *     "headers": {...}}` shape of the Phase 9 plan.
 *
 * The block is an ALLOWLIST, built only from the agent's capabilities and
 * integration grants: a server the agent was not given is absent, never
 * deny-listed — OpenCode has no MCP deny rules, absence is the whole
 * enforcement. The owner's own servers (serena, plugin servers) are never
 * in it either. An agent with no server gets no `mcp` key at all.
 *
 * Pure: no fs, no electron. The spawn flow (src/main/index.ts) supplies the
 * broker URL/token and the script paths and merges the block into the
 * generated `opencode.json` (opencodeConfig.mergeOpencodeMcp).
 */
import {
  APP_MCP_SERVER,
  GIT_MCP_SERVER,
  INTEGRATIONS_MCP_SERVER,
  WHATSAPP_MCP_SERVER
} from '../shared/claudeConnectors';
import { mcpServerName } from '../shared/integrations';

/** A `local` MCP server in `opencode.json`: spawned by the server as a
 *  stdio child. `command` is the argv, `environment` its env. */
export interface OpencodeMcpLocalServer {
  type: 'local';
  command: string[];
  environment?: Record<string, string>;
  enabled?: boolean;
}

/** A `remote` MCP server in `opencode.json`: Streamable HTTP, headers sent
 *  on every request. */
export interface OpencodeMcpRemoteServer {
  type: 'remote';
  url: string;
  headers?: Record<string, string>;
  enabled?: boolean;
}

export type OpencodeMcpServer = OpencodeMcpLocalServer | OpencodeMcpRemoteServer;

/** The `mcp` block of one agent's `opencode.json`, by server name. */
export type OpencodeMcpBlock = Record<string, OpencodeMcpServer>;

/** Everything the spawn flow knows that the pure builder needs. */
export interface OpencodeMcpInputs {
  /** The broker's base URL (integrationBroker.url(), loopback only). */
  brokerUrl: string;
  /** This spawn's broker token (integrationBroker.grant, revoked on
   *  teardown). Never a stored secret: minted per spawn, per agent. */
  brokerToken: string;
  /** The node binary for the bundled stdio servers (hive.nodeCommand()). */
  nodeCommand: string;
  /** Absolute paths of the bundled MCP server scripts. */
  scripts: { mail: string; integrations: string; git: string; whatsapp: string };
  /** The same capability predicates the Claude spawn uses. */
  wantsMail: boolean;
  wantsIntegrations: boolean;
  wantsGit: boolean;
  wantsWhatsApp: boolean;
  /** Owner-added MCP integrations (kind 'mcp') granted to this agent
   *  (mcpIntegrationsFor, sorted). */
  mcpIntegrationIds: string[];
}

/** The grant inputs the restart sig is built from: the same four
 *  capability predicates and owner-added MCP ids the block builder takes,
 *  without the broker URL/token (the token is minted per spawn, so it can
 *  never be part of a "would start differently" comparison). */
export interface OpencodeMcpGrantInputs {
  wantsMail: boolean;
  wantsIntegrations: boolean;
  wantsGit: boolean;
  wantsWhatsApp: boolean;
  mcpIntegrationIds: string[];
}

/**
 * The restart sig for an OpenCode agent's MCP grants (Phase 10): what the
 * agent would start with, as one comparable string. The spawn flow records
 * it next to Claude's `connectorPlans` sig, and the same config watcher
 * asks for a restart when it changes — grants apply on next respawn, so a
 * grant change after spawn needs the same "restart to apply" card Claude
 * gets (docs/designs/claude-connectors.md D2). Pure.
 */
export function opencodeMcpGrantSig(inputs: OpencodeMcpGrantInputs): string {
  const flags = [
    inputs.wantsMail ? 'mail' : '',
    inputs.wantsIntegrations ? 'integrations' : '',
    inputs.wantsGit ? 'git' : '',
    inputs.wantsWhatsApp ? 'whatsapp' : ''
  ].filter(Boolean).join(',');
  const mcp = [...inputs.mcpIntegrationIds].filter(Boolean).sort().join(',');
  return `${flags}#${mcp}`;
}

/**
 * The `mcp` block for one OpenCode agent. Fails closed: a local server
 * without its script path, or any entry without a broker URL/token, is
 * skipped, never emitted half-built. An agent given nothing gets `{}`.
 */
export function opencodeMcpBlock(inputs: OpencodeMcpInputs): OpencodeMcpBlock {
  const block: OpencodeMcpBlock = {};
  const { brokerUrl, brokerToken, nodeCommand } = inputs;
  if (!brokerUrl || !brokerToken || !nodeCommand) return block;
  const env = { MD_BROKER_URL: brokerUrl, MD_BROKER_TOKEN: brokerToken };
  const local = (script: string): OpencodeMcpLocalServer | null =>
    script ? { type: 'local', command: [nodeCommand, script], environment: env, enabled: true } : null;
  const addLocal = (name: string, script: string, wanted: boolean): void => {
    if (!wanted) return;
    const server = local(script);
    if (server) block[name] = server;
  };
  addLocal(APP_MCP_SERVER, inputs.scripts.mail, inputs.wantsMail);
  addLocal(INTEGRATIONS_MCP_SERVER, inputs.scripts.integrations, inputs.wantsIntegrations);
  addLocal(GIT_MCP_SERVER, inputs.scripts.git, inputs.wantsGit);
  addLocal(WHATSAPP_MCP_SERVER, inputs.scripts.whatsapp, inputs.wantsWhatsApp);
  for (const id of inputs.mcpIntegrationIds) {
    if (!id) continue;
    // The broker proxies the owner's server and adds its token; this
    // agent's per-spawn token is what the server sends as the header.
    block[mcpServerName(id)] = {
      type: 'remote',
      url: `${brokerUrl}/mcp/${id}`,
      headers: { Authorization: `Bearer ${brokerToken}` },
      enabled: true
    };
  }
  return block;
}
