# OpenCode Phase 3 evidence — lifecycle bridge (2026-12-09)

Phase 3 of the DontBeMichael → OpenCode adaptation (design:
`docs/designs/opencode.md` §5). The bridge is a per-agent OpenCode plugin
(`src/main/opencodeBridge.ts`, installed at
`<agentDir>/.opencode/plugin/hive.js`) that forwards server events to the
HookServer, plus a polling watcher (`src/main/opencodeWatcher.ts`) that
drains the inbox when the plugin is down. The HookServer translates frames
and runs the SAME `handle()` the other engines get — only the translator
is new. The Claude cth-hook path is untouched.

All live runs below use the **labelled stub provider only**
(`scripts/opencode-stub-provider.mjs`, stub-tools variant on
`127.0.0.1:8765` — returns canned text, or a `read` / `webfetch` tool call
when the last user message contains `READTOOL` / `DENYTOOL`). This VM has
no GPU and no local Qwen4/vLLM. Nothing here is real-model, Qwen4, or
token-count testing.

## 1. Live 2.2.7 facts the bridge is built on (probed 2026-12-09, real binary)

- The plugin API is `Plugin.define` from `@opencode/plugin`
  (`ctx.event.subscribe`, `ctx.tool.hook("execute.before"/"after")`,
  `ctx.permission.hook("evaluate")`). The v1 style (bare exported function)
  is evaluated but never called by 2.2.7. Files in `.opencode/plugin/`
  (singular) ARE evaluated, so the task-specified install path works.

  **Correction, Phase 4 (2026-12-09, see
  `docs/opencode-phase4-evidence.md` §1): the sentence above is wrong
  for the config-dir layout. With `OPENCODE_CONFIG_DIR` set, 2.2.7 loads
  plugins from `<configDir>/plugin/` and does NOT load
  `<configDir>/.opencode/plugin/` — the Phase 3 acceptance passed only
  because its fixture happened to carry a second copy at `plugin/hive.js`.
  The installer now writes `<agentDir>/plugin/hive.js`. The rest of this
  section (the `Plugin.define` API, events, routes) is unaffected.**
- There are NO `session.created` / `session.idle` events. A turn starts
  with `session.execution.started` and ends with
  `session.execution.succeeded` / `session.execution.failed`; tokens/cost
  arrive as `session.usage.updated`.
- There is NO `/api/session/status` route in 2.2.7 (it 400s as
  `sessionID="status"`). Idleness comes from `GET /api/session/{id}`:
  `time.idle >= time.busy` means parked between turns; a session that
  never ran (neither stamp) is bootstrapped, not drained.
- A session must be created with `{"agent": "<role>"}` for the role's
  permission map to apply; without it the session runs the default `build`
  agent and the role's map never applies. Agent names are
  case-sensitive: a session created with agent `"sales"` fails every turn
  with `Agent not found: "sales"` when the config defines `"Sales"`
  (seen in acceptance run 1 — every prompt was accepted by the API and
  then vanished, no message recorded, turn failed instantly). The
  watcher passes the registry role verbatim, and the generated
  `opencode.json` keys the agent by that same string.
- A RESUMED session keeps the permission map it was created with: editing
  `opencode.json` does not change a live session. A new map needs a fresh
  session (seen in acceptance run 2, §5).
- The hive hook denies `WebFetch` for non-Research agents at
  `execute.before`, before any permission evaluation, so a webfetch
  permission ask never reaches `permission.evaluate` for a worker. A
  `read` ask does (run 4, §5).
- `tool.execute.before` carries the tool's real input (when the call is
  valid); `permission.evaluate` reports the evaluated effect
  (`allow` / `deny` / `ask`) per call.

## 2. Phase 2 bug found and fixed in this session

`hive.ts ensureAgent()` minted the hook token twice: once for
`HIVE_HOOK_SEAL` and once for `OPENCODE_SERVER_PASSWORD`, and the second
mint retired the first — so the env seal was retired and every plugin
frame would have been refused. Fixed: one mint per start, shared
(`env.OPENCODE_SERVER_PASSWORD = env.HIVE_HOOK_SEAL`). Pinned by
`test/opencode.test.cjs` (asserts the shared assignment and that the
double-mint does not appear).

