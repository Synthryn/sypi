// Scripted OpenAI-compatible chat server for qualification runs: the prompt text picks one tool
// call from QUALIFY_SCRIPTS ({ "<prompt substring>": { tool, args } }); any tool result ends the turn.
// The built-in local providers use fixed loopback ports, so QUALIFY_MODEL_PORT must be one of them.
import http from "node:http";

const SCRIPTS = JSON.parse(process.env.QUALIFY_SCRIPTS ?? "{}");
const PORT = Number(process.env.QUALIFY_MODEL_PORT ?? 1234);
const log = (...parts) => process.stderr.write(`${parts.join(" ")}\n`);
const squash = (name) => name.replace(/[^a-z0-9]/giu, "").toLowerCase();

// Every reply reports usage, so a receipt carries counts as well as a finish time.
const USAGE = { prompt_tokens: 1200, completion_tokens: 80, total_tokens: 1280 };
const chunk = (delta, finish) =>
  `data: ${JSON.stringify({ id: "c", object: "chat.completion.chunk", model: "fake-model", choices: [{ index: 0, delta, finish_reason: finish ?? null }], ...(finish ? { usage: USAGE } : {}) })}\n\n`;

function say(res, text) {
  res.write(chunk({ role: "assistant", content: text }));
  res.write(chunk({}, "stop"));
  res.end("data: [DONE]\n\n");
}

http
  .createServer((req, res) => {
    let body = "";
    req.on("data", (part) => (body += part));
    req.on("end", () => {
      if (req.url.endsWith("/models")) {
        res.setHeader("content-type", "application/json");
        return res.end(JSON.stringify({ data: [{ id: "fake-model" }] }));
      }
      const request = JSON.parse(body || "{}");
      const last = (request.messages ?? []).at(-1) ?? {};
      const offered = (request.tools ?? []).map((tool) => tool.function.name);
      log(
        "REQ",
        last.role,
        JSON.stringify(last.content).slice(0, 160),
        "tools:",
        offered.join(","),
      );
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (last.role === "tool") return say(res, "Done.");
      const text = typeof last.content === "string" ? last.content : JSON.stringify(last.content);
      const key = Object.keys(SCRIPTS).find((candidate) => text.includes(candidate));
      if (key === undefined) return say(res, `no script for: ${text.slice(0, 60)}`);
      const { tool, args } = SCRIPTS[key];
      const name = offered.find((candidate) => squash(candidate).endsWith(squash(tool)));
      if (name === undefined)
        return say(res, `tool ${tool} not offered; offered: ${offered.join(",")}`);
      const call = {
        index: 0,
        id: `call_${Math.random().toString(36).slice(2, 10)}`,
        type: "function",
        function: { name, arguments: JSON.stringify(args) },
      };
      res.write(chunk({ role: "assistant", tool_calls: [call] }));
      res.write(chunk({}, "tool_calls"));
      res.end("data: [DONE]\n\n");
    });
  })
  .listen(PORT, "127.0.0.1", () => log(`fake model on ${PORT}`));
