# Phase 5 — setup/onboarding: evidence

Date: 2026-12-09. Branch: `opencode`, local HEAD `203b5d7` (tree identical
to remote `rf-santos/dontbemichael` `opencode` `16b2888` at start).
Changes left UNCOMMITTED in the working tree, as instructed; nothing was
pushed.

## What landed

`src/main/engineSetup.ts` — the OpenCode parallel, without touching the
Claude paths except where generalisation required it:

- `findOpencodeFast()` — same search as `findClaudeFast()` (PATH + the
  npm/nvm/asdf/bun/pnpm/fnm bins), for the `opencode` binary
  (`.exe`/`.cmd` shims on Windows). The shared search was extracted to
  `findBinaryFast()`; `findClaudeFast()` behaviour is unchanged (its tests
  pass unmodified).
- `opencodeInstallScript()` — the preset's pinned
  `npm install -g @opencode/cli@2.2.7`, as a visible PTY script (unix echo
  banner + exit-code passthrough; one cmd.exe line, no double quotes, on
  Windows). There is NO native-installer branch — OpenCode ships no
  node-free installer, and the preset carries no `nativeInstallCommand`.
  A machine with no Node never reaches this script: the missing-CLI ladder
  (`cliInstall.ts`) routes it to node-then-npm or an honest manual hint.
- `parseOpencodeVersion()` / `opencodeVersionCommand()` — `opencode
  --version` parsing (bare `2.2.7` or `opencode version 2.2.7`); the
  Windows `.cmd` shim goes through `cmd.exe`, like `claudeAuthStatusCommand`.
- `readOpencodeSetupStatus()` (+ `OpencodeSetupStatus`,
  `opencodeProviderConfigured()`, `checkOpencodeProviderEndpoint()`) —
  CLI installed? `opencode --version` responds? provider configured?
  network test to the provider: `GET /v1/models` on the local vLLM
  (`http://localhost:8000/v1` by default), or a stored key for
  Anthropic/OpenAI. There is NO account sign-in for OpenCode, so the
  status carries no `signedIn`/`method` at all. A local vLLM that does not
  answer blocks (`detail: 'provider-unreachable'`); a cloud provider is
  judged by its stored key, with `providerReachable: null` (no live probe
  — the key was validated when saved).

`src/main/cliInstall.ts` — NOT rewritten. Verified only: the generic
`installInfoForProvider('opencode')` already returns the pinned command
with `nativeCommand: undefined`, so the ladder picks `npm` when npm is
usable and `manual` (an honest hint, never a doomed command) when it is
not. The ladder is also what installs OpenCode at first spawn
(`src/main/index.ts` `spawnAgentCore`, the generic missing-CLI branch),
so a clean machine gets OpenCode when the team first starts.

`src/renderer/src/components/GetMichaelReady.tsx` — the two rows are now
provider-aware: the first names the engine CLI (`OpenCode` for OpenCode,
`Claude Code` otherwise); the second is the model provider (`Provider` —
local vLLM / Anthropic / OpenAI — "No Claude sign-in needed") instead of
a Claude account, and the sign-in / API-key rows never render for
OpenCode. A missing OpenCode shows "It installs itself when the team
starts" with no Install button, and the auto-install effect never runs
the Claude installer for it. Claude rows are unchanged.

