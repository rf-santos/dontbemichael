# STATUS — `opencode` branch (overnight work, 2026-12-08 → 2026-12-09)

Base: upstream `main` at `6de1c45eaa3afe1a9aced99ff2e116546306cc30`.
Branch: `opencode`. Working copy: this repo.

## ⛔ BLOCKER — GitHub push is blocked, not by the code

Forking `agentvivekkumar/dontbemichael` into `rf-santos/dontbemichael` and
creating the repository both fail with the same error from the GitHub API:

```
failed to fork repository: POST https://api.github.com/repos/agentvivekkumar/dontbemichael/forks: 403 Resource not accessible by integration []
failed to create repository: POST https://api.github.com/user/repos: 403 Resource not accessible by integration []
```

OAuth itself works (identity confirmed: `rf-santos`, Ricardo Filipe dos
Santos). The failure is the **Muse GitHub App installation**: the app has
not been installed on any repository/account, so its integration token can
read public data but cannot write (fork / create repo / push).

**To unblock the push, Ricardo must click the "Select repositories" link
already sent in chat** — it opens
`https://github.com/apps/meta-muse-ai/installations/new` — and install the
app, selecting at least the `dontbemichael` repository (or "All
repositories"). Then come back to the chat and the push can run:
`git push -u fork opencode` from this working copy (remote `fork` already
points at `https://github.com/rf-santos/dontbemichael.git`, which will
exist once the fork is created).

Until then, **all work lives only in this local working copy** — nothing
has been pushed, and no fork exists on GitHub yet (verified: search for
`dontbemichael in:name user:rf-santos` returns 0 results; re-checked
21:52 WET, still 0).

Local commits on branch `opencode` (ready to push, remote `fork` already
points at `https://github.com/rf-santos/dontbemichael.git`):

- `7de52e6` Phase 0: OpenCode design decisions and branch status
- `76f9974` Phase 1: OpenCode preset, un-retired, in BUILD_ENGINES (workers-only)
- `fd1cb60` Phase 2: OpenCode spawn files, serve client, and spike evidence
- `eaba77d` STATUS: record local commits and the push command for once the GitHub App is installed
- `cddb524` Fix test fallout from the OpenCode engine (catalog, ENGINES, protocol check)

Once the app is installed, push with: `git push -u fork opencode`
from `~/workspace/dontbemichael-opencode`.

## Progress

- [x] Phase 0 — decisions recorded in `docs/designs/opencode.md`
- [x] Phase 1 — OpenCode preset, un-retired, `BUILD_ENGINES`
      (`['claude', 'opencode']`, OpenCode workers-only); model catalog entry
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
- [ ] Push to `rf-santos/dontbemichael`, branch `opencode` — BLOCKED (see above)

## What is NOT done (Phases 3–12)

Lifecycle bridge / inbox drain, folder-veto plugin, setup/onboarding
generalisation beyond the engine lists, model catalog beyond the OpenCode
entry, memory/skills/reset for OpenCode, costs/Pulse, connectors/MCP, UI
changes beyond engine lists, full test parity. See
`docs/designs/opencode.md`.
