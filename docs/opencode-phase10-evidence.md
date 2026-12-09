# Phase 10 — OpenCode UI: evidence

Date: 2026-12-09. Branch: `opencode`. OpenCode pinned 2.2.7, Node 20+.
Stub provider only — this VM has no GPU and no local Qwen4/vLLM, so no
real-model testing is claimed anywhere below.

## 1. What changed

### Engine picker, model selector, resume button (verified, no fix needed)
- `AddAgentModal.tsx` and `EditAgentModal.tsx` already filter by
  `BUILD_ENGINES` (`['claude', 'opencode']`), and the model selectors use
  `modelsForProvider(provider)` — OpenCode already surfaced in the engine
  picker, the model selector and the floor's cross-provider picker. No
  change; pinned by a source assertion in `test/opencode-ui.test.cjs`.
  (The Add Agent dialog has no resume-session field in the current UI —
  the main-side typed-`sid` path is defensive only; the new session
  branch handles it if a caller ever passes one.)

### Resume: the `--session` branch
- `src/shared/agentProvider.ts`: the preset gains `resumeViaSession?: boolean`;
  OpenCode sets it `true` and still carries no `resumeFlag` /
  `resumeSubcommand`. Claude (`--resume`) and Codex (`resume`
  subcommand) are untouched.
