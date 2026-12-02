import { expect, it } from "vitest";
import type { ControlObject } from "../../../../packages/protocol/src/session-contract.ts";
import { jobControl } from "../../../../apps/sypi/src/runtime/job-control.ts";

function control(reply: unknown) {
  const calls: [string, ControlObject][] = [];
  const peer = jobControl(
    (method, params) => {
      calls.push([method, params]);
      return Promise.resolve({ ok: true });
    },
    (method, params) => {
      calls.push([method, params]);
      return reply instanceof Error ? Promise.reject(reply) : Promise.resolve(reply);
    },
  );
  return { peer, calls };
}

it("cancel names the job and output asks for the range", async () => {
  const range = { offset: 10, nextOffset: 14, end: 14, text: "done", done: true };
  const { peer, calls } = control(range);
  expect(await peer.cancelJob?.("job-1")).toEqual({ ok: true });
  expect(await peer.jobOutput?.("job-1", 10, 4096)).toEqual({ ok: true, range });
  expect(calls).toEqual([
    ["client.job.cancel", { jobId: "job-1" }],
    ["client.job.output", { jobId: "job-1", offset: 10, limit: 4096 }],
  ]);
});

it("an unreadable range or a refusal comes back as a reason, never a throw", async () => {
  const bad = control({ offset: "ten" });
  expect(await bad.peer.jobOutput?.("job-1", 0, 10)).toEqual({
    ok: false,
    reason: "the runtime sent an unreadable output range",
  });
  const gone = control(new Error("that job is gone"));
  expect(await gone.peer.jobOutput?.("job-1", 0, 10)).toEqual({
    ok: false,
    reason: "that job is gone",
  });
});
