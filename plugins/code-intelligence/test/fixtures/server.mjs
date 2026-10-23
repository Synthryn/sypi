import { writeFileSync } from "node:fs";
import { spawn } from "node:child_process";

// A real stdio peer: initialize succeeds; references intentionally remain pending.
let buffer = Buffer.alloc(0);
process.stdin.on("data", (bytes) => {
  buffer = Buffer.concat([buffer, bytes]);
  for (;;) {
    const boundary = buffer.indexOf("\r\n\r\n");
    if (boundary < 0) return;
    const length = Number(
      /Content-Length: (\d+)/u.exec(buffer.subarray(0, boundary).toString())?.[1],
    );
    if (buffer.length < boundary + 4 + length) return;
    const request = JSON.parse(buffer.subarray(boundary + 4, boundary + 4 + length).toString());
    buffer = buffer.subarray(boundary + 4 + length);
    if (request.method === "textDocument/references") {
      const helper = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
        stdio: "ignore",
      });
      helper.once("spawn", () =>
        writeFileSync(process.argv[2], JSON.stringify([process.pid, helper.pid])),
      );
    } else if (request.id !== undefined) {
      const result =
        request.method === "initialize"
          ? { capabilities: {} }
          : [
              {
                name: "control",
                kind: 13,
                location: {
                  uri: "file:///fixture",
                  range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } },
                },
              },
            ];
      const body = JSON.stringify({ jsonrpc: "2.0", id: request.id, result });
      process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
    }
  }
});
