import { spawnSync } from "node:child_process";
import { afterAll, expect, it } from "vitest";
import { app, cleanup, fixture, git, scope } from "./helpers.ts";

afterAll(cleanup);
const call = (a: ReturnType<typeof app>, tool: string, input: unknown) =>
  a.graph.invoke("occ", scope, tool, input as never) as Promise<Record<string, unknown>>;

it("git.graph returns the commit graph as text and leaves the repository as it was", async () => {
  const { workspace, data } = fixture();
  const a = app(workspace, data);
  const snapshot = () =>
    [git(workspace, ["for-each-ref"]), git(workspace, ["status", "--porcelain"])].join("\n");
  const before = snapshot();
  const result = await call(a, "git.graph", {});
  expect(result).toMatchObject({ count: 8, more: false, truncated: false });
  const lines = (result["text"] as string).split("\n");
  expect(lines).toHaveLength(8);
  expect(lines.find((line) => line.includes("Merge feature"))).toContain("alice");
  expect(snapshot()).toBe(before);
});

it("honours limit, range, author and path and reports when more follow", async () => {
  const { workspace, data } = fixture();
  const a = app(workspace, data);
  expect(await call(a, "git.graph", { limit: 3 })).toMatchObject({ count: 3, more: true });
  expect(await call(a, "git.graph", { range: "feature", limit: 50 })).toMatchObject({ count: 4 });
  expect(await call(a, "git.graph", { author: "bob" })).toMatchObject({ count: 2 });
  expect(await call(a, "git.graph", { path: "src/b.ts" })).toMatchObject({ count: 2 });
  expect(await call(a, "git.graph", { author: "nobody" })).toMatchObject({
    count: 0,
    text: "(no commits)",
  });
});

it("takes its default limit and scope from the settings", async () => {
  const { workspace, data } = fixture();
  expect(await call(app(workspace, data, { limit: 2 }), "git.graph", {})).toMatchObject({
    count: 2,
    more: true,
  });
  expect(await call(app(workspace, data, { scope: "head" }), "git.graph", {})).toMatchObject({
    count: 7,
  });
});

it("refuses what its schema does not allow and an unknown range", async () => {
  const { workspace, data } = fixture();
  const a = app(workspace, data);
  await expect(call(a, "git.graph", { extra: 1 })).rejects.toThrow("Invalid input");
  await expect(call(a, "git.graph", { limit: 0 })).rejects.toThrow("Invalid limit");
  await expect(call(a, "git.graph", { range: "--all" })).rejects.toThrow("Invalid range");
  await expect(call(a, "git.graph", { path: "../etc" })).rejects.toThrow("Invalid path");
  await expect(call(app(workspace, data, { enabled: false }), "git.graph", {})).rejects.toThrow(
    "turned off",
  );
});

it("cuts a long history to fit one host frame", async () => {
  const { workspace, data } = fixture();
  const big = `${workspace}-big`;
  git(workspace, ["init", "-q", big]);
  const stream = Array.from(
    { length: 700 },
    (_, i) =>
      `commit refs/heads/main\nmark :${i + 1}\ncommitter c <c@x> ${1_700_000_000 + i} +0000\ndata 5\nc${String(i).padStart(3, "0")}\n${i === 0 ? "" : `from :${i}\n`}\n`,
  ).join("");
  const imported = spawnSync("git", ["fast-import", "--quiet"], { cwd: big, input: stream });
  expect(imported.status).toBe(0);
  const result = await call(app(big, data), "git.graph", { limit: 500 });
  expect(Buffer.byteLength(JSON.stringify(result))).toBeLessThan(60_000);
  expect(result["count"]).toBe(500);
});

it("runs a change as a job in the tray and reports git's output", async () => {
  const { workspace, data, sha } = fixture();
  const a = app(workspace, data);
  git(workspace, ["switch", "-q", "clash"]);
  const result = await call(a, "git.graph.apply", { action: "cherry-pick", commit: sha["C"] });
  expect(result).toMatchObject({ ok: true, exitCode: 0, action: "cherry-pick", aborted: false });
  expect(a.effects.find((effect) => effect.kind === "job.register")).toMatchObject({
    jobId: result["job"],
    stoppable: false,
  });
  expect(a.jobs.at(-1)).toMatchObject({ status: "exited", exitCode: 0 });
  expect(git(workspace, ["log", "-1", "--format=%s"])).toBe("Start f");
});

it("reports a conflict and an unknown commit as results, with the job failed", async () => {
  const { workspace, data, sha } = fixture();
  const a = app(workspace, data);
  const conflict = await call(a, "git.graph.apply", { action: "cherry-pick", commit: sha["X"] });
  expect(conflict).toMatchObject({ ok: false, aborted: true });
  expect(a.jobs.at(-1)).toMatchObject({ status: "failed" });
  const missing = await call(a, "git.graph.apply", { action: "revert", commit: "nothing" });
  expect(missing).toMatchObject({ ok: false, exitCode: null });
  expect(missing["text"]).toContain("No commit");
  expect(a.jobs.at(-1)).toMatchObject({ status: "failed" });
  await expect(call(a, "git.graph.apply", { action: "merge", commit: "x" })).rejects.toThrow(
    "Invalid input",
  );
});

it("skips the Jobs tray when the setting says so", async () => {
  const { workspace, data } = fixture();
  const a = app(workspace, data, { hostJobs: false });
  await call(a, "git.graph.apply", { action: "checkout", commit: "feature" });
  expect(a.effects.some((effect) => effect.kind === "job.register")).toBe(false);
  expect(a.jobs).toEqual([]);
  expect(git(workspace, ["branch", "--show-current"])).toBe("feature");
});
