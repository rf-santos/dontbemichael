# STATUS — `opencode` branch (2026-12-08 → 2026-12-09)

Base: upstream `main` at `6de1c45eaa3afe1a9aced99ff2e116546306cc30`.
Branch: `opencode`. Working copy: this repo.

## ✅ Published to GitHub (2026-12-09 morning)

Fork: https://github.com/rf-santos/dontbemichael (public, fork of
`agentvivekkumar/dontbemichael`, main = `6de1c45e`).
Remote branch `opencode` = `cf3c1d4` — a single snapshot commit squashing
the 9 local Phase 0–2 commits (20 files), pushed via the GitHub MCP
snapshot push (terminal `git push` has no credentials here; the App-token
fork API returns 403 on upstream because the App is not installed on
`agentvivekkumar`'s repo — the fork was created in the browser with
Ricardo's GitHub login instead).

History reconciled 2026-12-09: local `opencode` was reset to `cf3c1d4`
(`git diff fork/opencode..opencode` was empty before the reset), so all
Phase 3–12 work builds on the published commit. Do NOT push the old
9-commit local history over it.

Phases 3–12 are in progress (approved by Ricardo 2026-12-09 08:16 WET).
Push method for new work: GitHub MCP `push-files` snapshot only, changed
files only, ≤2000 files / 16 MiB UTF-8, no binaries, no deletions; sync
record at `~/workspace/dontbemichael-opencode.muse-github-snapshot-sync.json`.

## Progress

- [x] Phase 0 — decisions recorded in `docs/designs/opencode.md`
- [x] Phase 1 — OpenCode preset, un-retired, `BUILD_ENGINES`
      (`['claude', 'opencode']`, OpenCode workers-only at the time —
      it graduated with the Phase 3 bridge, 2026-12-09); model catalog entry
      `local/qwen4-opencode`; `providerAutomation` entry (`null`/`null` —
      no TUI to type into in serve mode)
- [x] Phase 2 — `ensureAgent()` OpenCode branch, `opencodeConfig.ts`,
      `opencodeServer.ts` (API corrected from the live spike: `/api/*`,
      Basic `opencode:<password>`, `OPENCODE_SERVER_PASSWORD` per start,
      model ref `{providerID, id}`, prompt `{"text"}`, reply polled from
      messages)
- [x] Spike — `opencode serve` 2.2.7 health / session / prompt / resume
      proven with a labelled stub provider; evidence in
      `docs/opencode-evidence.md` (incl. §10: what the spike corrected in
      the fork's client + live re-check of the repo's own client code:
      session `ses_da85c4629ffe6daTOSwJu4YXVZ`, reply `"pong from stub"`,
      outcome `succeeded`)
- [x] `npm run typecheck` green (node + web)
- [x] Tests green — new `test/opencode.test.cjs` (8 tests) + updated
      retired-engine / provider-config / prerequisites-rows /
      engine-readiness tests (34/34 in the affected files)
- [x] Full-suite triage — first full run (4389 tests): 4279 pass, 58 fail.
      8 failures were caused directly by the OpenCode change (engine lists,
      model catalog, protocol-on-spawn check) and are fixed in `cddb524`
      (targeted re-run of the 11 affected files: 94/94 pass). Second full
      run after the fixes (4553 tests): 4474 pass, 26 fail. Third full run
      (4553 tests, after rebuilding the `better-sqlite3` Electron binding):
      **4484 pass, 16 fail — and every one of the 16 is environmental,
      verified by direct reproduction, none in code this branch touches**:
      - 9 × local-git tests: this VM's `git` is a restricted shim
        (`/usr/bin/git` → `hatch-git`) that rejects the app's `-c …`
        invocation of `--version` (`hatch-git: unsupported global option
        --version`, exit 128 — reproduced directly). The app's LocalGit
        always passes `-c` flags, so it can never see git here. Pre-existing
        environment limitation, not a regression.
      - 3 × Electron UI tests: fail as root without `--no-sandbox`, then
        without an X server. With `ELECTRON_DISABLE_SANDBOX=1` + `xvfb-run`
        the case-study screen passes; the two dock-scroll tests time out
        after ~76 s ("Dock fixture timed out", no D-Bus system bus in this
        VM) — the app window never signals ready under software rendering
        here. Environmental: headless VM, no desktop services.
      - 4 × root / Linux / load: secrets-file and memory-index write-failure
        tests (root bypasses the read-only bits the tests rely on), the
        deep-path "too-long" test (Linux allows longer paths than macOS),
        the timed-out PATH capture (shell capture under parallel load).
      - The 10 "run under Electron's Node" store tests that failed in run 2
        now PASS: the `better-sqlite3` native binding for Electron's Node
        ABI (node-v128) was rebuilt for Electron 32.2.0 (headers from
        electronjs.org, extracted with `--no-same-owner` to dodge the
        sandbox `fchown` EPERM; binding placed at
        `lib/binding/node-v128-linux-x64/`; targeted re-run 11/11 pass,
        confirmed again in the full run).
      Environment repairs live in this working copy's `node_modules` only
      (not in the repo): `pty.node` rebuilt (`node-gyp rebuild
      --nodedir=/usr`), Electron binary installed, `better-sqlite3`
      Electron-ABI binding built. A base-commit (`6de1c45e`) comparison run
      was prepared but is BLOCKED by an execution-risk check on that
      checkout — see the morning report; it needs Ricardo's go-ahead before
      anything is run inside it. (The `/tmp` worktree made for it was wiped
      by a VM restart at ~23:07 WET; the check would need to be re-done.)
- [x] Phase 3 — lifecycle bridge, done 2026-12-09 (stub provider only;
      no real model). New `src/main/opencodeBridge.ts` (per-agent plugin
      at `<agentDir>/plugin/hive.js`, `Plugin.define` API,
      posts to the HookServer on `HIVE_SOCK` under one shared per-start
      seal) + `src/main/opencodeWatcher.ts` (2 s polling fallback; idle
      via `GET /api/session/{id}` `time.idle >= time.busy` — there is NO
      `/api/session/status` in 2.2.7) + `opencode` handler in
      `src/main/hooks.ts` (reuses `drainForStop()`, stuck detection,
      tool gates, breaker feed; Claude path untouched). Wired into the
      OpenCode spawn path (`hive.ts` installs the plugin, shares one
      seal for server password + hook token — fixing a Phase 2
      double-mint bug that retired the seal; `index.ts` starts/stops
      the watcher; `useHive.ts` PTY-typing guards). `canReceiveInbox`
      flipped to `true` in the OpenCode preset and the readiness bar
      counts the serve-API session id as resume. Evidence:
      `docs/opencode-phase3-evidence.md`. Live acceptance (run 4,
      2026-12-09 08:53 WET, harness `/tmp/oc3/accept/run-acceptance.cjs`,
      real `opencode serve` 2.2.7 + stub provider): A task finish →
      inbox drain via plugin PASS (session
      `ses_da5fe7d7bffeJuvBoDgLbqO1N1`, 2 Stop frames, drain prompt in
      messages, cursor advanced); B looping agent → breaker `stop`
      PASS (24 tool frames, beats healthy→steering 8×→constrained
      9×→stopped 11× identical `Read`, `hardStop: true`); C permission
      ask → Michael PASS (fresh session
      `ses_da5fe084affemdGre5U79nJwby`, `read` = `ask`, god inbox 0→1,
      "Pam is stuck"); D plugin down → watcher drains PASS (0 Stop
      frames, watcher drained, same session id resumed across two
      serve restarts). Unit tests: new `test/opencode-bridge.test.cjs`
      (14 tests); `npm run typecheck` green (node + web); affected
      files 38/38 pass (opencode-bridge, opencode, engine-readiness,
      provider-config). Full suite 2026-12-09: 4569 tests, 4500 pass,
      16 fail (baseline 4553/4484/16 — the 16 new tests all pass, failure
      count unchanged; 15 of the 16 are the known environmental set and
      the 16th was a real source-pin break in
      `test/silent-engine-wiring.test.cjs` from the new observer feed
      line, fixed by pinning the opencode feed explicitly in that test).
      Still unverified: real Qwen4/vLLM on Ricardo's
      machine or a Mac; `webfetch` permission-ask live (hook denies it
      first — ask proven via `read`); PTY kill on breaker stop
      (reviewed, not executed — no PTY in the harness). Ricardo should
      still keep Michael on Claude for now (later-phase gaps: question
      tool off, MCP/connectors Phase 9, memory/skills Phase 7, costs
      Phase 8). (Plugin path corrected in Phase 4: 2.2.7 loads
      `<configDir>/plugin/`, not `<configDir>/.opencode/plugin/`, under
      `OPENCODE_CONFIG_DIR` — see `docs/opencode-phase4-evidence.md` §1.)
- [x] Phase 4 — folder permissions, done 2026-12-09 (stub provider only;
      no real model). `src/shared/folderAccess.ts`: the folder policy
      translates to the OpenCode two-layer model —
      `opencodePermissionMap` (web denied except Research) and the plugin
      veto (`opencodeVetoScope` / `opencodeVetoDecision` /
      `opencodeShellVetoDecision`, allow only if every candidate — asked
      path AND real path — is inside a root). `opencodeConfig.ts` carries
      the scope as `HIVE_ALLOWED_DIRS` and records it in
      `opencode.json` `_hive.allowedDirs`; `hive.ts` spawn path sets it
      plus `OPENCODE_CONFIG_DIR` and aligns `writableAtStart` /
      `walledAtStart` with the plugin. `opencodeBridge.ts`: the plugin's
      `tool.execute.before` vetoes outside-folder reads/edits/writes/
      shell calls before the HookServer round-trip (refused even when the
      HookServer is down). Live intrusion test, real `opencode serve`
      2.2.7 + stub provider, harness `/tmp/oc4/run-intrusion.cjs`
      (rebuilt after a `/tmp` wipe mid-session; binary re-downloaded from
      the v2.2.7 GitHub release): **ALL PASS** — INTRUDE_READ
      `ses_da5ac2297ffeUDuNJpzRbGXBsJ`, INTRUDE_WRITE
      `ses_da5abd890ffeZgmw6ZHY2mYs4M`, INTRUDE_SHELL
      `ses_da5ab95f3ffelsrozElDjcusyG` (0 PreToolUse frames each, 268 /
      307 / 317 `[hive-veto]` lines, veto reason in messages, Kelly's
      canary never leaked, `pwned.txt` not created); OWN_READ
      `ses_da5ab534bffedP8LI9qKL4Lhdr` (312 PreToolUse, canary returned)
      and OWN_WRITE `ses_da5ab10a1ffeqkBNsJ3radRDnk` (302 PreToolUse,
      file created with `written by pam`) allowed. Evidence:
      `docs/opencode-phase4-evidence.md`. Two real findings fixed on the
      way: (1) the plugin must install at `<agentDir>/plugin/hive.js` —
      2.2.7 does NOT load `.opencode/plugin/` under
      `OPENCODE_CONFIG_DIR` (proved by bisect; the Phase 3 fixture had
      passed only because it carried a second copy there); (2) the
      `execute` tool's payload is `code`, not `command` — the veto now
      scans both. Live tool facts recorded: shell tool id is `shell`
      (`bash` is only the permission-map key); file tools take `path`,
      not `filePath`. Unit tests: new `test/opencode-folder-veto.test.cjs`
      (12 tests, incl. plugin-vm equivalence — the same cases run against
      the main-side functions AND the veto code extracted from the
      shipped plugin source); `npm run typecheck` green (node + web);
      affected files 56/56 pass (opencode-folder-veto, opencode,
      opencode-bridge, folder-access). Full suite 2026-12-09: 4581 tests,
      4513 pass, 15 fail — all 15 the known environmental set (9 local-git
      shim, 2 dock-scroll headless timeouts, 1 deep-path, 1 index-write,
      1 secrets-file, 1 timed-out PATH capture); the first full run of
      this phase showed 16 fail, the 16th being a real stale pin in
      `test/retired-engine.test.cjs` (it forbade any `OPENCODE_CONFIG`
      string in `hive.ts`, left over from when OpenCode was a removed
      engine — the Phase 4 spawn path must set `OPENCODE_CONFIG_DIR`),
      fixed by removing that one stale regex, and the re-run confirms
      15 fail with the retired-engine file green (7/7).
      Still unverified: real Qwen4/vLLM on Ricardo's machine or a Mac
      (incl. whether plugin discovery behaves the same in the macOS
      build, and whether a real model stops after a veto instead of
      retrying); `bash`-as-`shell` remapping with a real model; PTY kill
      paths; the `edit` tool's veto path live (schema proven, no live
      edit attempt driven). The Mac sandbox regression stands: the plugin
      veto is the only enforcement, and its shell half is a text scan
      (variable-held paths, string-built paths, `cd`, shell writes into
      read-allowed/write-denied folders are not caught) — see
      `docs/designs/opencode.md` §4.
