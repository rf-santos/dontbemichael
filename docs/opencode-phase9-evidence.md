# OpenCode Phase 9 evidence — connectors/MCP (2026-12-09)

Phase 9 of the DontBeMichael → OpenCode adaptation (design:
`docs/designs/opencode.md`). The plan said to probe what the real server
actually does with an `mcp` block in `opencode.json` before finalising the
shape — and the probe settled the shape, the failure mode and one hole that
turned out not to be a hole, so §1 is written from the probe, not the plan.

## 1. What the real 2.2.7 server actually does with an `mcp` block — probed live

Setup: real `opencode serve` 2.2.7 (binary re-used from the Phase 8
`/tmp/oc8/opencode`, `opencode v2.2.7`), the repo's stub provider
(`scripts/opencode-stub-provider.mjs`, canned "pong from stub", NOT a real
model), server cwd = a working folder, `OPENCODE_CONFIG_DIR` = an agent
folder. Probe harness `/tmp/oc9/run-probe.cjs` (round 1) and
`/tmp/oc9/run-probe2.cjs` (round 2, full request-body dump); the probe MCP
server is `/tmp/oc9/mcp-stdio-server.cjs` (minimal stdio MCP: `initialize`
+ `tools/list` with one tool, `probe_echo`, logging every line).

The `opencode.json` under test carried:

```json
"mcp": {
  "probe-local": { "type": "local", "command": ["node", "/tmp/oc9/mcp-stdio-server.cjs"],
                   "environment": { "PROBE_LOG": "/tmp/oc9/mcp-local.log" }, "enabled": true },
  "probe-dead":  { "type": "remote", "url": "http://127.0.0.1:9/mcp",
                   "headers": { "Authorization": "Bearer probe-dead-token" }, "enabled": true },
  "probe-fake":  { "type": "remote", "url": "http://127.0.0.1:8899/mcp",
                   "headers": { "Authorization": "Bearer probe-fake-token" }, "enabled": true }
}
```

plus a `.mcp.json` planted in the server's cwd naming a fourth server,
`probe-planted` (Claude-format `mcpServers`, tried both with and without
`"type": "stdio"` on the entry, round 1 and round 2).

### 1a. The server reads the block, normalises it, and connects eagerly

`GET /api/config` → 200, echoing the resolved config with the block
normalised to `mcp.servers` (each entry gaining `"disabled": false`) and
the `Authorization` headers redacted (`"Bearer <redacted>"` — the API does
not leak them). The local server was spawned at serve start (before any
session): `initialize` arrived with
`clientInfo: {name: "opencode", version: "2.2.7"}`,
`protocolVersion: "2025-11-25"`, then `notifications/initialized`, then
`tools/list`, answered with the one tool. The remote fake received an
`initialize` POST at `http://127.0.0.1:8899/mcp` with the `Bearer` header
and `accept: application/json, text/event-stream`, also at serve start —
remote servers connect eagerly too, not lazily at first tool use.

### 1b. A dead or failing remote server breaks nothing

`probe-dead` points at a closed port (connection refused) and `probe-fake`
answers 404 to `initialize`. Neither stopped the server starting
(`GET /api/info` 200), nor the session create (200,
`ses_da4accc73ffeQ0WYBpIWfYJxrT`), nor the prompt (200, outcome
`"succeeded"`, reply "pong from stub"). The serve log is silent about MCP
entirely (2 lines total, just the listen line) — a failing remote server
fails silently, with no log line and no session error. Consequence: a bad
remote entry is invisible except through the missing tools, so the app
must not emit one it has not checked (the builder fails closed, §2, and
the broker is loopback, so a "remote" entry here can only fail by the
broker being down, in which case the spawn's own grant would already have
failed).

### 1c. The model is offered the MCP tools — as Code Mode tools

The stub's full request body (round 2, `/tmp/oc9/stub-bodies.log`) shows
the system prompt offering the server's tool:

```
- probe-local (1 tool)
  - tools["probe-local"].probe_echo(): Promise<unknown> // probe tool
```

