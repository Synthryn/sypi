import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { app, cleanup, project } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

afterEach(cleanup);

const file = {
  sources: [
    { name: "app", kind: "file", target: "logs/app.log" },
    { name: "api", kind: "docker", target: "api-1" },
  ],
};

it("a tail is a host job: it returns the matching first lines, reports new ones, and ends when stopped", async () => {
  const box = project();
  const found = app(box, { ...file, followPreviewSeconds: 30 });
  const result = await found.call("logs.tail", { source: "app", query: "refused" });
  expect(result).toMatchObject({ status: "following", job: "c1", type: "tail" });
  expect(result.text.split("\n").filter(Boolean)).toHaveLength(3);
  expect(result.text).not.toContain("server started");
  expect(found.effects.filter((effect) => effect.kind === "job.register")).toEqual([
    {
      kind: "job.register",
      jobId: "c1",
      title: expect.stringContaining("tail -F -n 20"),
      stoppable: true,
    },
  ]);
  appendFileSync(
    join(box.root, "logs/app.log"),
    "2026-11-28T12:00:01Z ERROR db connection refused again\n2026-11-28T12:00:02Z INFO fine\n",
  );
  await eventually(() =>
    expect(found.reports.some((report) => report.append?.includes("refused again"))).toBe(true),
  );
  expect(found.reports.some((report) => report.append?.includes("fine"))).toBe(false);
  found.consumer.follows.stop("c1");
  await eventually(() =>
    expect(found.reports.some((report) => report.status !== undefined)).toBe(true),
  );
  expect(found.reports.at(-1)).toMatchObject({ jobId: "c1", status: "cancelled" });
});

it("a tail hides secrets and filters by level; docker follows with the engine's own follow flag", async () => {
  const box = project({ "logs/s.log": "ERROR token=abc123 leaked\nINFO ok\n" });
  const found = app(box, {
    followPreviewSeconds: 30,
    sources: [
      { name: "s", kind: "file", target: "logs/s.log" },
      { name: "api", kind: "docker", target: "api-1" },
    ],
  });
  const secret = await found.call("logs.tail", { source: "s", level: "error" });
  expect(secret.text).toContain("token=[redacted]");
  expect(secret.text).not.toContain("INFO ok");
  const docker = await found.call("logs.tail", { source: "api" });
  expect(docker.text).toContain("tail started ERROR boom 1");
  expect(box.calls()).toContain("docker|logs|-f|--timestamps|--tail|20|api-1|");
  found.consumer.follows.shutdown();
});

it("hostJobs off, too many tails, a host that refuses the job, or several sources each refuse the tail", async () => {
  const off = await app(project(), { ...file, hostJobs: false }).call("logs.tail", {
    source: "app",
  });
  expect(off.summary).toContain("hostJobs");
  const full = app(project(), { ...file, maxFollowing: 1 });
  await full.call("logs.tail", { source: "app" });
  expect((await full.call("logs.tail", { source: "app" })).summary).toContain("already running");
  full.consumer.follows.shutdown();
  const declined = app(project(), file, { refuseJobs: true });
  expect((await declined.call("logs.tail", { source: "app" })).refused).toBe(true);
  expect(declined.follows.running()).toBe(0);
  expect((await app(project(), file).call("logs.tail", { source: "all" })).summary).toContain(
    "one source",
  );
});
