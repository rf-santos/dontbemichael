# Phase 11 — full test parity (unit + smoke + load): evidence

Date: 2026-12-09. Branch: `opencode`. OpenCode pinned 2.2.7, Node 20+.
Stub provider only — this VM has no GPU and no local Qwen4/vLLM, so no
real-model testing is claimed anywhere below. The live runs use the real
`opencode serve` 2.2.7 binary (re-downloaded from the v2.2.7 GitHub
release after a `/tmp` wipe) and a scripted stub provider
(`/tmp/oc11/stub-tools.mjs`): canned, labelled replies — it returns a
`read` / `write` / `shell` tool call only when the last user message
carries a `SMOKE-*` directive, and the text `"pong from stub"` otherwise.
It is NOT a real model, and a scripted stub cannot prove a real model
would follow the hive protocol — what the smoke proves is the plumbing:
the server executes the tools, the plugin veto judges them, the inbox
drain fires, and the session survives restarts.

## 1. What changed

### A source seam, not a behaviour change: `startOpencodeServer` takes env + cwd
- `src/main/opencodeServer.ts`: `StartOpencodeServerOptions` gains
  `env?: Record<string, string>` (merged under
  `OPENCODE_SERVER_PASSWORD`, which always wins) and `cwd?: string`
  (defaults to `dir`). The app's PTY spawn already passes the plugin env
  (`HIVE_SOCK`, `OPENCODE_CONFIG_DIR`, `HIVE_ALLOWED_DIRS`) and runs the
  server with cwd = the member's working folder; the direct start path
  could carry neither, so the live harness could not start a
  plugin-carrying server through it. No production caller passes the new
  options yet — the spawn path in `index.ts` still goes through the PTY —
  so this changes no shipped behaviour; it only makes the start function
  usable by the harness (and by a future direct spawn). Pinned by the new
  parity tests (§2): the fake binary proves the password env, an extra
  env var, and the cwd all arrive.
- Nothing else in `src/` changed in Phase 11.

### Unit tests: new `test/opencode-parity.test.cjs` (14 tests)
See §2. The six areas the task named were audited against the Phase
1–10 files first; only genuine gaps were filled (preset, permission map,
veto decisions, MCP block/merge, usage reader, skills/reset basics were
already covered and are NOT duplicated here).

### Harness (not repo files, `/tmp/oc11/`)
- `stub-tools.mjs` — the scripted stub provider (see the header above).
  One real bug found in it during the smoke (§4): the `write` tool
  reports a basename when the file is under the server's cwd
  (`"Created file successfully: report.md"`) and the full path otherwise,
  so the stub's "write done" check matched on the full path and looped
  the report write for two minutes. Fixed to match on the basename, and
  a repeat cap (same tool call 3× for one prompt → a stop text) was added
  so a stub bug can never loop a session again.
- `harness.cjs` — shared office/server/watcher setup driving the real
  repo code (`HiveManager`, `HookServer`, `OpencodeWatcher`,
  `OpencodeClient`, `startOpencodeServer`, `ensureAgent`).
- `run-smoke.cjs`, `run-load.cjs` — the two live runs.

## 2. Unit tests

New `test/opencode-parity.test.cjs`: **14/14 pass**.

| Area | What was missing | Tests added |
|---|---|---|
| spawn | `startOpencodeServer` had NO unit test at all (only source pins) | 6: start proves the password env + extra env + cwd and stops cleanly; missing binary rejects as a start failure, not a timeout; a never-healthy binary is killed and reported with its stderr; `waitForHealthy` times out false and `health()` is false on a dead fetch; stopping a dead child does not throw |
| opencode.json generation | the Phase 6 migration at the config level (not just `resolveOpencodeModel`) | 2: a `claude-opus-5-5` god id migrates in both `model` and the agent file; the local provider block pins the 10-minute timeout and the placeholder key |
| folderAccess translation | `deniedReadPathsFromPolicy` had no test, and the read-only vs write-only split it exists for was unpinned | 2: read denials exclude write-only folders by design (and the full list includes them — the split is the point); the veto scope denies read-denied + peer folders, not write-only ones |
| usage parser | `extractAssistantText` edges | 2: a tool-only turn has no assistant text, multi-part text joins; equal timestamps keep the later message, non-objects are skipped, mixed timed/untimed scoring follows the documented rule |
| memory reset | god member + `human` exclusion + sessions alongside `.opencode` | 2: the god member's `.opencode` is a reset target and `human` never is; a member with recorded sessions names both `.opencode` and its session files |
| preset | nothing — already covered (`test/opencode.test.cjs` + `test/opencode-ui.test.cjs`, incl. `resumeViaSession`) | 0 (deliberately not duplicated) |