## 3. Design decisions (why the code looks this way)

- Translation lives main-side (`translateOpencodeEvent`); the plugin only
  forwards raw events and acts on the HookServer's answer.
- HookServer round-trip timeout (4 s) or error → `{}`: telemetry is
  dropped, a tool gate FAILS OPEN (failing closed would wedge workers
  whenever the app restarts). The watcher is the drain backstop and the
  `opencode.json` permission map is the first wall. The drain prompt is
  only sent when the HookServer answered `decision:'block'`, so a missed
  answer loses nothing — the watcher re-drains on its next beat.
- Tool name mapping (OpenCode → the Claude names the gates check):
  `read→Read, edit→Edit, write→Write, shell→Bash, execute→Bash,
  glob→Glob, grep→Grep, webfetch→WebFetch, websearch→WebSearch,
  question→AskUserQuestion` (reuses the ASK_TOOL refusal); `skill` and
  unknown tools pass through under their own name.
- A permission ask → `Notification` with
  `notification_type: 'permission_prompt'`, so shared stuck detection
  treats it like a Claude permission prompt (restart once, then Michael
  asks the owner). The plugin leaves `event.effect` unchanged on ask.
- Usage → `Status` with `context_window` (total = input+output, limit
  from `OPENCODE_CONTEXT_LIMIT`, default 262144) + an `opencode_usage`
  snapshot stored per agent via `HookServer.usageFor()`; NOT appended to
  the cost ledger (cumulative snapshots; ledger append/dedup is Phase 8).
- The current `handle()` Stop branch deliberately does NOT call
  `drainForStop()` for Claude (the renderer wakes the agent later). The
  OpenCode path gets its own Stop→drain branch (`handle(p,
  {opencode: true})`); the Claude path is untouched.
- PTY-typing guards (an OpenCode PTY runs `opencode serve`; typing into
  it drains nothing): `runWorkerWakeBeat` skips opencode agents;
  renderer `useHive.ts` wake loop filters them out, queue-drain dispatch
  returns `{sent:false}` for them, and the PTY-quiescence idle flip skips
  them; `safeClearer` skips them too.
- `canReceiveInbox` flip: flipping makes OpenCode god-eligible by the
  codebase's criterion (`supportsModel && canReceiveInbox`). The
  engine-readiness bar now counts a `server` bridge as resume (the
  watcher reuses the recorded serve-API session id on respawn — the
  resume mechanism; the preset still carries no `resumeFlag` /
  `resumeSubcommand`, pinned by test). Consequences: OpenCode now appears
  in the onboarding eligible list and the Command Center model picker.
  Michael on OpenCode still has later-phase gaps (question tool off, MCP /
  connectors Phase 9, memory/skills Phase 7, costs Phase 8) — Ricardo
  should still keep Michael on Claude for now.

## 4. Acceptance harness

One-off probe tooling (NOT a repo file):
`/tmp/oc3/accept/run-acceptance.cjs`. It drives the REAL repo code —
`HiveManager`, `HookServer`, `CircuitBreaker` (with `hardStop: true`),
`OpencodeWatcher`, `OpencodeClient`, `installOpencodePlugin` via
`ensureAgent` — against a real `opencode serve` 2.2.7 and the stub
provider. Fixture overrides, logged in the harness: the generated
`opencode.json` model `baseURL` is rewritten from the real vLLM
(`localhost:8000`) to the stub (`127.0.0.1:8765/v1`), because this VM
has no vLLM. Full log: `/tmp/oc3/accept/acceptance.log`; results:
`/tmp/oc3/accept/results.json`.

## 5. Acceptance runs

### Run 4 (2026-12-09 08:53 WET) — all four phases PASS, 45 s

- **Bootstrap**: watcher created session
  `ses_da5fe7d7bffeJuvBoDgLbqO1N1` for pam (agent `Sales`).
- **A — task finish → inbox drain via the plugin: PASS.** Mail "File the
  report" sent to pam; prompt "Say hello briefly, then finish. Do not
  call any tools."; 2 Stop frames reached the HookServer; the drain
  prompt appeared in the session messages
  (`You have 1 new hive message(s) in your inbox. Address them before
  finishing: - [from god, request] File the report: please file the
  weekly report …`); `drainForStop` afterwards returned `{block: false}`
  (cursor advanced — no infinite re-prompt loop).
