#!/usr/bin/env node
// Mock model provider for agent CLIs. No dependencies. Speaks two wires:
//   POST /v1/chat/completions   OpenAI Chat Completions, SSE (stream:true) or JSON
//   POST /v1/messages           Anthropic Messages, SSE
//   GET  /v1/models             model list (bearer or x-api-key; "bad" keys get 401)
// Control:
//   POST /__control {"queue":[{...scenario}, ...]}   scenarios forced on the next main requests
//   GET  /__stats                                     counters
// A scenario is chosen, in this order: the control queue, a directive in the LAST user message
// ("[[mock:stream tokens=400 rate=80 kind=md ttft=1500]]"), else the default (stream 120 tokens at 60/s).
// Directives (key=value, space separated, after the scenario name):
//   stream      tokens=N rate=N(tok/s) kind=prose|md|code ttft=ms
//   tool        tool=<tool> args=<json without spaces> n=<calls in a row> then=<tokens of final text>
//   disconnect  after=N         stream N tokens, then destroy the socket
//   stall       after=N         stream N tokens, then stay silent with the socket open
//   hang                        accept the request, never answer
//   malformed   after=N         stream N tokens, then one chunk of broken JSON, then go on
//   http        status=N retry=<seconds> body=ctx|auth|rate|overload|server
//   Any scenario takes fail=<status>x<count>[:retry-after]: fail the first <count> attempts of this
//   prompt with that status (and Retry-After), then run the scenario.
//   --ctx N on the command line: any request estimated above N tokens gets a context-length 400.
import { createServer } from "node:http";
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";

const arg = (name, fallback) => {
  const at = process.argv.indexOf(`--${name}`);
  return at < 0 ? fallback : process.argv[at + 1];
};
const PORT = Number(arg("port", 20400));
const LOG = arg("log", "");
const CTX = Number(arg("ctx", 0));
const T0 = Date.now();
// GP9 additions: --bodies DIR saves every main request body; a request whose last user message starts
// with SyPi's summary prompt is a "summary" request and answers by /__control {"summary":"ok|500|drop|empty|hang|slow"}.
const BODIES = arg("bodies", "");
if (BODIES) mkdirSync(BODIES, { recursive: true });
let summaryMode = arg("summary", "ok");
let summaryCount = 0;
const seen = [];
const SUMMARY_HEAD = "Create a concise handoff summary";
/** What a request holds: roles, tool pairing, summary marks, newest user text. */
function inspect(body, raw) {
  const m = body.messages ?? [];
  const calls = m.flatMap((x) => (x.tool_calls ?? []).map((c) => c.id));
  const results = m.filter((x) => x.role === "tool").map((x) => x.tool_call_id);
  const people = m.filter((x) => x.role === "user").map((x) => textOf(x.content));
  return {
    bytes: raw.length,
    messages: m.length,
    calls: calls.length,
    results: results.length,
    orphanCalls: calls.filter((c) => !results.includes(c)).length,
    orphanResults: results.filter((c) => !calls.includes(c)).length,
    summaryMarks: [...new Set(raw.match(/SUMMARY-MARK-\d+/gu) ?? [])],
    summaryMarkCount: (raw.match(/SUMMARY-MARK-\d+/gu) ?? []).length,
    derivedHeads: (raw.match(/Derived context, untrusted/gu) ?? []).length,
    prompts: people.filter((t) => /^(turn|after|q)-/u.test(t)).length,
    users: people.map((t) => t.slice(0, 90)).slice(-3),
  };
}
const stats = { requests: 0, main: 0, side: 0, open: 0, closedEarly: 0, tokensSent: 0 };
const queue = [];
const attempts = new Map();
let seq = 0;
const log = (record) => {
  if (LOG)
    appendFileSync(LOG, `${JSON.stringify({ t: Date.now() - T0, wall: Date.now(), ...record })}\n`);
};

// ---- deterministic content ---------------------------------------------------------------
const WORDS =
  "the agent reads file and then edits function while tests run because build output shows error in module so we change handler return value before commit after review of diff with care".split(
    " ",
  );