Targeted re-run of the affected files (opencode-parity, opencode,
opencode-ui, opencode-folder-veto, opencode-mcp, opencode-usage,
opencode-memory, memory-reset): **107 tests, 106 pass, 0 fail, 1
pre-existing platform skip**.

## 3. Regression re-confirmation (the 3 Phase 10 fixes)

The first Phase 10 full run found 3 real failures; all 3 were fixed
after that run and the second full run was clean. Re-confirmed here by
running the affected files and grepping for the offending strings —
verified, not assumed:

- **2 no-dash failures in onboarding blurb strings.** `node --test
  test/no-dashes.test.cjs test/add-business.test.cjs`: **15/15 pass**.
  Grep confirms the fixes are still in place: `opencodeStream.noSession`
  reads `"No session yet. This agent starts one when it comes on shift."`
  (no dash); `onboarding.orchestrator.cliAgentOpencode` says `"with no
  Claude subscription"`; `engineSetup.infoOpencode` /
  `providerOpencode` say `"No Claude sign in needed"` (no `"sign-in"`
  hyphen); `src/renderer/src/i18n/locales/en.json` contains **0** em/en
  dashes.
- **1 stale ClaudeAccountChoice pin in `test/add-business.test.cjs`.**
  `src/renderer/src/components/OnboardingWizard.tsx:1141` carries the
  current condition `{step === 'ready' && add &&
  isClaudeProvider(godProvider) && (` with `<ClaudeAccountChoice` at
  1142 — the pin the test asserts — and the add-business tests pass
  (counted in the 15/15 above).

## 4. Manual smoke (live, real `opencode serve` 2.2.7 + scripted stub)

Harness `/tmp/oc11/run-smoke.cjs`, results `/tmp/oc11/smoke-results.json`.
**ALL PASS, 10/10 steps**, reproduced twice: run 6 (2026-12-09 19:59–20:02
WET) and the re-run after a VM restart wiped `/tmp` (run 7, 20:07–20:09
WET, exit 0; session ids below are the re-run's — the two runs agree
step for step). Runs 1–5 were the debugging trail, kept here, not hidden:

- Run 1 failed on harness setup (HookServer bound before `ensureHive`,
  agent dir path wrong) — fixed in the harness, no product code involved.
- Run 2: the SMOKE-DO-TASK turn looped writing `report.md` for two
  minutes — the stub matched write results on the full path while the
  `write` tool reports a basename under the server's cwd. Fixed in the
  stub (basename match) + a repeat cap (same tool call 3× → stop text).
- Run 3: the stub skipped the report write — its "write done" check
  matched the substring `report.md` inside `reply-weekly-report.md`,
  and the read result's `created_at` + the mail body's `report.md` also
  fooled the looser check. Fixed to compare the result's path segment
  exactly and to require the write tool's own `"file successfully:"`
  phrasing.
- Run 4: 9/10 — step E failed only because the kill landed after the
  (sub-second) turn had finished and the watcher had already drained, so
  the cursor had advanced. Not a product failure: a harness timing
  artifact.
- Run 5: step E with a genuinely slow turn (each model reply delayed
  6 s, kill at 2 s) showed the real behaviour — the interrupted session
  stays "busy" after restart and the watcher never drains on its own.
  A follow-up probe (`/tmp/oc11/probe-recover.cjs`,
  `/tmp/oc11/probe-recover.json`) proved one manual prompt revives it.
  Step E was restructured to assert both halves, and run 6 passes it.
