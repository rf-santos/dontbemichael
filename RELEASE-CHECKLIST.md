# Release checklist: verifying the updater

The auto-updater ships across a version hop, so **the code in a release is only
exercised by the NEXT release**. A build's own updater is proven by whether the
build after it lands, not by the build itself. This checklist is how a release
runner confirms it, because the paths that matter most are the ones a clean,
successful release never touches.

> **Mac releases are signed and notarized from v0.2.6.** A copy at v0.2.5 or earlier is sealed ad
> hoc, so it can't install an update on its own and the app offers a manual download instead (the
> `available-manual` badge state); check that its badge offers the new download. The first release
> after v0.2.6 is the first proving hop for the automatic install checks below. A tagged release
> without the Developer ID certificate now fails (`build/notarize.cjs`, `REQUIRE_DEVELOPER_ID`).
> Version numbers below use `N` for the release and `N-1` for the one before it.

## Before the tag: mechanical gates (run these first)

- [ ] **`npm run check:links` passes.** Every download link in `RELEASE.md` and every advertised
  version in `docs/index.html` must match `package.json`. electron-builder bakes
  the version into each artifact name, so a version left behind here turns the release page's
  download buttons into 404s the moment the tag ships. This is also enforced in CI on `release/**`,
  but run it locally before you tag. After publishing, `npm run check:links -- --live` HEADs every
  URL and requires 200.
- [ ] **`package.json` version is the real release version** (not an `-rc` string), and `RELEASE.md`,
  `build/release-notes.md` and `CHANGELOG.md` all name that same version.
- [ ] **"What's new" leads with what a business owner notices, and only those lines are bold.**
  dontbemichael.com's `/download` shows the first three bold lead ins under "What's new in N"
  as "New in vN" (a bold part must end in `.`, `!`, `?` or `,` to count), and the update toast
  starts from the same bullets. Put owner facing items first and bold only the ones the site
  should show; write fun, fixes and developer items as plain bullets after them.
  `npm run check:leadins` (also in CI on `release/**`) fails on a bold part the site would skip.
- [ ] **A hand edit to a published release body is also made in `RELEASE.md`.** The body is built
  from `RELEASE.md` at the tag (`tools/release-assets.cjs`), so re-running that tag's release
  workflow puts the tag's text back. Edit both, and do not re-run an old tag's workflow after.

## OpenCode engine (every release)

The OpenCode path ships in this branch alongside Claude Code. Its checks ride with the
release, not after it.

- [ ] **OpenCode is still pinned to 2.2.7.** The preset's install command
  (`opencodeInstallScript`, `src/main/engineSetup.ts`) names `@opencode/cli@2.2.7` and
  nothing else; the server API is treated as experimental and is not upgraded
  mid-release.
- [ ] **`CHANGELOG.md` still carries the three known OpenCode regressions** (no Mac
  sandbox for OpenCode, no Claude-account connectors for OpenCode, a mid-turn-killed
  session stays busy until one manual prompt revives it) and the stub-only validation
  note. A release that drops one without the fix landing is a release that hides it.
- [ ] **No claim of real-model validation unless a real model ran it.** The smoke and load
  evidence on this branch is a scripted stand-in provider against real `opencode serve`
  2.2.7 servers. A real Qwen4/vLLM or cloud-model run needs a machine with a GPU or a
  key; until one runs, the release notes say so.
- [ ] **The proving hop includes an OpenCode office smoke check** (spawn, one inbox task
  done end to end, restart resumes the session) on the rehearsal machine, where a real
  model or vLLM exists. Where only the stand-in exists, the check proves the plumbing
  only — say which it was in the report.

## Automatic failure reports (every release)

See `tools/failure-reports/README.md` and `docs/designs/auto-report-failures.md`.

- [ ] **The `FAILURE_REPORT_KEY` secret is set and not near expiry.** It is the bot's fine
  grained token (Issues on the private reports repo only). Fine grained tokens expire: put the
  next rotation in the calendar and ship a new key in a release before the old one lapses.
- [ ] **More than 3 hours after publishing, the reports repo's "Promote reports" run is green.**
  From then on, a run fails with `no canary for N` if this version's canary never arrived. A
  failed run (GitHub emails you) means the key, the repo or the Action is broken: check the run's
  summary first. The canary itself is an issue in the reports repo, `[auto] canary Error (...)`.
