// Temporary: starts the packed SyPi in a real console and answers the checks of S214. Never fails the
// job on a red answer; it prints every answer.
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { homedir } from "node:os";
import { join } from "node:path";

const require = createRequire(join(process.cwd(), "package.json"));
const pty = require("node-pty");
const { Terminal } = require("@xterm/headless");
const WIN = process.platform === "win32";
const ENTRY =
  process.env.ENTRY ??
  join(
    process.cwd(),
    "node_modules",
    "@synthryn",
    "sypi",
    "dist",
    "apps",
    "sypi",
    "src",
    "main.js",
  );
const HERE = import.meta.dirname;
const base = process.env.PROBE_ROOT ?? join(homedir(), "sypi-probe");
const home = join(base, "home");
const project = join(base, "project");
const shots = join(process.cwd(), "shots");
rmSync(base, { recursive: true, force: true });
for (const d of [home, project, shots]) mkdirSync(d, { recursive: true });
mkdirSync(join(home, "config"), { recursive: true });
writeFileSync(join(home, "config", "settings.toml"), "[onboarding]\ndone = true\n");
writeFileSync(join(project, "README.md"), "demo project\n");
execFileSync("git", ["init", "-q", "-b", "master", project]);

const HIDDEN = new Set(["CI", "GITHUB_ACTIONS", "NO_COLOR", "ENTRY"]);
const env = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !HIDDEN.has(name))),
  SYPI_HOME: home,
  TERM: "xterm-256color",
  COLORTERM: "truecolor",
};
const print = (...parts) =>
  process.stdout.write(
    `${parts.map((value) => (typeof value === "string" ? value : JSON.stringify(value))).join(" ")}\n`,
  );
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const say = (name, pass, extra = "") =>
  print(`${pass ? "PASS" : "FAIL"} ${name}${extra === "" ? "" : ` : ${extra}`}`);

const port = 24555;
const url = `http://127.0.0.1:${port}`;
const mock = spawn(process.execPath, [join(HERE, "mock.mjs"), "--port", String(port)], {
  stdio: "ignore",
});
for (let i = 0; i < 100; i++) {
  try {
    await fetch(`${url}/__stats`);
    break;
  } catch {
    await sleep(100);
  }
}
const queue = (scenario) =>
  fetch(`${url}/__control`, { method: "POST", body: JSON.stringify({ queue: [scenario] }) });
const mains = async () => (await (await fetch(`${url}/__seen`)).json()).filter((r) => r.main);
const quiet = async (from, ms = 40_000) => {
  for (const end = Date.now() + ms; Date.now() < end; await sleep(100)) {
    const seen = await mains();
    if (seen.length > from && seen.every((r) => r.closed)) return true;
  }
  return false;
};

const FLAGS = ["--no-memory-reducer", "--max-semi-space-size=4"];
const login = spawnSync(
  process.execPath,
  [ENTRY, "--login", "custom-endpoint", "--model", "mock-1", "--account", "mock"],
  {
    cwd: project,
    env,
    input: `${url}/v1/chat/completions\nmock-key-1\n`,
    encoding: "utf8",
    timeout: 120_000,
  },
);
say(
  "sign-in from the command line reaches the runtime",
  login.status === 0,
  `${login.stdout}${login.stderr}`.trim().slice(0, 1500),
);

