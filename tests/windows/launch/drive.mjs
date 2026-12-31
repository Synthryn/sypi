// Starts an installed SyPi in a real console and drives it: sign-in, first screen, a message, an
// approval, stopping, a paste, a resize, reopening and quitting. Exits 1 when a check fails.
// Run from a folder where `@synthryn/sypi`, `node-pty` and `@xterm/headless` are installed
// (.github/workflows/windows-launch.yml); SYPI_ENTRY names another build's main.js.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";

const require = createRequire(join(process.cwd(), "package.json"));
const pty = require("node-pty");
const { Terminal } = require("@xterm/headless");
const WINDOWS = process.platform === "win32";
const ENTRY =
  process.env.SYPI_ENTRY ??
  join(process.cwd(), "node_modules/@synthryn/sypi/dist/apps/sypi/src/main.js");

const base = mkdtempSync(join(tmpdir(), "sypi-launch-"));
const home = join(base, "home");
const project = join(base, "project");
for (const folder of [join(home, "config"), project]) mkdirSync(folder, { recursive: true });
writeFileSync(join(home, "config", "settings.toml"), "[onboarding]\ndone = true\n");
writeFileSync(join(project, "README.md"), "demo project\n");
execFileSync("git", ["init", "-q", "-b", "master", project]);

// The app draws as it does for a person, not as under CI.
const CI_ONLY = new Set(["CI", "GITHUB_ACTIONS", "NO_COLOR"]);
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !CI_ONLY.has(name))),
  SYPI_HOME: home,
  TERM: "xterm-256color",
  COLORTERM: "truecolor",
};

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const print = (line) => process.stdout.write(`${line}\n`);
let failed = 0;
function check(name, pass, extra = "") {
  if (!pass) failed++;
  print(`${pass ? "PASS" : "FAIL"} ${name}${extra === "" ? "" : ` : ${extra}`}`);
}
async function until(test, ms = 60_000) {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100))
    if (await test()) return true;
  return false;
}

const port = 24_555;
const url = `http://127.0.0.1:${port}`;
const mock = spawn(process.execPath, [join(import.meta.dirname, "mock.mjs"), String(port)], {
  stdio: "inherit",
});
process.on("exit", () => mock.kill());
await until(() =>
  fetch(`${url}/__seen`).then(
    () => true,
    () => false,
  ),
);
const requests = async () => (await fetch(`${url}/__seen`)).json();
const answered = (from) =>
  until(async () => {
    const seen = await requests();
    return seen.length > from && seen.every((request) => request.closed);
  });
const callTool = (executable, argv) =>
  fetch(`${url}/__tool`, {
    method: "POST",
    body: JSON.stringify({
      tool: "command",
      args: { executable, argv, cwd: ".", why: "Launch test" },
    }),
  });

const login = spawnSync(
  process.execPath,
  [ENTRY, "--login", "custom-endpoint", "--model", "mock-1", "--account", "mock"],
  {
    cwd: project,
    env,
    input: `${url}/v1/chat/completions\nmock-key\n`,
    encoding: "utf8",
    timeout: 120_000,
  },
);
check("signs in from the command line", login.status === 0, `${login.stdout}${login.stderr}`);

function start(args = []) {
  const term = new Terminal({ cols: 110, rows: 36, allowProposedApi: true });
  const child = pty.spawn(
    process.execPath,
    ["--no-memory-reducer", "--max-semi-space-size=2", ENTRY, "--model", "mock-1", ...args],
    { name: "xterm-256color", cols: 110, rows: 36, cwd: project, env },
  );
  let exit;
  child.onData((data) => term.write(data));
  term.onData((data) => exit ?? child.write(data));
  child.onExit((event) => (exit = event));
  const screen = () => {
    const buffer = term.buffer.active;
    return Array.from(
      { length: term.rows },
      (_, y) => buffer.getLine(buffer.viewportY + y)?.translateToString(true) ?? "",
    ).join("\n");
  };
  return {
    screen,
    key: (key) => child.write(key),
    shows: (pattern, ms) => until(() => pattern.test(screen()), ms),
    exit: () => exit,
    fullScreen: () => term.buffer.active.type === "alternate",
    resize(cols, rows) {
      term.resize(cols, rows);
      child.resize(cols, rows);
    },
    async send(text) {
      for (const character of text) {
        child.write(character);
        await sleep(8);
      }
      await sleep(600);
      child.write("\r");
    },
    async close() {
      if (!exit) child.kill();
      await sleep(1000);
    },
  };
}

