import { createInterface } from "node:readline";
import { spawn } from "node:child_process";
const mode = process.argv[2] ?? "echo";
const pkg = JSON.parse(process.argv[3] ?? "null");
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const reply = (request, result) => send({ jsonrpc: "2.0", id: request.id, result });
if (mode === "runner-echo") {
  process.stdin.once("data", (bytes) => {
    process.stdout.write(bytes);
    process.exitCode = 0;
    process.stdin.destroy();
  });
} else if (mode === "orphan") {
  const child = spawn(
    process.execPath,
    ["-e", "process.on('SIGTERM',()=>{});setInterval(()=>{},1000)"],
    { stdio: ["ignore", "inherit", "inherit"] },
  );
  child.once("spawn", () => process.exit(0));
} else {
  const waiting = new Map();
  let instanceId;
  send({
    jsonrpc: "2.0",
    id: "p:handshake",
    method: "host.handshake",
    params: {
      protocols: [{ major: 1, minor: 0 }],
      applicationVersion: { major: 0, minor: 1, patch: 0 },
      package: pkg,
      requiredFeatures: ["host.supervision.v1"],
      optionalFeatures: [],
      limits: { frameBytes: 65536, nesting: 16, identifierBytes: 256, collectionEntries: 128 },
    },
  });
  createInterface({ input: process.stdin }).on("line", (line) => {
    const request = JSON.parse(line);
    if (request.id === "p:handshake") {
      instanceId = request.result.instance.instanceId;
      send({
        jsonrpc: "2.0",
        id: "p:ready",
        method: "host.ready",
        params: { instanceId, status: "ready" },
      });
    } else if (request.method === "plugin.invoke") {
      if (mode === "malformed") process.stdout.write("not-json\n");
      else if (mode === "crash") process.exit(7);
      else if (mode === "hang" || request.params.input === "wait")
        waiting.set(request.params.invocationId, request);
      else
        reply(request, {
          instanceId,
          invocationId: request.params.invocationId,
          status: "completed",
          output: request.params.input,
        });
    } else if (request.method === "plugin.cancel") {
      reply(request, { instanceId, invocationId: request.params.invocationId, status: "accepted" });
      const original = waiting.get(request.params.invocationId);
      reply(original, {
        instanceId,
        invocationId: original.params.invocationId,
        status: "completed",
        output: "late",
      });
    } else if (request.method === "plugin.ping" && mode !== "hang") {
      reply(request, { instanceId, nonce: request.params.nonce, status: "alive" });
    } else if (request.method === "plugin.shutdown" && mode !== "hang") {
      reply(request, { instanceId, status: "accepted" });
      process.exit(0);
    }
  });
}
