# OpenCode Phase 8 evidence — costs/Pulse (2026-12-09)

Phase 8 of the DontBeMichael → OpenCode adaptation (design:
`docs/designs/opencode.md`). The plan said to probe what the real server
actually emits for usage before coding the parser — and the probe changed
the design twice, so §1 is written from the probe, not from the plan.

## 1. What the real 2.2.7 server actually emits — probed live

Setup: real `opencode serve` 2.2.7 (re-downloaded `opencode-linux-x64.tar.gz`
from the v2.2.7 release — the asset is a `.tar.gz`, not a `.zip`), probe stub
provider (`/tmp/oc8/stub-provider-probe.mjs`, a variant of
`scripts/opencode-stub-provider.mjs` whose final streaming chunk also carries
a usage block with DISTINCTIVE numbers per call: call *n* reports
`111*n` prompt / `22 or 33` completion tokens), server cwd = a working
folder, `OPENCODE_CONFIG_DIR` = an agent folder. Session
`ses_da4d1118cffe86K6JtIaAkgZCa`, two prompts ("ping one", "ping two").

### 1a. There is NO `message.updated` event, and NO session files

The plan's two candidate sources both turned out not to exist in 2.2.7:

- The event stream (`GET /api/event`, SSE) carries **`session.usage.updated`**,
  `{sessionID, cost, tokens: {input, output, reasoning, cache: {read, write}}}`,
  and it is the session's **CUMULATIVE** total — the latest one wins, exactly
  like Codex's `total_token_usage`. Observed across the two prompts:
  `111/22` → `333/55` → `666/88`. The same cumulative `{cost, tokens}` comes
  back from `GET /api/session/{id}`, next to
  `model: {id, providerID, variant}`.
- There are **no session files under `.opencode/` or anywhere else**. After
  the prompts, the only state that changed was the machine-global SQLite
  database `~/.local/share/opencode/opencode.db` (27.9 MB → 38.0 MB, WAL
  mode, plus `-wal`/`-shm`) — no new files. Sessions live only there.

### 1b. The database schema (read live with the `sqlite3` CLI)

```sql
CREATE TABLE session_v2 (
  id text PRIMARY KEY, project_id text NOT NULL, ...,
  cost real DEFAULT 0 NOT NULL,
  tokens_input integer DEFAULT 0 NOT NULL,
  tokens_output integer DEFAULT 0 NOT NULL,
  tokens_reasoning integer DEFAULT 0 NOT NULL,
  tokens_cache_read integer DEFAULT 0 NOT NULL,
  tokens_cache_write integer DEFAULT 0 NOT NULL,
  model text, ... time_created integer NOT NULL, time_updated integer NOT NULL, ...
);
CREATE TABLE session_message (
  id text PRIMARY KEY, session_id text NOT NULL, type text NOT NULL,
  seq integer NOT NULL, time_created integer NOT NULL,
  time_updated integer NOT NULL, data text NOT NULL, ...
);
```

The probe session's row, read back read-only:

```
id=ses_da4d1118cffe86K6JtIaAkgZCa  directory=/tmp/oc8/work
cost=0.0  tokens_input=666  tokens_output=88  tokens_reasoning=0
tokens_cache_read=0  tokens_cache_write=0
model={"id":"stub-pong","providerID":"stub"}  agent=null
```

A session created with no model has `model: null` (verified with a second
probe session, `ses_da4ce78fbffeNEh2G3d4HOtKGG`).

### 1c. Only the session row counts everything

The two prompts drove **three** model calls, not two: the stub logged
turns 1, 2 and 3 for two prompts (an extra `111/22` call before the first
step, almost certainly the session-title call — the session was renamed to
"pong from stub"). That call has **no assistant message**, so summing the
assistant messages' tokens UNDERCOUNTS: `222/33 + 333/33 = 555/66`, against
the session row's `666/88`. The reader therefore takes the `session_v2`
row as-is — one indexed lookup, no summing.

Per-message tokens still exist (`GET /api/session/{id}/message` returns
messages newest-first; each assistant message carries its own per-turn
`{cost, tokens, model}`), and they are what the context gauge reads (§2).

### 1d. Data directory

`~/.local/share/opencode` on Linux, and the server **does** honour
`$XDG_DATA_HOME` when set (probed: with
`XDG_DATA_HOME=/tmp/oc8/xdgtest/xdg` the server created
`/tmp/oc8/xdgtest/xdg/opencode/opencode.db`). macOS
(`~/Library/Application Support/opencode`) is from OpenCode's documented
layout, not observed on this Linux VM.

## 2. What shipped

