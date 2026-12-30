import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { PluginObserverInput } from "@synthryn/sypi/sdk/hooks";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Awake } from "../src/awake.ts";
import { inhibitorArgv, start } from "../src/inhibit.ts";

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

const event = (phase: string, runId = "r1", kind = "operation"): PluginObserverInput =>
  ({
    phase,
    context: { kind, scope: { sessionId: "s", runId } },
  }) as unknown as PluginObserverInput;

function app(settings: unknown = { enabled: true }, platform = "darwin") {
  const started: (readonly string[])[] = [];
  const stopped: number[] = [];
  const problems: string[] = [];
  let fail: ((reason: string) => void) | undefined;
  const awake = new Awake(
    async () => settings,
    (argv, failed) => {
      started.push(argv);
      fail = failed;
      return { stop: () => void stopped.push(started.length) };
    },
    (m) => problems.push(m),
    4242,
    platform,
  );
  return { awake, started, stopped, problems, fail: (r: string) => fail?.(r) };
}

it("holds the system awake from run start to run end with the exact argv", async () => {
  const t = app();
  await t.awake.observe("o", event("run.started"));
  expect(t.started).toEqual([["/usr/bin/caffeinate", "-i", "-w", "4242"]]);
  expect(t.awake.holding).toBe(true);
  await t.awake.observe("o", event("run.settled"));
  expect(t.awake.holding).toBe(false);
  expect(t.stopped).toHaveLength(1);
});

it("does nothing while the setting is off or unsaved, and the same events hold once it is on", async () => {
  for (const off of [{ enabled: false }, null, {}]) {
    const t = app(off);
    await t.awake.observe("o", event("run.started"));
    expect(t.started).toHaveLength(0);
  }
  const on = app({ enabled: true });
  await on.awake.observe("o", event("run.started"));
  expect(on.started).toHaveLength(1);
});

it("keeps one hold while runs overlap and lets go when the last one ends", async () => {
  const t = app();
  await t.awake.observe("o", event("run.started", "a"));
  await t.awake.observe("o", event("run.started", "b"));
  expect(t.started).toHaveLength(1);
  await t.awake.observe("o", event("run.stopped", "a"));
  expect(t.awake.holding).toBe(true);
  await t.awake.observe("o", event("run.settled", "b"));
  expect(t.awake.holding).toBe(false);
});

it("releases a hold whose run end never arrives after the longest-hold setting", async () => {
  const t = app({ enabled: true, maxHours: 2 });
  await t.awake.observe("o", event("run.started"));
  vi.advanceTimersByTime(2 * 3_600_000 - 1);
  expect(t.awake.holding).toBe(true);
  vi.advanceTimersByTime(2);
  expect(t.awake.holding).toBe(false);
});

it("release() lets go on shutdown and is harmless when nothing is held", async () => {
  const t = app();
  t.awake.release();
  await t.awake.observe("o", event("run.started"));
  t.awake.release();
  expect(t.awake.holding).toBe(false);
  expect(t.stopped).toHaveLength(1);
});

it("reports a program that cannot run and holds nothing, then tries again at the next run", async () => {
  const t = app();
  await t.awake.observe("o", event("run.started", "a"));
  t.fail("could not run /usr/bin/caffeinate: ENOENT");
  expect(t.problems).toEqual(["could not run /usr/bin/caffeinate: ENOENT"]);
  expect(t.awake.holding).toBe(false);
  await t.awake.observe("o", event("run.settled", "a"));
  await t.awake.observe("o", event("run.started", "b"));
  expect(t.started).toHaveLength(2);
});

it("ignores events that are not about a run", async () => {
  const t = app();
  await t.awake.observe("o", event("run.started", "r", "session"));
  expect(t.started).toHaveLength(0);
});

it("uses systemd-inhibit tied to the plugin's own pid on Linux and nothing elsewhere", async () => {
  const linux = inhibitorArgv("linux", 7);
  expect(linux?.[0]).toBe("/usr/bin/systemd-inhibit");
  expect(linux).toContain("--pid=7");
  expect(inhibitorArgv("win32", 7)).toBeUndefined();
  const t = app({ enabled: true }, "win32");
  await t.awake.observe("o", event("run.started"));
  expect(t.started).toHaveLength(0);
});

const report = async (argv: string[]) => {
  const { promise, resolve } = Promise.withResolvers<string>();
  start(argv, resolve);
  return promise;
};

it("reports a hold that fails, with the sandbox that may have caused it, but not one it stopped", async () => {
  vi.useRealTimers();
  vi.stubEnv("SYPI_PLUGIN_SANDBOX_NOTE", "held by the sandbox");
  expect(await report(["/bin/sh", "-c", "exit 3"])).toBe(
    "/bin/sh exited with code 3. held by the sandbox",
  );
  const reports: string[] = [];
  const folder = mkdtempSync(join(tmpdir(), "sypi-awake-"));
  try {
    const script = `trap 'touch ${folder}/ended; exit 4' TERM; touch ${folder}/ready; while :; do sleep 0.05; done`;
    const hold = start(["/bin/sh", "-c", script], (reason) => reports.push(reason));
    await vi.waitFor(() => expect(existsSync(join(folder, "ready"))).toBe(true), 10_000);
    hold.stop();
    await vi.waitFor(() => expect(existsSync(join(folder, "ended"))).toBe(true), 10_000);
    // A later program's end is reported after the stopped one's would have been.
    await report(["/bin/sh", "-c", "exit 5"]);
    expect(reports).toEqual([]);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
