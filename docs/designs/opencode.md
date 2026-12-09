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
- No Claude connectors (HubSpot, Gmail, QuickBooks, …) — those are read from
  the Claude account and do not exist on OpenCode; MCP per agent is Phase 9.
- No costs/Pulse wiring for OpenCode (Phase 8); local vLLM cost is 0 but
  tokens must still be counted.
- No Qwen4/vLLM serving in this environment: the spike (see
  `docs/opencode-evidence.md`) proves the server/session/resume loop with a
  labelled stub provider, because this machine has no GPU and no local
  Qwen4. Model quality and token counts still need Ricardo's machine.

## Files

- `src/shared/agentProvider.ts` — `opencode` preset, un-retired.
- `src/main/opencodeConfig.ts` — `opencode.json` / agent files / ports.
- `src/main/opencodeServer.ts` — serve lifecycle + HTTP client.
- `src/main/hive.ts` — `ensureAgent()` OpenCode branch.
- `test/opencode.test.cjs` — preset, config generation, folder translation,
  server client (against a local stub HTTP server).
- `docs/opencode-evidence.md` — spike logs and verdict.
- `STATUS.md` — running status of this branch.
