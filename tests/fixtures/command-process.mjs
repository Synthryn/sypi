import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const mode = process.argv[2];
const fixturePath = fileURLToPath(import.meta.url);
// Orphan guard only, far past any test: the processes are ended by their owner.
const watchdogMs = 60_000;

if (mode === "normal") {
  process.stdout.write(`normal:${process.cwd()}:${process.env["SYPI_COMMAND_FIXTURE"] ?? ""}\n`);
  process.stderr.write("normal stderr\n");
} else if (mode === "flood") {
  process.stdout.write("O".repeat(64));
  process.stderr.write("E".repeat(64));
} else if (mode === "exit-on-input") {
  const watchdog = setTimeout(() => process.exit(2), watchdogMs);
  process.stdin.once("data", () => {
    clearTimeout(watchdog);
    process.stdin.destroy();
    process.exitCode = 0;
  });
  process.stdout.write("partial stdout: ready\n");
  process.stderr.write("partial stderr: ready\n");
} else if (mode === "tree") {
  const child = spawn(process.execPath, [fixturePath, "child"], {
    cwd: process.cwd(),
    env: process.env,
    shell: false,
    stdio: ["ignore", "inherit", "inherit"],
    windowsHide: true,
  });
  let childClosed = false;
  let stopping = false;
  let childError;
  let watchdog;
  const finish = () => {
    if (stopping && childClosed) {
      if (watchdog) clearTimeout(watchdog);
      process.exitCode = childError ? 1 : 0;
    }
  };
  const stop = () => {
    stopping = true;
    finish();
  };
  child.once("close", () => {
    childClosed = true;
    finish();
  });
  child.once("error", () => {
    childError = true;
    childClosed = true;
    stop();
  });
  watchdog = setTimeout(() => {
    if (!childClosed && child.exitCode === null && child.signalCode === null) child.kill("SIGTERM");
    stop();
  }, watchdogMs);
  process.once("SIGTERM", stop);
  process.stdout.write(`parent-pgid:${process.pid}\nparent-ready\n`);
  process.stderr.write("parent-error-ready\n");
} else if (mode === "child" || mode === "peer") {
  process.stdout.write(`${mode}-ready\n`);
  process.stderr.write(`${mode}-error-ready\n`);
  if (mode === "peer") {
    process.stdin.on("data", (chunk) => {
      if (chunk.toString("utf8").includes("ping\n")) process.stdout.write("peer-pong\n");
    });
  }
  const keepAlive = setInterval(() => undefined, 1_000);
  setTimeout(() => {
    clearInterval(keepAlive);
    if (mode === "peer") process.stdin.destroy();
    process.exitCode = 0;
  }, watchdogMs);
} else {
  process.stderr.write("unknown fixture mode\n");
  process.exitCode = 2;
}