- `src/main/index.ts` (`spawnAgentCore`): the generic resume block gains
  the session branch. When a session id is requested (explicit typed id,
  else the registry's recorded id) and the provider resumes via session,
  main checks the row is still in the server's `opencode.db`
  (`opencodeSessionExists`, new in `src/main/opencodeUsage.ts`, same
  read-only better-sqlite3 seam as the Phase 8 usage reader) and only
  then claims `didResume = true` — nothing rides in argv, because the
  watcher reuses the recorded id on its first beat (Phase 3). A typed id
  is recorded first (`recordSession`, which refuses another member's
  session). A missing row starts fresh, and a typed id that is not there
  sets `resumeNotFound` instead of silently resuming. `requireResume`
  still refuses the spawn when no resume was claimed, exactly as for
  Claude.
- Renderer (`CommandCenterPanel.tsx`): the non-god Restart & Continue
  button now shows for OpenCode too (`agentPreset.resumeViaSession` —
  before, the condition hid it for every OpenCode worker); the god row's
  button was already unconditional and now actually works for an
  OpenCode god. `restartWithModel`'s pre-check gains the OpenCode leg:
  a recorded id that is no longer in the database gives up on resume
  (soft for a model change, hard for an explicit continue), mirroring
  the Claude transcript check via the new `opencode:sessionExists` IPC.
  `respawnResumed` (the restart-needed flow, `useHive.ts`) goes through
  the same spawn path, so it resumes OpenCode agents too.
- New IPCs: `opencode:sessionExists` (agentId, sessionId → boolean) and
  `opencode:serverPort` (agentId → deterministic port), bridged in
  `src/preload/index.ts`.

### Session event stream (the Work tab)
- The 2.2.7 message shapes were probed live first (§2), then mapped by
  `src/shared/opencodeSessionFeed.ts` (`opencodeSessionFeedEntries`):
  user prompt, assistant text, tool call (name + file path / command +
  status + first result line). `idle` markers and unknown shapes are
  skipped, text is truncated, entries are chronological (oldest first).
- New `src/renderer/src/components/OpencodeSessionStream.tsx`: polls
  `opencode:sessionFeed` every 2 s while mounted, follows the newest
  entry like a terminal tail, shows the session id and its outcome
  (`working…` / `done` / the reported outcome), and the empty states
  (no session yet / stream unavailable).
- New `opencode:sessionFeed` IPC in main: resolves the agent's recorded
  session id, reads `GET /api/session/{id}/message` + the session
  (outcome) through an `OpencodeClient` built with the agent's hook
  secret — the same credentials the watcher uses — and returns the
  mapped feed.
- `AgentDetailPanel.tsx` (team members) and `CommandCenterPanel.tsx`
  (the god) show the stream instead of `PtyTerminalView` when the agent
  runs on OpenCode; the message composer / owner bar below it is
  unchanged, and Claude/Codex/Gemini keep the PTY. `terminalPool.ts`
  needed no change: the serve PTY still exists (the pool manages its
  xterm on restart), it is only no longer the thing the Work tab shows.
- The stream polls the message list, not `/api/event`: the SSE endpoint
  answers `200 text/event-stream` (verified in the probe) but only emits
  on activity, and a 2 s poll of the message list is the same cadence
  the watcher already uses.
- Drive-by fix from the probe: the API returns messages **newest
  first**, but `listSessionMessages`' docstring said newest last and
  `extractAssistantText` took the last text in array order — the OLDEST
  turn once a session had two. Both are fixed: the docstring, and the
  extractor now scores by `time.created` when present (a timeless list
  keeps last-wins, so the old stub-shaped test still passes).
  `sendPrompt` has no production caller today (tests only), so the
  extractor bug bit nothing live — but the feed reads the same list, so
  it is fixed here, with a unit test, rather than left for the feed to
  inherit.

### Settings
- New `src/renderer/src/components/OpencodeSettings.tsx` (Settings >
  Agents): one block per OpenCode member — model provider, model, and
  server port (live from `opencode:serverPort`: one `opencode serve`
  per agent on 127.0.0.1). The provider label mirrors the Phase 6
  migration (a bare Claude id migrates by family at spawn); the model
  shown is the saved id. It hides itself when nobody runs on OpenCode.
- `ClaudeSignInSettings.tsx` now returns null when the engine status is
  for OpenCode (god on OpenCode, no Claude member blocked) — before,
  it rendered Claude sign-in rows with no provider passed, so an
  OpenCode office could see a "Claude sign in" card. When a Claude
  member is blocked the status comes back Claude (`forTeam`) and the
  card still shows.
- `SettingsModal.tsx` renders `<OpencodeSettings />` next to
  `<ClaudeSignInSettings />` in the Agents section, so an office shows
  exactly the engine rows it has.
- `EngineSetupCard.tsx`: the doc comment said "while Claude Code is
  missing or signed out" for a card that is provider-aware since
  Phase 5 — now "while the engine is missing or signed out".
- English text only, as today (`opencodeStream` + `settings.opencode`
  keys in `en.json`).
- Observed, deliberately unchanged: the Settings default-model picker
  (`agentModels()`) lists Claude ids only — the default model is stored
  as a Claude id by design and migrates at spawn (Phase 6), so the
  picker still works for an OpenCode office; making it
  provider-aware is a follow-up, not a Phase 10 regression. The Claude
  plan-price row likewise stays (it prices Claude work for Pulse; an
  OpenCode-only office prices local work at $0 already).

### Connector-lookup house rule
- `src/main/hive.ts`: new `CONNECTOR_LOOKUP_HOUSE_RULE_OPENCODE` and
  `OFFICE_HOUSE_RULES_OPENCODE`. Rule 11 for an OpenCode office is the
  same connector-first rule, but the lookup is over the app's own
  integrations and the card asks the owner to add one in the app
  (Settings, Connections, Integrations) — it never names the Claude
  account, and ends "Never suggest a Claude connector: this office runs
  on OpenCode, which has no Claude account, so a connector on the
  owner's Claude account would not reach this team." The GitHub
  exception is unchanged. `houseRules(provider?)` picks the variant;
  the three `injectedPrompt` call sites pass `meta.provider` and
  `tellHouseRules` passes the agent's provider, so an OpenCode agent's
  `hive-protocol.md` carries the OpenCode wording (verified live, §3D)
  and a Claude agent's keeps the Claude wording byte-identical (the
  pins in `test/research-routing.test.cjs` still hold).
- The Claude rule text itself is untouched.

