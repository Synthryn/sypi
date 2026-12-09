// A scripted DAP adapter: logs every request to argv[2] and answers with the capabilities in argv[3].
import { appendFileSync } from "node:fs";

const caps = JSON.parse(process.argv[3] ?? "{}");
let buffer = Buffer.alloc(0);
let seq = 0;
const send = (message) => {
  const body = JSON.stringify({ seq: ++seq, ...message });
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};
const event = (name, body) => send({ type: "event", event: name, body });
const bodies = {
  threads: () => ({
    threads: [
      { id: 1, name: "main" },
      { id: 2, name: "worker" },
    ],
  }),
  setBreakpoints: (a) => ({
    breakpoints: a.breakpoints.map((b) => ({ verified: true, line: b.line })),
  }),
  setFunctionBreakpoints: (a) => ({ breakpoints: a.breakpoints.map(() => ({ verified: true })) }),
  dataBreakpointInfo: (a) => ({
    dataId: `id:${a.name}`,
    description: `value of ${a.name}`,
    accessTypes: ["write", "readWrite"],
  }),
  setDataBreakpoints: (a) => ({ breakpoints: a.breakpoints.map(() => ({ verified: true })) }),
  initialize: () => caps,
};
process.stdin.on("data", (chunk) => {
  buffer = Buffer.concat([buffer, chunk]);
  for (;;) {
    const end = buffer.indexOf("\r\n\r\n");
    if (end < 0) return;
    const length = Number(/Content-Length: (\d+)/u.exec(buffer.subarray(0, end).toString())?.[1]);
    if (buffer.length < end + 4 + length) return;
    const request = JSON.parse(buffer.subarray(end + 4, end + 4 + length).toString());
    buffer = buffer.subarray(end + 4 + length);
    appendFileSync(
      process.argv[2],
      `${JSON.stringify({ command: request.command, arguments: request.arguments })}\n`,
    );
    send({
      type: "response",
      request_seq: request.seq,
      success: true,
      command: request.command,
      body: bodies[request.command]?.(request.arguments ?? {}) ?? {},
    });
    if (request.command === "initialize") event("initialized");
    if (request.command === "launch" || request.command === "attach") {
      event("output", { category: "stdout", output: "alpha\nbeta\ngamma\n" });
      event("stopped", { reason: "entry", threadId: 1 });
    }
    if (request.command === "disconnect") process.exit(0);
  }
});