function start(args = [], cols = 110, rows = 36) {
  const term = new Terminal({ cols, rows, allowProposedApi: true });
  const began = Date.now();
  const child = pty.spawn(process.execPath, [...FLAGS, ENTRY, "--model", "mock-1", ...args], {
    name: "xterm-256color",
    cols,
    rows,
    cwd: project,
    env,
  });
  let raw = "";
  let exited;
  const running = () => exited === undefined;
  child.onData((d) => {
    raw += d;
    term.write(d);
  });
  term.onData((d) => {
    if (!exited) child.write(d);
  });
  child.onExit((e) => {
    exited = e;
  });
  const screen = () => {
    const b = term.buffer.active;
    return Array.from(
      { length: term.rows },
      (_, y) => b.getLine(b.viewportY + y)?.translateToString(true) ?? "",
    ).join("\n");
  };
  return {
    screen,
    key: (k) => child.write(k),
    ms: () => Date.now() - began,
    get raw() {
      return raw;
    },
    get exited() {
      return exited;
    },
    alt: () => term.buffer.active.type === "alternate",
    resize(c, r) {
      term.resize(c, r);
      child.resize(c, r);
    },
    async type(text) {
      for (const c of text) {
        child.write(c);
        await sleep(8);
      }
    },
    async send(text) {
      await this.type(text);
      await sleep(600);
      child.write("\r");
    },
    async wait(test, ms = 40_000) {
      for (const end = Date.now() + ms; Date.now() < end && running(); await sleep(50))
        if (test.test(screen())) return true;
      return test.test(screen());
    },
    shot(name) {
      writeFileSync(join(shots, `${name}.txt`), screen());
      print(`--- ${name}\n${screen().replace(/\n\s*\n(\s*\n)+/gu, "\n\n")}\n---`);
    },
    async close() {
      if (!exited) child.kill();
      await sleep(1000);
    },
  };
}
const tasks = () => execFileSync("tasklist", ["/FO", "CSV", "/NH"], { encoding: "utf8" });
const calculators = () =>
  tasks()
    .split("\n")
    .filter((line) => /calc|win32calc/iu.test(line)).length;
// Counts by a duration nobody else sleeps for.
const sleepers = () =>
  WIN
    ? execFileSync("tasklist", ["/FI", "IMAGENAME eq sleep.exe", "/FO", "CSV", "/NH"], {
        encoding: "utf8",
      })
        .split("\n")
        .filter((l) => l.startsWith('"sleep')).length
    : Number(
        spawnSync("sh", ["-c", "ps ax -o command | grep -c '^sleep 98[0-9]$'"], {
          encoding: "utf8",
        }).stdout.trim(),
      );
const SHELL = WIN ? "bash" : "/bin/sh";
const command = (executable, argv) =>
  queue({
    name: "tool",
    tool: "command",
    exact: true,
    args: JSON.stringify({ executable, argv, cwd: ".", why: "Probe" }),
  });
// The mock counts tool results after the last message that carries a directive.
const AFTER = "[[mock:stream tokens=5 rate=300]]";
const CARD = /Permission needed|Allow once/u;

let app;
async function part(name, work) {
  try {
    await work();
  } catch (error) {
    say(name, false, String(error?.stack ?? error));
  }
  if (app) app.shot(name.replace(/\W+/gu, "-"));
}

