# OpenCode engine — design decisions (Phase 0)

Date: 2026-12-08. Branch: `opencode`. Base: upstream `main` at
`6de1c45eaa3afe1a9aced99ff2e116546306cc30`.

This document records the decisions for adapting DontBeMichael to run on
OpenCode instead of Claude Code. It is the gate for Phase 0: no code was
written before these were fixed.

## Decisions

1. **Mode: `opencode serve` per agent.** One server per team member, bound to
   `127.0.0.1` only, on its own port (deterministic per agent id, see
   `src/main/opencodeConfig.ts` `opencodeServerPort`). The app drives the
   agent over HTTP (`opencodeServer.ts`: session create / prompt / events /
   interrupt) instead of driving an interactive PTY. PTY is a spike-only
   fallback, never the architecture: `opencode run` is one-shot and a
   permission prompt without pre-configured permissions ends the turn.
   OpenCode 2.2.7's server API is treated as experimental and version-pinned;
   do not upgrade mid-project. **Auth (verified against live 2.2.7,
   2026-12-08):** every `/api/*` route needs HTTP Basic
   `opencode:<password>` (Bearer does not work); there is no JSON health
   endpoint — liveness is `GET /api/info`. The app sets a fresh per-start
   password via `OPENCODE_SERVER_PASSWORD` (with it set, the server prints
   no generated password and accepts that value) and holds it in memory
   only. The password changes on every start by design.
2. **Scope: OpenCode is the main engine for new businesses; Claude stays
   available, not deleted.** `BUILD_ENGINES` is `['claude', 'opencode']`.
   OpenCode was workers-only in v1 (see 5): Michael still runs on Claude
   until the lifecycle bridge lands — Phase 3 landed it, so OpenCode now
   receives inbox mail too (the drain goes over HTTP, never by typing into
   the serve PTY).
3. **Michael's model: local Qwen4 via vLLM, `local/qwen4-opencode`, with the
   `xhigh` adapter where applicable.** The vLLM provider is
   `http://localhost:8000/v1` (see `src/main/opencodeConfig.ts`). The adapter
   is the published preview `harness-hub/Qwen4-35B-A3B-opencode-adapted-xhigh-preview`
   (LoRA, not a merged model); it is only valid at `xhigh` effort — do not
   use it at `low`/`high`/off, and do not assume a precision gain (the
   preview shows token savings, no statistically significant accuracy change).
