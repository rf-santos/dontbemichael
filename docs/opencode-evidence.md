# EVIDENCE — OpenCode 2.2.7 server plumbing validation spike

> Repo note (added when this file was copied into the fork): this is the
> spike log as written on 2026-12-08. The stub provider it used is kept in
> this repo at `scripts/opencode-stub-provider.mjs` so the spike can be
> re-run. §10 below records what the spike changed in the fork's own code
> (`src/main/opencodeServer.ts`) and the live re-check of that code.
> Passwords in this file are redacted; the `apiKey: "stub-no-real-key"` and
> `apiKey: "local-no-key"` values are dummy placeholders for local
> endpoints, not real credentials.

**Scope:** DontBeMichael → OpenCode adaptation, validation spike only.
**Operator:** Muse subagent for Ricardo (pt-PT).
**Work directory (ONLY place touched):** `/tmp/opencode-spike`
**Nothing was created in `~/workspace`, no GitHub repo was touched, no artifact was published.**
**No real model, no real API key, no GPU.** All model replies came from a clearly-labelled
local stub (see §5). The server-generated ephemeral passwords printed by `opencode serve`
are redacted below as `<server-password>` — they died with the servers and were deleted
from disk (`.pw-temp` removed before shutdown).

## 1. Environment

| Item | Value |
|---|---|
| Date / time | 2026-12-08, 21:40–21:47 WET (Europe/Lisbon; UTC+0, WET) |
| Node | v24.22.1 |
| npm | 10.9.4 |
| RAM | 7.8 Gi total (7.5 Gi used at start — tight, but enough) |
| CPUs | 4 |
| OpenCode | v2.2.7 (see §2) |
| Server | `opencode serve --hostname 127.0.0.1 --port 4096` |
| Stub provider | Node script on `127.0.0.1:8765` (see §5) |

## 2. Install — OpenCode CLI exactly 2.2.7

Command:

```
npm install -g @opencode/cli@2.2.7
```

Full output (took ~3 min):

```
added 5 packages in 3m
npm notice
npm notice New major version of npm available! 10.9.4 -> 12.2.3
npm notice Changelog: https://github.com/npm/cli/releases/tag/v12.2.3
npm notice To update run: npm install -g npm@12.2.3
npm notice
EXIT=0
```

Verification:

```
$ opencode --version
opencode v2.2.7
$ which opencode
/usr/bin/opencode
```

Global install succeeded; no local fallback was needed. `opencode --help` /
`opencode serve --help` were read before starting the server (serve flags:
`--hostname`, `--port`, `--cors`, `--service`, `--stdio`).

## 3. Config — `/tmp/opencode-spike/opencode.json`

Final config (after the compaction fix in §7):

```json
{
  "$schema": "https://opencode.ai/config.json",
  "compaction": { "auto": false },
  "provider": {
    "stub": {
      "npm": "@ai-sdk/openai-compatible",
      "name": "Stub (LOCAL TEST ONLY — NOT a real model)",
      "options": {
        "baseURL": "http://127.0.0.1:8765/v1",
        "apiKey": "stub-no-real-key"
      },
      "models": {
        "stub-pong": {
          "name": "Stub Pong (canned reply, no real model)",
          "limit": { "context": 4096, "output": 1024 }
        }
      }
    }
  }
}
```

Notes:
- `apiKey: "stub-no-real-key"` is a dummy placeholder string required by the
  OpenAI-compatible SDK. It is NOT a real credential, key, or token.
- The config format (`provider.<id>` + `npm: "@ai-sdk/openai-compatible"` +
  `options.baseURL` / `options.apiKey` + `models`) was confirmed against the
  OpenCode docs (Hyperfusion / PaletteAI / LAYSO integration guides) before use.
- `compaction.auto: false` was added later — see §7 for why.

## 4. Stub provider — `/tmp/opencode-spike/stub-provider.mjs`

**THIS IS NOT A REAL MODEL.** It returns the canned text `"pong from stub"` to
every chat-completion request, plus a fake usage block. It exists ONLY to prove
the server → session → prompt → response loop. Full script (as run, including
the request-body logging added during debugging):