const ALLOW_ONCE = "\u001bw";
const CARD = /Permission needed|Allow once/u;
const shell = WINDOWS ? "bash" : "/bin/sh";
let app = start();
/** Waits for the approval card and allows the call once it has settled enough to take the key. */
async function allow() {
  const asked = await app.shows(CARD);
  await sleep(1500);
  app.key(ALLOW_ONCE);
  return asked;
}
/** One group of checks; the screen is printed when one of them failed. */
async function part(name, work) {
  const before = failed;
  try {
    await work();
  } catch (error) {
    check(name, false, String(error?.stack ?? error));
  }
  if (failed > before) print(`--- ${name}\n${app.screen()}\n---`);
}

await part("start", async () => {
  const drawn = await app.shows(/Message SyPi/u);
  check("draws the first screen", drawn, JSON.stringify(app.exit()));
  if (!drawn) {
    // Nothing below can pass, and each check would wait out its time.
    print(app.screen());
    process.exit(1);
  }
  await sleep(3000);
});
await part("message", async () => {
  const seen = (await requests()).length;
  await app.send("hello");
  check("answers a message", (await answered(seen)) && (await app.shows(/word4/u)));
  await sleep(1000);
});
await part("approval", async () => {
  const marker = join(project, "ran.txt");
  await callTool(shell, ["-c", "echo done > ran.txt; echo OUT-$((40+2))"]);
  await app.send("run it");
  const asked = await app.shows(CARD);
  await sleep(1000);
  check("asks before a command runs", asked);
  check("runs nothing before the answer", !existsSync(marker));
  await allow();
  check("runs the command once allowed", await until(() => existsSync(marker), 30_000));
  await sleep(2000);
});
await part("stop a command", async () => {
  const started = join(project, "started.txt");
  const finished = join(project, "finished.txt");
  await callTool(shell, ["-c", "echo > started.txt; sleep 15; echo > finished.txt"]);
  await app.send("run the long one");
  await allow();
  const ran = await until(() => existsSync(started), 30_000);
  app.key("\u001b");
  await sleep(700);
  app.key("\u001b");
  await sleep(18_000);
  check("Esc ends a running command", ran && !existsSync(finished));
});
await part("stop a reply", async () => {
  const seen = (await requests()).length;
  await app.send("long [[reply tokens=4000 rate=40]]");
  const streaming = await until(async () => (await requests()).length > seen);
  await sleep(2000);
  app.key("\u001b");
  await sleep(600);
  app.key("\u001b");
  check(
    "Esc stops a reply",
    streaming && (await until(async () => (await requests()).at(-1).closed, 10_000)),
  );
  await sleep(1000);
});
await part("paste", async () => {
  app.key("\u001b[200~pasted first\npasted second\u001b[201~");
  await sleep(1200);
  check(
    "keeps a two-line paste in the composer",
    /pasted first/u.test(app.screen()) && /pasted second/u.test(app.screen()),
  );
});
await part("resize", async () => {
  app.resize(60, 24);
  await sleep(2500);
  check("redraws in a smaller window", /pasted second/u.test(app.screen()));
  app.resize(110, 36);
  await sleep(2000);
});
await part("reopen", async () => {
  await app.close();
  app = start(["--continue"]);
  check("reopens the session", await app.shows(/run the long one/u));
  await sleep(4000);
});
await part("quit", async () => {
  const open = app.exit() === undefined && app.fullScreen();
  app.key("\u0003");
  await sleep(800);
  app.key("\u0003");
  await sleep(1500);
  app.key("\u0004");
  check("ends by its keys", open && (await until(() => app.exit() !== undefined, 10_000)));
  check("leaves the full screen", open && !app.fullScreen());
});
await app.close();
process.exit(failed === 0 ? 0 : 1);
