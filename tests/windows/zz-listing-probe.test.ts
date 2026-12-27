import { spawn } from "node:child_process";
import { once } from "node:events";
import { describe, expect, it } from "vitest";
import { powershellLaunch } from "../../packages/runtime/src/commands/windows-job.ts";

const CIM = `$ProgressPreference = 'SilentlyContinue'
Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,WorkingSetSize,KernelModeTime,UserModeTime,CreationDate | ForEach-Object { "$($_.ProcessId) $([long]$_.CreationDate.Ticks)" }`;
const WMI = `$ProgressPreference = 'SilentlyContinue'
Get-WmiObject Win32_Process | ForEach-Object { "$($_.ProcessId) $($_.CreationDate)" }`;

async function probe(name: string, script: string, stdin: "pipe" | "ignore", fullEnv: boolean) {
  const { file, args, options } = powershellLaunch(script);
  const started = performance.now();
  const child = spawn(file, args, {
    ...options,
    env: fullEnv ? process.env : options.env,
    stdio: [stdin, "pipe", "pipe"],
  });
  let out = "";
  let err = "";
  child.stdout?.on("data", (data) => (out += String(data)));
  child.stderr?.on("data", (data) => (err += String(data)));
  const timer = setTimeout(() => child.kill(), 40_000);
  const [code, signal] = await once(child, "close");
  clearTimeout(timer);
  process.stderr.write(
    `PROBE ${name}: ${Math.round(performance.now() - started)} ms code=${code} signal=${signal} lines=${out.split("\n").length} err=${JSON.stringify(err.slice(0, 600))}\n`,
  );
}

describe.runIf(process.platform === "win32")("listing probe", () => {
  it("times each way of listing", { timeout: 260_000 }, async () => {
    await probe("empty script", "'x'", "ignore", false);
    await probe("cim stdin open", CIM, "pipe", false);
    await probe("cim stdin closed", CIM, "ignore", false);
    await probe("cim full env", CIM, "ignore", true);
    await probe("wmi stdin closed", WMI, "ignore", false);
    expect(true).toBe(true);
  });
});