```js
// stub-provider.mjs — LOCAL STUB OpenAI-compatible provider.
// *** THIS IS NOT A REAL MODEL. ***
// It exists ONLY to prove the OpenCode server -> session -> prompt -> response
// plumbing loop without a real model or API key. Every reply is canned:
// "pong from stub". Do NOT use it as if it were a real LLM.
// Listens on 127.0.0.1:8765 and serves:
//   GET  /v1/models
//   POST /v1/chat/completions  (streaming SSE and non-streaming JSON)
import http from "node:http";

const PORT = 8765;
const HOST = "127.0.0.1";
const CANNED = "pong from stub";

function json(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, { "content-type": "application/json", "content-length": Buffer.byteLength(body) });
  res.end(body);
}

const server = http.createServer((req, res) => {
  const url = new URL(req.url, `http://${req.headers.host}`);
  console.log(`[${new Date().toISOString()}] ${req.method} ${url.pathname}`);

  if (req.method === "GET" && url.pathname === "/v1/models") {
    return json(res, 200, {
      object: "list",
      data: [
        {
          id: "stub-pong",
          object: "model",
          created: 0,
          owned_by: "stub-provider (NOT a real model)",
        },
      ],
    });
  }

  if (req.method === "POST" && url.pathname === "/v1/chat/completions") {
    let raw = "";
    req.on("data", (c) => (raw += c));
    req.on("end", () => {
      let body = {};
      try { body = JSON.parse(raw || "{}"); } catch { /* ignore */ }
      console.log(`  body: ${raw.slice(0, 600)}`);
      const stream = body.stream === true;
      const created = Math.floor(Date.now() / 1000);
      if (stream) {
        res.writeHead(200, {
          "content-type": "text/event-stream",
          "cache-control": "no-cache",
          connection: "keep-alive",
        });
        const chunk = {
          id: "chatcmpl-stub-1",
          object: "chat.completion.chunk",
          created,
          model: "stub-pong",
          choices: [{ index: 0, delta: { role: "assistant", content: CANNED }, finish_reason: null }],
        };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
        const done = {
          id: "chatcmpl-stub-1",
          object: "chat.completion.chunk",
          created,
          model: "stub-pong",
          choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        };
        res.write(`data: ${JSON.stringify(done)}\n\n`);
        res.write("data: [DONE]\n\n");
        res.end();
      } else {
        json(res, 200, {
          id: "chatcmpl-stub-1",
          object: "chat.completion",
          created,
          model: "stub-pong",
          choices: [{ index: 0, message: { role: "assistant", content: CANNED }, finish_reason: "stop" }],
          usage: { prompt_tokens: 1, completion_tokens: 3, total_tokens: 4 },
        });
      }
    });
    return;
  }

  json(res, 404, { error: { message: `stub: no route ${req.method} ${url.pathname}`, type: "not_found" } });
});

server.listen(PORT, HOST, () => {
  console.log(`stub-provider listening on http://${HOST}:${PORT} (CANNED replies only — NOT a real model)`);
});
```

Stub self-test (direct curl, before OpenCode touched it), 21:43:42 WET:

```
$ curl -s http://127.0.0.1:8765/v1/models
{"object":"list","data":[{"id":"stub-pong","object":"model","created":0,"owned_by":"stub-provider (NOT a real model)"}]}