- **B — looping agent → breaker stops it: PASS.** Prompt `READTOOL`;
  the stub returned the same `read` call every turn; 24 tool frames
  reached the HookServer and fed `CircuitBreaker.recordToolUse`. Beats
  (simulated 30 s apart, same inputs the app beat passes):
  beat 1–2 healthy/none; beat 3 `steering` / `steer` ("looping: 8×
  identical tool call (Read)"); beat 4 `constrained` / `constrain`
  ("looping: 9× …"); beat 5 `stopped` / `stop` ("looping: 11× …").
  Final level `stopped`; session interrupted after abort. Note:
  `hardStop` is OFF by default in the app (steer-first), so the live
  stop above is with the setting ON — the escalation to `constrained`
  is what a default-config loop reaches; the kill itself is the
  `ptyManager.kill` call in `index.ts` on action `'stop'`, reviewed
  but not re-proven live (the harness has no PTY).
- **C — Michael receives a Needs-you question via the bridge: PASS.**
  Fresh session `ses_da5fe084affemdGre5U79nJwby` (new permission map:
  `read` + `webfetch` = `ask`); prompt `READTOOL` → `permission.evaluate`
  fired `ask` → plugin posted `permission-ask` → stuck detection →
  god's inbox 0 → 1. The message (id
  `2026-12-09T08-53-30-581Z-b9fb60`, subject "Pam is stuck"): "Pam's
  session stopped on a prompt only a person could answer (\"OpenCode
  needs your permission to run read on
  /tmp/oc3/agent/hive-protocol.md.\"), and the app could not restart
  Pam. … Move Pam's open work to a teammate who fits. Then put one
  plain question on the owner's Needs you panel (a card for pam, status
  \"blocked\" …)".
- **D — plugin down → polling fallback still drains: PASS.** Plugin
  file renamed to `hive.js.disabled`, serve restarted; session resumed
  with the SAME id (`ses_da5fe084affemdGre5U79nJwby` — serve-API
  resume); mail "Second report" sent; prompt "Say hello briefly, then
  finish."; **0 Stop frames** reached the HookServer with the plugin
  down, yet the watcher drained: `[opencode-watcher] drained pam
  (session ses_da5fe084affemdGre5U79nJwby)` and the drain prompt
  appeared in the session messages; cursor advanced.
- **E — serve-API resume: proven.** The same session id survived two
  serve restarts (phase C restart kept it, phase D restart kept it);
  the watcher reused the recorded id instead of creating a new session.

### Runs 1–3 — what broke, and what it taught (kept, not hidden)

- **Run 1 (08:38): A/B/C/D all failed.** Two harness bugs, both
  instructive: (1) the watcher was passed role `'sales'` (lowercase)
  while the generated config defines `"Sales"` — every turn failed
  with `Agent not found: "sales"`, prompts accepted by the API and
  then vanished (no message recorded); (2) the generated `opencode.json`
  points at the real vLLM (`localhost:8000`), unreachable here, so no
  turn could complete. The drain itself DID fire once (hive log
  `kind:"drain", count:1`), but no drain prompt ever landed as a
  message. Fixed in the harness: role verbatim from the registry,
  `baseURL` rewritten to the stub.
- **Run 2 (08:44): A PASS, B PASS, C FAIL, D FAIL (ENOSPC).** A and B
  passed as in run 4 (B: 26 tool frames, beats to `stop` at 11× Read).
  C failed because the session RESUMED with the old permission map
  (`webfetch: deny` at creation) — the `webfetch` calls errored with
  the hive hook's denial ("Only Pete uses the internet, and Pete is
  off…"), never reaching `permission.evaluate` as `ask`. D failed
  because `/tmp` (512 M tmpfs) hit 100% — the duplicate platform
  install `/tmp/oc-plat` (247 M) was removed (the binary already lives
  at `/tmp/opencode-bin`), freeing 247 M.
- **Run 3 (08:47): A PASS, D PASS, B/C FAIL — stub provider dead.**
  The stub process (pid 3733, since 08:23) was gone — last request
  08:45:17 — so every turn hung or returned empty and no tool call or
  permission evaluation ever happened. Cause of the stub's death was
  not established (it may have died on the ENOSPC episode or on an
  aborted streaming response); it was restarted and run 4 passed
  clean. A and D passed even with the model dead, because failed turns
  still emit Stop/idle and the watcher drains on idle.

## 6. Unit tests + typecheck

- New `test/opencode-bridge.test.cjs` (14 tests): translation (all
  kinds incl. unknown→null, tool mapping incl.
  `question→AskUserQuestion`, usage→Status with default/override
  limit), plugin source pins (`Plugin.define`, socket/seal wiring,
  Stop drain prompt) + transpile check, installer, `isSessionIdle`
  cases, watcher beats (idle+mail→prompted, busy→busy, bootstrap with
  role agent + model ref + on-shift prompt, 404→re-bootstrap,
  paused/at-prompt→skipped, unhealthy→no-server), hook reuse with a
  real hive + HookServer (OpenCode Stop drains, Claude Stop still `{}`,
  question-tool refusal, breaker feed, permission-ask → god inbox,
  usage → context gauge), spawn-branch seal sharing, `promptOnly` /
  `createSession` agent param.
- Updated: `test/opencode.test.cjs` (preset `canReceiveInbox` true,
  spawn-branch pins), `test/engine-readiness.test.cjs` (bar counts
  serve-API resume; `gaps('opencode') == []`),
  `test/provider-config.test.cjs` (eligible
  `['claude','codex','gemini','opencode']`, workersOnly `[]`),
  `test/retired-engine.test.cjs` (comments only).
- `npm run typecheck` (node + web): clean.
- Affected files: `test/opencode-bridge.test.cjs
  test/opencode.test.cjs test/engine-readiness.test.cjs
  test/provider-config.test.cjs` — 38/38 pass; plus
  `test/broadcast-targets.test.cjs test/build-engines-everywhere.test.cjs
  test/engine-availability.test.cjs test/hive-protocol-on-spawn.test.cjs
  test/retired-engine.test.cjs test/prerequisites-rows.test.cjs` —
  33/33 pass.
- Full suite: 4569 tests, **4500 pass, 16 fail**, 53 skipped (run
  2026-12-09 ~09:05–09:11 WET, `ELECTRON_DISABLE_SANDBOX=1 xvfb-run -a
  npm test`, ~17 min). Baseline was 4553 tests / 4484 pass / 16 fail,
  so the 16 new tests all pass and the failure count is unchanged.
  The 16 failures triage as: 9 × local-git (this VM's restricted git
  shim rejects `-c --version`), 2 × dock-scroll Electron (no D-Bus),
  1 × deep-path "too-long" (Linux allows longer paths than macOS),
  1 × index-write, 1 × secrets-file deleteSecret (root bypasses the
  read-only bits), 1 × timed-out PATH capture — all environmental, all
  in the baseline set — plus 1 REAL failure the full run caught:
  `test/silent-engine-wiring.test.cjs` pinned the HookServer observer's
  feed lines in `src/main/index.ts` by regex, and the Phase 3 opencode
  feed line broke the match. Fixed by updating the test to allow the
  new feed and to pin it explicitly (the observer now feeds
  `opencodeWatchers` too); re-run of that file passes 15/16 with only
  the environmental deep-path failure remaining.

## 7. Still unverified

- Real model / Qwen4 / vLLM on Ricardo's machine or a Mac: all of the
  above is stub-provider only. The drain, breaker, and stuck paths do
  not depend on model quality, but a real model's tool-call shapes,
  permission behaviour, and turn timing are unproven here.
- `permission.evaluate` with `effect: 'ask'` for `webfetch` specifically:
  unobserved live — the hive hook denies webfetch for workers first.
  The ask path itself is proven via `read`.
- The `question`-tool mapping (`question→AskUserQuestion` refusal) is
  proven at the HookServer level (unit test), not against a live
  OpenCode `question` call (the stub never emits one; `question` is
  disabled in the generated config).
- The PTY kill on breaker `stop` (index.ts `ptyManager.kill`) is
  reviewed, not executed live — the harness has no PTY.
- The stub provider died once mid-campaign for an unestablished reason
  (run 3); the acceptance harness should treat a dead stub as a failed
  precondition and stop, rather than timing out phase by phase.
