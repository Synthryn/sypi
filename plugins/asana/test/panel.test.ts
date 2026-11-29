import { describe, expect, it } from "vitest";
import * as f from "./fixtures.ts";
import { createHarness, SETTINGS, type Harness, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, settings: Record<string, unknown> = SETTINGS) =>
  createHarness({ settings, routes });
const status = async (h: Harness, text?: string) =>
  ((await h.command(text)) as unknown as { status: string }).status;
const node = (h: Harness, id: string) => h.nodes().find((entry) => entry.nodeId === id);

describe("/asana", () => {
  it("tells how to connect while the package has no destinations", async () => {
    const h = start({}, { destinations: [] as never });
    expect(await status(h)).toMatch(/not connected/u);
  });

  it("lists my tasks as a phone-sized column: one button and its tags a row, overdue red", async () => {
    const h = start();
    expect(await status(h)).toBe("shown");
    expect(node(h, "open:0")?.label).toBe("○ Fix the checkout 5xx alert");
    expect(node(h, "row-0-tags")?.items).toEqual([
      { label: "Overdue 2d", tone: "danger" },
      { label: "Payments", tone: "info" },
    ]);
    expect(node(h, "row-1-tags")?.items?.[0]).toEqual({ label: "Today", tone: "warning" });
    expect(node(h, "row-2-tags")?.items?.[0]).toEqual({ label: "Nov 25", tone: "neutral" });
    expect(node(h, "row-3-tags")).toBeUndefined();
    expect(h.panelIds()).toEqual(
      expect.arrayContaining(["tab:tasks", "tab:projects", "open:0", "compose", "refresh"]),
    );
    expect(node(h, "tab:tasks")?.label).toBe("● My tasks");
  });

  it("draws the tags as text for a client without badges", async () => {
    const h = createHarness({ badges: false });
    await h.command();
    expect(h.nodes().some((entry) => entry.kind === "badges")).toBe(false);
    expect(h.panel()).toContain("Overdue 2d · Payments");
  });

  it("walks projects, a project's tasks, a task, a subtask and Back through each level", async () => {
    const h = start();
    await h.press("tab:projects");
    expect(h.panel()).toContain("Payments");
    expect(h.panel()).toContain("Ana L · light-green");
    await h.press("open:1");
    expect(h.panel()).toContain("Launch");
    expect(h.panel()).toContain("Write the launch notes");
    await h.press("open:0");
    expect(h.panel()).toContain("Write the launch notes");
    expect(h.panelIds()).toEqual(expect.arrayContaining(["complete", "compose", "back"]));
    await h.press("back");
    expect(h.panelIds()).toContain("open:1");
    expect(h.panel()).toContain("Review the pricing page");
    await h.press("back");
    expect(h.panelIds()).toContain("tab:projects");
    expect(h.panel()).toContain("Payments");
  });

  it("shows a task: Back, Open, Complete, tags, notes, subtasks as buttons and comments", async () => {
    const h = start();
    await h.command(f.TASK.gid);
    expect(node(h, "open")).toBeUndefined();
    expect(h.panelIds()).toEqual(
      expect.arrayContaining(["back", "complete", "sub:0", "sub:1", "comment-0", "comment-1"]),
    );
    expect(
      h.nodes().some((entry) => entry.nodeId.startsWith("client:open:https://app.asana.com/")),
    ).toBe(true);
    expect(node(h, "sub:0")?.label).toBe("✓ Roll back the deploy");
    expect(node(h, "sub:1")?.label).toBe("○ Write the postmortem");
    expect(h.panel()).toContain("Check the dashboards first.");
    expect(h.panel()).toContain("Jarod · 11-21 09:05");
    expect(h.panel()).not.toContain("assigned to Jarod");
    expect(node(h, "opened-badges")?.items?.[0]).toEqual({ label: "Overdue 2d", tone: "danger" });
    await h.press("sub:1");
    // A subtask the fake does not know is an error shown in the panel, not a crash.
    expect(h.panel()).toContain("HTTP 404");
  });

  it("plain /asana after a task shows the list again, on the page it was", async () => {
    const h = start();
    await h.command();
    await h.command(f.TASK.gid);
    expect(h.panelIds()).toContain("complete");
    await h.command();
    expect(h.panelIds()).toContain("tab:tasks");
    expect(h.panelIds()).not.toContain("complete");
    await h.command("projects");
    await h.command(f.TASK.gid);
    await h.command();
    expect(h.panelIds()).toContain("tab:projects");
    expect(node(h, "tab:projects")?.label).toBe("● Projects");
  });

  it("opens by row number and by project id", async () => {
    const h = start();
    await h.command();
    await status(h, "#2");
    expect(h.panel()).toContain("Write the launch notes");
    expect(await status(h, `project ${f.PAYMENTS.gid}`)).toBe("shown");
    expect(h.panel()).toContain("Fix the checkout 5xx alert");
    expect(await status(h, "#9")).toMatch(/not in the list/u);
  });

  it("pages with Next and Prev using the offset tokens, and says which page", async () => {
    const h = start({
      "GET /tasks": ({ query }) => ({
        body: {
          data: [query.get("offset") === "tok1" ? f.LATER : f.TASK],
          ...(query.get("offset") === null ? { next_page: { offset: "tok1" } } : {}),
        },
      }),
    });
    await h.command();
    expect(node(h, "pages")?.label).toBe("Page 1");
    expect(h.panelIds()).toContain("next");
    expect(h.panelIds()).not.toContain("prev");
    await h.press("next");
    expect(h.calls("GET /tasks")[1]?.query.get("offset")).toBe("tok1");
    expect(h.panel()).toContain("Review the pricing page");
    expect(node(h, "pages")?.label).toBe("Page 2");
    expect(h.panelIds()).toContain("prev");
    expect(h.panelIds()).not.toContain("next");
    await h.press("prev");
    expect(h.calls("GET /tasks")[2]?.query.get("offset")).toBeNull();
    expect(h.panel()).toContain("Fix the checkout 5xx alert");
  });

  it("says when there is nothing, and when the host cut the answer", async () => {
    const h = start({ "GET /tasks": { body: { data: [] } } });
    await h.command();
    expect(h.panel()).toContain("Nothing assigned to you.");
    const cut = start({
      "GET /tasks": { body: '{"data":[{"gid":"1","name":"A"},{"gid":"2","na', truncated: true },
    });
    await cut.command();
    expect(cut.panel()).toContain("size cap");
    expect(cut.panelIds()).toContain("open:0");
    expect(cut.panelIds()).not.toContain("open:1");
  });

  it("stays inside what the host takes however many tasks come back", async () => {
    const many = Array.from({ length: 100 }, (_, at) => ({
      ...f.TASK,
      gid: `${1200000000001000 + at}`,
      name: `${"long name ".repeat(40)}${at}`,
    }));
    const h = start({ "GET /tasks": { body: { data: many } } }, { ...SETTINGS, panelRows: 20 });
    await h.command();
    expect(h.nodes().length).toBeLessThanOrEqual(128);
  });

  it("Refresh reads the shown view again", async () => {
    const h = start();
    await h.command();
    await h.press("refresh");
    expect(h.calls("GET /tasks")).toHaveLength(2);
  });
});
