import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  JobManager,
  type JobLimits,
  type JobNotice,
} from "../../../../packages/runtime/src/commands/jobs.ts";
import { eventually } from "../../../helpers/eventually.ts";

const managers: JobManager[] = [];
beforeEach(() => vi.useFakeTimers());
afterEach(async () => {
  for (const manager of managers.splice(0)) await manager.cancelAll();
  vi.useRealTimers();
});

/** A manager that records what it tells the agent, and one running job a package reports for. */
function setup(limits: Partial<JobLimits> = {}) {
  const manager = new JobManager({ watchIntervalMs: 20, ...limits });
  managers.push(manager);
  const notices: JobNotice[] = [];
  manager.onNotice = (notice) => {
    notices.push(notice);
    return true;
  };
  const job = manager.startExternal({
    sessionKey: "k",
    scope: { clientId: "c", submissionId: "s" },
    callId: "call",
    label: "make build",
    sink: undefined,
    stop: () => undefined,
  });
  if (!job) throw new Error("no job");
  return { manager, notices, id: job.jobId };
}

describe("a job's ending", () => {
  it("is sent to the agent with its exit code and output", async () => {
    const { manager, notices, id } = setup();
    manager.report(id, { append: "compiled 3 files\n", status: "exited", exitCode: 2 });
    await eventually(async () => {
      await vi.advanceTimersByTimeAsync(20);
      expect(notices).toHaveLength(1);
    });
    expect(notices[0]).toMatchObject({ kind: "ended", jobId: id, sessionKey: "k" });
    expect(notices[0]?.text).toContain("make build");
    expect(notices[0]?.text).toContain("exit code 2");
    expect(notices[0]?.text).toContain("compiled 3 files");
  });

  it("is not sent when autoDeliver is off", async () => {
    const { manager, notices, id } = setup({ autoDeliver: false });
    manager.report(id, { append: "x\n", status: "exited", exitCode: 0 });
    await vi.advanceTimersByTimeAsync(200);
    expect(notices).toEqual([]);
  });

  it("is not sent again when a wait already reported it", async () => {
    const { manager, notices, id } = setup();
    manager.report(id, { status: "exited", exitCode: 0 });
    const waited = await manager.wait({ sessionKey: "k", timeoutMs: 1000, until: "all" });
    expect(waited.jobs).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(200);
    expect(notices).toEqual([]);
  });
});

describe("a watch on a job's output", () => {
  it("sends the matching lines and no others", async () => {
    const { manager, notices, id } = setup();
    expect(manager.watch("k", id, "ERROR|FAIL")).toBeUndefined();
    manager.report(id, { append: "ok\nERROR one\nfine\nFA", stream: "stdout" });
    manager.report(id, { append: "IL two\n", stream: "stdout" });
    await eventually(async () => {
      await vi.advanceTimersByTimeAsync(20);
      expect(notices.filter((n) => n.kind === "lines")).toHaveLength(1);
    });
    const text = notices[0]?.text ?? "";
    expect(text).toContain("ERROR one");
    expect(text).toContain("FAIL two");
    expect(text).not.toContain("fine");
    expect(text).not.toContain("ok\n");
  });

  it("stops after watchMaxLines matching lines", async () => {
    const { manager, notices, id } = setup({ watchMaxLines: 2, watchIntervalMs: 10 });
    manager.watch("k", id, "hit");
    manager.report(id, { append: "hit 1\nhit 2\nhit 3\nhit 4\n", stream: "stdout" });
    await eventually(async () => {
      await vi.advanceTimersByTimeAsync(20);
      expect(notices).toHaveLength(1);
    });
    manager.report(id, { append: "hit 5\n", stream: "stdout" });
    await vi.advanceTimersByTimeAsync(100);
    const lines = notices.map((n) => n.text).join("\n");
    expect(lines).toContain("hit 1");
    expect(lines).toContain("hit 2");
    expect(lines).not.toContain("hit 3");
    expect(lines).not.toContain("hit 5");
  });

  it("refuses a pattern that could stall the runtime, and accepts a plain one", () => {
    const { manager, id } = setup();
    expect(manager.watch("k", id, "(a+)+$")).toMatch(/group/u);
    expect(manager.watch("k", id, "(a|aa)*b")).toMatch(/group/u);
    expect(manager.watch("k", id, "(?<=x)y")).toMatch(/look-around/u);
    expect(manager.watch("k", id, "[")).toMatch(/not a valid/u);
    expect(manager.watch("k", id, "x".repeat(500))).toMatch(/characters/u);
    expect(manager.watch("k", id, "(error|fail): \\d+")).toBeUndefined();
  });

  it("refuses stacked repeats that backtrack without bound, and accepts a single repeat", () => {
    const { manager, id } = setup();
    for (const bad of [".*".repeat(10) + "Z", "\\s*".repeat(10) + "!", "(a*)(a*)(a*)b"])
      expect(manager.watch("k", id, bad)).toMatch(/repeat/u);
    expect(manager.watch("k", id, "ERROR .* failed")).toBeUndefined();
  });

  it("is refused once the job ended and when autoDeliver is off", () => {
    const off = setup({ autoDeliver: false });
    expect(off.manager.watch("k", off.id, "x")).toMatch(/autoDeliver/u);
    const done = setup();
    done.manager.report(done.id, { status: "exited", exitCode: 0 });
    expect(done.manager.watch("k", done.id, "x")).toMatch(/not running/u);
  });
});
