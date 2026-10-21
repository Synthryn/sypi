import { createInterface } from "node:readline";
import { spawn, execFileSync } from "node:child_process";
const mode = process.argv[2] ?? "echo";
const pkg = JSON.parse(process.argv[3] ?? "null");
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const reply = (request, result) => send({ jsonrpc: "2.0", id: request.id, result });
if (mode === "runtime-parent") {
  const { startOwnedSession } =
    await import("../../../packages/runtime/src/commands/process-runner.ts");
  startOwnedSession({
    executable: process.execPath,
    argv: ["-e", "process.exit(0)"],
    cwd: process.cwd(),
    env: { NODE_OPTIONS: "--inspect-brk=0" },
    deadlineMs: 10000,
    maxStdoutBytes: 4096,
    maxStderrBytes: 4096,
    maxPendingStdinBytes: 16,
    onStderr: (chunk) => {
      if (!chunk.toString().includes("Debugger listening")) return;
      const rows = execFileSync("/bin/ps", ["-axo", "pid=,ppid="], { encoding: "utf8" });
      const anchor = rows
        .split("\n")
        .map((row) => row.trim().split(/\s+/).map(Number))
        .find(([, parent]) => parent === process.pid);
      process.stdout.write(`runtime-ready:${anchor?.[0]}\n`);
    },
  });
} else if (mode === "runner-echo") {
  process.stdin.once("data", (bytes) => {
    process.stdout.write(bytes);
    process.exitCode = 0;
    process.stdin.destroy();
  });
} else if (mode === "runner-blocked") {
  let count = 0;
  const watchdog = setTimeout(() => process.exit(2), 3000);
  process.on("SIGUSR1", () => {
    clearTimeout(watchdog);
    process.stdin.on("data", (bytes) => {
      count += bytes.length;
    });
    process.stdin.on("end", () => {
      process.stdout.write(`eof:${count}\n`);
    });
    process.stdin.resume();
  });
  process.stdout.write(`blocked:${process.pid}\n`);
} else if (mode === "orphan" || mode === "orphan-grace") {
  const code =
    mode === "orphan-grace"
      ? "require('node:fs').closeSync(1);require('node:fs').closeSync(2);process.on('SIGTERM',()=>setTimeout(()=>process.exit(0),100));"
      : "process.on('SIGTERM',()=>{});";
  const child = spawn(
    process.execPath,
    ["-e", `${code}setTimeout(()=>process.exit(2),2500);process.send(process.pid);`],
    { stdio: ["ignore", "inherit", "inherit", "ipc"] },
  );
  child.once("message", (pid) => {
    process.stdout.write(`descendant-ready:${pid}\n`, () => process.exit(0));
  });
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
      else if (mode === "delayed")
        setTimeout(
          () =>
            reply(request, {
              instanceId,
              invocationId: request.params.invocationId,
              status: "completed",
              output: request.params.input,
            }),
          120,
        );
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
