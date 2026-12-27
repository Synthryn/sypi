// Answers, by running, what a native Windows port has to know (S214 part 1). Changes nothing in SyPi.
// Needs an administrator account it may add a second user to: a hosted CI machine, never a personal PC.
import { spawn, spawnSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import {
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  chmodSync,
  writeFileSync,
} from "node:fs";
import { createServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

if (process.platform !== "win32" || process.env.GITHUB_ACTIONS !== "true") {
  throw new Error("this probe adds a user account: it runs only on a hosted Windows CI machine");
}

const say = (label, value) =>
  console.log(`${label}: ${typeof value === "string" ? value : JSON.stringify(value)}`);
const run = (command, args, options = {}) => {
  const done = spawnSync(command, args, { encoding: "utf8", timeout: 60_000, ...options });
  return {
    code: done.status,
    error: done.error?.code,
    out: `${done.stdout ?? ""}${done.stderr ?? ""}`.trim(),
  };
};
// PowerShell 7, which runs the job, passes on a module path that Windows PowerShell cannot load from.
const plainEnv = Object.fromEntries(
  Object.entries(process.env).filter(([name]) => name.toLowerCase() !== "psmodulepath"),
);
const powershell = (script, env = {}) =>
  run("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], {
    env: { ...plainEnv, ...env },
  });

const attempt = (work) => {
  try {
    return work();
  } catch (error) {
    return error.code;
  }
};

const shared = "C:\\Users\\Public\\sypi-probe";
mkdirSync(shared, { recursive: true });
const user = "sypiprobe";
// `net user` stops to ask about anything longer than 14 characters.
const password = `Aa1!${randomBytes(5).toString("hex")}`;

/** Runs a Node script as the second user and returns what it printed. */
function asOtherUser(name, source) {
  const script = join(shared, `${name}.cjs`);
  const output = join(shared, `${name}.out`);
  writeFileSync(script, source);
  const started = powershell(
    `$p = ConvertTo-SecureString $env:PROBE_PASSWORD -AsPlainText -Force
     $c = New-Object System.Management.Automation.PSCredential("$env:COMPUTERNAME\\${user}", $p)
     $r = Start-Process -FilePath $env:PROBE_NODE -ArgumentList '"${script}"' -Credential $c -WorkingDirectory '${shared}' -RedirectStandardOutput '${output}' -PassThru
     if (-not $r.WaitForExit(30000)) { $r.Kill(); 'timed out' }`,
    { PROBE_PASSWORD: password, PROBE_NODE: process.execPath },
  );
  const printed = existsSync(output) ? readFileSync(output, "utf8").trim() : "";
  return printed || `NO ANSWER ${JSON.stringify(started)}`;
}

console.log("## Setup");
say("node", process.version);
say("add user", run("net", ["user", user, password, "/add"]));
// Without this control a refusal below could just mean that nothing runs as the second user.
say(
  "control, other user runs",
  asOtherUser("control", `console.log("ran as " + require("node:os").userInfo().username)`),
);

console.log("## a. Can another user open the pipe?");
const pipe = `\\\\.\\pipe\\sypi-probe-${randomBytes(6).toString("hex")}`;
// spawnSync blocks this process, so the server lives in its own.
const server = spawn(process.execPath, [
  "-e",
  `require("node:net").createServer((s) => s.end("hello")).listen(${JSON.stringify(pipe)}, () => console.log("up"))`,
]);
await new Promise((resolve) => server.stdout.once("data", resolve));
const connect = `
  const s = require("node:net").connect(${JSON.stringify(pipe)});
  s.on("data", (d) => console.log("OPENED, read " + d));
  s.on("error", (e) => console.log("refused " + e.code));`;
say("same user", run(process.execPath, ["-e", connect]).out);
say("other user", asOtherUser("pipe", connect));
say(
  "pipe access list",
  powershell(
    `(Get-Acl '${pipe}').Access | ForEach-Object { "$($_.IdentityReference) $($_.AccessControlType) $($_.PipeAccessRights)$($_.FileSystemRights)" }`,
  ).out,
);
server.kill();
await new Promise((resolve) => {
  const first = createServer().listen(`${pipe}-taken`, () => {
    const second = createServer();
    second.on("error", (error) => {
      say("second server on a taken name", error.code);
      first.close(resolve);
    });
    second.listen(`${pipe}-taken`, () => {
      say("second server on a taken name", "ALLOWED");
      second.close();
      first.close(resolve);
    });
  });
});

console.log("## b. What keeps a file private?");
const inProfile = mkdtempSync(join(homedir(), "sypi-probe-"));
const read = (file) =>
  `try { console.log("READ " + require("node:fs").readFileSync(${JSON.stringify(file)}, "utf8")); } catch (e) { console.log("refused " + e.code); }`;
for (const [name, folder] of [
  ["profile", inProfile],
  ["public", shared],
]) {
  const file = join(folder, "secret.txt");
  writeFileSync(file, "secret", { mode: 0o600 });
  say(`${name}, mode asked 600, reported`, (lstatSync(file).mode & 0o7777).toString(8));
  say(`${name}, access list`, run("icacls", [file]).out);
  say(`${name}, other user`, asOtherUser(`read-${name}`, read(file)));
}
const locked = join(shared, "secret.txt");
const me = run("whoami", []).out;
say("icacls: owner only", run("icacls", [locked, "/inheritance:r", "/grant:r", `${me}:F`]).out);
say("public after icacls, other user", asOtherUser("read-locked", read(locked)));
const staged = join(inProfile, "staged");
mkdirSync(staged);
chmodSync(staged, 0o500);
say("folder chmod 500, reported", (lstatSync(staged).mode & 0o7777).toString(8));
say("process.getuid", typeof process.getuid);

console.log("## c. Which shells are there, and how do they read a line?");
for (const name of ["bash", "sh", "pwsh", "powershell", "cmd"])
  say(name, run("where", [name]).out.split(/\r?\n/));
const gitBash = "C:\\Program Files\\Git\\bin\\bash.exe";
const line = `echo one & echo two; echo "$0"`;
say("git bash", run(gitBash, ["-c", line]));
say(
  "git bash, empty environment",
  run(gitBash, ["-c", "echo $PATH; pwd; ls / | head -3"], { env: {} }),
);
say(
  "git bash, folder and rewritten argument",
  run(gitBash, ["-c", "pwd; cmd.exe /c echo /c/Users"], { cwd: homedir() }),
);
say("cmd", run("cmd.exe", ["/d", "/s", "/c", line]));
say("powershell", run("powershell.exe", ["-NoProfile", "-Command", line]));

console.log("## d. Does ending a command end everything it started?");
const count = (mark) =>
  Number(
    powershell(
      `@(Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*${mark}*' }).Count`,
    ).out,
  );
for (const parentLeaves of [false, true]) {
  for (const way of ["kill", "taskkill /T /F"]) {
    const mark = `probe${randomBytes(4).toString("hex")}`;
    const child = `setInterval(() => {}, 1000) /* ${mark} */`;
    const parent = spawn(
      process.execPath,
      [
        "-e",
        `
      const { spawn } = require("node:child_process");
      for (let i = 0; i < 2; i++) spawn(process.execPath, ["-e", ${JSON.stringify(child)}], { detached: true, stdio: "ignore" }).unref();
      ${parentLeaves ? "setTimeout(() => process.exit(), 500)" : "setInterval(() => {}, 1000)"} // ${mark}`,
      ],
      { stdio: "ignore" },
    );
    await sleep(3000);
    const before = count(mark);
    const result =
      way === "kill"
        ? parent.kill()
        : run("taskkill", ["/T", "/F", "/PID", String(parent.pid)]).code;
    await sleep(1500);
    say(`parent ${parentLeaves ? "already gone" : "running"}, ${way}`, {
      before,
      result,
      left: count(mark),
    });
    powershell(
      `Get-CimInstance Win32_Process -Filter "Name='node.exe'" | Where-Object { $_.CommandLine -like '*${mark}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }`,
    );
  }
}

console.log("## e. Do two spellings reach one file?");
const secrets = join(inProfile, "secrets folder");
mkdirSync(secrets);
const key = join(secrets, "key.pem");
writeFileSync(key, "k");
const junction = join(inProfile, "junction");
say("mklink /J", run("cmd.exe", ["/d", "/c", "mklink", "/J", junction, secrets]).code);
const short = run("cmd.exe", ["/d", "/c", `for %I in ("${key}") do @echo %~sI`], {
  windowsVerbatimArguments: true,
}).out;
const spellings = {
  "other case": join(inProfile, "SECRETS FOLDER", "KEY.PEM"),
  junction: join(junction, "key.pem"),
  "short name": short,
  "trailing dot": `${key}.`,
  "trailing space": `${key} `,
  "data stream": `${key}::$DATA`,
  "long prefix": `\\\\?\\${key}`,
};
for (const [name, path] of Object.entries(spellings)) {
  say(name, {
    path,
    reads: attempt(() => readFileSync(path, "utf8")),
    realpath: attempt(() => realpathSync(path)),
    native: attempt(() => realpathSync.native(path)),
  });
}
say("junction is a symbolic link to lstat", lstatSync(junction).isSymbolicLink());
for (const name of ["NUL", "con.txt"]) {
  try {
    writeFileSync(join(inProfile, name), "x");
    say(`write ${name}`, { exists: existsSync(join(inProfile, name)) });
  } catch (error) {
    say(`write ${name}`, error.code);
  }
}
say(
  "git accepts /dev/null",
  run("git", ["-c", "core.hooksPath=/dev/null", "config", "--file", "/dev/null", "--list"]),
);
say("remove user", run("net", ["user", user, "/delete"]).code);