4. **Platform: Mac first, Windows later.** OpenCode has no per-directory
   sandbox, so folder safety on Mac loses the layer Claude Code's sandbox
   gave; on Windows the shell was already unwalled. Folder policy is
   translated into OpenCode permissions plus a veto list
   (`opencodeDeniedPaths`); a plugin veto is Phase 4. **Compaction caveat
   (spike, 2026-12-08):** a model whose declared context window is too
   small triggers immediate auto-compaction, and a model that cannot write
   a template-matching compaction summary fails the whole turn. With the
   real Qwen4 (256k context) this should not occur; with a stub or a
   small-context model, `"compaction": {"auto": false}` in `opencode.json`
   is the documented workaround.

   **Known regression, Phase 4 (2026-12-09, see
   `docs/opencode-phase4-evidence.md`): on Mac the Claude Code sandbox
   second layer is lost.** Claude's `sandbox.filesystem` held an agent's
   shell commands to its folders even when a hook or a permission rule
   missed — OpenCode has no equivalent, so the plugin veto
   (`src/main/opencodeBridge.ts`, `tool.execute.before`) is the ONLY
   enforcement for an OpenCode agent's file tools and shell, and it is
   not airtight in two places, both documented, not hidden:
   - File tools are judged exactly (the absolute path, as asked and as
     the file it really is — symlinks resolved), so a read/edit/write
     outside the agent's own folders is refused even when the HookServer
     is down. That half is airtight.
   - A shell command is judged by its TEXT (`opencodeShellVetoDecision`):
     a command naming a denied folder is refused, but a path held in a
     variable, built by string concatenation, or reached after a `cd`
     is invisible to the scan, and a shell write into a folder that is
     read-allowed but write-denied (the app's locked folders) is not
     caught either. The HookServer's `folderCheck` does not judge Bash
     on non-Windows (the Windows-only `windowsShellWall` is the same
     text scan). A malicious or confused model with shell access can
     still walk out of its folders on Mac; the veto narrows that gap
     the way the Windows wall always did, it does not close it.
   The other layers still apply: the `opencode.json` permission map
   (web denied except Research), the HookServer's `folderCheck` when
   reachable (credential files, member/research walls, the real path),
   and the breaker. Ricardo should keep Michael on Claude until a
   real-model run on his machine or a Mac has exercised the veto
   against a model that actually tries to leave its folders.
   **Spawn note (probed live, Phase 4):** `opencode serve` reads its
   config only from its working directory and its config directory, and
   the PTY runs it with cwd = the member's working folder — so the
   spawn sets `OPENCODE_CONFIG_DIR` to the agent folder, without which
   the agent file, the role's permission map and the hive plugin never
   load (`Agent not found: "Sales"` on every turn). `serve` takes no
   directory argument; the directory-before-subcommand form does not
   apply to `serve` either.
   **Plugin discovery (probed live, Phase 4 — the expensive one):** with
   `OPENCODE_CONFIG_DIR` set, 2.2.7 loads plugins from
   `<configDir>/plugin/` (the GLOBAL layout) and does NOT load
   `<configDir>/.opencode/plugin/` (the project layout, which only
   applies under the working directory). The agent file, by contrast,
   DOES load from `.opencode/agent/` under the config dir. Installing
   at `.opencode/plugin/` fails silently — no error, no frames, no veto
   — so the installer writes `<agentDir>/plugin/hive.js` and removes a
   stale `.opencode/plugin/hive.js` (see
   `docs/opencode-phase4-evidence.md` §1 for the bisect). **Live tool
   facts (same probe):** the shell tool's id is `shell` (`bash` is only
   the permission-map key); file tools take `path`, not `filePath`
   (edit/read/write/glob/grep); and the `execute` tool (`{code}`) is a
   shell tool whose payload the veto must scan like `command` — both
   veto implementations do since Phase 4.