### Restart-needed card for OpenCode MCP grants (implemented, not a gap)
- It fit the existing system without inventing one: the renderer's
  restart queue (`connectorsPendingRestarts` /
  `onConnectorsRestartNeeded` → `setPendingRestart(..., {reason:
  'connectors'})` → `respawnResumed`) is provider-blind; only main's
  sig was Claude-shaped. New `opencodeMcpGrantSig` (pure, in
  `src/main/opencodeMcp.ts`) builds the sig from the same capability
  predicates the spawn flow merges into `opencode.json` (mail /
  integrations / git / WhatsApp / owner-added MCP ids, sorted — the
  per-spawn broker token is deliberately not in it, it rotates every
  spawn). `connectorPlans` now records the agent's provider, main
  computes the OpenCode sig at spawn (`opencodeConnectorStart`), and
  the config watcher + `connectors:pendingRestarts` dispatch on it, so
  a grant change after spawn asks for a restart to apply it, resuming
  the session. Workers get a sig tracked like Claude's (their block
  stays empty, as before).

## 2. Live probe (message shapes) — 2026-12-09

Binary re-downloaded from the v2.2.7 GitHub release
(`opencode-linux-x64.tar.gz`, `--version` → `opencode v2.2.7`).
Stub-tools provider on 127.0.0.1:8765 (canned, labelled, NOT a real
model): a prompt about the canary gets a `read` tool call, then a
`shell` call, then text. Harness `/tmp/oc10/run-probe.cjs`, repo's own
`generateOpencodeAgentFiles` + `startOpencodeServer` + `OpencodeClient`.

Session `ses_da46f9075ffezhz6bWzRSncVgU`, outcome `succeeded`, 5
messages (`/tmp/oc10/messages.json`), API order newest first
(`time.created` descends down the array):

- `user`: `{type, text, time: {created}}`
- assistant text: `{type: 'assistant', content: [{type: 'text',
  text: 'all done'}], model, agent, time: {created, streamed,
  completed}, tokens, cost, finish}`
- assistant `read`: `content: [{type: 'tool', id: 'call_read_1',
  name: 'read', executed: false, state: {status: 'completed', input:
  {path: '/tmp/oc10/canary.txt'}, content: [{type: 'text', text:
  'Read file /tmp/oc10/canary.txt, lines 1-1\n1:
  canary-content-123'}], metadata: {truncated: false}}, time:
  {created, ran, completed}}]`
- assistant `shell`: same shape, `name: 'shell'`, `input: {command:
  'echo hello-from-shell'}`, result `'hello-from-shell\n'`,
  `metadata: {status: 'completed', truncated: false, exit: 0}`
- `idle`: `{type: 'idle', time: {created}}` — a session marker, no text.

`GET /api/event` answers `200 text/event-stream` (no frames in 4 s
idle — it only emits on activity, as expected).

## 3. Live acceptance — 2026-12-09 (`/tmp/oc10/run-acceptance.cjs`)

Real `opencode serve` 2.2.7 + stub-tools provider. **PASS**, all four:

- **A. Resume across a serve restart.** The probe session
  `ses_da46f9075ffezhz6bWzRSncVgU` still answers
  `GET /api/session/{id}` with outcome `succeeded` on a FRESH serve
  (same machine DB) — the exact claim the spawn path makes when it
  checks `opencode.db`. A bogus id (`ses_doesnotexist123`) 404s, so a
  stale id starts fresh instead of silently resuming.
- **B. Newest reply wins.** Two prompts in one session; after the
  second, `extractAssistantText` returns `"second reply"`, not the
  first turn's `"all done"`.
- **C. Feed over live messages.** 6 entries, kinds
  `user,tool,tool,assistant,user,assistant`: prompt → read
  (`/tmp/oc10/canary.txt`) → shell → reply → second prompt → second
  reply.
- **D. House rule in the generated files.** A real `HiveManager`
  office: the OpenCode member's `hive-protocol.md` carries rule 11 in
  its OpenCode wording and no Claude-account instruction; the Claude
  god's injected prompt keeps the Claude wording.

## 4. Tests and typecheck