MCP tools are Code Mode tools: callable only as JavaScript inside the
`execute` tool, never as a direct tool call. Two consequences. First, the
Phase 4 plugin veto cannot gate MCP calls by tool id — it sees them only
as `execute` code, which its shell-text scan does not judge as a tool
call; the allowlist-by-construction (§2) is the enforcement for MCP, plus
the broker's per-call capability checks for the app's own servers. Second,
the `opencode` tool group also offers `list_mcp_resources` /
`read_mcp_resource` ("omit [server] to list every server") — bounded to
the configured servers, i.e. to the allowlist.

### 1d. A `.mcp.json` in the server's cwd is NOT loaded in serve mode

The planted server was never spawned — no log file in either round, with
or without `"type": "stdio"` — and `GET /api/mcp` → 200
`{"location": {"directory": "<work>"}, "data": []}` in all three serves
(with the block, without it, and round 2). The `opencode.json` `mcp`
block is the operative source in `serve` mode with `OPENCODE_CONFIG_DIR`
set; a project `.mcp.json` the agent writes in its own working folder
does not add servers, so it is not a way around the allowlist. Limit:
only the Claude-format file in the cwd was tried — other filenames or a
config-dir location were not exhausted, and the endpoint's `data` shape
was not reverse-engineered further. If a later OpenCode version loads
project MCP files, the allowlist needs revisiting.

### 1e. What was NOT probed

A real model calling an MCP tool end to end: the stub replies "pong"
without calling tools, so `tools/call` reaching the local server, and the
broker authorising a real md-mail call from an OpenCode agent, are
unproven here. The handshake (`initialize` + `tools/list`) and the tool
offer in the system prompt are proven; the call path is the same broker
the Claude path already exercises per call. No real MCP server, no real
connector (HubSpot, Google Drive, QuickBooks) and no real model were
involved anywhere in this phase.

## 2. What shipped

**`src/main/opencodeMcp.ts` (new, pure)** — `opencodeMcpBlock(inputs)`:
- `md-mail`, `md-integrations`, `md-git`, `md-whatsapp` as `local`
  entries: `{type: 'local', command: [node, <bundled script>],
  environment: {MD_BROKER_URL, MD_BROKER_TOKEN}, enabled: true}` — the
  same bundled stdio servers Claude gets through `--mcp-config`, the same
  command and the same per-spawn broker token. The broker checks every
  call against the agent's capabilities, exactly as for Claude.
- Owner-added MCP integrations (kind `'mcp'`) granted to the agent as
  `remote` entries: `{type: 'remote', url: <broker>/mcp/<id>, headers:
  {Authorization: Bearer <per-spawn token>}, enabled: true}` — the
  `{"type": "remote", "url": "...", "headers": {...}}` shape of the Phase
  9 plan. The broker proxies the owner's server and adds its real token.
- Fails closed: no broker URL/token/node, or a missing script path, and
  that entry is skipped, never emitted half-built. An agent given nothing
  gets `{}`.

**`src/main/opencodeConfig.ts`** — `OpencodeAgentOptions.mcp`, emitted by
`buildOpencodeConfig` only when non-empty (an agent with no servers gets
no `mcp` key at all), and `mergeOpencodeMcp(dir, block)`: rewrites only
the `mcp` key of an already-generated `opencode.json`, preserving every
other key, removing the key for an empty block, returning false (never
throwing) when the file is missing or unparsable.

