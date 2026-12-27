import { execFile } from "node:child_process";
import { win32 } from "node:path";

const print = (line) => process.stdout.write(`${line}\n`);
const root = process.env.SystemRoot;
const system = win32.join(root, "System32");
const home = win32.join(system, "WindowsPowerShell", "v1.0");
const script = `$ProgressPreference = 'SilentlyContinue'
[Console]::Out.WriteLine('start')
Import-Module "$PSHOME\\Modules\\CimCmdlets"
[Console]::Out.WriteLine('loaded')
$rows = @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId)
[Console]::Out.WriteLine("queried $($rows.Count)")`;
const args = [
  "-NoLogo",
  "-NoProfile",
  "-NonInteractive",
  "-EncodedCommand",
  Buffer.from(script, "utf16le").toString("base64"),
];
const trimmed = {
  SystemRoot: root,
  TEMP: process.env.TEMP,
  TMP: process.env.TMP,
  PSModulePath: win32.join(home, "Modules"),
};

function run(label, env) {
  return new Promise((done) => {
    const at = performance.now();
    const steps = [];
    const child = execFile(
      win32.join(home, "powershell.exe"),
      args,
      { cwd: system, env, windowsHide: true, timeout: 12_000 },
      (error, _out, err) => {
        print(
          `${error ? "BAD " : "ok  "} ${label}: ${Math.round(performance.now() - at)} ms [${steps.join(", ")}] ${err.slice(0, 200)}`,
        );
        done();
      },
    );
    child.stdout.on("data", (d) =>
      steps.push(`${String(d).trim().replace(/\s+/g, " ")}@${Math.round(performance.now() - at)}`),
    );
  });
}
const full = { ...process.env };
const without = (name) => Object.fromEntries(Object.entries(full).filter(([k]) => k !== name));
await run("full", full);
await run("full again", full);
await run("trimmed", trimmed);
await run("full with our PSModulePath", {
  ...without("PSModulePath"),
  PSModulePath: trimmed.PSModulePath,
});
await run("trimmed with their PSModulePath", { ...trimmed, PSModulePath: full.PSModulePath });
const names = Object.keys(full).filter(
  (k) =>
    !(k in trimmed) &&
    !/^(GITHUB|RUNNER|ACTIONS|INPUT|JAVA|GOROOT|ANDROID|CONDA|PG|SELENIUM|npm)_?/i.test(k),
);
process.stdout.write(`names ${names.join(" ")}\n`);
await run("trimmed plus all of those", {
  ...trimmed,
  ...Object.fromEntries(names.map((k) => [k, full[k]])),
});
for (const k of names) await run(`trimmed + ${k}`, { ...trimmed, [k]: full[k] });