5. **Workers-only in v1 (deliberate gate, not an oversight).** OpenCode in
   this slice does NOT drain inbox mail and does NOT resume via a CLI flag,
   so it cannot run Michael yet. That is why `canReceiveInbox` is `false`
   and there is no `resumeFlag`/`resumeSubcommand` in the preset: resume
   happens through the serve API session id (`ses_...`, stored in the
   registry by `hive.recordSession`, as Claude's `--resume` is stored today)
   and inbox drain needs the Phase 3 lifecycle bridge. The readiness bar in
   `test/engine-readiness.test.cjs` names exactly these two gaps for
   `opencode`; `BUILD_ENGINES` gains it as a worker, and the bar's
   god-eligible requirement is unchanged. When Phase 3 lands
   (bridge + idle-polling fallback + inbox drain), flip `canReceiveInbox`
   to `true` and update the bar test — do not flip it before then.
   **Phase 3 landed 2026-12-09** (see `docs/opencode-phase3-evidence.md`):
   `canReceiveInbox` is now `true` and the bar test counts the serve API
   session id as resume (the watcher reuses the recorded id on respawn),
   so OpenCode passes the whole bar with no CLI flag at all.
6. **Versions pinned for this slice:** OpenCode **2.2.7** (same version the
   Qwen4 adapter previews were evaluated with), Node **20+** (repo
   `engines` already requires `>=20`).

## What this slice does NOT do

- No lifecycle bridge / inbox drain (Phase 3) — **done 2026-12-09, see
  `docs/opencode-phase3-evidence.md`**: the hive plugin
  (`src/main/opencodeBridge.ts`) + polling watcher
  (`src/main/opencodeWatcher.ts`) + the HookServer `opencode` handler, and
  `canReceiveInbox` flipped to `true`.
- No folder-veto plugin (Phase 4) — permissions in `opencode.json` plus the
  veto path list are the only enforcement; see the known regression in §4.
  **Done 2026-12-09, see `docs/opencode-phase4-evidence.md`**: the plugin
  veto (`opencodeBridge.ts`, `HIVE_ALLOWED_DIRS` from `opencodeVetoScope`),
  the permission-map translation in `folderAccess.ts`, and the live
  intrusion test (stub provider only). The Mac sandbox regression stands:
  the veto is the only enforcement, and its shell half is a text scan —
  see §4.
- No Claude connectors (HubSpot, Gmail, QuickBooks, …) — those are read from
  the Claude account and do not exist on OpenCode; MCP per agent is Phase 9.
  **Done 2026-12-09, see `docs/opencode-phase9-evidence.md`**: the
  `opencode.json` `mcp` block (probed live on 2.2.7 — the server connects
  `local` and `remote` entries eagerly at startup and offers their tools as
  `tools["<server>"].<tool>()`) carries the app's own servers
  (`md-mail`, `md-integrations`, `md-git`, `md-whatsapp`) and granted
  owner-added MCP integrations as `remote` entries at the broker, built
  only from the agent's capabilities and grants — an allowlist, enforced by
  absence. Claude-account connectors are never emitted: the app holds no
  credential for them. Research stays the only agent with webfetch/websearch
  allowed, the trust layer has no engine branch, and a `.mcp.json` in the
  server's cwd is not loaded in serve mode, so it is no way around the
  allowlist. Still unverified: a real model calling an MCP tool end to end.
  **Phase 10 landed the restart-needed card (2026-12-09, see
  `docs/opencode-phase10-evidence.md`)**: `opencodeMcpGrantSig` builds
  the restart sig from the grant inputs, so a grant change after spawn
  asks for a restart to apply it through the existing card.
- No UI changes beyond setup/engine lists (Phase 10) — the engine
  picker, model selector and resume button already surfaced OpenCode
  through `BUILD_ENGINES`; the Work tab showed a serve PTY log, and
  the connector-lookup house rule still named the Claude account.
  **Done 2026-12-09, see `docs/opencode-phase10-evidence.md`**:
  resume is the serve session id (`resumeViaSession`, claimed only
  when the row is still in `opencode.db`); the Work tab shows the
  session event stream (prompts, replies, tool calls with file/command)
  from the serve API instead of the PTY for OpenCode agents, PTY kept
  for Claude/Codex/Gemini; `OpencodeSettings` (provider / model /
  server port) joins Settings > Agents and the Claude sign-in card
  hides for OpenCode offices; rule 11 has an OpenCode wording that
  never points at the Claude account. The probe also corrected two
  client facts: the API lists messages newest first (the docstring
  said newest last), and `extractAssistantText` now scores by
  `time.created`. Still unverified: the clicked Work tab / Settings in
  the built app, a real model calling tools end to end, and the
  Settings default-model picker stays Claude-shaped (it stores a
  Claude id by design, migrated at spawn).
- No memory/skills/reset for OpenCode (Phase 7) — skills were copied only
  to `.claude/skills/` and the reset only cleared Claude history.
  **Done 2026-12-09, see `docs/opencode-phase7-evidence.md`**: skills
  are also copied to `.opencode/skills/` and named in `opencode.json`'s
  `skills` array (probed live: OpenCode discovers skills from the
  server's cwd, NOT from the config dir, so the array is what makes the
  agent-folder copy visible); the reset removes `<agentDir>/.opencode/`
  whole and the recorded session id, so the next spawn bootstraps fresh.
  Sessions live in the server's `opencode.db`, not in deletable files,
  and `~/.config/opencode/` is never a reset target.
- No costs/Pulse wiring for OpenCode (Phase 8); local vLLM cost is 0 but
  tokens must still be counted.
  **Done 2026-12-09, see `docs/opencode-phase8-evidence.md`**:
  `readOpencodeUsage` reads the session's cumulative row from the server's
  `opencode.db` (`session_v2`) — the probe proved there is no
  `message.updated` event (the usage event is `session.usage.updated`)
  and no session files in `.opencode/`; local models price at $0 in
  `pricing.ts`, cloud models by their `provider/id` ref; the telemetry
  fallback, the breaker beat's non-Claude Pulse branch and the context
  gauge all carry the OpenCode sample with model
  `local/qwen4-opencode`. Live acceptance: three 2.2.7 servers, tokens
  match the live session totals at $0, fold keeps sessions separate from
  each other and from Claude. Still unverified: real Qwen4/vLLM and real
  cloud prompts, the cached-input split with a real provider, macOS /
  Windows data-dir paths, and the durable ledger still takes no OpenCode
  rows (same as Codex — lifetime totals come from Pulse cost events).
- No Qwen4/vLLM serving in this environment: the spike (see
  `docs/opencode-evidence.md`) proves the server/session/resume loop with a
  labelled stub provider, because this machine has no GPU and no local
  Qwen4. Model quality and token counts still need Ricardo's machine.
- No Claude → OpenCode model migration (Phase 6) — a member saved with a
  Claude model id (`claude-sonnet-4-6`, `claude-opus-5-5`) reached
  OpenCode verbatim and the server could not resolve it.
  **Done 2026-12-09, see `docs/opencode-phase6-evidence.md`**:
  `resolveOpencodeModel()` in `opencodeConfig.ts` migrates by family
  (opus → `anthropic/claude-opus-4-5`, sonnet →
  `anthropic/claude-sonnet-4-5`, haiku → `anthropic/claude-haiku-4-5`,
  fable/unknown → local Qwen4 default), applied in the generated config
  + agent file, the watcher bootstrap, and the setup card's provider
  classification. The 5.x ids map down one generation within their tier
  (a documented downgrade); the two new migration targets are in both
  model catalogs. Live check: the migrated ref creates a session and
  prompts against a real 2.2.7 server (stub-backed). Still unverified:
  a real Anthropic/OpenAI/Google prompt (no keys on this VM).

## Files

- `src/shared/agentProvider.ts` — `opencode` preset, un-retired.
- `src/main/opencodeConfig.ts` — `opencode.json` / agent files / ports.
- `src/main/opencodeMcp.ts` — Phase 9: the per-agent `mcp` block
  (allowlist) for `opencode.json`, merged after the spawn's broker grant.
  Phase 10: `opencodeMcpGrantSig`, the restart sig for grant changes.
- `src/main/opencodeServer.ts` — serve lifecycle + HTTP client.
- `src/main/hive.ts` — `ensureAgent()` OpenCode branch.
- `src/shared/opencodeSessionFeed.ts` — Phase 10: the session event
  stream view model (serve API messages → feed entries).
- `src/renderer/src/components/OpencodeSessionStream.tsx` — Phase 10:
  the Work tab's session stream view for OpenCode agents.
- `src/renderer/src/components/OpencodeSettings.tsx` — Phase 10:
  Settings > Agents, provider / model / server port.
- `test/opencode-ui.test.cjs` — Phase 10: preset resume, feed mapper
  on the probed fixture, session-exists check, grant sig, house-rule
  variant, extractor ordering, wiring pins.
- `test/opencode.test.cjs` — preset, config generation, folder translation,
  server client (against a local stub HTTP server).
- `test/opencode-mcp.test.cjs` — Phase 9: MCP block generation / allowlist /
  Research gating.
- `docs/opencode-evidence.md` — spike logs and verdict.
- `docs/opencode-phase9-evidence.md` — Phase 9 live MCP probe + allowlist.
- `STATUS.md` — running status of this branch.