- [x] Phase 5 — setup/onboarding, done 2026-12-09 (stub provider only;
      no real model, no clean machine). `src/main/engineSetup.ts`: the
      OpenCode parallel — `findOpencodeFast()` (same PATH + npm/nvm/asdf/
      bun/pnpm/fnm search as Claude), `opencodeInstallScript()` (the
      preset's pinned `npm install -g @opencode/cli@2.2.7`; NO native
      installer branch — OpenCode ships none), `parseOpencodeVersion()` /
      `opencodeVersionCommand()`, and `readOpencodeSetupStatus()` (CLI
      installed? `--version` responds? provider configured? live
      `GET /v1/models` probe on the local vLLM, or a stored key for
      Anthropic/OpenAI — there is NO account sign-in for OpenCode).
      `src/main/cliInstall.ts` NOT rewritten: the generic ladder already
      wires the preset's installCommand (npm rung when npm is usable,
      manual hint when it is not) and installs OpenCode at first spawn.
      Renderer: `GetMichaelReady` rows are provider-aware (engine CLI row
      + `Provider` row, no sign-in/key rows, no Claude installer for
      OpenCode); the wizard's orchestrator step shows the OpenCode blurb
      ('Use your own model, local or in the cloud, with no Claude
      subscription.'), hides the Claude Max plan box and the shared/own
      Claude account choice for OpenCode; `config.ts` gains
      `defaultGodModel()` (Michael defaults to `local/qwen4-opencode`
      on OpenCode) and the OpenCode picker list
      (`local/qwen4-opencode`, `anthropic/claude-sonnet-4-5`,
      `openai/gpt-5`, `google/gemini-2.5-pro` — baked catalog and
      `docs/model-catalog.json` kept in sync). Evidence:
      `docs/opencode-phase5-evidence.md`. Unit tests: new
      `test/opencode-setup.test.cjs` (15 tests, incl. a real local stub
      HTTP server standing in for vLLM's `GET /v1/models`); `npm run
      typecheck` green (node + web); affected files 171 tests, 170 pass,
      0 fail, 1 pre-existing platform skip. IPC wiring follow-up, done
      2026-12-09 (UNCOMMITTED): `engineSetup:status` in `src/main/index.ts`
      now answers OpenCode with `readOpencodeSetupStatus()` (CLI, version,
      live provider probe via `net.fetch`) mapped into the rows' shape
      (`opencodeStatusToEngineStatus`, `EngineSetupStatus` gains optional
      `provider` + `detail`), and `engineSetup:install` runs
      `opencodeInstallScript()` in the install PTY for an OpenCode office;
      the renderer passes the provider through the bridge and the Ask me
      card's dialog shows the engine the status is about. New
      `test/opencode-setup-ipc.test.cjs` (9 tests); targeted re-run of the
      affected files 204 tests, 203 pass, 0 fail, 1 pre-existing platform
      skip. Two stale source pins updated for the intended change (restart
      return names `provider: 'claude'`; auto-install condition gains
      `&& !isOpencode` — the latter was already broken by Phase 5 and its
      file had not been in Phase 5's run). Still unverified: no
      `opencode` binary on this VM (version output format, real install
      and real vLLM unobserved), no clean-machine end-to-end run, and the
      wizard's Ready step stays Claude-only by design (`withReady`,
      pinned) — an OpenCode office meets the Ready step through the Ask
      me card or Settings. The OpenCode install path that actually runs
      today is still the spawn-time missing-CLI ladder; the wired install
      has no button in the Ready step, and there is no `opencodeBlocked`
      restart list (the ladder self-heals a missing CLI in place).
- [x] Phase 6 — models/providers, done 2026-12-09 (stub provider only;
      no real cloud keys, no Qwen4). `resolveOpencodeModel()` in
      `src/main/opencodeConfig.ts` migrates Claude ids by family —
      opus → `anthropic/claude-opus-4-5`, sonnet →
      `anthropic/claude-sonnet-4-5`, haiku →
      `anthropic/claude-haiku-4-5`, fable/unknown → local Qwen4 default —
      applied in `buildOpencodeConfig()` + agent file, the watcher
      bootstrap, and `opencodeProviderKindForModel()` (which previously
      read a Claude god model as provider "other"). The 5.x Claude ids
      map down one generation within their tier (a real, documented
      downgrade). `anthropic/claude-opus-4-5` and
      `anthropic/claude-haiku-4-5` added to both model catalogs (baked +
      docs, pinned in sync). Evidence:
      `docs/opencode-phase6-evidence.md`. Unit tests: new
      `test/opencode-models.test.cjs` (6 tests); `npm run typecheck`
      green (node + web). Live check, real `opencode serve` 2.2.7 +
      stub provider (harness `/tmp/oc6/run-phase6.cjs`, binary
      re-downloaded from the v2.2.7 release): repo-generated files for
      a `claude-sonnet-4-6[1m]` member carry
      `anthropic/claude-sonnet-4-5`; session create with the migrated
      ref → 200 (`ses_da5094974ffeub19AJOA14cpMl`); same ref against a
      stub-backed anthropic provider → prompt 200, reply "pong from
      stub". **PASS**. Still unverified: a real Anthropic/OpenAI/Google
      prompt (no keys on this VM) and a real Qwen4 prompt.
- [x] Phase 7 — memory/skills/reset, done 2026-12-09 (stub provider
      only; no real model). Skills: probed live on 2.2.7 that OpenCode
      discovers skills from the server's cwd upward, NOT from
      `OPENCODE_CONFIG_DIR` — the agent-folder copy alone is invisible;
      the generated `opencode.json` now names
      `<agentDir>/.opencode/skills` in its `skills` array (probed: the
      skill loads), and `ensureAgent()` copies the bundled skills there
      (`.claude` copy stays — skill bodies run
      `$AGENT_DIR/.claude/skills/...` scripts). Reset:
      `memoryResetTargets()` removes `<agentDir>/.opencode/` whole, and
      `forgetSessions()` already clears recorded session ids, so the
      next spawn bootstraps fresh; sessions live in the server's
      `opencode.db` (one DB per machine, not per-member deletable) and
      `~/.config/opencode/` is never a reset target. Evidence:
      `docs/opencode-phase7-evidence.md`. Unit tests: new
      `test/opencode-memory.test.cjs` (4 tests); `npm run typecheck`
      green (node + web). Live check, real `opencode serve` 2.2.7 +
      stub provider (harness `/tmp/oc7/run-phase7.cjs`): all 17 bundled
      skills listed from the agent dir on spawn, 0 after the reset,
      all 17 again on respawn, fresh session id ≠ old id. **PASS**.
      Still unverified: a real model invoking a skill, a skill script
      run under a real OpenCode agent, macOS data-dir paths, and the
      clicked Reset flow in the built app.
- [x] Phase 8 — costs/Pulse for OpenCode, done 2026-12-09 (stub provider
      only; no real model, no real keys). New `src/main/opencodeUsage.ts`:
      `readOpencodeUsage` reads the session's cumulative row from the
      server's `opencode.db` (`session_v2`, one indexed lookup — the probe
      proved there is NO `message.updated` event and NO session files in
      `.opencode/`; the usage event is `session.usage.updated` and the
      durable record is the database), `readOpencodeContext` reads the
      last assistant message's tokens with the 262144 local limit.
      `pricing.ts`: local models price at $0 (tokens still count); cloud
      models via OpenCode price from the table by their `provider/id` ref —
      the new tests caught a real bug there (`priceFor('openai/gpt-5')`
      fell through to Sonnet because the GPT check was `startsWith('gpt-')`,
      fixed to also match `/gpt-`). Wired into the telemetry fallback
      (`resolveOpencodeHome`, `hive.opencodeHome`) and the `hive:agentContext`
      IPC; Pulse receives the sample through the existing non-Claude
      `pulseTelemetry.cost` branch (`transcript:<session>` key, model
      `local/qwen4-opencode`), so it folds per session and never into
      Claude's. Evidence: `docs/opencode-phase8-evidence.md`. Unit tests:
      new `test/opencode-usage.test.cjs` (15 tests, incl. a real-database
      test under Electron's Node) + 2 pricing cases; targeted runs 30/30,
      affected files 105/105; `npm run typecheck` green (node + web). Live
      acceptance, real `opencode serve` 2.2.7 ×3 + stub provider as the
      local model (harness `/tmp/oc8/run-acceptance.cjs`):
      **PASS** — Pam 666/88, Kelly 1665/99, Dwight 2664/99 tokens, all $0,
      `local/qwen4-opencode`, reader = live session totals, fold keeps the
      three sessions and a Claude sample on separate keys. Deliberately
      unchanged: `usage.ts` (locked seam, engine-agnostic),
      `costLedger.ts` (ledger stays live-OTel-only per #56, as for Codex —
      OpenCode lifetime totals come from Pulse cost events, not the ledger
      fold), `pulse.ts` (member facts already carry the roster provider),
      `transcript.ts` (Claude-only by design; OpenCode writes nothing
      there). Still unverified: real Qwen4/vLLM and real Anthropic/OpenAI
      prompts; the cached-input split is assumed from the OpenAI usage
      shape (stub reports cache 0); macOS/Windows data-dir paths; the
      clicked Pulse view; an hour of real work in the app.
- [x] Phase 9 — connectors/MCP for OpenCode, done 2026-12-09 (stub provider
      only; no real model, no real MCP server, no real connector). New
      `src/main/opencodeMcp.ts`: `opencodeMcpBlock` builds the `mcp` block of
      `opencode.json` as an allowlist from the agent's capabilities and
      integration grants only — the app's own stdio servers (`md-mail`,
      `md-integrations`, `md-git`, `md-whatsapp`, same command/env/broker
      token as Claude's `--mcp-config`) plus granted owner-added MCP
      integrations as `remote` entries at the broker's `/mcp/<id>` with the
      per-spawn token as the `Authorization` header. Claude-account
      connectors (HubSpot, Google Drive, Gmail, QuickBooks) are NEVER
      emitted: the app holds no credential for them. `opencodeConfig.ts`
      carries the block (`mcp` option, omitted when empty) and
      `mergeOpencodeMcp` (rewrites only the `mcp` key after the spawn flow
      grants the token, mirroring the Claude file write). Research stays the
      only agent with webfetch/websearch allowed (Phase 4 map, re-pinned);
      the trust layer has no engine branch (its judge always runs on
      Claude); `ResearchPrivacySettings.tsx` no longer lists OpenCode
      members as uncovered. Evidence:
      `docs/opencode-phase9-evidence.md`. Unit tests: new
      `test/opencode-mcp.test.cjs` (12 tests); `npm run typecheck` green
      (node + web); targeted runs 127/127 pass. Live probe, real `opencode
      serve` 2.2.7 + stub provider (harness `/tmp/oc9/run-probe.cjs`,
      `/tmp/oc9/run-probe2.cjs`): **the shape is proven** — the server
      connects `local` and `remote` entries eagerly at startup
      (`initialize` + `tools/list`, headers redacted in `GET /api/config`),
      offers the tools to the model as `tools["<server>"].<tool>()` Code
      Mode tools, and a dead/404 remote breaks neither startup nor
      prompts (failing silently); a Claude-format `.mcp.json` in the
      server's cwd is NOT loaded in serve mode (`GET /api/mcp` `data: []`),
      so it is no way around the allowlist. Still unverified: a real model
      calling an MCP tool end to end (the stub cannot call tools), a real
      owner-added MCP integration through the broker, no restart-needed
      card for OpenCode MCP grant changes (they apply on next respawn),
      and the token lives in the agent's own `opencode.json` rather than a
      0600 private file (per-agent, per-spawn, broker-enforced — recorded
      in the evidence, not hidden).
- [x] Phase 10 — UI, done 2026-12-09 (stub provider only; no real
      model, no real cloud keys). Resume: the preset gains
      `resumeViaSession` and the spawn path gains the `--session` branch
      — OpenCode resumes via the serve-API session id stored in the
      registry, claimed only when the row is still in the server's
      `opencode.db` (`opencodeSessionExists`, read-only better-sqlite3
      seam); nothing rides in argv, the watcher reuses the recorded id
      on its first beat (Phase 3). The Restart & Continue button now
      shows for OpenCode workers too, and the god's button actually
      works for an OpenCode god (pre-check via the new
      `opencode:sessionExists` IPC, mirroring the Claude transcript
      check). Work tab: a new session event stream
      (`src/shared/opencodeSessionFeed.ts` +
      `OpencodeSessionStream.tsx`, polling the new
      `opencode:sessionFeed` IPC every 2 s) replaces the serve PTY log
      for OpenCode agents — prompts, replies, tool calls with file /
      command + status + first result line, chronological, idle markers
      skipped; Claude/Codex/Gemini keep the PTY. Settings: new
      `OpencodeSettings.tsx` (Settings > Agents: provider / model /
      server port, live from `opencode:serverPort`) and
      `ClaudeSignInSettings` hides for an OpenCode office; the engine
      picker and model selectors already surfaced OpenCode through
      `BUILD_ENGINES` (verified, no fix). Connector-lookup house rule
      11 has an OpenCode wording (`hive.ts`,
      `CONNECTOR_LOOKUP_HOUSE_RULE_OPENCODE`) that never names the
      Claude account; the Claude wording is byte-identical. The
      restart-needed card for OpenCode MCP grant changes landed too
      (pure `opencodeMcpGrantSig` in `opencodeMcp.ts`, tracked in
      `connectorPlans` like Claude's — grants apply on next respawn).
      Drive-by fix from the probe: the API lists messages newest
      first, and `extractAssistantText` now scores by `time.created`.
      Evidence: `docs/opencode-phase10-evidence.md`. Unit tests: new
      `test/opencode-ui.test.cjs` (15 tests); `npm run typecheck` green
      (node + web); targeted re-run of the 14 affected files 258 pass,
      0 fail, 3 pre-existing platform skips. Live acceptance, real
      `opencode serve` 2.2.7 + stub provider (harness
      `/tmp/oc10/run-acceptance.cjs`): **PASS, all four** — resume
      across a serve restart (old session still answers, bogus id
      404s), newest reply wins, feed over live messages (6 entries:
      prompt → read → shell → reply → prompt → reply), house rule in
      the generated files (OpenCode member's `hive-protocol.md` in
      OpenCode wording, Claude god's prompt unchanged). Full suite
      2026-12-09: 4596 tests, 4577 pass, 19 fail — 16 the known
      environmental set (9 local-git shim, 2 dock-scroll, 1 case-study
      screen as root without `--no-sandbox`, 1 deep-path, 1 index-write,
      1 secrets-file, 1 timed-out PATH capture) and 3 real: two no-dash
      violations in new Phase 10 strings and a stale add-business
      wizard pin from Phase 5, all fixed after the run (targeted re-run
      of the 7 affected files 59/59 pass. Second full run after
      the fixes: 4596 tests, 4580 pass, 16 fail, all 16 the known
      environmental set — see evidence §4).
      Still unverified: real Qwen4/vLLM on Ricardo's machine or a Mac;
      a real model calling tools end to end; the clicked Work tab /
      Settings in the built app (not exercised headless); the Settings
      default-model picker and Claude plan-price row stay Claude-shaped
      (follow-ups, not regressions); the wizard Ready step stays
      Claude-only by design (Phase 5).
- [x] Phase 11 — full test parity (unit + smoke + load), done 2026-12-09
      (stub provider only; no real model, no vLLM). New
      `test/opencode-parity.test.cjs` (14 tests, the genuine gaps: spawn
      `startOpencodeServer` had no unit test at all, Phase 6 migration at
      the config level, `deniedReadPathsFromPolicy`, usage-parser edges,
      god-member reset; preset/permission-map/MCP/usage already covered
      and not duplicated). One source seam: `startOpencodeServer` gains
      `env?`/`cwd?` so a plugin-carrying server can be started directly
      (the PTY path already passed those; no shipped behaviour changes).
      Regression re-confirmation: no-dashes + add-business 15/15 pass,
      the 3 Phase 10 fixes still in place (0 em dashes in en.json, the
      `isClaudeProvider(godProvider)` wizard condition). Live smoke, real
      `opencode serve` 2.2.7 + scripted stub (harness `/tmp/oc11/`):
      **10/10 PASS, reproduced twice** — god assigns, member reads inbox
      / writes outbox reply + work report / closes via `mv` to `.done`,
      permission-ask → god inbox "Kelly is stuck" + Needs-you instruction,
      restart resumes the session id (bogus id 404s), cross-folder read
      vetoed (3 attempts, all tool state `error`, canary never leaked),
      mid-turn SIGKILL detected (`no-server`), session resumes, inbox
      intact. **New finding:** a mid-turn-killed session stays "busy"
      after restart and the watcher alone never revives it — one manual
      prompt does, then the watcher drains (see evidence §4/§7). Load
      test, 5 agents, full 60 min: **PASS** — ports 4100/4157/4138/4195/
      4176, no collisions; RSS 279–299 MB → 263–266 MB per serve (down,
      no growth), fds 24–30 → 20; 8,995 feed polls, 30 stub completions,
      0 errors; all 5 sessions still answer. Full suite: **4673 tests,
      4605 pass, 15 fail — all 15 the known environmental set** (9
      local-git shim, 2 dock-scroll, 1 deep-path, 1 index-write, 1
      secrets-file, 1 timed-out PATH capture); the 16th baseline failure
      (case-study screen) passes under `ELECTRON_DISABLE_SANDBOX=1` +
      `xvfb-run`. `npm run typecheck` green (node + web). Evidence:
      `docs/opencode-phase11-evidence.md`. One VM restart mid-phase
      wiped `/tmp` (killed the first load attempt ~2 min in and the
      smoke artifacts); the binary was re-downloaded, the harness
      rebuilt, the smoke re-run clean, and the load restarted from
      scratch for the full hour.
      Still unverified: real Qwen4/vLLM, the vLLM + xhigh flow, a real
      model calling tools, the clicked Work tab / Settings, the PTY kill
      path, and the mid-turn busy-session revival (needs one prompt).
- [x] Phase 12 — rollout/docs, done 2026-12-09 (docs only, no code changed).
      README.md (new "Run the office on OpenCode" section + corrected
      Claude-only lines: setup offers, integrations, "each team member is a
      Claude Code process"), docs/ARCHITECTURE.md (new "OpenCode engine"
      section, diagram + module map: six new opencode module entries,
      corrected engineSetup/folderAccess/transcript/usage/hooks/agentProvider
      lines), HIVE.md (OpenCode as a second engine path in the intro, §1, §2
      decision 5, §5, §6, a §7 "OpenCode engine ✅" entry, two new §8 risk
      rows), CHANGELOG.md (new top `## [Unreleased]` entry — the draft 0.6.0
      release note, with the three known regressions stated plainly and the
      stub-only caveat in its head), RELEASE-CHECKLIST.md (new "OpenCode
      engine (every release)" section + the tested-vs-rc-only split).
      Phase 7 resume-note reassessment: no "imperfect history resume" wording
      exists anywhere in the repo (only an unrelated blog-post "imperfect"),
      so nothing was removed; resume is stated positively (serve session id,
      reset bootstraps fresh). Stale-wording sweep: the five files are clean
      afterwards; the design doc's "workers-only" §5 stays as dated history
      (already annotated "Phase 3 landed"); one code comment flagged, not
      fixed (`agentProvider.ts` `BUILD_ENGINES` "worker engine" — the Phase 11
      smoke ran Michael as god on OpenCode, so it under-describes it now);
      `docs/FEATURES.md` has no OpenCode entry yet (follow-up at release cut).
      `npm run typecheck` green (node + web); the four doc-pinning test files
      (readme-platforms, release-mac-only, case-study-docs, no-upstream)
      26/26 pass. No full-suite run (docs only). Evidence:
      `docs/opencode-phase12-evidence.md`. `package.json` / `RELEASE.md` /
      `build/release-notes.md` still say 0.5.5 — they move together at tag
      time. Committed locally, NOT pushed.

## What is NOT done

Nothing in Phases 0–12: all twelve phases are done locally. Phases 3–10 are
published on GitHub (snapshot commits); Phase 11 is committed locally
(`b3f1f28`) and not yet pushed; Phase 12 is committed locally and not yet
pushed. What remains is the push of Phases 11–12 (snapshot, changed files
only, with Ricardo's approval), the 0.6.0 version bump + `RELEASE.md` /
`build/release-notes.md` at tag time, a `docs/FEATURES.md` entry for the
OpenCode engine, and the still-unverified items carried from Phases 10–11:
real Qwen4/vLLM on Ricardo's machine or a Mac, a real model calling tools end
to end, the clicked Work tab / Settings in the built app, and the PTY kill
path. See `docs/designs/opencode.md`.