`src/renderer/src/components/OnboardingWizard.tsx` — the orchestrator
step shows the OpenCode blurb ("Use your own model, local or in the
cloud, with no Claude subscription."), a provider-aware intro/callout,
and hides the Claude Max plan box when the engine is not Claude; the
shared/own Claude account choice (`ClaudeAccountChoice`) only renders
when the engine is Claude. The engine list already read `BUILD_ENGINES`
via `onboardingEngineChoices()`; OpenCode was already god-eligible there
(`canReceiveInbox` since Phase 3).

`src/renderer/src/store/config.ts` — new `defaultGodModel(provider)`,
the preset's recommended orchestrator model, used by the wizard's initial
model and its per-engine reset: Michael's default model is
`local/qwen4-opencode` on OpenCode, `claude-opus-5-5` on Claude
(`modelForRole` in `src/main/config.ts` already resolved the same way).

`src/shared/modelCatalog.json` + `docs/model-catalog.json` (the remote
source — the two must agree, enforced by
`test/model-catalog-source.test.cjs`) — the OpenCode picker list is now
`CLI default`, `local/qwen4-opencode`, `anthropic/claude-sonnet-4-5`,
`openai/gpt-5`, `google/gemini-2.5-pro`, all in `provider/model` form.

## What was run

- `npm run typecheck` (node + web) — green, exit 0.
- Targeted tests (no full suite — the coordinator runs it at the end):
  `node --test test/opencode-setup.test.cjs test/provider-config.test.cjs
  test/model-catalog.test.cjs test/model-catalog-source.test.cjs
  test/model-catalog-remote.test.cjs test/cli-install-ladder.test.cjs
  test/get-michael-ready.test.cjs test/get-michael-ready-review.test.cjs
  test/i18n-keys-exist.test.cjs test/platform-neutral-copy.test.cjs
  test/onboarding-steps.test.cjs test/business-onboarding.test.cjs
  test/engine-readiness.test.cjs test/engine-availability.test.cjs
  test/agent-provider.test.cjs test/build-engines-everywhere.test.cjs
  test/opencode.test.cjs test/opencode-bridge.test.cjs
  test/opencode-folder-veto.test.cjs test/team-engine-from-michael.test.cjs
  test/edit-agent-engine.test.cjs`
  — **171 tests, 170 pass, 0 fail, 1 skipped** (the skip is a
  pre-existing platform-gated skip in the run set, not a Phase 5 test).
  New `test/opencode-setup.test.cjs` alone: **15/15 pass**.
- The vLLM probe ran against a REAL local stub HTTP server on
  `127.0.0.1` (ephemeral port, `node:http`, in
  `test/opencode-setup.test.cjs`): it asserted the probe is exactly
  `GET /v1/models` and returns ready when the stub answers 200, and
  `provider-unreachable` when the endpoint refuses the connection
  (`http://127.0.0.1:9/v1`). No live `opencode serve` was used in this
  phase, so there are no session IDs to record.

## What was verified live vs what was NOT

Verified live (this VM):

- All helpers above, with stubbed PATH/exec/fetch, plus the real local
  stub-HTTP vLLM probe described above.
- `opencode --version` parsing and the version-command shape (string
  level only — see below).
- The onboarding/config logic (model list, default model, blurb,
  account-choice hiding, Max-plan hiding) at source + catalog level.

NOT verified — needs Ricardo's Mac and/or a clean machine:

- No `opencode` binary exists on this VM (`command -v opencode`:
  not installed), so `findOpencodeFast` against a real install,
  `opencode --version` against a real binary, and the real
  `opencodeInstallScript` run were NOT executed. The `--version`
  output format (`2.2.7` bare) is parsed flexibly (any `x.y.z` in the
  output), but the exact bytes a real 2.2.7 prints were not observed
  here.
- No GPU and no local Qwen4/vLLM on this VM, so the local provider was
  only ever a stub HTTP server. A real vLLM at `http://localhost:8000/v1`
  answering `/v1/models`, and Michael actually starting on
  `local/qwen4-opencode`, still need Ricardo's machine.
- No clean-machine run: the end-to-end gate (fresh machine → setup
  installs OpenCode → local provider configured → Michael starts
  without a Claude login) was NOT performed.
- Main IPC is now wired for OpenCode setup (follow-up, 2026-12-09 — see
  § "IPC wiring" above): `engineSetup:status` answers with
  `readOpencodeSetupStatus()` and `engineSetup:install` runs the OpenCode
  installer for an OpenCode office. What is still NOT wired: the wizard's
  Ready step stays Claude-only (`withReady`), so an OpenCode office meets
  the Ready step through the Ask me card or Settings; and the OpenCode
  install path that actually runs is the spawn-time missing-CLI ladder,
  since the Ready step offers no Install button for OpenCode.

## IPC wiring (follow-up, 2026-12-09)

Phase 5 left main's IPC Claude-only; this follow-up wires it, still
UNCOMMITTED, nothing pushed.

`src/main/index.ts` — `engineSetup:status` resolves the provider first
(`inferAgentProvider('claude', p)`; unknown or missing reads as Claude, as
before). For OpenCode it answers with `readOpencodeSetupStatus()` — CLI
found by the new `opencodePathFast()` (same fast search as Claude),
`--version` by the new `opencodeVersionOf()` (`opencodeVersionCommand` +
`parseOpencodeVersion`, 10 s, Electron `net.fetch` for the probe so it
follows the system proxy) — mapped by `opencodeStatusToEngineStatus()` into
the shape the rows already speak. The one exception: while a Claude team
member is blocked, the card still speaks for them (the Claude path below),
as it did before OpenCode was wired. `engineSetup:install` takes the
provider now and runs `opencodeInstallScript()` in the same
`ENGINE_INSTALL_PTY` (`/bin/sh -c` on macOS/Linux, `command: 'opencode'`
with the script on Windows) instead of `claudeInstallScript()`.
`engineSetup:signIn` / `engineSetup:useApiKey` are Claude-only by design and
untouched. The Claude branches are byte-for-byte the old handlers except
the status now names its engine (`provider: 'claude'` on both returns), so
the Ask me card's dialog shows that engine's rows.

`src/shared/engineSetup.ts` — `EngineSetupStatus` gains two optional
fields: `provider` (which engine the status describes) and `detail`
(`version-unreadable` | `provider-unconfigured` |
`provider-unreachable`, OpenCode only; a missing CLI needs none —
`installed: false` already says so). `engineSetupPhase` is unchanged: a
ready OpenCode provider maps to signed-in (phase `ready`), a blocked one
to signed-out (phase `signin`, which never opens the office).

`src/main/engineSetup.ts` — new `opencodeProviderKindForModel()` (the god
model's `provider/model` ref names the kind: `local`, `anthropic`,
`openai`, anything else) and `opencodeStatusToEngineStatus()` (the mapping
above; `forTeam` passes through).

`src/preload/index.ts` — `engineSetupInstall(provider?)` now forwards the
provider; `engineSetupStatus(provider?)` already did.

`src/renderer/src/components/GetMichaelReady.tsx` — `install()` passes the
provider. The provider row now reports the live probe: unreachable or
unconfigured blocks with a retry, a version-unreadable CLI leaves the
provider waiting; the CLI row says the version could not be read instead
of a green Installed. OpenCode still never auto-installs here and its
missing row still offers no Install button (the spawn ladder owns the
install, including a machine with no Node); the wired install is started
by hand only. The sign-in / API-key rows still never render for OpenCode.

`src/renderer/src/components/EngineSetupCard.tsx` — the dialog now gets
`provider={status.provider}` (it rendered Claude rows for every engine
before), and the card's subtitle is provider-aware instead of always
saying the Claude account isn't signed in.

`src/renderer/src/i18n/locales/en.json` — four keys, English only:
`providerUnreachable`, `providerUnconfigured`, `versionUnreadable`,
`cardNotInstalledOpencode`.

`src/renderer/src/components/OnboardingWizard.tsx` — verified, unchanged:
the Ready step stays Claude-only (`withReady = isClaudeProvider(...)`,
pinned by `test/get-michael-ready.test.cjs`), and the Max plan box and the
shared/own Claude account choice stay hidden for OpenCode. An OpenCode
office meets the Ready step through the Ask me card or Settings, not the
wizard.

## What was run (follow-up)

- `npm run typecheck` (node + web) — green, exit 0.
- Targeted tests (no full suite — the coordinator runs it at the end):
  the Phase 5 list plus new `test/opencode-setup-ipc.test.cjs` (9 tests:
  kind mapping, status mapping incl. the phase each mapped status drives,
  main's dispatch pins for status/install, unknown/missing provider →
  Claude, the install script run against a fake npm, the bridge carrying
  the provider, the provider row and the card naming the engine) plus
  `test/claude-sign-in-settings.test.cjs`, `test/needs-you-poller.test.cjs`
  and `test/silent-engine-wiring.test.cjs` — **204 tests, 203 pass,
  0 fail, 1 skipped** (the same pre-existing platform-gated skip as the
  Phase 5 run).
- Two stale source pins needed updating for the intended change (both kept
  their intent): `test/get-michael-ready-review.test.cjs` (the restart
  return now also names `provider: 'claude'`) and
  `test/claude-sign-in-settings.test.cjs` (the auto-install condition
  gained `&& !isOpencode` in Phase 5, which that file's pin had never been
  updated for — it was failing before this follow-up, unnoticed because
  Phase 5's targeted run did not include that file).

## What is still unverified (follow-up)

- No `opencode` binary on this VM, so `opencodePathFast` against a real
  install, `opencodeVersionOf` against a real binary, and the real
  `opencodeInstallScript` run were NOT executed (the script was run
  against a fake npm only). The `--version` output format is still parsed
  flexibly, its exact bytes unobserved.
- No GPU and no local Qwen4/vLLM on this VM, so the live probe only ever
  ran against a stub HTTP server. A real vLLM at
  `http://localhost:8000/v1` answering `/v1/models`, and Michael actually
  starting on `local/qwen4-opencode`, still need Ricardo's machine.
- No clean-machine run: the end-to-end gate (fresh machine → setup
  installs OpenCode → local provider configured → Michael starts without
  a Claude login) was NOT performed. The install path that actually runs
  today is still the spawn-time missing-CLI ladder; the wired
  `engineSetup:install` for OpenCode has no button in the Ready step.
- No `opencodeBlocked` equivalent of `claudeBlocked` exists: an OpenCode
  agent that cannot start is not remembered for a restart once OpenCode
  turns ready (the ladder self-heals a missing CLI in place, and a down
  vLLM does not block spawn — it fails at the first prompt). The status
  carries no `restart` list for OpenCode.

## Findings on the way

- `docs/model-catalog.json` must be edited together with the baked
  `src/shared/modelCatalog.json`: the source test fails the run when
  they disagree (caught immediately; both now carry the new list).
- Two `get-michael-ready.test.cjs` source pins needed updating for the
  intended Phase 5 change (the auto-install condition gained
  `&& !isOpencode`; the missing row became a provider ternary). Claude
  behaviour in those pins is unchanged.