await part("start", async () => {
  app = start();
  say(
    "first screen",
    await app.wait(/Message SyPi/u, 60_000),
    `${app.ms()} ms, exited ${JSON.stringify(app.exited)}`,
  );
  if (app.exited) print(JSON.stringify(app.raw.slice(-3000)));
  await sleep(3000);
});
await part("answer", async () => {
  const n = (await mains()).length;
  await app.send("hello [[mock:stream tokens=20 rate=200]]");
  say("a message is answered", await quiet(n));
  await sleep(1000);
});
await part("approval", async () => {
  const marker = join(project, "ran.txt");
  await command(SHELL, [
    "-c",
    "echo one & echo two | cat; echo done > ran.txt; echo OUT-$((40+2))",
  ]);
  await app.send(`run it ${AFTER}`);
  say("the command asks first", await app.wait(CARD));
  await sleep(1000);
  const shown = app.screen().replace(/[\s│┃]+/gu, "");
  say("the card shows the whole line", shown.includes("echoone&echotwo|cat;echodone>ran.txt"));
  say("nothing ran before the answer", !existsSync(marker));
  app.shot("card");
  app.key("\u001bw");
  say("it runs after Allow once", await app.wait(/OUT-42/u, 30_000));
  say("and did its work", existsSync(marker));
  await sleep(1500);
});
await part("esc-command", async () => {
  await command(SHELL, ["-c", "sleep 987 & sleep 986 & sleep 985"]);
  const before = sleepers();
  await app.send(`run the long one ${AFTER}`);
  say("long command asks", await app.wait(CARD));
  await sleep(800);
  app.key("\u001bw");
  let during = 0;
  for (let i = 0; i < 60 && during < before + 3; i++) {
    await sleep(250);
    during = sleepers();
  }
  app.key("\u001b");
  await sleep(700);
  if (sleepers() > before) app.key("\u001b");
  let after = during;
  for (let i = 0; i < 60 && after > before; i++) {
    await sleep(250);
    after = sleepers();
  }
  say(
    "Esc ends the command and the two it started",
    during >= before + 3 && after === before,
    `before ${before}, during ${during}, after ${after}`,
  );
});
await part("higher-rights", async () => {
  await command(WIN ? "runas" : "sudo", WIN ? ["/user:Administrator", "cmd"] : ["-n", "true"]);
  await app.send(`get higher rights ${AFTER}`);
  const denied = await app.wait(/Denied Run/u, 20_000);
  say("asking for higher rights is refused without a card", denied && !CARD.test(app.screen()));
  if (!denied) {
    app.key("\u001b");
    await sleep(800);
  }
});
await part("other-programs", async () => {
  const programs = WIN
    ? [
        ["C:\\Program Files\\Git\\bin\\bash.exe", ["-c", "echo full-path"]],
        ["node", ["--version"]],
      ]
    : [["node", ["--version"]]];
  for (const [program, argv] of programs) {
    await command(program, argv);
    await app.send(`try ${AFTER}`);
    const asked = await app.wait(CARD, 15_000);
    print("NOTE", program, asked ? "asks" : "does not ask");
    if (asked) app.key("\u001bw");
    await sleep(4000);
  }
  const last = (await mains()).at(-1);
  print("NOTE tools offered:", last.tools);
  for (const result of last.results) print("NOTE result:", JSON.stringify(result));
  for (const name of readdirSync(home, { recursive: true }))
    if (name.endsWith(".log"))
      print("NOTE log", name, readFileSync(join(home, name), "utf8").slice(-4000));
});
await part("esc-reply", async () => {
  const n = (await mains()).length;
  await app.send("long [[mock:stream tokens=4000 rate=40]]");
  await sleep(4000);
  const streaming = (await mains()).length > n;
  app.key("\u001b");
  await sleep(600);
  app.key("\u001b");
  say("Esc stops a reply", streaming && (await quiet(n, 10_000)));
});
await part("paste", async () => {
  app.key("\u001b[200~pasted first\npasted second\u001b[201~");
  await sleep(1200);
  say(
    "a two-line paste stays in the composer",
    /pasted first/u.test(app.screen()) && /pasted second/u.test(app.screen()),
  );
});
await part("resize", async () => {
  app.resize(60, 24);
  await sleep(2500);
  say("smaller window redraws", /pasted second/u.test(app.screen()));
  app.shot("small");
  app.resize(110, 36);
  await sleep(2000);
});
await part("close with a draft", async () => {
  await app.close();
  app = start(["--continue"]);
  say(
    "reopens the session",
    await app.wait(/Message SyPi|pasted second/u, 60_000),
    `${app.ms()} ms`,
  );
  await sleep(4000);
  print(
    "NOTE the draft after the window closed:",
    /pasted second/u.test(app.screen()) ? "kept" : "gone (as on macOS: drafts are held in memory)",
  );
});
await part("quit", async () => {
  app.key("\u0003");
  await sleep(800);
  app.key("\u0003");
  await sleep(1500);
  app.key("\u0004");
  for (let i = 0; i < 40 && !app.exited; i++) await sleep(250);
  say("ends by its keys", app.exited !== undefined, JSON.stringify(app.exited));
  say("leaves the full screen", !app.alt());
  await app.close();
});
app = undefined;
if (WIN) {
  await part("link", async () => {
    const { pathToFileURL } = await import("node:url");
    const opener = await import(
      pathToFileURL(join(HERE, "..", "..", "apps", "sypi", "src", "open-external.ts")).href
    );
    print("opener exports", Object.keys(opener));
    const was = calculators();
    spawnSync("rundll32", ["url.dll,FileProtocolHandler", "https://docs.example/?a=1&calc.exe"], {
      timeout: 20_000,
    });
    await sleep(6000);
    say("a link with & starts no program", calculators() === was);
    say("a browser is running", /msedge|chrome|firefox/iu.test(tasks()));
  });
  for (const line of ["sypi.cmd --version", "sypi.cmd --help"]) {
    const r = spawnSync(
      "cmd.exe",
      ["/d", "/s", "/c", join(process.cwd(), "node_modules", ".bin", line)],
      { encoding: "utf8", cwd: project, env },
    );
    say(line, r.status === 0, `${r.stdout}${r.stderr}`.slice(0, 300));
  }
  print(readFileSync(join(process.cwd(), "node_modules", ".bin", "sypi.cmd"), "utf8"));
}
mock.kill();
process.exit(0);
