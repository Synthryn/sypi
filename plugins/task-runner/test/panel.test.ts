import { afterEach, describe, expect, it } from "vitest";
import { app, cleanup, flat, project } from "./helpers.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

afterEach(cleanup);
const live: ReturnType<typeof app>[] = [];
const start = (root: string, config: unknown = null) => {
  const created = app(root, config);
  live.push(created);
  return created;
};
afterEach(() => live.splice(0).forEach((item) => item.consumer.jobs.shutdown()));
/** Until the first job is over, however long a loaded machine takes to run it. */
const ended = (run: ReturnType<typeof app>) =>
  eventually(() => expect(["exited", "stopped"]).toContain(run.consumer.jobs.get("t1")?.status));

const PROJECT = {
  Makefile: "## Build everything\nok:\nfail:\nslow:\n",
  "package.json": JSON.stringify({ scripts: { dev: "vite", lint: "oxlint" } }),
};

describe("/tasks", () => {
  it("groups tasks by source with a run button each and a search box", async () => {
    const run = start(project(PROJECT));
    await run.command();
    expect(run.groups()).toEqual(["package.json (2)", "make (3)"]);
    expect(run.buttons()).toEqual([
      "run:package.json:dev",
      "run:package.json:lint",
      "run:make:ok",
      "run:make:fail",
      "run:make:slow",
      "refresh",
    ]);
    expect(
      flat(run.latest()).some((node) => node.kind === "input" && node.nodeId === "search"),
    ).toBe(true);
    expect(run.texts()).toContain("ok  ·  Build everything");
  });
  it("the text after /tasks and typing in the search box narrow the list", async () => {
    const run = start(project(PROJECT));
    await run.command("lint");
    expect(run.buttons()).toEqual(["run:package.json:lint", "refresh"]);
    await run.type("search", "slow");
    expect(run.buttons()).toEqual(["run:make:slow", "refresh"]);
    await run.type("search", "zzz");
    expect(run.texts()).toContain('No task matches "zzz".');
  });
  it("shows favorites first in their own group, and says when a project has no tasks", async () => {
    const run = start(project(PROJECT), { favorites: ["make:slow", "lint"] });
    await run.command();
    expect(run.groups().slice(0, 3)).toEqual(["Favorites (2)", "package.json (1)", "make (2)"]);
    const empty = start(project({}));
    await empty.command();
    expect(empty.texts().join(" ")).toContain("No tasks found");
  });
  it("tasksShown limits each group and says how many are left", async () => {
    const run = start(project(PROJECT), { tasksShown: 1 });
    await run.command();
    expect(run.buttons()).toEqual(["run:package.json:dev", "run:make:ok", "refresh"]);
    expect(run.texts()).toContain("3 more tasks. Type in Search to narrow the list.");
    run.nextConfig({ tasksShown: 2 });
    await run.press("refresh");
    expect(run.buttons().filter((id) => id.startsWith("run:"))).toHaveLength(4);
  });
  it("sources setting removes a source from the panel", async () => {
    const run = start(project(PROJECT), { sources: ["make"] });
    await run.command();
    expect(run.groups()).toEqual(["make (3)"]);
  });
});

describe("running from the panel", () => {
  it("Run starts the task, the panel shows it running with a Stop button, and Refresh shows how it ended", async () => {
    const run = start(project(PROJECT));
    await run.command();
    await run.press("run:make:slow");
    expect(run.texts()).toContain("Started slow (t1).");
    expect(run.groups()[0]).toBe("Running (1)");
    expect(run.buttons()).toContain("stop:t1");
    await eventually(() => expect(run.consumer.jobs.get("t1")?.stdout.length !== 0).toBe(true));
    await run.press("stop:t1");
    expect(run.texts()).toContain("Stopping slow (t1).");
    await ended(run);
    await run.press("refresh");
    expect(run.groups()).not.toContain("Running (1)");
    expect(run.texts().join("\n")).toContain("slow  ·  stopped");
  });
  it("shows the last exit and duration on the task and the end of its output", async () => {
    const run = start(project(PROJECT));
    await run.command();
    await run.press("run:make:fail");
    await ended(run);
    await run.press("refresh");
    expect(run.texts().some((text) => /^fail {2}·.*exit 3 · [\d.]+ s$/.test(text))).toBe(true);
    expect(run.texts()).toContain("boom");
    expect(run.groups()).toContain("Last output");
  });
  it("tailLines changes how much of the output the panel shows", async () => {
    const run = start(project({ Makefile: "noisy:\n" }), { tailLines: 3 });
    await run.command();
    await run.press("run:make:noisy");
    await ended(run);
    await run.press("refresh");
    expect(run.texts().at(-1)).toBe("line 397\nline 398\nline 399");
    run.nextConfig({ tailLines: 5 });
    await run.press("refresh");
    expect(run.texts().at(-1)?.split("\n")).toHaveLength(5);
  });
  it("follows the model's tool calls while the panel is open", async () => {
    const run = start(project(PROJECT));
    await run.command();
    await run.call("tasks.run", { name: "make:ok" });
    expect(run.texts().join("\n")).toContain("ok  ·  Build everything  ·  exit 0");
  });
  it("a refused start is told in the panel", async () => {
    const run = start(project(PROJECT), { maxRunning: 1 });
    await run.command();
    await run.press("run:make:slow");
    await run.press("run:make:ok");
    expect(run.texts().join("\n")).toContain("Not started: 1 tasks are already running.");
  });
});
