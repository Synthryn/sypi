import { expect, it, onTestFinished } from "vitest";
import { JobManager } from "../../../../packages/runtime/src/commands/jobs.ts";

const sleeper = (label: string) => ({
  sessionKey: "key",
  scope: { clientId: "c", submissionId: "s" },
  callId: label,
  label,
  sink: undefined,
  command: {
    executable: process.execPath,
    argv: ["-e", "setTimeout(()=>{},30000)"],
    cwd: process.cwd(),
    env: {},
  },
});

it("takes the running-job cap again while running: the next start follows it", async () => {
  const jobs = new JobManager({ maxRunning: 1 });
  onTestFinished(() => jobs.cancelAll());
  expect(jobs.start(sleeper("a"))).toBeDefined();
  expect(jobs.start(sleeper("b"))).toBeUndefined();
  jobs.setLimits({ maxRunning: 2 });
  expect(jobs.start(sleeper("b"))).toBeDefined();
  expect(jobs.start(sleeper("c"))).toBeUndefined();
  jobs.setLimits({});
  expect(jobs.limits.maxRunning).toBeGreaterThan(2);
});
