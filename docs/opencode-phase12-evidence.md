# Phase 12 — rollout/docs: evidence

Date: 2026-12-09. Branch: `opencode`. OpenCode pinned 2.2.7, Node 20+.
Docs only — no `src/` or `test/` file changed in this phase, and no code
behaviour changed. Stub provider only, as in Phases 0–11: this VM has no GPU
and no local Qwen4/vLLM, so no real-model testing is claimed anywhere below,
and none is claimed in the docs written here either.

## 1. Files changed + what each doc now says

### `README.md`
- **What it is:** each team member is an AI agent that runs on Claude Code *or*
  on OpenCode with a model of its own — local or from Anthropic, OpenAI or
  Google — with no Claude plan needed, pointing at the new section.
- **New section, "Run the office on OpenCode (no Claude plan needed)"**
  (linked from Contents): one `opencode serve` 2.2.7 per member on `127.0.0.1`,
  driven over HTTP; your own model (Michael defaults to local Qwen4 via vLLM,
  $0; Claude ids migrate by family at spawn; cloud keys work too); setup
  installs the CLI and probes the provider with no Claude sign in; the same
  office (inbox drain, resume by serve session id, skills, reset); folder
  privacy (permission map + plugin veto, with the shell-text-scan limit stated
  plainly and the Mac-sandbox advice to keep Michael on Claude until a
  real-model run exercises the veto); tools/costs/Pulse (MCP allowlist,
  Claude-account connectors never reach OpenCode, Pulse at $0 local, never
  folded into Claude's); the UI (session event stream instead of a terminal
  log, `OpencodeSettings`); and what is proven so far vs what is not
  (10/10 smoke twice, 5-agent 60-min load, no real model yet, Work tab /
  Settings not clicked in the built app, the two known gaps: mid-turn-killed
  session stays busy until one prompt, veto reason surfaces as a tool error).
- **Set up once** row: the OpenCode engine choice at setup, CLI install
  (2.2.7) and provider check, Michael defaulting to local Qwen4.