**`src/main/opencodeUsage.ts` (new)** — mirrors `codexUsage.ts`:
- `readOpencodeUsage(dataDir, sessionId)` — one read-only lookup on
  `session_v2` by id (better-sqlite3, lazily required: plain node has no
  binding for its ABI, and the module must stay importable there). Returns
  `AgentUsage`. Fresh input = `tokens_input − tokens_cache_read`
  (the provider's prompt total includes the cached portion, as with
  Codex); reasoning folds into output (no field of its own in
  `AgentUsage`, as with Codex). Cost: a `local/*` model is $0
  (pricing.ts, §3); any other provider is priced from pricing.ts by its
  `providerID/id` ref; a row with no model falls back to the server's own
  `cost` column — the only case the server's figure is trusted. Zeros on
  a missing database/session/id, never throws. The database file is
  checked with `existsSync` before the driver is touched, so a missing
  database never attempts a native open.
- `readOpencodeContext(dataDir, sessionId)` — the context gauge: the LAST
  assistant message's tokens (input + output + reasoning — the turn's
  prompt tokens ARE the context at that turn), `{tokens: 0}` for a fresh
  session, null for no session. The limit is 262144 only for
  `local/qwen4-opencode` (the one window this app declares itself);
  cloud models report no limit rather than a guessed one.
- `opencodeDataDir()` — XDG-aware on Linux, macOS/Windows layouts above.
- Pure parsers (`opencodeUsageFromSessionRow`,
  `opencodeContextFromMessageJson`, `opencodeModelRef`) exported for tests,
  plus the `__setOpencodeDbOpenerForTest` seam (precedent:
  `__setUsageReadChunkForTest`).

**`src/main/pricing.ts`** — local models price at $0
(`LOCAL_PRICE`, all zeros; `priceFor` returns it for `local/*` and bare
`qwen4-opencode`; `knownPrice` returns `0` for local instead of
`undefined`, so Pulse treats local as the cheapest option, not an
unpriced one). No Claude/OpenAI family row changed. The new unit tests
caught a real bug on the way: `priceFor('openai/gpt-5')` fell through to
the Sonnet-4 default because the GPT check was `startsWith('gpt-')` and
OpenCode refs always carry the `provider/` prefix — fixed to also match
`/gpt-` in `priceFor` and `knownPrice` (§4).

