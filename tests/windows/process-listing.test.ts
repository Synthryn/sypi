import { describe, expect, it } from "vitest";
import { listProcesses } from "../../packages/runtime/src/plugins/process-resources.ts";

describe.runIf(process.platform === "win32")("process listing on Windows", () => {
  it(
    "lists this process with its parent, memory, CPU time and start",
    { timeout: 60_000 },
    async () => {
      const rows = (await listProcesses("win32")).split("\n").map((line) => line.trim().split(" "));
      const own = rows.find(([pid]) => Number(pid) === process.pid)?.map(Number);
      expect(own).toHaveLength(5);
      expect(own?.[1]).toBe(process.ppid);
      expect(own?.[2]).toBeGreaterThan(1_048_576);
      expect(own?.[4]).toBeGreaterThan(0);
    },
  );
});