- `npm run typecheck` green (node + web).
- New `test/opencode-ui.test.cjs`: **15/15 pass** (incl. the real-DB
  half under Electron's Node). Covers the preset, the feed mapper on
  the verbatim probed fixture, `opencodeSessionExists` (fake opener +
  real `opencode.db`), the MCP grant sig, the house-rule variant (plus
  the Claude wording untouched), the extractor ordering fix, and
  source pins for the main dispatch, the preload bridge, the panel
  wiring and the Settings gating.
- Targeted re-run of the 14 affected files (opencode ×10,
  engine-readiness, provider-config, claude-connectors,
  research-routing): **258 pass, 0 fail, 3 skipped** (pre-existing
  platform skips).
- Two stale source pins updated for the intended change (the same
  precedent as Phase 5): `research-routing.test.cjs` (the
  `houseRules(meta.provider)` call in the no-business-folder prompt)
  and `claude-connectors.test.cjs` (the `connectorPlan` ternary now
  carries the OpenCode sig, and the recorded plan carries `provider`).
- Full suite 2026-12-09: **4596 tests, 4577 pass, 19 fail**
  (first run; `npm test exit=1`, log `/tmp/oc10/full-suite.log`).
  16 of the 19 are the known environmental set (9 local-git shim, 2
  dock-scroll headless timeouts, 1 case-study screen as root without
  `--no-sandbox`, 1 deep-path on Linux, 1 index-write, 1 secrets-file,
  1 timed-out PATH capture — the case-study screen is the third
  Electron UI failure of the plain headless run; it passes under
  `ELECTRON_DISABLE_SANDBOX=1` + `xvfb-run`, as in Phase 4). The other
  3 were real and are fixed below; second full run after the fixes
  (log `/tmp/oc10/full-suite-2.log`): **4596 tests, 4580 pass, 16
  fail — all 16 the known environmental set** (9 local-git shim, 2
  dock-scroll headless timeouts, 1 case-study screen as root without
  `--no-sandbox`, 1 deep-path on Linux, 1 index-write, 1 secrets-file,
  1 timed-out PATH capture). No no-dash or add-business failure
  remains.
- Drive-by fixes the first full run caught (all in the same commit):
  the no-dash rule (test/no-dashes.test.cjs) failed on two Phase 10
  strings — `opencodeStream.noSession` carried an em dash and
  `OpencodeSettings.tsx` used `'—'` as the unknown-model fallback —
  both reworded with no dash; the same scan then caught three Phase 5
  strings with the same fault (`onboarding.orchestrator.cliAgentOpencode`
  in en.json and in the `OnboardingWizard` fallback, and
  `engineSetup.infoOpencode` / `providerOpencode`, including the
  hyphen in "sign-in", now "sign in"), fixed the same way; and the
  add-business wizard pin was stale since Phase 5 (it expected
  `{step === 'ready' && add && (` but Phase 5 added
  `isClaudeProvider(godProvider)` to the condition), updated to the
  current condition. The opencode-ui English-strings pin was updated
  for the reworded `noSession`. Targeted re-run after the fixes of the
  7 affected files (no-dashes, add-business, opencode-ui,
  opencode-setup, opencode-setup-ipc, english-only, i18n-keys-exist):
  **59 pass, 0 fail**; `npm run typecheck` green (node + web).

## 5. Still unverified / known gaps

- No real Qwen4/vLLM and no real cloud keys on this VM: everything
  above is stub-provider only. A real model calling tools end to end
  would exercise the feed's tool rows with real tool variety (the
  mapper skips unknown shapes rather than breaking).
- The stream view and the Settings cards in the built app: the
  components typecheck (web) and the feed is unit-tested on live
  message JSON, but the clicked Work tab / Settings > Agents in the
  running Electron app was not exercised headless (the dock-scroll
  tests already time out in this VM for environmental reasons).
- The `opencode:sessionFeed` IPC handler itself runs only in Electron
  main; its two client calls (`listSessionMessages`, `getSession`) are
  the ones the acceptance run exercised live.
- `opencodeSessionExists` reads the DB while the old serve is dead
  (restart path) or absent (Add Agent path); a readonly SQLite reader
  alongside a live writer was not exercised, and is not a path the
  spawn takes.
- The wizard's Ready step stays Claude-only by design (Phase 5) — an
  OpenCode office meets Ready via the Ask me card or Settings.
  Untouched here.
- The Settings default-model picker and the Claude plan-price row stay
  Claude-shaped (see §1, Settings) — follow-ups, not regressions.
