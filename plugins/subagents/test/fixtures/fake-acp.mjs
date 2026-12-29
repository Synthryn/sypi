// A minimal ACP agent: answers one prompt with the text it was given, after asking for a permission it must be refused.
import { createInterface } from "node:readline";

const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
let prompt;
let cwd;
createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "initialize") send({ id: message.id, result: { protocolVersion: 1 } });
  else if (message.method === "session/new") {
    cwd = message.params.cwd;
    send({ id: message.id, result: { sessionId: "s1" } });
  } else if (message.method === "session/prompt") {
    prompt = message;
    send({ id: 100, method: "session/request_permission", params: { sessionId: "s1" } });
  } else if (message.id === 100) {
    const outcome = message.result?.outcome?.outcome;
    for (const piece of [
      `permission ${outcome}; `,
      `got: ${prompt.params.prompt[0].text}`,
      `; in ${cwd} as ${process.cwd()}`,
    ])
      send({
        method: "session/update",
        params: {
          sessionId: "s1",
          update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: piece } },
        },
      });
    send({ id: prompt.id, result: { stopReason: "end_turn" } });
  }
});