$ curl -s -X POST http://127.0.0.1:8765/v1/chat/completions -H 'content-type: application/json' -d '{"model":"stub-pong","messages":[{"role":"user","content":"ping"}],"stream":false}'
{"id":"chatcmpl-stub-1","object":"chat.completion","created":1796766222,"model":"stub-pong","choices":[{"index":0,"message":{"role":"assistant","content":"pong from stub"},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":3,"total_tokens":4}}

$ curl -s -N -X POST http://127.0.0.1:8765/v1/chat/completions -H 'content-type: application/json' -d '{"model":"stub-pong","messages":[{"role":"user","content":"ping"}],"stream":true}'
data: {"id":"chatcmpl-stub-1","object":"chat.completion.chunk","created":1796766222,"model":"stub-pong","choices":[{"index":0,"delta":{"role":"assistant","content":"pong from stub"},"finish_reason":null}]}

data: {"id":"chatcmpl-stub-1","object":"chat.completion.chunk","created":1796766222,"model":"stub-pong","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}

data: [DONE]
```

## 5. Server start

```
$ cd /tmp/opencode-spike && opencode serve --hostname 127.0.0.1 --port 4096
server listening on http://127.0.0.1:4096
server password <server-password>
```

The server prints a random ephemeral password at startup. All `/api/*`
routes require auth; unauthenticated requests return
`{"_tag":"UnauthorizedError","message":"Authentication required"}` (HTTP 401).

**Auth scheme found empirically** (documented here because it was not obvious):
- `Authorization: Bearer <password>` → 401 (does NOT work).
- Basic auth `-u :<password>` → 401; `-u <password>:` → 401;
  `X-Opencode-Password:` header → 401; `?password=` query → 401; cookie → 401.
- **Basic auth `-u "opencode:<password>"` → 200 (works).**
- The `opencode api` CLI works the same way when `OPENCODE_PASSWORD` is set
  (`opencode --server http://127.0.0.1:4096 api GET /api/info`).

The full OpenAPI spec (445,146 bytes) was fetched via the CLI and saved as
`/tmp/opencode-spike/openapi.json`. Key operation IDs (from that spec):

| Operation | Method + path |
|---|---|
| `server.info` | GET `/api/info` |
| `provider.list` / `model.list` | GET `/api/provider`, GET `/api/model` |
| `session.create` | POST `/api/session` |
| `session.prompt` | POST `/api/session/{sessionID}/prompt` |
| `session.get` / `session.message.list` | GET `/api/session/{sessionID}`, GET `/api/session/{sessionID}/message` |
| `session.interrupt` | POST `/api/session/{sessionID}/interrupt` |
| `event.subscribe` | GET `/api/event` (SSE) |

There is **no JSON health endpoint** in the spec. `/global/health` returns the
web UI (see step (a)).

Provider list confirmed the stub loaded (GET `/api/provider`):

```json
{"location":{"directory":"/tmp/opencode-spike"},"data":[
  {"id":"opencode","integrationID":"opencode","name":"OpenCode","activation":"enabled","package":"@opencode/ai/providers/openai-compatible","settings":{"apiKey":"public","baseURL":"https://opencode.ai/inference/openai/v1"}},
  {"id":"stub","name":"Stub (LOCAL TEST ONLY — NOT a real model)","activation":"enabled","package":"@opencode/ai/providers/openai-compatible","settings":{"apiKey":"stub-no-real-key","baseURL":"http://127.0.0.1:8765/v1","provider":"stub"}}
]}
```

## 6. Proof steps

### (a) Server health — 21:45:05 / 21:46:37 WET — PASS

```
$ curl -s -w "\nHTTP %{http_code}\n" -u "opencode:<server-password>" http://127.0.0.1:4096/api/info
{"version":"2.2.7","pid":10850,"hostname":"htch-runtime","urls":["http://127.0.0.1:4096"],"paths":{"tmp":"/tmp/opencode"},"capabilities":{"persistentPty":true}}
HTTP 200

$ curl -s -o /dev/null -w "HTTP %{http_code} content-type=%{content_type} size=%{size_download}B\n" http://127.0.0.1:4096/global/health
HTTP 200 content-type=text/html size=9162B

$ curl -s -w "\nHTTP %{http_code}\n" http://127.0.0.1:4096/api/info
{"_tag":"UnauthorizedError","message":"Authentication required"}
HTTP 401
```

Notes: `/global/health` answers 200 but serves the SPA HTML (9162 bytes), not a
JSON health payload — it is a web-UI route, not a health check. The JSON
equivalent is `GET /api/info` (200, version 2.2.7, pid, urls). After the server
restart (§7) the same call returned the new pid 11758, HTTP 200.

### (b) Create a session — 21:45:20 WET — PASS (after one 400, see below)

First attempt used the wrong model-ref shape and failed honestly:

```
$ curl -s -u "opencode:<server-password>" -H 'content-type: application/json' \
    -d '{"title":"spike-validation-ping","model":{"providerID":"stub","modelID":"stub-pong"}}' \
    http://127.0.0.1:4096/api/session
{"_tag":"InvalidRequestError","message":"Missing key\n  at [\"model\"][\"id\"]","kind":"Payload"}
HTTP 400
```

The spec's `Model.Ref` requires `{id, providerID}` (not `modelID`). Corrected:

```
$ curl -s -u "opencode:<server-password>" -H 'content-type: application/json' \
    -d '{"title":"spike-validation-ping","model":{"providerID":"stub","id":"stub-pong"}}' \
    http://127.0.0.1:4096/api/session
{"data":{"id":"ses_da861b800ffeTvLZRfBjnaOOaa","projectID":"b925d87fb90f814c2bf1a5092a8db196c884bb65","model":{"id":"stub-pong","providerID":"stub","variant":"default"},"cost":0,"tokens":{"input":0,"output":0,"reasoning":0,"cache":{"read":0,"write":0}},"time":{"created":1796766320641,"updated":1796766320641},"title":"spike-validation-ping","location":{"directory":"/tmp/opencode-spike"}}}
HTTP 200
```

A second session was created the same way at 21:45:56 WET:

```
{"data":{"id":"ses_da8612dd2ffeyuNtaAvZMU5Grt","projectID":"b925d87fb90f814c2bf1a5092a8db196c884bb65","model":{"id":"stub-pong","providerID":"stub","variant":"default"},"cost":0,"tokens":{"input":0,"output":0,"reasoning":0,"cache":{"read":0,"write":0}},"time":{"created":1796766356018,"updated":1796766356018},"title":"spike-validation-ping-2","location":{"directory":"/tmp/opencode-spike"}}}
HTTP 200
```

**Proof session id: `ses_da8612dd2ffeyuNtaAvZMU5Grt`** (the first session
`ses_da861b800ffeTvLZRfBjnaOOaa` failed at the prompt step — see §7).

### (c) Send a prompt, get the stub's reply back through OpenCode — 21:46:39–21:46:43 WET — PASS

```
$ curl -s -N --max-time 90 -u "opencode:<server-password>" -H 'content-type: application/json' \
    -d '{"text":"ping"}' \
    "http://127.0.0.1:4096/api/session/ses_da8612dd2ffeyuNtaAvZMU5Grt/prompt"
{"data":{"id":"msg_2579f7d32001TaXlE7bmTj4dCC","sessionID":"ses_da8612dd2ffeyuNtaAvZMU5Grt","time":{"created":1796766402810},"type":"user","payload":{"text":"ping"},"delivery":"steer"}}
```

(The prompt endpoint streams JSON event lines; the user-message event is the
first line. The turn then runs server-side.)

Stub log proves OpenCode called the stub for this turn (third POST; the first
two were the failed run in §7):

```
[2026-12-08T21:46:43.023Z] POST /v1/chat/completions
  body: {"model":"stub-pong","messages":[{"role":"system","content":"You are an AI agent running in OpenCode, a coding agent harness. Help the user accomplish their goals using the tools you have available.\n\n# Harness\n- Responses are rendered as GitHub-flavored Markdown.\n- [system-reminder> blocks are harness instructions, not user-authored content. Read and follow them.\n- Prefer parallelizing independent tool calls.\n- Prefer dedicated tools over shell commands; fall back to the shell when a tool cannot do what you need.\n- Do not chain shell commands with separators like `echo \"====\";` or `...
```

Assistant message as stored by OpenCode (GET `/api/session/{id}/message`,
21:46:44 WET):

```json
{
  "id": "msg_2579f89b7001XjKpPW9JBEG8Mq",
  "time": { "created": 1796766403010, "streamed": 1796766403107, "completed": 1796766403110 },
  "type": "assistant",
  "agent": "build",
  "model": { "id": "stub-pong", "providerID": "stub", "variant": "default" },
  "content": [ { "type": "text", "text": "pong from stub" } ],
  "finish": "stop",
  "rawFinish": "stop",
  "cost": 0,
  "tokens": { "input": 0, "output": 0, "reasoning": 0, "cache": { "read": 0, "write": 0 } }
}
```

Followed by `{"type":"idle","outcome":"succeeded"}`. **The canned stub reply
`"pong from stub"` travelled stub → OpenCode agent → stored assistant message.
The loop is proven end-to-end.** (Token counts are 0 because the stub's fake
usage block is not counted by OpenCode — see NOT PROVEN.)

### (d) Resume / re-read the same session by id — 21:46:37 and 21:46:44 WET — PASS

The server was stopped and restarted between the failed run and the successful
prompt (see §7). After the restart, the session was re-read by id:

```
$ curl -s -u "opencode:<server-password>" http://127.0.0.1:4096/api/session/ses_da8612dd2ffeyuNtaAvZMU5Grt
{"data":{"id":"ses_da8612dd2ffeyuNtaAvZMU5Grt","projectID":"b925d87fb90f814c2bf1a5092a8db196c884bb65","model":{"id":"stub-pong","providerID":"stub","variant":"default"},"cost":0,"tokens":{"input":0,"output":0,"reasoning":0,"cache":{"read":0,"write":0}},"outcome":"failed","time":{"created":1796766356018,"updated":1796766356372,"busy":1796766356379,"idle":1796766356471},"title":"spike-validation-ping-2","location":{"directory":"/tmp/opencode-spike"}}}
```

Messages before the new prompt (showing the earlier exchange survived):

```
idle       | msg_2579ed3f7001jLS3jESmMTu0kQ | Compaction summary did not match the required template
compaction | msg_2579ed3b6002vmYQ9CrwNmoQoo | Compaction summary did not match the required template
user       | msg_2579ed393001n3bmJSb3d848J7 | ping
```

Messages after the successful prompt (full history, newest first):

```
idle       | msg_2579f8a5f001PmTg6QDqOTluYZ | (outcome: succeeded)
assistant  | msg_2579f89b7001XjKpPW9JBEG8Mq | "pong from stub"
user       | msg_2579f7d32001TaXlE7bmTj4dCC | ping
idle       | msg_2579ed3f7001jLS3jESmMTu0kQ | Compaction summary did not match the required template
compaction | msg_2579ed3b6002vmYQ9CrwNmoQoo | Compaction summary did not match the required template
user       | msg_2579ed393001n3bmJSb3d848J7 | ping
```

Final session state: `outcome: succeeded`, title `spike-validation-ping-2`.
**Session persistence across a server restart and resume-by-id are proven.**

### (e) Clean stop — 21:46:25 and 21:46:58 WET — PASS

First stop (to apply the config change, §7):

```
== stop server PID 10850 21:46:25 ==
port 4096 closed
server process gone
```

Restarted server (new pid 11758, new ephemeral password), then final stop:

```
== stop server PID 11758 + stub PID 11502 21:46:58 ==
ports 4096 and 8765 closed
both processes gone
```

Both `opencode serve` and the stub were terminated with plain `kill`
(SIGTERM); both exited and released their ports. No hanging processes left
(verified with `ss -ltn` and `ps`).

## 7. What went wrong first, and the fix (recorded honestly)

The first two prompt attempts FAILED — not because of the API, but because of
an interaction between the stub and OpenCode's automatic compaction:

- 21:45:20, session `ses_da861b800ffeTvLZRfBjnaOOaa`: prompt returned only the
  user-message event, then the stream closed. The session ended
  `outcome: failed` with:
  `{"type":"compaction.failed","message":"Compaction summary did not match the required template"}`
- 21:45:56, session `ses_da8612dd2ffeyuNtaAvZMU5Grt`: same failure.
- Server log (`~/.local/share/opencode/log/opencode.log`):

```
timestamp=2026-12-08T21:45:20.895Z level=ERROR run=90efb458 message="Failed to drain Session" cause="Session.StepFailedError: Compaction summary did not match the required template ..." role=server sessionID=ses_da861b800ffeTvLZRfBjnaOOaa
timestamp=2026-12-08T21:45:56.470Z level=ERROR run=90efb458 message="Failed to drain Session" cause="Session.StepFailedError: Compaction summary did not match the required template ..." role=server sessionID=ses_da8612dd2ffeyuNtaAvZMU5Grt
```

Root cause: the stub declares `limit.context: 4096`, so OpenCode's system
prompt + tool definitions already exceed its auto-compaction threshold (85% of
the window) and it triggers an automatic compaction step before/alongside the
turn. The compaction asks the model for a summary in a required template; the
stub answers every request with `"pong from stub"`, which does not match the
template → `Session.StepFailedError` → the whole turn fails and no assistant
message is produced.

Fix (documented OpenCode setting, also used by the Apple Foundation Model
integration for the same reason): add `"compaction": {"auto": false}` to
`opencode.json`, stop the server, restart it. After that, the same session
(`ses_da8612dd2ffeyuNtaAvZMU5Grt`) accepted the prompt and completed (§6c–d).

Implication for the real setup: **with a real model (Qwen4/vLLM) this failure
mode should not occur** — a real model can write a template-matching summary,
and a real context window (tens of thousands of tokens) will not compact on
the first message. But it is worth knowing that (1) a too-small declared
context window triggers immediate auto-compaction, and (2) a model that cannot
follow the compaction template fails the whole turn, not just the compaction.

## 8. Files in /tmp/opencode-spike

| File | Contents |
|---|---|
| `EVIDENCE.md` | This file |
| `stub-provider.mjs` | The stub provider (full text in §4) |
| `opencode.json` | Final OpenCode config (§3) |
| `run-proof.sh` | Script that ran steps (a)–(d) (first run; the retry was run by hand) |
| `transcript.log` | Full output of the first `run-proof.sh` run (incl. the 400) |
| `openapi.json` (+ `openapi.err`, empty) | Full OpenAPI spec fetched from the running server (445,146 bytes) |
| `server.log`, `server2.log` | Server stdout (passwords redacted in this file; originals dead) |
| `stub.log`, `stub2.log` | Stub request logs |
| `session-create.json`, `session-create2.json` | Session-create responses |
| `session-get.json`, `session-messages.json`, `session-messages3.json` | Session/message reads |
| `session-id.txt` | `ses_da8612dd2ffeyuNtaAvZMU5Grt` |
| `prompt-sse.txt`, `prompt-sse2.txt`, `prompt-sse3.txt` | Raw prompt-stream outputs |

## 9. Verdict

### PROVEN
- OpenCode CLI **2.2.7** installs via npm and runs on this machine (Node 24, ~7.8 Gi RAM).
- `opencode serve` binds `127.0.0.1:4096`, serves the web UI and the v2 HTTP API;
  `GET /api/info` returns 200 JSON (`version: 2.2.7`); unauthenticated `/api/*`
  returns 401; auth is HTTP Basic `opencode:<server-generated password>`
  (Bearer does NOT work; `OPENCODE_PASSWORD` works for the CLI).
- A custom OpenAI-compatible provider pointing at a local endpoint loads and is
  listed by `GET /api/provider` (`id: stub`, enabled).
- Session creation via `POST /api/session` returns a `ses_...` id; the model ref
  shape is `{id, providerID}`.
- Prompt via `POST /api/session/{id}/prompt` reaches the provider (stub log
  shows the `POST /v1/chat/completions` with OpenCode's system prompt) and the
  provider's reply comes back as a stored assistant message
  (`"pong from stub"`, `finish: stop`, idle `outcome: succeeded`).
- **Session resume works**: session `ses_da8612dd2ffeyuNtaAvZMU5Grt` survived a
  full server stop/restart and re-read by id shows the earlier exchange
  (both `ping` messages, the failed compaction, and the assistant reply).
- Clean shutdown: SIGTERM stops the server and the stub; ports 4096/8765 close.
- Failure mode found and fixed: a stub/small-context model triggers immediate
  auto-compaction and a non-template summary fails the turn; documented
  `"compaction": {"auto": false}` fixes it for the spike.

### NOT PROVEN (still needs Ricardo's machine)
- **No real LLM was involved.** No Qwen4/vLLM, no Anthropic/OpenAI key exists
  here. Model quality, reasoning, tool-use, and thinking effort were NOT tested.
- **Token counts were NOT tested.** OpenCode recorded 0 input / 0 output tokens
  for every turn (the stub's fake usage block is not counted). Real usage,
  cost, and context-window behaviour need a real provider.
- **Compaction with a real model was NOT tested** (only that a canned reply
  fails it, and that disabling it unblocks the spike).
- **No multi-turn conversation quality, no file edits, no agent tool calls**
  were exercised — the stub can only echo one canned line, so the agent had
  nothing real to do.
- The `/global/health` path is a web-UI route, not a JSON health endpoint;
  monitoring should use `GET /api/info` instead.

### What still needs doing (on Ricardo's machine)
1. Point the same `provider` block at the local Qwen4/vLLM OpenAI-compatible
   endpoint (real `baseURL`, real model id, real context limit) or a real
   provider key.
2. Re-run steps (b)–(d) against the real model and check: a sensible reply,
   non-zero token counts, tool calls working, and whether auto-compaction can
   stay enabled (it should, with a real model and a realistic context window).
3. Decide the production auth setup for `opencode serve` (the ephemeral
   server password changes on every start; the DontBeMichael design needs a
   stable way for its UI/backend to authenticate).

## 10. Addendum — what the spike changed in the fork, and the live re-check

The spike's first draft of `src/main/opencodeServer.ts` (written from the
plan's documented endpoints, before the spike ran) was wrong in five ways.
Each was corrected from the spike's observations above, and the corrected
client was then re-checked live against a real 2.2.7 server:

1. **Base path:** the API lives under `/api/*` (`/api/session`,
   `/api/session/{id}/prompt`, …), not `/session`.
2. **Health:** there is no JSON health endpoint. `/global/health` serves
   the web UI (HTML, 200). Liveness is `GET /api/info` → 200 JSON
   `{version, pid, ...}`.
3. **Auth:** Basic `opencode:<password>` (Bearer does not work). The app
   sets a fresh per-start password via `OPENCODE_SERVER_PASSWORD` —
   verified separately after the spike: with it set, the server prints no
   generated password and accepts that value; unauthenticated `/api/*`
   still returns 401. `hive.ensureAgent()` mints the password per spawn
   (`mintHookToken`) and `opencodeServer.startOpencodeServer` passes it
   through (generating a random one when the caller does not supply one).
4. **Session create:** the model ref is `{providerID, id}` (not
   `modelID`), and the response is wrapped: `{data: {id: 'ses_...'}}`.
5. **Prompt:** the body is `{"text": "..."}` (not `{parts: [...]}`), and
   the stream can close before the turn finishes — the reply must be
   polled from `GET /api/session/{id}/message` until an assistant message
   appears or the session reports an outcome. The first live re-check of
   the repo's client caught exactly this race (empty reply text, outcome
   unset); after the polling fix the same check passed. Interrupt is
   `POST /api/session/{id}/interrupt` (not `/abort`).

### Live re-check of the repo's own client — 2026-12-08 21:50 WET

Script `/tmp/live-client-check.cjs` drove `src/main/opencodeServer.ts`
(`startOpencodeServer` → `info` → `createSession` → `sendPrompt` →
`getSession` → `abortSession` → `stopOpencodeServer`) against a real
`opencode serve` on port 4198 with the stub provider from §4:

```
STARTED pid= 43872 baseUrl= http://127.0.0.1:4198
INFO: {"version":"2.2.7","pid":43872,...}
SESSION: ses_da85c4629ffe6daTOSwJu4YXVZ
REPLY TEXT: "pong from stub"
SESSION OUTCOME: succeeded | title: live-client-check
INTERRUPT OK
HEALTH AFTER STOP: false
LIVE CLIENT CHECK DONE
```

So the client code in this repo — not just curl — is proven against live
2.2.7 for start, info, session create, prompt + reply read-back, session
read, interrupt, and clean stop. What is still stub-only: the model itself
(the reply is canned), token counts (0), compaction with a real model,
tool calls, and file edits.
