import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, expect, it, vi } from "vitest";
import { app, cleanup, project, until } from "./helpers.ts";

vi.setConfig({ testTimeout: 20000 });
afterEach(cleanup);

it("/tail <file> follows it as a host job: the panel shows the colour-coded lines, new ones reach the job", async () => {
  const root = project();
  const found = app(root);
  await found.command("logs/app.log");
  expect(found.effects.filter((effect) => effect.kind === "job.register")).toEqual([
    { kind: "job.register", jobId: "t1", title: "tail app.log", stoppable: true },
  ]);
  const rows = found.tableRows();
  expect(rows.map((row) => row[1])).toEqual([
    "○ info",
    "● error",
    "● error",
    "▲ warn",
    "● error",
    "· debug",
    "● error",
  ]);
  expect(rows.find((row) => row[2]?.includes("charge failed"))?.[2]).toBe(
    '2026-11-28T10:01:00Z ERROR charge failed  order=17 reason="card declined"',
  );
  expect(rows.find((row) => row[2]?.includes("at connect"))?.[1]).toContain("error");
  expect(rows.map((row) => row[2]).join("\n")).toContain("password=[redacted]");
  expect(rows.map((row) => row[2]).join("\n")).not.toContain("hunter2");
  appendFileSync(join(root, "logs/app.log"), "2026-11-28T10:05:00Z ERROR disk full\n");
  await until(() => found.reports.some((report) => report.append?.includes("disk full")));
  await found.press("refresh");
  expect(found.tableRows().at(-1)?.[2]).toContain("disk full");
  found.tails.shutdown();
});

it("a command's output is followed until it ends, and the job reports how it ended", async () => {
  const found = app(project());
  await found.command("printf 'ERROR boom\\nINFO fine\\n'");
  await until(() => found.reports.some((report) => report.status !== undefined));
  expect(found.reports.at(-1)).toMatchObject({ jobId: "t1", status: "exited", exitCode: 0 });
  await found.press("refresh");
  expect(found.tableRows().map((row) => row[2])).toEqual(["ERROR boom", "INFO fine"]);
  expect(found.badges()).toContain("Ended (exited)");
});

it("several files are followed as one timeline with their names; the same files are not followed twice", async () => {
  const root = project({ "logs/b.log": "ERROR from b\n" });
  const found = app(root);
  await found.command("logs/app.log logs/b.log");
  expect(found.tails.list().map((tail) => tail.label)).toEqual(["app.log + b.log"]);
  expect(found.tableRows().some((row) => row[2] === "b.log" && row[3] === "ERROR from b")).toBe(
    true,
  );
  await found.command("logs/app.log logs/b.log");
  expect(found.tails.list()).toHaveLength(1);
  expect(found.texts().join(" ")).toContain("Already following");
  found.tails.shutdown();
});

it("stopping a tail from the tray ends its job with cancelled; a stopped tail can be looked at", async () => {
  const found = app(project());
  await found.command("logs/app.log");
  expect(found.tails.stop("t1")).toBe(true);
  expect(found.reports.at(-1)).toMatchObject({ jobId: "t1", status: "cancelled" });
  expect(found.tails.stop("t1")).toBe(false);
  await found.press("refresh");
  expect(found.badges()).toContain("Ended (cancelled)");
  expect(found.buttons()).not.toContain("stop");
});

it("the Stop button and /tail stop end the followed file", async () => {
  const found = app(project());
  await found.command("logs/app.log");
  await found.press("stop");
  expect(found.tails.running()).toBe(0);
  await found.command("logs/app.log");
  await found.command("stop");
  expect(found.tails.running()).toBe(0);
  expect(found.texts().join(" ")).toContain("Stopped app.log");
});

it("refusals: a missing file, too many tails, commands turned off, a host that refuses the job, the plugin off", async () => {
  const root = project();
  const missing = app(root);
  await missing.command("logs/none.log");
  expect(missing.texts().join(" ")).toContain("is not a file");
  const full = app(root, { maxFollowing: 1 });
  await full.command("logs/app.log");
  await full.command("printf hi");
  expect(full.texts().join(" ")).toContain("already running");
  full.tails.shutdown();
  const off = app(root, { allowCommands: false });
  await off.command("printf hi");
  expect(off.texts().join(" ")).toContain("allowCommands");
  const declined = app(root, {}, true);
  await declined.command("logs/app.log");
  expect(declined.texts().join(" ")).toContain("did not accept");
  expect(declined.tails.running()).toBe(0);
  const disabled = app(root, { enabled: false });
  await disabled.command("logs/app.log");
  expect(disabled.texts().join(" ")).toContain("turned off");
  expect(disabled.tails.list()).toHaveLength(0);
});

it("with hostJobs off the tail still runs, without a job in the tray", async () => {
  const found = app(project(), { hostJobs: false });
  await found.command("logs/app.log");
  expect(found.effects.some((effect) => effect.kind === "job.register")).toBe(false);
  expect(found.tails.running()).toBe(1);
  found.tails.shutdown();
});