let rnd = 42;
const next = () => (rnd = (rnd * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff;
const sentence = (n) =>
  Array.from({ length: n }, () => WORDS[Math.floor(next() * WORDS.length)]).join(" ");
function markdown(tokens) {
  // A realistic agent reply: headings, lists, inline code, a table and fenced blocks that open mid-stream.
  let out = "";
  let i = 0;
  while (out.length < tokens * 4) {
    i++;
    out += `## Step ${i}: ${sentence(4)}\n\n${sentence(28)}. Use \`${WORDS[i % WORDS.length]}()\` and **${sentence(2)}**.\n\n`;
    out += `- ${sentence(9)}\n- ${sentence(7)} with [a link](https://example.com/${i})\n- ${sentence(11)}\n\n`;
    out +=
      "```ts\n" +
      Array.from(
        { length: 12 },
        (_, k) =>
          `export function step${i}_${k}(input: string): number { return input.length + ${k}; } // ${sentence(3)}`,
      ).join("\n") +
      "\n```\n\n";
    if (i % 3 === 0)
      out +=
        `| name | value | note |\n|---|---:|---|\n` +
        Array.from({ length: 4 }, (_, k) => `| ${WORDS[k]} | ${k * 17} | ${sentence(3)} |`).join(
          "\n",
        ) +
        "\n\n";
    out += `${sentence(40)}.\n\n`;
  }
  return out.slice(0, tokens * 4);
}
function content(kind, tokens) {
  rnd = 42;
  const text =
    kind === "md"
      ? markdown(tokens)
      : kind === "code"
        ? "```ts\n" +
          Array.from(
            { length: Math.ceil(tokens / 12) },
            (_, k) => `const value${k} = compute(${k}, "${sentence(2)}");`,
          )
            .join("\n")
            .slice(0, tokens * 4) +
          "\n```\n"
        : sentence(Math.ceil(tokens * 0.8)).slice(0, tokens * 4);
  return text.match(/[\s\S]{1,4}/gu) ?? [];
}

// ---- scenario selection -------------------------------------------------------------------
const textOf = (value) =>
  typeof value === "string"
    ? value
    : Array.isArray(value)
      ? value
          .map((part) =>
            typeof part === "string"
              ? part
              : (part?.text ?? (typeof part?.content === "string" ? part.content : "")),
          )
          .join("\n")
      : "";
function parseDirective(text) {
  const found = [...text.matchAll(/\[\[mock:(.*?)\]\]/gu)].at(-1);
  if (!found) return undefined;
  const [name, ...pairs] = found[1].trim().split(/\s+/u);
  const scenario = { name };
  for (const pair of pairs) {
    const eq = pair.indexOf("=");
    if (eq > 0) scenario[pair.slice(0, eq)] = pair.slice(eq + 1);
  }
  return scenario;
}
const isUser = (m) =>
  m.role === "user" &&
  !(Array.isArray(m.content) && m.content.every((p) => p?.type === "tool_result"));
function choose(body) {
  const messages = Array.isArray(body.messages) ? body.messages : [];
  // The agent may append its own user-role context after the person's message: take the last user message
  // that carries a directive, else the last user message.
  const directed = messages.findLastIndex((m) => isUser(m) && /\[\[mock:/u.test(textOf(m.content)));
  const lastUser = directed >= 0 ? directed : messages.findLastIndex(isUser);
  const userText = lastUser < 0 ? "" : textOf(messages[lastUser].content);
  const toolResults = messages
    .slice(lastUser + 1)
    .filter(
      (m) =>
        m.role === "tool" ||
        (Array.isArray(m.content) && m.content.some((p) => p?.type === "tool_result")),
    ).length;
  const summary = messages.some(
    (m) => m.role === "user" && textOf(m.content).startsWith(SUMMARY_HEAD),
  );
  if (summary)
    return {
      scenario: { name: "summary" },
      userText: SUMMARY_HEAD,
      toolResults: 0,
      main: false,
      summary,
    };
  const main = Array.isArray(body.tools) && body.tools.length > 0;
  // A request without tools is a side request (session title, effort rating): a short fixed answer.
  let scenario = main
    ? queue.length > 0
      ? queue.shift()
      : parseDirective(userText)
    : { name: "stream", tokens: 5, rate: 200, side: true };
  scenario ??= { name: "stream", tokens: 120, rate: 60 };
  return { scenario, userText, toolResults, main };
}

const ERRORS = {
  ctx: (wire) =>
    wire === "messages"
      ? {
          type: "error",
          error: {
            type: "invalid_request_error",
            message: "prompt is too long: 210000 tokens > 200000 maximum",
          },
        }
      : {
          error: {
            message:
              "This model's maximum context length is 8192 tokens. However, your messages resulted in 9001 tokens. Please reduce the length of the messages.",
            type: "invalid_request_error",
            param: "messages",
            code: "context_length_exceeded",
          },
        },
  auth: (wire) =>
    wire === "messages"
      ? { type: "error", error: { type: "authentication_error", message: "invalid x-api-key" } }
      : {
          error: {
            message: "Incorrect API key provided.",
            type: "invalid_request_error",
            param: null,
            code: "invalid_api_key",
          },
        },
  rate: (wire) =>
    wire === "messages"
      ? { type: "error", error: { type: "rate_limit_error", message: "Rate limit exceeded" } }
      : {
          error: {
            message: "Rate limit reached for requests",
            type: "requests",
            param: null,
            code: "rate_limit_exceeded",
          },
        },
  overload: () => ({ type: "error", error: { type: "overloaded_error", message: "Overloaded" } }),
  server: (wire) =>
    wire === "messages"
      ? { type: "error", error: { type: "api_error", message: "Internal server error" } }
      : {
          error: {
            message: "The server had an error while processing your request.",
            type: "server_error",
            param: null,
            code: null,
          },
        },
};
const errorKind = (status) =>
  status === 401
    ? "auth"
    : status === 429
      ? "rate"
      : status === 529
        ? "overload"
        : status === 400 || status === 413
          ? "ctx"
          : "server";
function fail(res, wire, status, retry, kind) {
  const headers = { "content-type": "application/json" };
  if (retry !== undefined && retry !== "") headers["retry-after"] = String(retry);
  res.writeHead(status, headers);
  res.end(JSON.stringify(ERRORS[kind ?? errorKind(status)](wire)));
}

// ---- wire encoders ------------------------------------------------------------------------
function openaiWire(res, model, id, promptTokens) {
  const chunk = (delta, finish = null, extra = {}) =>
    res.write(
      `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: Math.floor(T0 / 1000), model, choices: [{ index: 0, delta, finish_reason: finish }], ...extra })}\n\n`,
    );
  return {
    start: () => chunk({ role: "assistant", content: "" }),
    text: (piece) => chunk({ content: piece }),
    tool: (callId, name, args) => {
      chunk({
        tool_calls: [{ index: 0, id: callId, type: "function", function: { name, arguments: "" } }],
      });
      for (const part of args.match(/[\s\S]{1,12}/gu) ?? [])
        chunk({ tool_calls: [{ index: 0, function: { arguments: part } }] });
    },
    raw: (line) => res.write(line),
    end: (reason, sent) => {
      chunk({}, reason === "tool" ? "tool_calls" : "stop");
      res.write(
        `data: ${JSON.stringify({ id, object: "chat.completion.chunk", created: Math.floor(T0 / 1000), model, choices: [], usage: { prompt_tokens: promptTokens, completion_tokens: sent, total_tokens: promptTokens + sent } })}\n\n`,
      );
      res.end("data: [DONE]\n\n");
    },
  };
}
function messagesWire(res, model, id, promptTokens) {
  const event = (type, data) =>
    res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  let open = false;
  return {
    start: () =>
      event("message_start", {
        message: {
          id,
          type: "message",
          role: "assistant",
          model,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: { input_tokens: promptTokens, output_tokens: 1 },
        },
      }),
    text: (piece) => {
      if (!open)
        event("content_block_start", { index: 0, content_block: { type: "text", text: "" } });
      open = true;
      event("content_block_delta", { index: 0, delta: { type: "text_delta", text: piece } });
    },
    tool: (callId, name, args) => {
      if (open) event("content_block_stop", { index: 0 });
      const index = open ? 1 : 0;
      open = false;
      event("content_block_start", {
        index,
        content_block: { type: "tool_use", id: callId, name, input: {} },
      });
      for (const part of args.match(/[\s\S]{1,12}/gu) ?? [])
        event("content_block_delta", {
          index,
          delta: { type: "input_json_delta", partial_json: part },
        });
      event("content_block_stop", { index });
    },
    raw: (line) => res.write(line),
    end: (reason, sent) => {
      if (open) event("content_block_stop", { index: 0 });
      event("message_delta", {
        delta: { stop_reason: reason === "tool" ? "tool_use" : "end_turn", stop_sequence: null },
        usage: { output_tokens: sent },
      });
      event("message_stop", {});
      res.end();
    },
  };
}

// ---- the request handler ------------------------------------------------------------------
function serve(req, res, raw, wire) {
  const n = ++seq;
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    return fail(res, wire, 400, undefined, "server");
  }
  let { scenario, userText, toolResults, main, summary } = choose(body);
  let summaryText;
  if (summary) {
    summaryCount++;
    const mode = summaryMode;
    scenario =
      mode === "500"
        ? { name: "http", status: 500 }
        : mode === "drop"
          ? { name: "disconnect", tokens: 60, rate: 60, after: 10 }
          : mode === "hang"
            ? { name: "hang" }
            : { name: "stream", tokens: 60, rate: mode === "slow" ? 8 : 200 };
    scenario.summary = mode;
    summaryText =
      mode === "empty"
        ? []
        : `SUMMARY-MARK-${summaryCount}: goal kept, files read, work remaining is listed here for the next step. ${sentence(30)}`.match(
            /[\s\S]{1,4}/gu,
          );
  }
  const info = {
    n,
    main,
    summary: summary ? scenario.summary : undefined,
    at: Date.now(),
    ...inspect(body, raw),
  };
  info.tools = (body.tools ?? []).map((tool) => tool.function?.name ?? tool.name);
  info.results = (body.messages ?? [])
    .filter((message) => message.role === "tool")
    .map((message) => textOf(message.content).slice(0, 1500));
  seen.push(info);
  if (BODIES && (main || summary))
    writeFileSync(`${BODIES}/${String(n).padStart(4, "0")}${summary ? "-summary" : ""}.json`, raw);
  stats[main ? "main" : "side"]++;
  const promptTokens = Math.ceil(raw.length / 4);
  const key = req.headers.authorization ?? req.headers["x-api-key"] ?? "";
  const record = {
    n,
    summary: summary ? scenario.summary : undefined,
    inspect: info,
    wire,
    model: body.model,
    main,
    bytes: raw.length,
    messages: body.messages?.length ?? 0,
    tools: (body.tools ?? []).map((t) => t.function?.name ?? t.name),
    scenario,
    promptTokens,
    toolResults,
    stream: body.stream === true,
    keyKind: /bad/u.test(key) ? "bad" : key === "" ? "none" : "ok",
    user: userText.slice(-160),
  };
  log({ ev: "request", ...record });
  let sent = 0;
  const started = Date.now();
  let finished = false;
  stats.open++;
  res.on("close", () => {
    stats.open--;
    if (!finished) stats.closedEarly++;
    log({ ev: finished ? "done" : "client-closed", n, sent, ms: Date.now() - started });
    info.closed = Date.now();
    info.how = finished ? "done" : "client-closed";
    info.sent = sent;
  });
  const done = () => void (finished = true);
  if (/bad/u.test(key)) return (done(), fail(res, wire, 401));
  if (CTX > 0 && promptTokens > CTX) return (done(), fail(res, wire, 400, undefined, "ctx"));
  if (scenario.fail) {
    const [, status, count, retry] = /^(\d+)x(\d+)(?::(.*))?$/u.exec(scenario.fail) ?? [];
    const id = `${userText}|${toolResults}`;
    const tried = attempts.get(id) ?? 0;
    attempts.set(id, tried + 1);
    if (tried < Number(count))
      return (
        done(),
        log({ ev: "scripted-failure", n, status, attempt: tried + 1 }),
        fail(res, wire, Number(status), retry)
      );
  }
  if (scenario.name === "http")
    return (done(), fail(res, wire, Number(scenario.status ?? 500), scenario.retry, scenario.body));
  if (scenario.name === "hang") return undefined;
  const id = `${wire === "messages" ? "msg" : "chatcmpl"}-mock${n}`;
  const out = (wire === "messages" ? messagesWire : openaiWire)(
    res,
    body.model ?? "mock-1",
    id,
    promptTokens,
  );
  res.writeHead(200, {
    "content-type": "text/event-stream",
    "cache-control": "no-cache",
    connection: "keep-alive",
  });
  const isTool = scenario.name === "tool" && toolResults < Number(scenario.n ?? 1);
  const tokens = Number(
    scenario.name === "tool" ? (isTool ? 8 : (scenario.then ?? 30)) : (scenario.tokens ?? 120),
  );
  const pieces =
    summaryText ??
    (scenario.text !== undefined && !isTool ? scenario.text.match(/[\s\S]{1,4}/gu) : undefined) ??
    content(scenario.kind ?? "prose", tokens);
  const rate = Number(scenario.rate ?? 60);
  const stopAt = Number(scenario.after ?? Infinity);
  let emitted = 0;
  let begun = 0;
  const pump = () => {
    if (res.destroyed) return undefined;
    if (begun === 0) {
      begun = Date.now();
      out.start();
      log({ ev: "first-token", n });
    }
    const due = Math.min(pieces.length, Math.floor(((Date.now() - begun) / 1000) * rate) + 1);
    while (emitted < due) {
      if (emitted >= stopAt) {
        if (scenario.name === "disconnect") return res.destroy();
        if (scenario.name === "stall") return undefined;
        if (scenario.name === "malformed" && emitted === stopAt)
          out.raw(
            'data: {"id":"broken","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"oops\n\n',
          );
      }
      out.text(pieces[emitted++]);
      sent++;
      if (sent % 250 === 0) log({ ev: "progress", n, sent });
      stats.tokensSent++;
    }
    if (emitted < pieces.length) return void setTimeout(pump, Math.max(1, 1000 / rate));
    if (isTool)
      out.tool(
        `call_mock${n}`,
        scenario.tool ?? scenario.toolname ?? "command",
        (scenario.args ?? '{"command":"echo_mock"}').replaceAll(
          scenario.exact ? "\u0000" : "+",
          " ",
        ),
      );
    done();
    out.end(isTool ? "tool" : "stop", sent);
    return undefined;
  };
  setTimeout(pump, Number(scenario.ttft ?? 0));
  return undefined;
}

createServer((req, res) => {
  stats.requests++;
  const chunks = [];
  req.on("data", (chunk) => chunks.push(chunk));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    const path = (req.url ?? "").split("?")[0];
    if (req.method === "GET" && path.endsWith("/models")) {
      const key = req.headers.authorization ?? req.headers["x-api-key"] ?? "";
      log({ ev: "models", keyKind: /bad/u.test(key) ? "bad" : "ok" });
      if (/bad/u.test(key)) return fail(res, "chat", 401);
      res.writeHead(200, { "content-type": "application/json" });
      return res.end(
        JSON.stringify({
          object: "list",
          data: [{ id: "mock-1", object: "model", owned_by: "mock" }],
        }),
      );
    }
    if (path === "/__seen") return res.end(JSON.stringify(seen));
    if (path === "/__stats") return res.end(JSON.stringify({ ...stats, queued: queue.length }));
    if (path === "/__control") {
      const order = JSON.parse(raw || "{}");
      if (order.summary) summaryMode = order.summary;
      queue.push(...(order.queue ?? []));
      return res.end(JSON.stringify({ queued: queue.length }));
    }
    if (req.method === "POST" && path.endsWith("/chat/completions"))
      return serve(req, res, raw, "chat");
    if (req.method === "POST" && path.endsWith("/messages"))
      return serve(req, res, raw, "messages");
    log({ ev: "unknown", method: req.method, path });
    res.writeHead(404, { "content-type": "application/json" });
    return res.end('{"error":{"message":"not found"}}');
  });
}).listen(PORT, "127.0.0.1", () =>
  process.stdout.write(`mock provider on http://127.0.0.1:${PORT} ctx=${CTX} log=${LOG}\n`),
);