**`src/main/telemetry.ts`** — `resolveOpencodeHome` option; the transcript
fallback now reads the OpenCode database when an agent has an OpenCode
home, in the same position as the Codex branch. The Claude branch is
untouched (Codex is checked first; the three homes are mutually exclusive
by provider). The fallback sample keeps `sessionId: ''`, exactly like
Codex — the breaker beat must not write it to the durable ledger (#56).

**`src/main/hive.ts`** — `opencodeHome(agentId)`: the shared data dir for
`provider === 'opencode'`, null otherwise. The database is one per
machine, so this returns the shared dir (unlike `codexHome`'s per-agent
folder); the session id scopes every read.

**`src/main/index.ts`** — wires `resolveOpencodeHome` into the collector
and adds the OpenCode branch to the `hive:agentContext` IPC handler
(same shape `{tokens, limit?}` as the Codex branch; the renderer already
polls it generically, so no renderer change).

**Deliberately NOT changed, with reasons:**
- `src/main/usage.ts` — the seam is engine-agnostic by design and LOCKED;
  the OpenCode sample flows through `AgentUsageSample` unchanged (its
  `model` carries the OpenCode identity).
- `src/main/costLedger.ts` — the row is engine-agnostic (`model` is a
  string); the ledger gate stays live-OTel-only per #56, the same as
  Codex. Consequence: an OpenCode member's *lifetime* total in the ledger
  fold reads $0 — its spend reaches Pulse through the cost events (§5),
  not the ledger. Same gap Codex already has; fixing the ledger gate for
  transcript-fallback engines is a separate decision, not Phase 8.
- `src/main/pulse.ts` — no branch needed: member facts (`provider`,
  `model`) already come from the roster, which carries `opencode` /
  `local/qwen4-opencode` for OpenCode members, and the cost fold is
  per (agent, session) (§5).
- `src/main/transcript.ts` — `readAgentUsage` is Claude-only by design;
  OpenCode writes nothing under `~/.claude/projects`, so nothing leaks
  into Claude's numbers and nothing needs dispatching there.

## 3. How Pulse sees OpenCode work

The chain, unchanged except for the new reader at its head:
`readOpencodeUsage` → telemetry fallback sample → breaker beat
(`runBreakerBeat`, every ~30 s) → `pulseTelemetry.cost(id,
'transcript:<sessionId>', usd, tokens, model)` — the existing non-Claude
branch, which the beat already applies to every provider that is not
Claude — → `TelemetryStore.cost`, deduped by `usd|tokens` per
agent+session → `CostFold`, which turns running totals into increments
per (agent, session) key. Three agents are three keys; a repeat beat with
unchanged totals adds nothing; Claude's live-OTel sessions are different
keys again, so OpenCode work can neither duplicate nor merge into
Claude's. The cost event's `model` is the OpenCode ref
(`local/qwen4-opencode`), and the member facts show provider `opencode` —
that is the "OpenCode / local" source Pulse shows, not "Claude".

## 4. Unit tests

New `test/opencode-usage.test.cjs` (15 tests, plain node:test) + two new
cases in `test/pricing-openai.test.cjs` (OpenCode refs resolve to the same
rows; local is $0 and a known price):
- Local session (probe numbers 666/88): tokens counted, cost $0, model
  `local/qwen4-opencode`.
- Cache split + reasoning fold, priced as Sonnet 4.5 for
  `anthropic/claude-sonnet-4-5` (0.228 for the fixture split).
- `openai/gpt-5` priced as GPT-5 (0.035) — this is the test that caught
  the `startsWith('gpt-')` bug above; it failed before the pricing fix.
- No-model row falls back to the server's `cost` column.
- Missing session / path-like id / missing database read as zero; the
  opener is never called when the database file is absent; a throwing
  opener reads as zero.
- Context: last assistant message, local limit 262144, no limit for a
  cloud model, fresh session 0, no session null.
- Telemetry fallback: a collector with the resolvers returns the OpenCode
  sample (usd 0, model `local/qwen4-opencode`, `sessionId ''`); a Claude
  agent with no OpenCode home falls through to the Claude reader and the
  fake database is opened exactly once, for Pam only.
- Source pins: `hive.opencodeHome`, the telemetry option + branch, the
  index.ts wiring + gauge branch, and the beat's non-Claude
  `pulseTelemetry.cost` call.
- Real-database test (reruns under Electron's Node, the
  `cost-ledger-store.test.cjs` pattern): builds a fixture `opencode.db`
  with the real 2.2.7 schema, inserts the probe's session row + messages,
  and reads them with the real opener — 666/88, $0, context 366 with
  limit 262144.

Targeted runs: opencode-usage + the three pricing files **30/30 pass**;
affected files (opencode ×7, codex-usage, transcript-usage,
pulse-telemetry, pulse-cost-keys, telemetry-codex-fallback, cost-ledger,
cost-lifetime) **105/105 pass**. `npm run typecheck` green (node + web).

## 5. Live acceptance — 3 OpenCode agents (2026-12-09, harness `/tmp/oc8/run-acceptance.cjs`)

Three real `opencode serve` 2.2.7 servers (ports 4198–4200, one per agent,
own work + agent dirs) against the probe stub, configured as the LOCAL
provider with model `local/qwen4-opencode` — the same shape as the app's
vLLM config, with the stub standing in for vLLM. Two prompts per agent.
Sessions: Pam `ses_da4c8ebf1ffe9LaCZsmue8dp3i`, Kelly
`ses_da4c8c0c4ffeA2K1EvaEWWSpBO`, Dwight `ses_da4c891f7ffeKERPhhNFGrDg8D`.

| agent | live session tokens | reader | fallback | context |
|---|---|---|---|---|
| Pam | 666 in / 88 out | 666 / 88, $0, `local/qwen4-opencode` | same, `sessionId ''` | 366, limit 262144 |
| Kelly | 1665 in / 99 out | 1665 / 99, $0, `local/qwen4-opencode` | same, `sessionId ''` | 699, limit 262144 |
| Dwight | 2664 in / 99 out | 2664 / 99, $0, `local/qwen4-opencode` | same, `sessionId ''` | 1032, limit 262144 |

(The stub's global call counter makes each session's totals distinct,
which is what proves the reads do not leak across sessions.) The real
`CostFold` folded the three `transcript:<session>` keys as three separate
totals (754 / 1764 / 2763 tokens), a repeat beat added nothing, and a
Claude live sample ($1.50) folded on its own key.

Result: **PHASE8-LIVE-ACCEPTANCE: PASS**.

## 6. Still unverified

- A real Qwen4/vLLM prompt (no GPU/vLLM on this VM) and a real
  Anthropic/OpenAI/Google prompt (no keys here): the stub proves the
  plumbing and the pricing math, not that a real provider reports usage
  the same way. In particular, **the cached-input split is assumed from
  the OpenAI usage shape** (`prompt_tokens` includes cached tokens) —
  the stub reports `cache.read: 0`, so no live call has exercised a
  nonzero cache split; if a real provider reports `tokens.input` as
  fresh-only, the reader would undercount fresh input by the cached
  amount (the total would still be right: fresh + cache read).
- Whether a real model triggers the extra title-generation call the stub
  did (the session row counts it either way, so the totals stay right).
- macOS data-dir path (`~/Library/Application Support/opencode`) and the
  Windows path — stated from OpenCode's documented layout, not observed.
- The clicked Pulse view in the built app (the pipeline to Pulse is
  proven at the fold; the rendered card is not), and an hour of real
  work by three agents in the app (the acceptance proves the pipeline
  with stub sessions, not sustained real work).
- The durable ledger still gets no OpenCode rows (§2) — lifetime totals
  for OpenCode members come from Pulse cost events, not the ledger fold.
