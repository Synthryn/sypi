import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A real stdio LSP peer that records the version each document was opened at, holds a rename
// until the test releases it, and answers with a versioned WorkspaceEdit. plan.json controls
// the cross-file target and how far behind the opened version the answer claims to be.
const control = process.argv[2];
const opened = new Map();
let buffer = Buffer.alloc(0);
const send = (message) => {
  const body = JSON.stringify({ jsonrpc: "2.0", ...message });
  process.stdout.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
};
const edit = () => [
  { range: { start: { line: 0, character: 0 }, end: { line: 0, character: 1 } }, newText: "x" },
];
const rename = (request) => {
  const uri = request.params.textDocument.uri;
  writeFileSync(
    join(control, "received.json.tmp"),
    JSON.stringify({ pid: process.pid, version: opened.get(uri) }),
  );
  // Publish readiness only after the complete payload is visible to the other process.
  renameSync(join(control, "received.json.tmp"), join(control, "received.json"));
  const answer = () => {
    const plan = JSON.parse(readFileSync(join(control, "plan.json"), "utf8"));
    const documentChanges = [
      { textDocument: { uri, version: opened.get(uri) - plan.lag }, edits: edit() },
    ];
    if (plan.other)
      documentChanges.push({
        textDocument: { uri: plan.other, version: null },
        edits: edit(),
      });
    send({ id: request.id, result: { documentChanges } });
  };
  const wait = setInterval(() => {
    if (!existsSync(join(control, "release"))) return;
    clearInterval(wait);
    answer();
  }, 10);
};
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
    if (request.method === "initialize") send({ id: request.id, result: { capabilities: {} } });
    else if (request.method === "textDocument/didOpen")
      opened.set(request.params.textDocument.uri, request.params.textDocument.version);
    else if (request.method === "textDocument/rename") rename(request);
  }
});