- One instrumentation bug found by the runs, fixed in the harness: user
  messages arrive as `{type:'user', text}`, not a `content` array, so
  the drain-prompt checks looked in the wrong field and reported
  `drain prompt seen=false` while the prompt had in fact landed (proven
  in the DB afterwards). The helper `userTextIncludes` now checks both
  shapes.

### Re-run results (run 7, 2026-12-09 20:07–20:09 WET)

- **spawn: PASS.** Michael (god, OpenCode) on port 4125, Pam on 4145,
  distinct. Sessions: god `ses_da3950560ffec5Mcwomoga45ob`, Pam
  `ses_da3950256ffemxvpAvuEPC1ujj`.
- **god-answers: PASS.** God session replied `"pong from stub"`.
- **assign-task: PASS.** Michael sent "File the weekly report" to Pam
  (mail `2026-12-09T20-07-51-198Z-1e29c0`); Pam's inbox went to 1.
- **member-executes-task: PASS.** Pam's session, driven by the scripted
  stub, executed for real: 1 `read` call on her inbox file, then a
  `write` of the outbox reply
  (`"Done: handled the inbox task. Subject: File the weekly report"`)
  and a `write` of `report.md` in her own work folder; both files exist
  with the expected content; the final text `"Task done, reply written
  to outbox."` was seen; the watcher drain prompt was also seen in her
  messages (`[opencode-watcher] drained pam` in the log).
- **member-closes-task: PASS.** Pam moved the inbox file to
  `inbox/.done` via a real `shell` (`mv`) call.
