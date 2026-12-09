# OpenCode Phase 6 evidence — models and providers (2026-12-09)

Phase 6 of the DontBeMichael → OpenCode adaptation (design:
`docs/designs/opencode.md` §6): a member saved with a Claude model id
must never reach OpenCode verbatim. The fix is `resolveOpencodeModel()`
in `src/main/opencodeConfig.ts`, applied at every place a model reaches
the server.

## 1. The bug it fixes

`modelForRole` (src/main/config.ts) still returns Claude ids for workers
(`claude-sonnet-4-6`, `claude-haiku-4-5-20251001`) and the god default is
`claude-opus-5-5`. Before this phase, `hive.ensureAgent()` passed
`meta.model` straight into `generateOpencodeAgentFiles`, so a
Claude-saved OpenCode member got `opencode.json` with
`model: "claude-sonnet-4-6"` and the watcher's session bootstrap sent
`{providerID: "claude", id: "sonnet-4-6"}` to `/api/session` — a model
ref the server cannot resolve. The setup card had the same hole:
`opencodeProviderKindForModel('claude-opus-5-5')` read as provider
`claude` ("other") and reported the provider unconfigured.

## 2. The migration map

`resolveOpencodeModel()` in `src/main/opencodeConfig.ts`:

| Saved id | Resolves to | Why |
|---|---|---|
| `claude-opus-*` (incl. `5-5`, `5`, `4-8`, `4-8[1m]`) | `anthropic/claude-opus-4-5` | top tier stays top |
| `claude-sonnet-*` (incl. `5-5`, `5`, `4-6`, `4-6[1m]`) | `anthropic/claude-sonnet-4-5` | middle tier stays middle |
| `claude-haiku-*` (incl. `5-5`, `4-5-20251001`) | `anthropic/claude-haiku-4-5` | small tier stays small |
| `claude-fable-*` | `local/qwen4-opencode` (default) | no Anthropic equivalent |
| valid `provider/model` ref (`local/*`, `anthropic/*`, `openai/*`, `google/*`) | unchanged | an explicit OpenCode choice is never rewritten |
| anything else (bare unknown id, unknown provider, empty) | `local/qwen4-opencode` | a spawn can never be handed an unresolvable ref |

The `[1m]`-style variant suffix is stripped before matching.
The targets are the newest Anthropic families this build offers in its
OpenCode catalog. The 5.x Claude Code ids have no Anthropic-API
equivalent in this build's catalog, so they map DOWN one generation
within their tier — a real downgrade, recorded here rather than hidden:
a 5.x Opus member becomes Opus 4.5, not Sonnet. The model families were
verified against OpenCode's Anthropic provider docs, which use
`anthropic/claude-sonnet-4-5` and `anthropic/claude-haiku-4-5` as model
refs (checked 2026-12-09); Opus 4.5 / Sonnet 4.6 are Anthropic API
models of the same generation.

Applied at: `buildOpencodeConfig()` + the agent file frontmatter (via
`generateOpencodeAgentFiles`), the watcher's session bootstrap
(`opencodeWatcher.ts`), and `opencodeProviderKindForModel()`
(`engineSetup.ts`). The local provider block in `opencode.json` is still
always emitted — it defines the office's local vLLM provider and
OpenCode ignores an unused provider block, so a cloud-model agent is
unaffected by its presence. Cloud providers need no custom block:
OpenCode resolves `anthropic` / `openai` / `google` natively, key from
the environment.

## 3. Catalog

`anthropic/claude-opus-4-5` (top) and `anthropic/claude-haiku-4-5`
(small) were added to the OpenCode lists in both
`src/shared/modelCatalog.json` (baked) and `docs/model-catalog.json`
(remote), so the migration targets are pickable in the UI. A test pins
the two lists identical.

## 4. Unit tests

New `test/opencode-models.test.cjs` (6 tests): every Claude catalog id
by family, pass-through of every OpenCode catalog ref, fallback cases,
config + agent-file resolution for a `claude-sonnet-4-6[1m]` member,
provider-kind classification of Claude god models, watcher bootstrap
creating the session with the migrated model (fake client), and the
catalog sync pin. `npm run typecheck` green (node + web).

## 5. Live check — real `opencode serve` 2.2.7 + stub provider

Harness `/tmp/oc6/run-phase6.cjs` (verification-only, not shipped);
binary re-downloaded from the v2.2.7 GitHub release
(`opencode --version` → `opencode v2.2.7`); stub provider on
`http://127.0.0.1:8765` (canned "pong from stub").

- Repo-generated files for a member saved with `claude-sonnet-4-6[1m]`:
  `opencode.json` model = `anthropic/claude-sonnet-4-5`, agent file
  frontmatter `model: anthropic/claude-sonnet-4-5`.
- Real serve on the repo-generated config: `/api/info` 200,
  version 2.2.7. Session create with the migrated ref
  `{providerID: "anthropic", id: "claude-sonnet-4-5"}` → **200**,
  session `ses_da5094974ffeub19AJOA14cpMl` (the server accepts the
  session create without an Anthropic key present; the key is only
  needed at prompt time).
- Same ref against a harness config where the `anthropic` provider is
  the local stub (openai-compatible): session create 200
  (`ses_da509456affeyXGT85vOuyjGyR`), prompt 200, reply
  **"pong from stub"** — the migrated ref works end-to-end when the
  provider serves it.

Result: **PHASE6-LIVE-CHECK: PASS**.

## 6. Still unverified

- A real Anthropic / OpenAI / Google session: no API keys on this VM,
  so no cloud-provider prompt was ever observed — only the ref shape
  reaching the server and the stub-backed equivalent. A real
  `anthropic/claude-sonnet-4-5` prompt needs Ricardo's key.
- A real Qwen4/vLLM prompt with the local default (unchanged from
  Phases 0–5): no GPU or vLLM on this VM.
- The 5.x → 4.x downgrade is a product decision, not a technical one:
  if Anthropic ships Opus/Sonnet 5.x API models, the map and catalog
  should move to them instead of 4.5.
