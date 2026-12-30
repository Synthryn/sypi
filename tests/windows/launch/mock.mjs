// A model provider for drive.mjs: OpenAI Chat Completions over SSE, on the port given.
//   POST /__tool  {"tool": "...", "args": {...}}   the next request that offers tools calls it
//   GET  /__seen                                    the requests that offered tools
// A last message of `[[reply tokens=N rate=N]]` sets the length of the answer and its tokens/s.
import { createServer } from "node:http";

const seen = [];
let call;

const textOf = (content) =>
  typeof content === "string" ? content : (content ?? []).map((part) => part.text ?? "").join("");

async function answer(body, response) {
  const messages = body.messages ?? [];
  const last = messages.at(-1);
  const main = (body.tools?.length ?? 0) > 0;
  const tool = main && last?.role !== "tool" ? call : undefined;
  if (tool) call = undefined;
  const entry = { closed: false, results: messages.filter((m) => m.role === "tool").length };
  if (main) seen.push(entry);
  response.on("close", () => (entry.closed = true));
  response.writeHead(200, { "content-type": "text/event-stream" });
  const send = (delta, finish = null) =>
    response.write(
      `data: ${JSON.stringify({ id: "mock", object: "chat.completion.chunk", created: 0, model: body.model, choices: [{ index: 0, delta, finish_reason: finish }] })}\n\n`,
    );
  if (tool) {
    send({
      tool_calls: [
        {
          index: 0,
          id: `call-${seen.length}`,
          type: "function",
          function: { name: tool.tool, arguments: JSON.stringify(tool.args) },
        },
      ],
    });
    send({}, "tool_calls");
  } else {
    const asked = /\[\[reply tokens=(\d+) rate=(\d+)\]\]/u.exec(textOf(last?.content));
    const [tokens, rate] = asked ? [Number(asked[1]), Number(asked[2])] : [5, 100];
    for (let at = 0; at < tokens && !response.destroyed; at++) {
      send({ content: `word${at} ` });
      await new Promise((resolve) => setTimeout(resolve, 1000 / rate));
    }
    send({}, "stop");
  }
  response.end("data: [DONE]\n\n");
}

createServer((request, response) => {
  let raw = "";
  request.on("data", (chunk) => (raw += chunk));
  request.on("end", () => {
    if (request.url === "/__seen") return response.end(JSON.stringify(seen));
    if (request.url === "/__tool") {
      call = JSON.parse(raw);
      return response.end("{}");
    }
    if (request.url.endsWith("/models"))
      return response.end(JSON.stringify({ data: [{ id: "mock-1", object: "model" }] }));
    void answer(JSON.parse(raw), response);
  });
}).listen(Number(process.argv[2]), "127.0.0.1");