**`src/main/index.ts`** — the spawn flow, next to the Claude `--mcp-config`
block and with the same capability predicates (`hasMailTools`,
`hasIntegrationTools`, `mcpIntegrationsFor`, `wantsLocalGit`,
`hasWhatsAppTools`, `SHOW_MAILBOXES`/`SHOW_WHATSAPP`): for an OpenCode
agent it grants the per-spawn broker token (`integrationBroker.grant`,
revoked in teardown with the rest of the PTY's grants) and merges the
block into the agent's `opencode.json`. The grant happens after
`ensureAgent` wrote the config, exactly as Claude's file is written
after `ensureAgent`. A failed merge logs and starts the agent without its
servers rather than refusing the spawn.

**`src/shared/agentProvider.ts`** — new `isOpenCodeProvider`.

**`src/renderer/src/components/ResearchPrivacySettings.tsx`** — the
`uncovered` list (members whose web tools the app does not fence) now
excludes OpenCode members as well as Claude ones; the copy
(`otherEnginesTip`) now says the app can fence in Claude and OpenCode
agents only. `ClaudeConnectorsSettings.tsx` and
`src/shared/claudeConnectors.ts` are untouched (verified: neither mentions
`opencode`).

**Deliberately NOT changed, with reasons:**
- `src/main/mail.ts`, `src/main/integrations.ts`, `src/main/integrationBroker.ts`
  — engine-agnostic already; the same broker, the same per-call gates.
  No credential handling was rewritten: the OpenCode agent receives the
  same credentials via MCP (the broker token in its `mcp` block) and REST
  (through `md-integrations`), not via a Claude connector.
- The Phase 4 plugin veto — MCP calls arrive as `execute` code (§1c),
  not as a distinct tool id, so there is no tool-id gate to add; the
  allowlist is by construction.
- `src/main/trustLayer.ts` — no engine branch exists there at all, and
  none was added (§4).

## 3. The allowlist decision (per agent, recorded)

| Server | Reaches an OpenCode agent? | Condition |
|---|---|---|
| `md-mail` (app's own mail) | Yes | Capabilities include email (`hasMailTools`) and `SHOW_MAILBOXES` |
| `md-integrations` (app's REST integrations) | Yes | Agent has a non-MCP REST integration grant (`hasIntegrationTools`) |
| `md-git` (app's local git) | Yes | Agent holds local-git repos (`wantsLocalGit`) |
| `md-whatsapp` (app's WhatsApp) | Yes | Capabilities include WhatsApp (`hasWhatsAppTools`) and `SHOW_WHATSAPP` |
| `md-mcp-<id>` (owner-added MCP integration) | Yes | Granted, enabled, token saved when needed (`mcpIntegrationsFor`) |
| Claude-account connectors (HubSpot, Google Drive, Gmail, QuickBooks, …) | **No, for every agent** | The app holds no credential for them: their OAuth lives in the Claude account, so there is no header value to put in an `mcp` entry. An agent granted one on Claude gets nothing for it on OpenCode. |
| Mail connectors (Gmail, Outlook, …) | **No, on either engine** | Mail goes only through the app's own mailboxes (unchanged Claude rule). |
| Owner's own servers (`serena`, plugin servers) | **No, for every agent** | Never offered, as on Claude. |

Enforcement is absence, not denial: OpenCode has no MCP deny rules, so a
server not in the `mcp` block simply does not exist for that agent. The
builder's only inputs are the capability predicates and the granted
integration ids — the Claude connector list is not an input at all (pinned
in `test/opencode-mcp.test.cjs`: the module imports only the four server
NAME constants from `claudeConnectors.ts`).

One difference from Claude, recorded not hidden: on Claude the broker
token lives in a `0600` file in the app's private dir, out of the agent's
reach; on OpenCode it lives in the agent's own `opencode.json`, in the
token's environment, so the agent itself can read it. The token is
per-agent, minted per spawn and revoked on teardown, and the broker
resolves the agent from it and enforces that agent's capabilities on
every call — holding its own token gains the agent nothing its MCP tools
would not already be allowed. The agent folder is walled from siblings
by the member wall, so one agent cannot read another's.

## 4. Research gating

- **Web tools:** the Phase 4 permission map already allows `webfetch` /
  `websearch` only for Research (`opencodePermissionMap`); pinned again
  in the new tests through the generated config (Research allow/allow,
  a member deny/deny). Research stays the only agent with net on OpenCode.
- **Trust layer:** `src/main/trustLayer.ts` contains no provider or engine
  branch — inbound/outbound checks run for Research on any engine, and
  `hive.setTrustLayer` is wired once, not per engine. One property to
  know: the layer's judge always runs on Claude (`index.ts`: "Always
  Claude, whatever engine the office runs on"), so on a machine with no
  Claude CLI at all the checks fail closed and Research traffic is held
  (nothing goes out unchecked). That is the pre-existing design, not a
  Phase 9 change.
- **Screen:** `ResearchPrivacySettings.tsx` keeps its shape (the
  `otherEngines` call is unchanged); OpenCode members no longer appear in
  the uncovered list, because their web tools are fenced by `opencode.json`.

## 5. Unit tests

New `test/opencode-mcp.test.cjs` (12 tests, plain node:test) + the
`otherEnginesTip` copy change covered by the existing
`research-privacy-settings` file (its no-dash test still passes):
- Empty grants → `{}`; md-mail local entry exact command/env; all four
  app servers only when wanted; remote `md-mcp-<id>` entries with the
  broker URL and Bearer header; fail-closed cases (no token, no URL, no
  node, missing script, empty id).
- `buildOpencodeConfig` carries `mcp` only when non-empty; the
  `mergeOpencodeMcp` round-trip on a real generated config (other keys
  intact, empty block removes the key, missing dir and corrupt file
  return false).
- Research gating through the generated config; the connector-list
  exclusion pin; the spawn-flow pin (grant + merge, Claude branch
  unchanged); the `isOpenCodeProvider` / uncovered-filter pin; the
  trust-layer no-engine-branch pin.

Targeted runs: the new file + the affected files (opencode ×7,
opencode-setup-ipc, opencode-memory, research-privacy-settings,
folder-access) **127/127 pass**. `npm run typecheck` green (node + web).

Full suite (2026-12-09, `npm test`, log `/tmp/oc9/full-test.log`):
**4562 pass, 19 fail** — and every one of the 19 is the known baseline,
triaged by name against the Phase 8 run, none in code this phase touches:
15 environmental (9 local-git shim, 2 dock-scroll headless timeouts,
1 deep-path "too-long" that Linux allows, 1 memory-index write, 1
secrets-file write, 1 timed-out PATH capture), 1 case-study screen
(passes under `ELECTRON_DISABLE_SANDBOX=1 xvfb-run` per the baseline),
and the 3 pre-existing Phase 5 regressions, left alone for Phase 11 as
instructed (2 no-dashes failures from the Phase 5 onboarding blurb —
"runs your own model — local on this computer, or in the cloud —", and
the stale `ClaudeAccountChoice` source pin in `add-business.test.cjs`).
The 12 new tests all pass in the full run. Phase 9 made nothing worse.

## 6. Still unverified

- A real model calling an MCP tool end to end on OpenCode (the stub
  cannot call tools): `tools/call` reaching `md-mail`, and the broker
  authorising it from an OpenCode agent, need a real model on Ricardo's
  machine. The connect handshake and the tool offer are proven (§1a, §1c).
- A real MCP integration (owner-added, kind `'mcp'`) through the broker
  from an OpenCode agent — same gap, same reason (no real upstream here).
- A real Claude-account connector's absence on OpenCode is by design
  (§3); what an OpenCode agent does when a task needs HubSpot or
  QuickBooks — use the app's integration or ask Michael — is a house-rule
  matter (the connector lookup rule still names the Claude account; a
  Phase 10 UI pass may need to say "on OpenCode, ask for the app's
  integration instead").
- MCP grant changes for an OpenCode agent take effect on its next respawn
  only: there is no restart-needed card for them yet (the `connectorPlans`
  tracker covers Claude connector starts; the OpenCode block is not in
  its signature). The respawn itself re-grants and re-merges, so nothing
  is stuck — the owner is just not told.
- The planted-`.mcp.json` result covers only the Claude-format file in
  the server's cwd (§1d); other filenames/locations were not exhausted.
- macOS/Windows paths for the bundled MCP scripts (the spawn flow uses
  the same script-path helpers as Claude, so this is shared, not new).