- [ ] **Reports that did not go through:** in the reports repo, issues labelled `rejected` failed the
  checks and are never promoted; the run summary's "Queued" count is reports waiting for a later
  run (a daily cap, the run's time limit, or a call that failed). If the Action is down, a report
  can be promoted by hand: open a main repo issue with the same title and body, label `auto-report`.
- [ ] **To stop all sending at once:** revoke the bot's token. To also stop detection and the
  local file, ship a release with `AUTO_FAILURE_REPORTS = false`.

## The proving hop (rehearse on prereleases, before the real release)

`N` is delivered by `N-1`'s updater, so `N` arriving proves the OLD
code worked. Only a hop that STARTS on our new code proves it. So rehearse on
prereleases first: publish `N-rc.1`, then a no-op `N+1-rc.1`, and drive
the hop `N-rc.1` -> `N+1-rc.1` on a test machine BEFORE the real `N`
exists. Same evidence, earlier, with any failure landing on a throwaway.

Why it is safe: a `-rc.1` tag publishes as a GitHub pre-release (release.yml,
`prerelease: contains(ref_name, '-')`), and electron-updater only offers a
pre-release to a client whose OWN version is a pre-release (allowPrerelease
defaults to that, verified in 6.8.9). So a stable `N-1` client sees neither
rc, on the native path or the notify-only fallback. Only a machine already on
`N-rc.1` sees `N+1-rc.1`.

Two things to hold: a tester must MANUALLY install `N-rc.1` first (a `N-1`
machine sees nothing, which is the point); and a machine left on `N+1-rc.1`
stays AHEAD of the real `N` (`N+1-rc.1 > N` and we do not allow
downgrade), so reset rehearsal machines by reinstalling manually afterward. A
`N-rc.1` machine that does nothing self-heals to the real `N` when it
ships, because a release outranks its own pre-release.

If the rehearsal passes, the real `N` is that SAME tree with only
`package.json`'s version bumped from `N-rc.1` to `N` (the build reads
the version from package.json, not the tag), nothing else. Any CODE change
between the rehearsal and the release means re-rehearse.

**Release gate (hard): each rc (and the real release) must be a COMPLETE signed,
notarized, stapled run of the real pipeline, not a `git tag` and not a version bump.** macOS updates
through Squirrel.Mac, which needs `mac-universal.zip` + its `.blockmap` +
`latest-mac.yml` (whose `path:` must point at the zip, not the dmg). A release
missing those silently falls back to manual and proves nothing.

## What a clean N+1 proves on its own (the happy path)

Install `N-rc.1`, publish a complete `N+1-rc.1`, then watch that client:

- [ ] the badge moves check -> available -> downloading -> downloaded on its own
- [ ] at `downloaded` the badge's primary action is **restart**, not a manual download
- [ ] clicking it quits, installs `N+1-rc.1`, and relaunches into the new version
- [ ] after relaunch the badge shows the "just updated" state

## What a clean release CANNOT reach (inject these by hand)

These only run when a user is already in trouble, so a healthy release never
exercises them. A skipped check here means they ship unwitnessed.

- [ ] **Timeout, fallback, and the error-state link (guards `updater.ts` + #325).**
  Cut the network, then trigger a check. Within ~30s the badge must reach an
  **error** state, never a permanent `checking` spinner, and offer a working
  download link (releases page). Restore the network; the next check recovers.
- [ ] **Restart re-entry (#324).** With an update staged at `downloaded`, click
  restart twice in quick succession. It must NOT wedge with "The command is
  disabled and cannot be executed"; a refused or failed quit reports back and
  the button recovers rather than spinning.
- [ ] **Success is visible (#326).** On the latest version, click the badge. It
  must show a positive "you are on the latest version" acknowledgement, not
  settle silently to a grey chip. (This one needs no real update: verify it on
  any build.)

## Tested vs rc-only (keep this split in every report)

- **Verified without a release** (unit tests, typecheck, and dev `update:simulate`):
  badge state-rendering and click-wiring for every state, and the no-update
  acknowledgement. The OpenCode smoke and load runs are verified the same way (real
  `opencode serve` 2.2.7, scripted stand-in provider) — they prove the plumbing, not a
  real model.
- **Only a real signed release can exercise**: `downloadUpdate`, `quitAndInstall`,
  and the Squirrel install itself. Do not let this half borrow the tested half's
  confidence: report which is which. A real-model OpenCode run is the same kind of
  split: only a machine with a GPU/vLLM or a cloud key can exercise it.
