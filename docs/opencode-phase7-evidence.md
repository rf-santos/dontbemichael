# OpenCode Phase 7 evidence — memory, skills and reset (2026-12-09)

Phase 7 of the DontBeMichael → OpenCode adaptation (design:
`docs/designs/opencode.md` §7).

## 1. Where OpenCode 2.2.7 actually discovers skills — probed live

The plan said to verify against the real binary before coding, and the
probe changed the design. Setup: real `opencode serve` 2.2.7
(re-downloaded v2.2.7 release binary), stub provider, server cwd =
a working folder (`/tmp/oc7/work`), `OPENCODE_CONFIG_DIR` = an agent
folder (`/tmp/oc7/agent`). Probe skills in four candidate locations,
observed via `GET /api/skill` (found in the server's own
`/openapi.json`: `GET /api/skill` — List skills):

| Location | Loaded? |
|---|---|
| `<agentDir>/.opencode/skills/probe` | **No** |
| `<agentDir>/.claude/skills/probe2` | **No** |
| `<workDir>/.opencode/skills/probe` | Yes |
| `<workDir>/.claude/skills/probe2` | Yes (compat path) |

So OpenCode discovers skills from the server's **cwd upward, not from
`OPENCODE_CONFIG_DIR`**. Skills copied only into the agent folder are
invisible — the Phase 7 plan's first option (copy to
`.opencode/skill/`) would have silently done nothing. (One red herring
on the way: my first probe files had a malformed frontmatter line —
` description:` with a leading space — and loaded nothing anywhere;
the files were fixed and the probe re-run clean.)

The working alternative, also probed live: the `skills` array in
`opencode.json`. With `"skills": ["/tmp/oc7/agent/.opencode/skills"]`
in the agent folder's config, `GET /api/skill` listed `probe` from
`/tmp/oc7/agent/.opencode/skills/probe/SKILL.md` while the work-folder
copies were removed. That is the design shipped below.

## 2. What shipped

**Skills.**
- `hive.ensureAgent()`'s OpenCode branch now also copies the bundled
  skills to `<agentDir>/.opencode/skills/` (same `copyBundledSkills`,
  same Research-only rule) — in addition to the `.claude/skills` copy
  every member already gets above the branch, which stays: skill
  bodies reference `$AGENT_DIR/.claude/skills/temporal/when.mjs`, and
  `AGENT_DIR` is set in the shared spawn env for OpenCode agents too.
- `buildOpencodeConfig()` takes an optional `skillsDir` and emits
  `"skills": [<absolute posix path>]`; `generateOpencodeAgentFiles`
  sets it to `<agentDir>/.opencode/skills`. Omitted when the caller
  has no skills dir, so a hand-built config is unchanged. No skills
  are written into the member's working (business) folder.

**Reset.**
- `memoryResetTargets()` now adds `<agentDir>/.opencode/` per member
  (generated files, hive plugin, skills copy — all regenerated on the
  next spawn). `eraseMemoryTargets` skips it when absent, so Claude
  members are unaffected.
- Sessions themselves are NOT files the reset can target per member:
  probed live — after real sessions, the server's state is a SQLite
  database, `~/.local/share/opencode/opencode.db` on Linux
  (`~/Library/Application Support/opencode/opencode.db` on macOS),
  one database for every project on the machine. Deleting it would
  wipe other projects' sessions. Freshness after a reset comes from
  what the app owns: `forgetSessions()` already deletes every recorded
  `sessionId` from `registry.json` (engine-agnostic, already ran for
  OpenCode members), so the next spawn bootstraps a brand-new session
  instead of resuming; the old session rows stay orphaned in the
  database, unreachable by the app. `~/.config/opencode/` — the user's
  global config and skills — is NEVER a reset target.

## 3. Unit tests

New `test/opencode-memory.test.cjs` (4 tests): the `skills` array
appears only with a skills dir (and with forward slashes on a Windows
path); `generateOpencodeAgentFiles` records the array for its own dir;
source pins for the hive copy (`.opencode/skills`, Research-only) and
the surviving `.claude` copy; `memoryResetTargets` includes each
member's `.opencode` dir while keeping the Claude targets.
`npm run typecheck` green (node + web); affected files
(opencode-memory, opencode, opencode-models, memory-reset) 44 pass,
0 fail, 1 pre-existing skip.

## 4. Live check — real `opencode serve` 2.2.7 + stub provider

Harness `/tmp/oc7/run-phase7.cjs` (verification-only, not shipped):
the repo's own `generateOpencodeAgentFiles` + a copy of the real
bundled `resources/skills` (as `copyBundledSkills` does), server cwd =
a different working folder, `OPENCODE_CONFIG_DIR` = the agent folder.

- Spawn: `opencode.json` skills =
  `["/tmp/oc7/p7/agent/.opencode/skills"]`; `GET /api/skill` listed
  all 17 bundled skills from the agent dir (`today`,
  `capabilities`, `temporal`, …). First session
  `ses_da500b1fcffe1BXxC3F48LNFwC`.
- Reset: `<agentDir>/.opencode` removed whole → 0 bundled skills
  listed after a serve restart.
- Respawn: files + skills copy regenerated → all 17 skills listed
  again; a fresh session `ses_da5006030ffer9du2vQdkNDa23` ≠ the old id.

Result: **PHASE7-LIVE-CHECK: PASS**.

(One harness bug on the way, not a product bug: skill sources load
asynchronously after the server reports healthy — the first query
raced them and saw none. The harness now polls `/api/skill` until
the skills appear. The debug log confirms the load:
`skill source loaded source=directory:/tmp/oc7/p7/agent/.opencode/skills
skills=["capabilities","last30Days",…,"today","yesterday"]`.)

## 5. Still unverified

- A real Qwen4/vLLM prompt using a skill (no GPU/vLLM on this VM);
  the stub proves discovery + session plumbing, not that a real model
  invokes the `skill` tool when a task matches.
- A skill whose body runs `$AGENT_DIR/.claude/skills/temporal/when.mjs`
  under a real OpenCode agent (the path exists and `AGENT_DIR` is set,
  but no live run drove it).
- macOS paths (`~/Library/Application Support/opencode/opencode.db`)
  are stated from OpenCode's documented data dir, not observed here.
- The app-level Settings → Reset memory flow end-to-end (the pure
  target builder + the existing `forgetSessions` path are tested, not
  a clicked reset in the built app).
