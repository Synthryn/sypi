import { describe, expect, it } from "vitest";
import { JobManager } from "../../../../packages/runtime/src/commands/jobs.ts";

function external(jobs: JobManager, label: string): string {
  const started = jobs.startExternal({
    sessionKey: "key",
    scope: { clientId: "c", submissionId: "s" },
    callId: label,
    label,
    sink: undefined,
    stop: undefined,
  });
  if (started === undefined) throw new Error("job did not start");
  return started.jobId;
}

describe("listAll unseen endings", () => {
  it("tells the first reader of an ending nobody had read, and only that reader", () => {
    const jobs = new JobManager();
    const quick = external(jobs, "quick");
    const slow = external(jobs, "slow");
    // Ended while no window was reading.
    jobs.report(quick, { status: "exited", exitCode: 0 });
    const first = jobs.listAll();
    expect(first.map(({ job, unseen }) => [job.label, unseen])).toEqual([
      ["quick", true],
      ["slow", false],
    ]);
    jobs.report(slow, { status: "failed", exitCode: 1 });
    const second = jobs.listAll();
    expect(second.map(({ job, unseen }) => [job.label, unseen])).toEqual([
      ["quick", false],
      ["slow", true],
    ]);
    expect(jobs.listAll().some(({ unseen }) => unseen)).toBe(false);
  });
});
