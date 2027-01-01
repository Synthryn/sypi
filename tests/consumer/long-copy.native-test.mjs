import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { it } from "node:test";
import { fileURLToPath } from "node:url";
import { runtimesOf, until } from "./client-pty.mjs";

const entry = fileURLToPath(new URL("../../dist/apps/sypi/src/main.js", import.meta.url));
// A real pseudo-terminal that answers like a Kitty-class terminal, so the mouse reports pixels.
const host = fileURLToPath(new URL("../../scripts/perf/pty-host.py", import.meta.url));
const COLUMNS = 100;
const ROWS = 30;
const CELL = { width: 10, height: 22 };
const TURNS = 4;
const LINES = 25;
const REPLY_END = "The approved file change is complete.";

const requestLines = (turn) =>
  Array.from({ length: LINES }, (_, line) => `request ${turn} line ${line + 1}`);

const mouse = (button, column, row, end) => {
  const x = (column - 1) * CELL.width + CELL.width / 2;
  const y = (row - 1) * CELL.height + CELL.height / 2;
  return `\u001b[<${button};${x};${y}${end}`;
};

void it("copies every request and reply a drag past the top edge went over", async (t) => {
  assert.ok(existsSync(entry), `Missing ${entry}; build it first with node scripts/build.mjs.`);
  const root = mkdtempSync(join(realpathSync(tmpdir()), "sypi-long-copy-"));
  const stateDirectory = join(root, "state");
  const workspace = join(root, "workspace");
  mkdirSync(stateDirectory, { mode: 0o700 });
  mkdirSync(join(workspace, "allowed"), { recursive: true });
  const env = { ...process.env, HOME: root, SYPI_HOME: join(root, "home") };
  env.SYPI_CREDENTIAL_STORE = "file";
  delete env.NODE_OPTIONS;
  const stopRuntime = async () => {
    for (const pid of runtimesOf(stateDirectory)) process.kill(pid, "SIGKILL");
    await until(() => runtimesOf(stateDirectory).length === 0);
  };
  let pty;
  t.after(async () => {
    pty?.kill("SIGKILL");
    await stopRuntime();
    rmSync(root, { recursive: true, force: true });
  });
  const common = ["--fixture-provider", "--state-directory", stateDirectory];
  common.push("--workspace", workspace);

  for (let turn = 1; turn <= TURNS; turn += 1) {
    // The fixture's reply edits this file, and expects it as it was.
    writeFileSync(join(workspace, "allowed", "notes.txt"), "before\n");
    const args = [entry, "--print", "--allow", "read", "--allow", "edit", ...common];
    if (turn > 1) args.push("--continue");
    execFileSync(process.execPath, [...args, requestLines(turn).join("\n")], {
      env,
      cwd: workspace,
      stdio: ["ignore", "ignore", "inherit"],
    });
    await stopRuntime();
  }

  const client = [process.execPath, entry, ...common, "--continue"];
  client.push("--set", "environment.copyOnSelect=on", "--set", "environment.programStatus=on");
  const size = ["--cols", `${COLUMNS}`, "--rows", `${ROWS}`];
  size.push("--cell-w", `${CELL.width}`, "--cell-h", `${CELL.height}`);
  pty = spawn("python3", [host, ...size, "--", ...client], {
    env,
    cwd: workspace,
    stdio: ["pipe", "pipe", "inherit"],
  });
  let output = "";
  createInterface({ input: pty.stdout }).on("line", (line) => {
    const event = JSON.parse(line);
    if (event.e === "out") output += Buffer.from(event.b64, "base64").toString("latin1");
  });
  const send = (text) => pty.stdin.write(`${JSON.stringify({ send: text })}\n`);
  await until(() => output.includes("Skip setup"));
  send("\u001b");
  await until(() => output.includes(REPLY_END) && output.includes(":model="));

  // On the text of the last reply: a drag from an empty row or a card selects nothing.
  const from = ROWS - 5;
  send(mouse(0, 30, from, "M"));
  for (let row = from - 1; row >= 1; row -= 1) send(mouse(32, 5, row, "M"));
  // Held on the top edge the transcript scrolls on by itself, to where the session starts.
  await until(() => output.includes("Beginning of saved history"));
  send(mouse(0, 5, 1, "m"));
  // OSC 52 puts base64 on the clipboard; what follows it says that it is whole.
  const clipboard = () =>
    /^[a-z]*;([\w+/=]+)[^\w+/=]/u.exec(output.split("\u001b]52;")[1] ?? "")?.[1];
  await until(() => clipboard() !== undefined);

  const copied = Buffer.from(clipboard(), "base64").toString("utf8").split("\n");
  const wanted = Array.from({ length: TURNS }, (_, turn) => requestLines(turn + 1)).flat();
  assert.deepEqual(
    copied.map((line) => line.trim()).filter((line) => /^request \d+ line \d+$/u.test(line)),
    wanted,
  );
  // The drag starts inside the last reply; every reply before it is copied to its end.
  const replies = copied.filter((line) => line.trim() === REPLY_END).length;
  assert.ok(replies >= TURNS - 1, `${replies} of ${TURNS} replies were copied to their end`);
});
