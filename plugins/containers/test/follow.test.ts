import { afterEach, expect, it } from "vitest";
import { app, cleanup, project } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

afterEach(cleanup);

it("a followed log is registered as a host job, returns its first lines, and reports output and the stop", async () => {
  const box = app(project(), { followPreviewSeconds: 30 });
  const result = await box.call("containers.logs", { name: "web", follow: true });
  expect(result).toMatchObject({ status: "following", job: "c1" });
  expect(result.text).toContain("line one");
  expect(box.effects.filter((effect) => effect.kind === "job.register")).toEqual([
    {
      kind: "job.register",
      jobId: "c1",
      title: expect.stringContaining("docker logs --tail 100 -f web"),
      stoppable: true,
    },
  ]);
  await eventually(() =>
    expect(box.reports.some((report) => report.append?.includes("line one"))).toBe(true),
  );
  box.consumer.follows.stop("c1");
  await eventually(() =>
    expect(box.reports.some((report) => report.status !== undefined)).toBe(true),
  );
  expect(box.reports.at(-1)).toMatchObject({ jobId: "c1", status: "cancelled" });
});

it("hostJobs off, too many followed logs, or a host that refuses the job each refuse the follow", async () => {
  const off = await app(project(), { hostJobs: false }).call("containers.logs", {
    name: "web",
    follow: true,
  });
  expect(off.refused).toBe(true);
  expect(off.summary).toContain("hostJobs");
  const full = app(project(), { maxFollowing: 1 });
  await full.call("containers.logs", { name: "web", follow: true });
  expect((await full.call("containers.logs", { name: "db", follow: true })).summary).toContain(
    "already followed",
  );
  full.consumer.follows.shutdown();
  const declined = app(project(), {}, { refuseJobs: true });
  const result = await declined.call("containers.logs", { name: "web", follow: true });
  expect(result.refused).toBe(true);
  expect(declined.follows.running()).toBe(0);
});
