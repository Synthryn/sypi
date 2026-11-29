import { describe, expect, it } from "vitest";
import * as f from "./fixtures.ts";
import { createHarness, SETTINGS, type Harness, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, settings: Record<string, unknown> = SETTINGS) =>
  createHarness({ settings, routes });
const status = async (h: Harness, text?: string) =>
  ((await h.command(text)) as unknown as { status: string }).status;
const node = (h: Harness, id: string) => h.nodes().find((entry) => entry.nodeId === id);

describe("/todoist", () => {
  it("tells how to connect while the package has no destinations", async () => {
    const h = start({}, { destinations: [] as never });
    expect(await status(h)).toMatch(/not connected/u);
  });

  it("opens on Today as a phone-sized column: one button and its tags a row, overdue and p1 red", async () => {
    const h = start();
    expect(await status(h)).toBe("shown");
    expect(node(h, "open:0")?.label).toBe("○ Fix the checkout 5xx alert");
    expect(node(h, "row-0-tags")?.items).toEqual([
      { label: "Overdue 2d", tone: "danger" },
      { label: "p1", tone: "danger" },
      { label: "Work", tone: "info" },
    ]);
    expect(node(h, "row-1-tags")?.items).toEqual([
      { label: "Today 17:00", tone: "warning" },
      { label: "p2", tone: "warning" },
      { label: "Work", tone: "info" },
    ]);
    expect(h.panelIds()).toEqual(
      expect.arrayContaining([
        "tab:today",
        "tab:upcoming",
        "tab:projects",
        "tab:labels",
        "open:0",
        "quick-due",
        "compose",
        "refresh",
      ]),
    );
    expect(node(h, "tab:today")?.label).toBe("● Today");
  });

  it("draws the tags as text for a client without badges", async () => {
    const h = createHarness({ badges: false });
    await h.command();
    expect(h.nodes().some((entry) => entry.kind === "badges")).toBe(false);
    expect(h.panel()).toContain("Overdue 2d · p1 · Work");
  });

  it("shows Upcoming with p3 in blue and a repeating task marked", async () => {
    const h = start();
    await h.press("tab:upcoming");
    expect(node(h, "tab:upcoming")?.label).toBe("● Upcoming");
    expect(node(h, "row-0-tags")?.items).toEqual([
      { label: "Nov 25 repeats", tone: "neutral" },
      { label: "p3", tone: "info" },
      { label: "Inbox", tone: "info" },
    ]);
  });

  it("walks projects, a project's tasks, a task and Back through each level", async () => {
    const h = start();
    await h.press("tab:projects");
    expect(h.panel()).toContain("grey");
    expect(h.panel()).toContain("favourite · berry_red");
    await h.press("open:1");
    expect(h.panel()).toContain("Work");
    expect(h.panelIds()).toContain("back");
    expect(h.panel()).toContain("Write the launch notes");
    await h.press("open:1");
    expect(h.panelIds()).toEqual(expect.arrayContaining(["complete", "edit-content", "back"]));
    await h.press("back");
    expect(h.panelIds()).toContain("open:1");
    await h.press("back");
    expect(h.panelIds()).toContain("tab:projects");
    expect(node(h, "tab:projects")?.label).toBe("● Projects");
  });

  it("walks labels to the tasks that carry one", async () => {
    const h = start();
    await h.press("tab:labels");
    expect(h.panel()).toContain("@urgent");
    await h.press("open:0");
    expect(h.calls("GET /tasks").at(-1)?.query.get("label")).toBe("urgent");
    expect(h.panel()).toContain("@urgent");
    expect(h.panel()).toContain("Fix the checkout 5xx alert");
  });

  it("shows a task: Back, Open, Complete, priority, tags, description, comments and the edit fields", async () => {
    const h = start();
    await h.command(f.TASK.id);
    expect(h.panelIds()).toEqual(
      expect.arrayContaining([
        "back",
        "complete",
        "prio:1",
        "prio:4",
        "comment-0",
        "comment-1",
        "edit-content",
        "edit-due",
        "compose",
      ]),
    );
    expect(
      h.nodes().some((entry) => entry.nodeId.startsWith("client:open:https://app.todoist.com/")),
    ).toBe(true);
    expect(node(h, "prio:1")?.label).toBe("● p1");
    expect(node(h, "prio:2")?.label).toBe("p2");
    expect(node(h, "edit-content")?.value).toBe("Fix the checkout 5xx alert");
    expect(node(h, "edit-due")?.value).toBe("Nov 19");
    expect(h.panel()).toContain("Check the dashboards first.");
    expect(h.panel()).toContain("11-21 09:05");
    expect(node(h, "opened-badges")?.items).toEqual([
      { label: "Overdue 2d", tone: "danger" },
      { label: "p1", tone: "danger" },
      { label: "Work", tone: "info" },
      { label: "@urgent", tone: "neutral" },
    ]);
  });

  it("plain /todoist after a task shows the list again, on the tab it was", async () => {
    const h = start();
    await h.command("upcoming");
    await h.command(f.TASK.id);
    expect(h.panelIds()).toContain("complete");
    await h.command();
    expect(node(h, "tab:upcoming")?.label).toBe("● Upcoming");
  });

  it("opens by row number, project name, label and task id", async () => {
    const h = start();
    await h.command();
    await status(h, "#2");
    expect(h.panel()).toContain("Write the launch notes");
    expect(await status(h, "project work")).toBe("shown");
    expect(h.panel()).toContain("Fix the checkout 5xx alert");
    expect(await status(h, "label @Calls")).toBe("shown");
    expect(h.calls("GET /tasks").at(-1)?.query.get("label")).toBe("calls");
    expect(await status(h, "#9")).toMatch(/not in the list/u);
    expect(await status(h, "project nowhere")).toMatch(/No project “nowhere”/u);
  });

  it("pages with Next and Prev from the tasks already read, and says which page", async () => {
    const h = start({}, { ...SETTINGS, panelRows: 1 });
    await h.command();
    expect(node(h, "pages")?.label).toBe("Page 1");
    expect(h.panelIds()).toContain("next");
    expect(h.panelIds()).not.toContain("prev");
    expect(h.panel()).toContain("… 1 more");
    await h.press("next");
    expect(h.calls("GET /tasks")).toHaveLength(1);
    expect(node(h, "open:1")?.label).toBe("○ Write the launch notes");
    expect(node(h, "pages")?.label).toBe("Page 2");
    expect(h.panelIds()).toContain("prev");
    expect(h.panelIds()).not.toContain("next");
    await h.press("open:1");
    expect(h.panel()).toContain("Write the launch notes");
    await h.press("back");
    await h.press("prev");
    expect(node(h, "open:0")?.label).toBe("○ Fix the checkout 5xx alert");
  });

  it("says when there is nothing, and when the host cut the answer", async () => {
    const h = start({ "GET /tasks": { body: [] } });
    await h.command();
    expect(h.panel()).toContain("Nothing due today.");
    const cut = start({
      "GET /tasks": { body: '[{"id":"1","content":"A"},{"id":"2","con', truncated: true },
    });
    await cut.command();
    expect(cut.panel()).toContain("size cap");
    expect(cut.panelIds()).toContain("open:0");
    expect(cut.panelIds()).not.toContain("open:1");
  });

  it("shows rows without project names when the project list fails, and reports a real error", async () => {
    const h = start({ "GET /projects": { status: 500, body: "boom" } });
    await h.command();
    expect(h.panel()).toContain("Fix the checkout 5xx alert");
    const bad = start({ "GET /tasks": { status: 401, body: "Unauthorized" } });
    expect(await status(bad)).toMatch(/HTTP 401/u);
  });

  it("stays inside what the host takes however many tasks come back", async () => {
    const many = Array.from({ length: 100 }, (_, at) => ({
      ...f.TASK,
      id: `${6002000000 + at}`,
      content: `${"long name ".repeat(40)}${at}`,
    }));
    const h = start({ "GET /tasks": { body: many } }, { ...SETTINGS, panelRows: 20 });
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