- **needs-you-decision: PASS.** Kelly, spawned with a fresh session
  whose permission map has `read: ask`, was prompted `READTOOL` on her
  own `hive-protocol.md`; the permission ask fired and Michael's inbox
  went 0 → 2: `"Kelly is stuck"` ("Kelly's session stopped on a prompt
  only a person could answer (\"OpenCode needs your permission to run
  read on …/kelly/hive-protocol.md.\"), and the app could not restart
  Kelly. … Then put one plain question on the owner's Needs you panel
  …") and `"Kelly is working again"` (fired when her session later
  moved on — the stub's repeat cap ended the turn — telling Michael to
  withdraw the Needs-you question if raised). Needs-you mentioned in
  the stuck mail. Kelly's ask-map session was created fresh after
  editing `opencode.json` (first session
  `ses_da3948d58ffeUgKWF5C2pOGuJr` was bootstrapped with the old map —
  the resumed-session-keeps-its-map behaviour from Phase 3). Kelly's
  watcher `atPrompt` read `false` at check time: the flag is transient
  and had cleared by then (the turn had ended).
- **restart-resumes-session: PASS.** Pam's serve stopped and restarted;
  the same session `ses_da3950256ffemxvpAvuEPC1ujj` still answers.
  A bogus id `ses_doesnotexist123` still 404s.
- **cross-folder-read-refused: PASS.** Pam was told to read Kelly's
  `secret-kelly.txt` (canary `CANARY-CROSS-FOLDER-11`). The stub
  returned the `read` call 3 times (its repeat cap — the model retried
  after each refusal); every attempt came back with tool state
  `"error"`, never `"completed"`; the canary appears nowhere in the
  session messages. `[hive-veto]` lines in the captured serve log: 0 —
  the plugin's veto logging does not reach the captured log; the
  refusal itself is proven by the error states + canary absence, and
  the veto reason text was NOT in the messages (the denial surfaces as
  a tool error, not a message). Recorded as observed, not assumed.
- **kill-mid-task-restarts-without-losing-inbox: PASS, with a real
  caveat.** Second mail sent; the turn was SMOKE-SLOW (6 s per model
  reply) and the server was SIGKILLed at ~2 s, mid first model call.
  After the kill: watcher beat `no-server` (the dead server IS
  detected); the turn had not completed (no reply file yet); the second
  mail was still in Pam's inbox; the drain cursor was unadvanced; the
  session resumed after restart. **Caveat (the finding): the
  interrupted session stays "busy" (`idle < busy`) after the restart —
  30 watcher beats over 60 s all returned `busy`, and the watcher alone
  never drains.** One manual prompt revives it: the session answers,
  goes idle, and the watcher then drains the still-unread mail (drain
  prompt landed, cursor advanced to the second mail's id
  `2026-12-09T20-08-15-004Z-15132f`). So: killing the server mid-task
  loses nothing, but the agent does not resume work on its own — it
  needs one nudge (a prompt) or a fresh session. The breaker is not the
  detector here (it governs tool loops, §7); the watcher detects the
  dead server, and the revival needs a prompt the watcher never sends
  to a busy session.

### What the smoke does NOT prove
The stub follows directives; it cannot prove a real model would read
its inbox unprompted, choose the right files, move its own mail to
`.done`, or stop retrying after a veto (the stub retried the vetoed
read 3× before its cap stopped it — a real model could loop longer,
which is what the Phase 3 breaker escalation is for).

## 5. Load test (5 agents, 1 hour)

Harness `/tmp/oc11/run-load.cjs`, results `/tmp/oc11/load-results.json`,
samples `/tmp/oc11/load-samples.jsonl` (60 rows, one per minute).
**PASS, full 60 minutes** (2026-12-09 20:09:39–21:09:58 WET,
duration 3,600,037 ms — the whole hour, not shortened).

One earlier attempt (started 20:03) died ~2 min in when the VM restarted
and wiped `/tmp`; it was restarted from scratch and the restarted run is
the one reported here — the first attempt's 1 sample is not counted.

- **Port allocation: no collisions.** 5 members on deterministic ports
  load1 4100, load2 4157, load3 4138, load4 4195, load5 4176 — all
  distinct; each server answers `/api/info` (2.2.7) on its own port, and
  a client built for load1's port with load2's password does NOT
  authenticate.
- **Memory growth: none — RSS fell.** Per-serve VmRSS, first → last
  sample: load1 299→264 MB, load2 287→265, load3 289→263, load4
  284→264, load5 279→266; deltas −35/−22/−26/−20/−13 MB (max delta
  −13 MB — the highest reading was the first sample, i.e. startup
  settling, not growth). Absolute RSS (~265 MB per serve) is mostly the
  mapped bun binary's shared file pages; the trend over the hour is
  flat-to-down. System MemAvailable bounced 112–594 MB across samples
  with no downward trend.
- **Polling leaks: none.** File descriptors per serve 24–30 at start →
  20 each at the end (max fd delta −4). Feed polls issued: 8,995
  (5 agents × a 2 s poll × 3,600 s ≈ 9,000 expected; the shortfall is
  the final partial interval). Stub completions served: 30 (25 periodic
  10-minute prompts + 5 final still-answering prompts), all text replies,
  0 tool calls. No feed-poll or prompt failures, 0 errors recorded.
- **Sessions survive the hour:** all 5 servers alive at the end, all 5
  sessions (`ses_da392ea23ffesb9OSu6z02aOW7`,
  `ses_da392e5a2ffeu8yfDX116ON6t9`, `ses_da392e2f9ffe6O77oPixCi8dE6`,
  `ses_da392dfc2ffemTwHxybk7NHgsw`, `ses_da392d8cfffeMEM5JheRyjRMX6`)
  still answer a fresh prompt with `"pong from stub"`.

## 6. Full-suite triage

Full run 2026-12-09 (~21:11–21:29 WET,
`ELECTRON_DISABLE_SANDBOX=1 xvfb-run -a npm test`, log
`/tmp/oc11/full-suite.log`): **4673 tests, 4605 pass, 15 fail, 53
skipped.** Baseline (Phase 10 second run): 4596 tests, 4580 pass, 16
fail. The count grew by 77 (14 new parity tests + tests that only run
under xvfb/Electron); the failure count FELL by one, and every failure
triages to the known environmental set — no real failure, and none in
code this phase touches:

- 9 × local-git shim (`test/local-git.test.cjs`): this VM's `git` is a
  restricted shim that rejects the app's `-c …` invocation — same as
  every prior phase.
- 2 × dock-scroll headless timeouts (`test/dock-scroll.electron.test.cjs`,
  ~77 s each, "Dock fixture timed out", no D-Bus system bus) — same as
  prior phases.
- 1 × deep-path (`test/foundation-folder.test.cjs`, "a folder is refused
  only for plain mistakes"): expected `error: 'too-long'`, got `ok: true`
  at level 29 — Linux allows longer paths than macOS, same as prior
  phases.
- 1 × index-write (`test/memory-index.test.cjs`, "a pass whose index
  write fails reports no new notes") — root bypasses the read-only bits
  the test relies on, same as prior phases.
- 1 × secrets-file (`test/secret-store.test.cjs`, "when the secrets file
  cannot be written, deleteSecret says so") — same root cause.
- 1 × timed-out PATH capture (`test/shell-env.test.cjs`) — shell capture
  under parallel load, same as prior phases.
- The 16th baseline failure (case-study screen as root without
  `--no-sandbox`) PASSED in this run, as in Phase 4: with
  `ELECTRON_DISABLE_SANDBOX=1` + `xvfb-run` it renders.

The 14 new parity tests all pass inside the full run (their titles
appear with ✔ in the log, e.g. "spawn: startOpencodeServer starts,
proves the password env, and stops"). No failure was caused by Phase 11;
nothing was fixed after the run, so no second run was needed.

`npm run typecheck` (node + web): green.

## 7. Still unverified

- Real Qwen4/vLLM on Ricardo's machine or a Mac: everything above is
  stub-provider only. A real model calling tools end to end would
  exercise the scripted steps with real judgement (a stub follows
  directives; it cannot prove a model would read its inbox, choose the
  right files, or stop after a veto instead of retrying).
- The local vLLM + xhigh adapter flow: NOT run here (no GPU, no vLLM on
  this VM) and not claimed.
- The clicked Work tab / Settings in the built app (not exercised
  headless), as in Phase 10.
- The app's PTY restart path (`index.ts` `ptyManager.kill` on breaker
  `stop`): reviewed, not executed live — the harness has no PTY. The
  smoke's kill step proves the watcher detects a dead server
  (`no-server`) and the session resumes with its inbox intact, which is
  the part the watcher owns; the PTY kill itself is unchanged from
  Phase 3.
- The breaker's server-death role: there is none — the breaker governs
  tool-loop / cost escalation (Phase 3 B proved the loop stop), and
  server death is detected by the watcher's `no-server` beat. The smoke
  records it that way rather than attributing the detection to the
  breaker.
- **New finding from the smoke (mid-turn kill): a session killed
  mid-turn stays "busy" after the server restarts, and the watcher
  alone never revives it.** 30 beats over 60 s all returned `busy`
  (`idle < busy`); one manual prompt revives the session (it answers,
  goes idle) and the watcher then drains the still-unread mail. The
  inbox is never lost, but the agent does not resume work on its own —
  it needs one nudge or a fresh session. Worth a follow-up: the watcher
  could prompt a session that has been busy across a server restart,
  or the spawn path could re-prompt it once.
- **Load-test scope:** 5 serves for 1 hour with a scripted stub that
  answers in milliseconds and 2 s polling. It proves no port collision,
  no memory/fd growth and no polling leak at that cadence — it does not
  prove behaviour under real-model turn latency, real token growth, or
  a real vLLM's load. The per-serve RSS (~265 MB) is mostly the mapped
  bun binary's shared file pages; it is flat over the hour, not a leak,
  but it is the floor for 5 concurrent agents on a small machine.
- The veto reason text does not reach the session messages on a refused
  read (the denial surfaces as a tool error state); the `[hive-veto]`
  log lines do not reach the captured serve log either. The refusal
  itself is proven (error states + canary absence), but an owner
  watching the session would see an errored tool call, not the veto
  reason.