- **Getting started / What you need:** an OpenCode alternative to the Claude
  Code bullet (local Qwen4 via vLLM needs no account; cloud models need that
  provider's key).
- **Your data:** the team runs through Claude Code / an Anthropic key — or,
  on OpenCode, through a model of your own.
- **Private folders:** the OpenCode enforcement stated (plugin veto, no Claude
  sandbox) with the shell-scan limit.
- **Integrations** bullet: the stale "For team members on Claude." is corrected
  — the same integrations reach an OpenCode member through the app's own MCP
  servers; the Claude connectors above stay Claude only.
- **For developers:** a member is a Claude Code process in its own terminal
  *or* an OpenCode server driven over HTTP.
- **What this build leaves out:** "Setup offers only Claude Code" is corrected
  — setup offers Claude Code and OpenCode; Codex and Gemini stay unoffered.

### `docs/ARCHITECTURE.md`
- Diagram: the bottom box is now `claude/codex/gemini + opencode serve`.
- Terminal plane: an OpenCode agent is the exception — its own serve on
  `127.0.0.1`, driven over HTTP; the PTY only hosts the server process and
  the Work tab shows the session event stream.
- Hive / event plane: the hive plugin is named as OpenCode's bridge, with the
  polling watcher as fallback.
- **New "OpenCode engine" section** (linked from the plane paragraphs and the
  module map): setup without a Claude login, one server per agent, lifecycle
  bridge + watcher (incl. the mid-turn busy-session finding), folder veto
  (exact file half, text-scan shell half, Mac sandbox loss), model migration
  (5.x ids down one generation), skills/memory/reset, usage/Pulse ($0 local,
  ledger takes no OpenCode rows), MCP/connectors (allowlist, Claude-account
  connectors never emitted, `.mcp.json` not loaded in serve mode, restart sig),
  UI (`resumeViaSession`, session event stream, `OpencodeSettings`, Claude
  sign-in card hidden), and the proven-so-far paragraph (stub only, 10/10
  smoke, 60-min load, full suite 4673 / 4605 / 15 environmental).
- Module map: new entries for `opencodeConfig.ts`, `opencodeServer.ts`,
  `opencodeBridge.ts`, `opencodeWatcher.ts`, `opencodeMcp.ts`,
  `opencodeUsage.ts`, `opencodeSessionFeed.ts`, `OpencodeSessionStream`,
  `OpencodeSettings`; corrected lines for `agentProvider.ts` (BUILD_ENGINES is
  Claude Code and OpenCode; `resumeViaSession`, `canReceiveInbox: true`),
  `engineSetup.ts` (OpenCode parallel), `folderAccess.ts` (map + veto),
  `transcript.ts` (OpenCode usage comes from `opencode.db`),
  `usage.ts / pricing.ts` ($0 local), `hooks.ts` (`opencode` handler).

### `HIVE.md`
- Intro and §1: an agent is a `claude` CLI process *or* its own `opencode
  serve` (2.2.7) on `127.0.0.1`, driven over HTTP; the hive layer is the same
  either way, only the lifecycle plumbing differs.
- §2 decision 5: the autonomous loop on OpenCode runs through the hive plugin
  + 2 s watcher, drain prompt over the serve API, never typed into the PTY.
- §5: an OpenCode paragraph (plugin frames → `opencode` handler reusing the
  drain/stuck/breaker path; watcher fallback; resume by recorded session id
  claimed only while the row is in `opencode.db`; the mid-turn busy finding).
- §6: the god is an ordinary agent process — a `claude` process, or an
  OpenCode serve session when the office runs on OpenCode.
- §7: an "OpenCode engine ✅ (2026-12-09, Phases 0–12)" entry summarising the
  shipped path with pointers to the design doc, the phase evidence files and
  the ARCHITECTURE.md section, and the two standing differences.
- §8 risks table: two new rows — the OpenCode shell escaping its folders on
  Mac (veto is the only enforcement, shell half is a text scan; file half is
  exact and holds when the HookServer is down) and the mid-turn-killed session
  never resuming on its own (one manual prompt revives it; inbox never lost).

### `CHANGELOG.md`
- New top entry `## [Unreleased]` — the draft note for the next minor release
  (0.6.0); see §2. `package.json` stays 0.5.5 and `RELEASE.md` /
  `build/release-notes.md` still name 0.5.5: the four must move together at tag
  time (RELEASE-CHECKLIST.md, mechanical gates), so no version was bumped here.

### `RELEASE-CHECKLIST.md`
- New "OpenCode engine (every release)" section: the 2.2.7 pin check, the three
  known regressions + stub-only note must stay in `CHANGELOG.md`, no real-model
  claim without a real-model run, and the proving hop includes an OpenCode
  office smoke check where a real model or vLLM exists (stand-in-only checks
  prove the plumbing only, and the report must say which it was).
- "Tested vs rc-only" split: the OpenCode smoke/load runs are in the verified-
  without-a-release half (real serve, stand-in provider); a real-model OpenCode
  run is the same kind of split as `downloadUpdate` — only the right machine
  can exercise it.

### `STATUS.md`
- Phase 12 entry marked `[x]` with a summary; "What is NOT done" rewritten:
  Phases 0–12 are all done locally (Phases 3–10 pushed in snapshots, Phase 11
  committed locally and not yet pushed, Phase 12 committed locally and not yet
  pushed).

## 2. Release note

The note is the `## [Unreleased]` entry at the top of `CHANGELOG.md` (draft
for the next minor release, 0.6.0). Summary:

- **Added:** run the office on OpenCode with no Claude plan (own `opencode
  serve` 2.2.7 per member; Michael defaults to local Qwen4 via vLLM, $0;
  Claude ids migrate by family; cloud keys work; setup installs the CLI and
  probes the provider with no Claude sign in); OpenCode members work the
  office like Claude members (inbox, resume by session id, Restart &
  Continue, skills, reset); folder privacy via permission map + plugin veto;
  tools/costs/Pulse (MCP allowlist, Pulse at $0 local, never folded into
  Claude's); the Work tab session stream and `OpencodeSettings`; proven by
  test (10/10 smoke twice, 5-agent 60-min load, full suite 4673 / 4605 / 15
  environmental).
- **Stub-only caveat, stated in the entry's head:** everything was exercised
  against real `opencode serve` 2.2.7 servers with a scripted stand-in
  provider — no real Qwen4, vLLM or cloud model has run this path yet.
- **Known regressions:** see §3.

## 3. Known regressions (as written in `CHANGELOG.md`)

1. **No Mac sandbox for OpenCode.** Claude Code's sandbox held an agent's
   shell commands to its folders even when a hook or a permission rule missed;
   OpenCode has no equivalent, so the plugin veto is the only enforcement, and
   its shell half reads the command's text — a path held in a variable, built
   inside the command, or reached after a `cd` is not caught, and neither is a
   shell write into a folder that is read-allowed but write-denied. Keep
   Michael on Claude until a real-model run has exercised the veto against a
   model that actually tries to leave its folders.
2. **No Claude-account connectors for OpenCode.** HubSpot, Google Drive, Gmail,
   QuickBooks and the rest live on your Claude account, and the app holds no
   credential for them, so they never reach an OpenCode member. The app's own
   integrations do, through the MCP allowlist.
3. **A session killed mid-turn stays "busy" until one prompt revives it.** If
   an OpenCode member's server is killed in the middle of a turn, the session
   stays busy after restart and the watcher alone never drains its waiting
   mail — one prompt from you revives it, and the watcher then drains. Nothing
   in its inbox is lost.

The same three appear, in shorter form, in README.md ("Run the office on
OpenCode"), `docs/ARCHITECTURE.md` (OpenCode engine section), `HIVE.md`
(§7 + §8 risks table) and `RELEASE-CHECKLIST.md` (the every-release check
that they stay in the changelog).

## 4. Phase 7 resume-note reassessment

**Outcome: there is no such note to remove.** The task asked to reassess the
old "imperfect history resume until Phase 7" note, on the grounds that Phase 7
is done (reset + fresh sessions proven). A sweep of the whole repo found no
wording of that kind anywhere:

- `grep -ri "imperfect"` over all `*.md` files: one hit only, in
  `blog/src/posts/claude-code-orchestration-guide.md` ("it's allowed to be
  imperfect, because the mechanism keeps the system safe") — about
  orchestration in general, not resume, not OpenCode, not Phase 7.
- `grep -ri "history resume"` / `"resume.*imperfect"`: no hits.
- `grep -ri "resume"` over README.md, HIVE.md, docs/ARCHITECTURE.md,
  CHANGELOG.md, RELEASE-CHECKLIST.md, docs/FEATURES.md: only Claude/Codex
  resume mentions (transcript-based, per-engine) and the design doc's own
  Phase 5/Phase 10 resume wording, which is current.

So nothing was removed or corrected on this point — the note does not exist in
the docs, and the shipped state is instead stated positively where resume is
mentioned: resume is by serve session id (`resumeViaSession`), claimed only
while the row is still in `opencode.db`, and Phase 7's reset removes
`<agentDir>/.opencode/` whole plus the recorded session id so the next spawn
bootstraps fresh (README.md OpenCode section, ARCHITECTURE.md OpenCode engine
section, HIVE.md §5). The reassessment is recorded here rather than silently
dropped.

## 5. Stale-wording sweep results

Swept the five edited files plus `docs/designs/opencode.md`,
`docs/FEATURES.md`, `docs/message-queue.md`, `SPEC.md`, `DESIGN.md` and the
phase evidence files for: `workers-only`, `cannot receive inbox`,
`no resume`, `MCP not supported`, `no costs`, `imperfect`, and every
`opencode` mention. Findings:

- **Fixed in this phase (README.md):** "Setup offers only Claude Code"
  (now Claude Code and OpenCode); "For team members on Claude." on the
  Integrations bullet (integrations now reach OpenCode members through the
  MCP allowlist); "Each team member is a real Claude Code process in its own
  terminal" (now either engine).
- **Fixed in this phase (ARCHITECTURE.md):** "BUILD_ENGINES is what setup
  offers (Claude Code today)" (now Claude Code and OpenCode); the diagram's
  `claude/codex/gemini` bottom box (now `+ opencode serve`); the
  `engineSetup.ts` / `folderAccess.ts` / `transcript.ts` / `usage.ts` /
  `hooks.ts` lines, which described the Claude-only state.
- **Fixed in this phase (HIVE.md):** "Each spawned agent is a real `claude`
  CLI process", the intro's "independent `claude` processes", "It is an
  ordinary `claude` process" (god), and the Stop-hook decision, which had no
  OpenCode variant.
- **Not stale, left as-is:** `docs/designs/opencode.md` §5 "Workers-only in
  v1" and the "What this slice does NOT do" list — these are dated decision
  records, each already annotated in place with its "Done 2026-12-09" /
  "Phase 3 landed" correction, so they read as history, not as current state.
  The same applies to `src/shared/agentProvider.ts`'s header comment
  ("brought back … as a workers-only engine … until the Phase 3 lifecycle
  bridge lands — landed 2026-12-09 … so it drains inbox mail now"), which is
  accurate dated history.
- **Flagged, not fixed (code, out of scope for a docs phase):**
  `src/shared/agentProvider.ts` line ~157, the `BUILD_ENGINES` comment —
  "Claude Code is the orchestrator's engine; OpenCode joins as a worker
  engine". The smoke (Phase 11) ran Michael himself as god on OpenCode, so
  "worker engine" now under-describes OpenCode: it can be the god too. Left
  untouched per the phase rule (fix the doc, not the code); a one-line comment
  fix belongs to a code phase.
- **Out of scope, noted for a follow-up:** `docs/FEATURES.md` ("every feature,
  and every change release by release") contains no OpenCode mention at all.
  It was not in this phase's file list, so no entry was added; the OpenCode
  engine should get a FEATURES.md entry when the release is cut.
- **After the edits:** re-running the sweep over the five edited files returns
  no hits for `workers-only`, `cannot receive inbox`, `no resume`,
  `MCP not supported`, `no costs` or `imperfect`.

## 6. Verification

- `npm run typecheck` (node + web): **green**. Expected — docs only, no code
  touched — but run as required. `git status` before the commit showed only
  the six files in §1.
- Targeted tests: four test files reference the docs changed
  (`test/readme-platforms.test.cjs`, `test/release-mac-only.test.cjs`,
  `test/case-study-docs.test.cjs`, `test/no-upstream.test.cjs` — they pin
  README/release wording). Run together: **26 pass, 0 fail**.
- No full-suite run in this phase: docs-only change, typecheck green, and the
  four doc-pinning files pass. The last full suite (Phase 11) stands: 4673
  tests, 4605 pass, 15 fail, all 15 the known environmental set.
- Manifest: `~/workspace/opencode-phase12-paths`, NUL-delimited, ending in
  NUL, verified with python (parses to the 6 changed files, byte total under
  16 MiB). The sync record
  `~/workspace/dontbemichael-opencode.muse-github-snapshot-sync.json` was NOT
  updated (it only follows a confirmed push); nothing was pushed.

## 7. Still unverified

- Real Qwen4/vLLM on Ricardo's machine or a Mac: everything in this phase is
  documentation of stub-provider evidence (Phases 0–11). A real model calling
  tools end to end, the clicked Work tab / Settings in the built app, and the
  PTY kill path remain unverified, as in Phases 10–11.
- `RELEASE.md` / `build/release-notes.md` / `package.json` still say 0.5.5;
  the 0.6.0 version bump and the release-notes files move together at tag
  time (RELEASE-CHECKLIST.md, mechanical gates).
- `docs/FEATURES.md` has no OpenCode entry yet (see §5).
- The `BUILD_ENGINES` "worker engine" comment in `src/shared/agentProvider.ts`
  is stale in one word (see §5); it needs a code-phase touch, not a doc fix.
