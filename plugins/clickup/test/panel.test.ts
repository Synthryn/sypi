import { describe, expect, it } from "vitest";
import * as f from "./fixtures.ts";
import { createHarness, SETTINGS, type Harness, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, settings: Record<string, unknown> = SETTINGS) =>
  createHarness({ settings, routes });
const status = async (h: Harness, text?: string) =>
  ((await h.command(text)) as unknown as { status: string }).status;
const node = (h: Harness, id: string) => h.nodes().find((entry) => entry.nodeId === id);

describe("/clickup", () => {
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
      { label: "in progress", tone: "info" },
      { label: "Urgent", tone: "danger" },
    ]);
    expect(node(h, "row-1-tags")?.items).toEqual([
      { label: "Today", tone: "warning" },
      { label: "in review", tone: "warning" },
      { label: "High", tone: "warning" },
    ]);
    expect(node(h, "row-2-tags")?.items?.[0]).toEqual({ label: "Nov 25", tone: "neutral" });
    expect(node(h, "row-2-tags")?.items?.[1]).toEqual({ label: "to do", tone: "neutral" });
    expect(node(h, "row-3-tags")?.items).toEqual([{ label: "blocked", tone: "danger" }]);
    expect(h.panelIds()).toEqual(
      expect.arrayContaining(["tab:mine", "tab:browse", "open:0", "refresh"]),
    );
    expect(h.panelIds()).not.toContain("compose");
    expect(node(h, "tab:mine")?.label).toBe("● My tasks");
  });

  it("reads due dates in the account's zone: midnight in Chicago is still that day", async () => {
    const h = start({
      [`GET /team/${f.TEAM.id}/task`]: {
        body: { tasks: [{ ...f.TASK, due_date: String(Date.parse("2025-11-21T06:00:00Z")) }] },
      },
    });
    await h.command();
    expect(node(h, "row-0-tags")?.items?.[0]).toEqual({ label: "Today", tone: "warning" });
  });

  it("draws the tags as text for a client without badges", async () => {
    const h = createHarness({ badges: false });
    await h.command();
    expect(h.nodes().some((entry) => entry.kind === "badges")).toBe(false);
    expect(h.panel()).toContain("Overdue 2d · in progress · Urgent");
  });

  it("walks workspaces, spaces, lists, a list's tasks, a task and Back through each level", async () => {
    const h = start();
    await h.press("tab:browse");
    expect(h.panel()).toContain("Acme");
    expect(h.panel()).toContain("Side");
    await h.press("open:0");
    expect(h.panel()).toContain("Engineering");
    await h.press("open:0");
    expect(h.panel()).toContain("Launch plan");
    expect(h.panel()).toContain("Platform · 4 tasks");
    await h.press("open:1");
    expect(h.panel()).toContain("Sprint 12");
    expect(h.panelIds()).toContain("compose");
    await h.press("open:0");
    expect(h.panelIds()).toEqual(expect.arrayContaining(["status:0", "dues", "due", "compose"]));
    await h.press("back");
    expect(h.panelIds()).toContain("open:0");
    expect(h.panel()).toContain("Sprint 12");
    await h.press("back");
    expect(h.panel()).toContain("Platform · 4 tasks");
    await h.press("back");
    expect(h.panel()).toContain("Engineering");
    await h.press("back");
    expect(h.panel()).toContain("Acme");
    expect(h.panelIds()).not.toContain("back");
  });

  it("opens straight to the spaces when the account has one workspace", async () => {
    const h = start({ "GET /team": { body: { teams: [f.TEAM] } } });
    await h.press("tab:browse");
    expect(h.panel()).toContain("Engineering");
    expect(h.panel()).toContain("Marketing");
  });

  it("shows a task: Back, Open, status buttons with the current one marked, due buttons, description, checklist, subtasks and comments", async () => {
    const h = start();
    await h.command(f.TASK.id);
    expect(h.panelIds()).toEqual(
      expect.arrayContaining([
        "status:4",
        "due:0",
        "due:none",
        "due",
        "sub:0",
        "sub:1",
        "comment-0",
        "comment-1",
        "compose",
      ]),
    );
    expect(
      h.nodes().some((entry) => entry.nodeId.startsWith("client:open:https://app.clickup.com/")),
    ).toBe(true);
    expect(node(h, "status:1")?.label).toBe("● in progress");
    expect(node(h, "status:0")?.label).toBe("to do");
    expect(node(h, "sub:0")?.label).toBe("✓ Roll back the deploy");
    expect(node(h, "sub:1")?.label).toBe("○ Write the postmortem");
    expect(h.panel()).toContain("Check the dashboards first.");
    expect(h.panel()).toContain("☑ Roll back");
    expect(h.panel()).toContain("☐ Verify the graphs");
    // Oldest first: the comments come newest first from ClickUp.
    expect(node(h, "comment-0")?.label).toContain("Jarod · 11-21 09:02");
    expect(node(h, "comment-1")?.label).toContain("Ana L · 11-21 09:05");
    expect(node(h, "opened-badges")?.items?.[0]).toEqual({ label: "Overdue 2d", tone: "danger" });
    await h.press("sub:1");
    // A subtask the fake does not know is an error shown in the panel, not a crash.
    expect(h.panel()).toContain("HTTP 404: Task not found");
  });

  it("plain /clickup after a task shows the view again", async () => {
    const h = start();
    await h.command();
    await h.command(f.TASK.id);
    expect(h.panelIds()).toContain("due");
    await h.command();
    expect(h.panelIds()).toContain("tab:mine");
    expect(h.panelIds()).not.toContain("due");
    await h.command("workspaces");
    await h.command(f.TASK.id);
    await h.command();
    expect(node(h, "tab:browse")?.label).toBe("● Workspaces");
  });

  it("opens by row number and by list id", async () => {
    const h = start();
    await h.command();
    await status(h, "#2");
    expect(h.panel()).toContain("Write the launch notes");
    await h.command();
    expect(await status(h, `list ${f.LAUNCH.id}`)).toBe("shown");
    expect(h.panel()).toContain("Review the pricing page");
    expect(await status(h, "#9")).toMatch(/not in the list/u);
  });

  it("pages with Next and Prev by page number, and says which page", async () => {
    const h = start({
      [`GET /team/${f.TEAM.id}/task`]: ({ query }) => ({
        body:
          query.get("page") === "1"
            ? { tasks: [f.LATER], last_page: true }
            : { tasks: [f.TASK], last_page: false },
      }),
    });
    await h.command();
    expect(node(h, "pages")?.label).toBe("Page 1");
    expect(h.panelIds()).toContain("next");
    expect(h.panelIds()).not.toContain("prev");
    await h.press("next");
    expect(h.calls(`GET /team/${f.TEAM.id}/task`)[1]?.query.get("page")).toBe("1");
    expect(h.panel()).toContain("Review the pricing page");
    expect(node(h, "pages")?.label).toBe("Page 2");
    expect(h.panelIds()).toContain("prev");
    expect(h.panelIds()).not.toContain("next");
    await h.press("prev");
    expect(h.calls(`GET /team/${f.TEAM.id}/task`)[2]?.query.get("page")).toBe("0");
    expect(h.panel()).toContain("Fix the checkout 5xx alert");
  });

  it("says when there is nothing, and when the host cut the answer", async () => {
    const h = start({ [`GET /team/${f.TEAM.id}/task`]: { body: { tasks: [], last_page: true } } });
    await h.command();
    expect(h.panel()).toContain("Nothing assigned to you.");
    const cut = start({
      [`GET /team/${f.TEAM.id}/task`]: {
        body: '{"tasks":[{"id":"a1","name":"A"},{"id":"b2","na',
        truncated: true,
      },
    });
    await cut.command();
    expect(cut.panel()).toContain("size cap");
    expect(cut.panelIds()).toContain("open:0");
    expect(cut.panelIds()).not.toContain("open:1");
    // The cut answer lost last_page, so Next stays on offer.
    expect(cut.panelIds()).toContain("next");
  });

  it("stays inside what the host takes however many tasks come back", async () => {
    const many = Array.from({ length: 100 }, (_, at) => ({
      ...f.TASK,
      id: `86zz${at}`,
      name: `${"long name ".repeat(40)}${at}`,
    }));
    const h = start(
      { [`GET /team/${f.TEAM.id}/task`]: { body: { tasks: many, last_page: true } } },
      { ...SETTINGS, panelRows: 30 },
    );
    await h.command();
    expect(h.nodes().length).toBeLessThanOrEqual(128);
  });

  it("asks for the account once and for the workspace once", async () => {
    const h = start();
    await h.command();
    await h.press("refresh");
    expect(h.calls("GET /user")).toHaveLength(1);
    expect(h.calls("GET /team")).toHaveLength(1);
    const named = createHarness({ settings: { ...SETTINGS, team: "9002" } });
    await named.command();
    expect(named.calls("GET /team")).toHaveLength(0);
    expect(named.calls("GET /team/9002/task")).toHaveLength(1);
  });

  it("Refresh reads the shown view again", async () => {
    const h = start();
    await h.command();
    await h.press("refresh");
    expect(h.calls(`GET /team/${f.TEAM.id}/task`)).toHaveLength(2);
  });
});
