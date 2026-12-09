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
