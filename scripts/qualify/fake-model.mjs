// Scripted OpenAI-compatible chat server for qualification runs: the prompt text picks one tool
// call from QUALIFY_SCRIPTS ({ "<prompt substring>": { tool, args } }); any tool result ends the turn.
// A script may instead be { steps: [{ text?, tool?, args? }...], loop?, final?, error? }: one step per
// model request of the turn (text is streamed before the step's tool call; `calls: [{ tool, args }...]` asks for several tools in one reply); `loop` repeats the last step
// forever (a turn that never ends on its own); `error` answers with that HTTP status (a provider failure).
// QUALIFY_MODEL_PORT is the loopback port to serve on (the driver picks a free one).
import http from "node:http";

const SCRIPTS = JSON.parse(process.env.QUALIFY_SCRIPTS ?? "{}");
const PORT = Number(process.env.QUALIFY_MODEL_PORT ?? 1234);
// The launcher holds our stdin: when it dies (even by SIGKILL) the pipe closes and we go with it.
process.stdin.on("close", () => process.exit(0)).resume();
const log = (...parts) => process.stderr.write(`${parts.join(" ")}\n`);
// QUALIFY_SYSTEM_MARK: log (as `SYS`) each place in the request body that contains this text,
// so a scenario can prove a plugin's request hook reached the model.
const MARK = process.env.QUALIFY_SYSTEM_MARK ?? "";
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
      const messages = request.messages ?? [];
      if (MARK !== "") {
        // Instructions may ride in a system message or a top-level field: look through the whole body.
        const whole = JSON.stringify(request);
        for (let at = whole.indexOf(MARK); at >= 0; at = whole.indexOf(MARK, at + 1))
          log("SYS", whole.slice(at, at + 400));
      }
      const asked = messages.findLastIndex((message) => message.role === "user");
      const prompt = messages[asked]?.content ?? "";
      const promptText = typeof prompt === "string" ? prompt : JSON.stringify(prompt);
      // The newest request in the prompt wins: earlier turns may be replayed in it.
      const scripted = Object.keys(SCRIPTS)
        .filter((candidate) => promptText.includes(candidate))
        .toSorted(
          (a, b) =>
            promptText.lastIndexOf(b) + b.length - (promptText.lastIndexOf(a) + a.length) ||
            b.length - a.length,
        )[0];
      if (scripted !== undefined && SCRIPTS[scripted].error !== undefined) {
        res.writeHead(SCRIPTS[scripted].error, { "content-type": "application/json" });
        return res.end(
          JSON.stringify({ error: { message: SCRIPTS[scripted].message ?? "upstream failure" } }),
        );
      }
      res.writeHead(200, { "content-type": "text/event-stream" });
      if (scripted !== undefined && SCRIPTS[scripted].steps !== undefined) {
        const { steps, loop, final } = SCRIPTS[scripted];
        const done = messages
          .slice(asked + 1)
          .filter((message) => message.role === "assistant" && message.tool_calls?.length).length;
        const step = steps[loop ? Math.min(done, steps.length - 1) : done];
        if (step === undefined) return say(res, final ?? "Done.");
        if (step.tool === undefined && step.calls === undefined) return say(res, step.text ?? "");
        if (step.text !== undefined) res.write(chunk({ role: "assistant", content: step.text }));
        // `calls` asks for several tools in one reply, as a model that works in parallel does.
        const wanted = step.calls ?? [{ tool: step.tool, args: step.args }];
        const calls = [];
        for (const [index, want] of wanted.entries()) {
          const name = offered.find((candidate) => squash(candidate).endsWith(squash(want.tool)));
          if (name === undefined)
            return say(res, `tool ${want.tool} not offered; offered: ${offered.join(",")}`);
          calls.push({
            index,
            id: `call_${done}_${index}_${Math.random().toString(36).slice(2, 8)}`,
            type: "function",
            function: { name, arguments: JSON.stringify(want.args ?? {}) },
          });
        }
        res.write(chunk({ role: "assistant", tool_calls: calls }));
        res.write(chunk({}, "tool_calls"));
        return res.end("data: [DONE]\n\n");
      }
      if (last.role === "tool") return say(res, "Done.");
      const text = promptText;
      const key = scripted;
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
