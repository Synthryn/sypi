import { spawn } from "node:child_process";
import { expect, it } from "vitest";
import {
  cpuSeconds,
  createResourceSampler,
} from "../../../../packages/runtime/src/plugins/process-resources.ts";

it("reads ps CPU times in every shape it prints", () => {
  expect(cpuSeconds("0:01.50")).toBe(1.5);
  expect(cpuSeconds("12:03.00")).toBe(723);
  expect(cpuSeconds("1:02:03")).toBe(3723);
  expect(cpuSeconds("2-00:00:10")).toBe(172_810);
});

it("sums a whole process group and measures CPU only from the second reading", async () => {
  const child = spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], {
    detached: true,
    stdio: "ignore",
  });
  try {
    const pid = child.pid;
    if (pid === undefined) throw new Error("child did not start");
    let clock = 0;
    const sample = createResourceSampler(() => (clock += 1000));
    const groups = new Map([["package", [pid]]]);
    const first = (await sample(groups)).get("package");
    expect(first?.memoryBytes).toBeGreaterThan(0);
    expect(first?.cpuPermille).toBeUndefined();
    expect((await sample(groups)).get("package")?.cpuPermille).toBeGreaterThanOrEqual(0);
    // A group that no longer exists is absent, not zero.
    expect((await sample(new Map([["gone", [2 ** 22 - 1]]]))).has("gone")).toBe(false);
  } finally {
    child.kill();
  }
});
