import { spawn } from "node:child_process";
import { once } from "node:events";
import { expect, it } from "vitest";
import {
  cpuSeconds,
  createResourceSampler,
} from "../../../../packages/runtime/src/plugins/process-resources.ts";

// Windows lists processes through PowerShell, which takes seconds to start.
const LISTING = { timeout: process.platform === "win32" ? 60_000 : 5_000 };

it("reads ps CPU times in every shape it prints", () => {
  expect(cpuSeconds("0:01.50")).toBe(1.5);
  expect(cpuSeconds("12:03.00")).toBe(723);
  expect(cpuSeconds("1:02:03")).toBe(3723);
  expect(cpuSeconds("2-00:00:10")).toBe(172_810);
});

it(
  "sums a whole process group and measures CPU only from the second reading",
  LISTING,
  async () => {
    const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
      detached: true,
      stdio: "ignore",
    });
    try {
      const pid = child.pid;
      if (pid === undefined) throw new Error("child did not start");
      let clock = 0;
      const sample = createResourceSampler(() => (clock += 1000));
      const groups = new Map([["package", [{ groups: [pid] }]]]);
      const first = (await sample(groups)).get("package");
      expect(first?.memoryBytes).toBeGreaterThan(0);
      expect(first?.cpuPermille).toBeUndefined();
      expect(first?.memoryScope).toBeUndefined();
      expect((await sample(groups)).get("package")?.cpuPermille).toBeGreaterThanOrEqual(0);
      // A group that no longer exists is absent, not zero.
      expect((await sample(new Map([["gone", [{ groups: [2 ** 22 - 1] }]]]))).has("gone")).toBe(
        false,
      );
    } finally {
      child.kill();
    }
  },
);

it(
  "a thread counts its JS heap plus its children's memory, and its own CPU time between readings",
  LISTING,
  async () => {
    const child = spawn(
      process.execPath,
      ["-e", "console.log('up'); setInterval(() => {}, 1000)"],
      {
        detached: true,
        stdio: ["ignore", "pipe", "ignore"],
      },
    );
    try {
      // Sampled before Node has started, the child is a few hundred KB forked from the test runner.
      await once(child.stdout, "data");
      const pid = child.pid;
      if (pid === undefined) throw new Error("child did not start");
      let clock = 0;
      const sample = createResourceSampler(() => (clock += 1000));
      const heapBytes = 7 * 1_048_576;
      const alone = (seconds: number) =>
        new Map([["thread", [{ groups: [], thread: { heapBytes, cpuSeconds: seconds } }]]]);
      const first = (await sample(alone(2))).get("thread");
      expect(first).toEqual({ memoryBytes: heapBytes, memoryScope: "js" });
      // 0.5 s of thread CPU over 1 s of wall clock is half a core.
      expect((await sample(alone(2.5))).get("thread")?.cpuPermille).toBe(500);
      const withChild = new Map([
        ["thread", [{ groups: [pid], thread: { heapBytes, cpuSeconds: 3 } }]],
      ]);
      const both = (await sample(withChild)).get("thread");
      expect(both?.memoryScope).toBe("js");
      // The child's resident memory comes on top of the heap.
      expect(both?.memoryBytes).toBeGreaterThan(heapBytes + 1_048_576);
    } finally {
      child.kill();
    }
  },
);

it("counts a Windows process with its descendants, never an earlier owner of its pid", async () => {
  const mebibyte = 1_048_576;
  let cpu = 0;
  // pid, parent, working set, CPU time in 100 ns, creation time.
  const table = () =>
    [
      `10 1 ${mebibyte} ${cpu} 100`,
      `11 10 ${2 * mebibyte} ${cpu} 200`,
      `12 11 ${4 * mebibyte} 0 300`,
      // Started before pid 10 did: its parent was someone else who had that pid.
      `13 10 ${8 * mebibyte} 0 50`,
      "",
    ].join("\r\n");
  let clock = 0;
  const sample = createResourceSampler(
    () => (clock += 1000),
    "win32",
    async () => table(),
  );
  const groups = new Map([["package", [{ groups: [10] }]]]);
  expect((await sample(groups)).get("package")).toEqual({ memoryBytes: 7 * mebibyte });
  cpu = 2_500_000;
  // Two processes used 0.25 s each within 1 s.
  expect((await sample(groups)).get("package")?.cpuPermille).toBe(500);
  expect((await sample(new Map([["gone", [{ groups: [99] }]]]))).has("gone")).toBe(false);
});

it("reports no figures when the processes cannot be listed", async () => {
  const sample = createResourceSampler(
    () => 0,
    "win32",
    () => Promise.reject(new Error("no PowerShell")),
  );
  expect((await sample(new Map([["package", [{ groups: [10] }]]]))).size).toBe(0);
});
