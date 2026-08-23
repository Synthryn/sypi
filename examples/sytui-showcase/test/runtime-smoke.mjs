import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { fileURLToPath } from "node:url";

const packageDirectory = fileURLToPath(new URL("../", import.meta.url));
const child = spawn(process.execPath, ["--import", "tsx", "src/main.ts"], {
  cwd: packageDirectory,
  stdio: ["pipe", "pipe", "pipe"],
});
const output = [];
child.stdout.on("data", (chunk) => output.push(chunk));
child.stderr.on("data", (chunk) => output.push(chunk));
const timeout = setTimeout(() => child.kill("SIGTERM"), 10_000);
try {
  child.stdin.write("q");
  child.stdin.end();
  const [code, signal] = await once(child, "close");
  assert.equal(signal, null, `showcase terminated by ${String(signal)}`);
  assert.equal(code, 0, Buffer.concat(output).toString("utf8"));
  assert.doesNotMatch(Buffer.concat(output).toString("utf8"), /SYTUI_[A-Z_]+/u);
} finally {
  clearTimeout(timeout);
  if (!child.killed) child.kill("SIGTERM");
}
