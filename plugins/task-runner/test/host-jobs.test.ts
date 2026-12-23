import { afterEach, expect, it } from "vitest";
import type { JobReport } from "../src/host-jobs.ts";
import { app, cleanup, project } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

afterEach(cleanup);

/** A running plugin whose host reports are collected. */
function shown(config: unknown = null, refuseJobs = false) {
  const box = app(project(), config, refuseJobs);
  const reports: JobReport[] = [];
  box.consumer.attachHost((report) => void reports.push(report));
  return {
    ...box,
    reports,
    registered: () => box.effects.filter((e) => e.kind === "job.register"),
  };
}

it("a started task is registered with the host and its output and end are reported after the call returned", async () => {
  const box = shown();
  const result = await box.call("tasks.run", { name: "ok", background: true });
  expect(result["job"]).toBe("t1");
  expect(box.registered()).toEqual([
    { kind: "job.register", jobId: "t1", title: "ok (make ok)", stoppable: true },
  ]);
  await eventually(() =>
    expect(box.reports.some((report) => report.status !== undefined)).toBe(true),
  );
  const output = box.reports.map((report) => report.append ?? "").join("");
  expect(output).toContain("built ok");
  expect(output).toContain("warned");
  expect(box.reports.at(-1)).toEqual({ jobId: "t1", status: "exited", exitCode: 0 });
});

it("a task that fails reports failed output and its exit code; a stop from the host cancels a slow one", async () => {
  const box = shown();
  await box.call("tasks.run", { name: "fail", background: true });
  await eventually(() =>
    expect(box.reports.some((report) => report.status !== undefined)).toBe(true),
  );
  expect(box.reports.at(-1)).toEqual({ jobId: "t1", status: "exited", exitCode: 3 });
  await box.call("tasks.run", { name: "slow", background: true });
  await eventually(() =>
    expect(box.reports.some((report) => report.jobId === "t2" && report.append !== undefined)).toBe(
      true,
    ),
  );
  box.consumer.stopFromHost("t2");
  await eventually(() =>
    expect(box.reports.some((report) => report.jobId === "t2" && report.status !== undefined)).toBe(
      true,
    ),
  );
  expect(box.reports.findLast((report) => report.jobId === "t2")).toMatchObject({
    status: "cancelled",
  });
});

it("a task started from the panel is registered too", async () => {
  const box = shown();
  await box.command();
  await box.press("run:make:ok");
  expect(box.registered()).toHaveLength(1);
  await eventually(() =>
    expect(box.reports.some((report) => report.status === "exited")).toBe(true),
  );
});

it("hostJobs off registers nothing, and a host that refuses the registration leaves the task running unreported", async () => {
  const off = shown({ hostJobs: false });
  await off.call("tasks.run", { name: "ok" });
  expect(off.registered()).toEqual([]);
  expect(off.reports).toEqual([]);
  const refused = shown(null, true);
  const result = await refused.call("tasks.run", { name: "ok" });
  expect(result["status"]).toBe("exited");
  expect(refused.registered()).toHaveLength(1);
  expect(refused.reports).toEqual([]);
});
