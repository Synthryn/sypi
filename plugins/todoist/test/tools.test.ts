import { describe, expect, it } from "vitest";
import * as f from "./fixtures.ts";
import { createHarness, ID, SETTINGS, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}) => createHarness({ routes });
interface Out {
  type: string;
  summary: string;
  meta: { key: string; value: string }[];
  columns: string[];
  rows: string[][];
  text: string;
  truncated: boolean;
  next_offset: string;
  notes: string[];
}
const read = async (h: ReturnType<typeof start>, input: unknown) =>
  (await h.invoke("todoist_read", input)) as unknown as Out;

describe("todoist_read", () => {
  it("lists Today: overdue first, the id column, the due date as it reads today, p1 to p3 and the project", async () => {
    const h = start();
    const out = await read(h, { kind: "today" });
    expect(out.type).toBe("todoist.tasks");
    expect(out.summary).toBe("2 tasks (today and overdue)");
    expect(out.columns).toEqual(["Id", "Task", "Due", "Priority", "Project", "Labels"]);
    expect(out.rows[0]).toEqual([
      ID,
      "Fix the checkout 5xx alert",
      "Overdue 2d",
      "p1",
      "Work",
      "@urgent",
    ]);
    expect(out.rows[1]).toEqual([
      f.TODAY.id,
      "Write the launch notes",
      "Today 17:00",
      "p2",
      "Work",
      "@calls",
    ]);
    expect(h.calls("GET /tasks")[0]?.query.get("filter")).toBe("today | overdue");
    expect(h.calls("GET /tasks")[0]?.headers["Accept"]).toBe("application/json");
    expect(h.calls("GET /tasks")[0]?.destination).toBe("todoist-get");
  });

  it("lists Upcoming for the number of days in the settings", async () => {
    const h = start();
    const out = await read(h, { kind: "upcoming" });
    expect(out.summary).toBe("1 task (next 7 days)");
    expect(out.rows[0]?.[2]).toBe("Nov 25 repeats");
    expect(h.calls("GET /tasks")[0]?.query.get("filter")).toBe("next 7 days");
    const three = createHarness({ settings: { ...SETTINGS, upcomingDays: 3 } });
    await three.invoke("todoist_read", { kind: "upcoming" });
    expect(three.calls("GET /tasks")[0]?.query.get("filter")).toBe("next 3 days");
  });

  it("lists projects, labels, a project's tasks and a label's tasks", async () => {
    const h = start();
    const projects = await read(h, { kind: "projects" });
    expect(projects.rows).toEqual([
      [f.INBOX.id, "Inbox", "grey", "no"],
      [f.WORK.id, "Work", "berry_red", "yes"],
    ]);
    const labels = await read(h, { kind: "labels" });
    expect(labels.rows[1]).toEqual([f.CALLS.id, "calls", "blue"]);
    const inProject = await read(h, { kind: "project_tasks", id: f.WORK.id });
    expect(inProject.summary).toBe("2 tasks (Work)");
    expect(h.calls("GET /tasks").at(-1)?.query.get("project_id")).toBe(f.WORK.id);
    const tagged = await read(h, { kind: "label_tasks", label: "Urgent" });
    expect(tagged.summary).toBe("1 task (@urgent)");
    expect(h.calls("GET /tasks").at(-1)?.query.get("label")).toBe("urgent");
  });

  it("pages by offset: next_offset out, offset in, without asking for more than the page", async () => {
    const h = start();
    const first = await read(h, { kind: "today", limit: 1 });
    expect(first.rows).toHaveLength(1);
    expect(first.next_offset).toBe("1");
    expect(first.notes[0]).toMatch(/next_offset/u);
    const second = await read(h, { kind: "today", limit: 1, offset: first.next_offset });
    expect(second.rows[0]?.[0]).toBe(f.TODAY.id);
    expect(second.next_offset).toBe("");
  });

  it("reads one task: facts, description and the comments, in order", async () => {
    const h = start();
    const out = await read(h, { kind: "task", id: ID });
    expect(out.type).toBe("todoist.task");
    expect(out.summary).toBe("Fix the checkout 5xx alert (p1)");
    expect(out.meta).toContainEqual({ key: "Due", value: "2025-11-19 (Overdue 2d)" });
    expect(out.meta).toContainEqual({ key: "Project", value: "Work" });
    expect(out.meta).toContainEqual({ key: "Priority", value: "p1" });
    expect(out.text).toContain("Check the dashboards first.");
    expect(out.text).toContain("— 2025-11-21 09:05: Rolling back the 14:02 deploy.");
    expect(h.calls("GET /comments")[0]?.query.get("task_id")).toBe(ID);
    expect(h.panel()).toContain("Fix the checkout 5xx alert");
    await read(h, { kind: "task", id: f.TODAY.id });
    expect(h.calls("GET /comments")).toHaveLength(1);
  });

  it("refuses a missing or malformed argument before any request", async () => {
    const h = start();
    await expect(read(h, { kind: "task" })).rejects.toThrow(/id is required/u);
    await expect(read(h, { kind: "task", id: "a b" })).rejects.toThrow(/id is required/u);
    await expect(read(h, { kind: "label_tasks" })).rejects.toThrow(/label is required/u);
    await expect(read(h, { kind: "teams" })).rejects.toThrow(/kind is one of/u);
    await expect(read(h, { kind: "today", limit: 26 })).rejects.toThrow(/at most 25/u);
    await expect(read(h, { kind: "today", offset: "-1" })).rejects.toThrow(/offset/u);
    expect(h.sent).toHaveLength(0);
  });

  it("explains an error with Todoist's own words and a hint", async () => {
    const h = start({ "GET /tasks": { status: 401, body: "Unauthorized" } });
    await expect(read(h, { kind: "today" })).rejects.toThrow(
      /HTTP 401: Unauthorized: Todoist refused the token/u,
    );
    await expect(read(start(), { kind: "label_tasks", label: "nope" })).rejects.toThrow(
      /No label “nope”/u,
    );
  });

  it("drops a task the host cut in half and says so", async () => {
    const full = JSON.stringify([f.TASK, f.TODAY]);
    const h = start({
      "GET /tasks": { body: full.slice(0, full.indexOf('"Write') + 6), truncated: true },
    });
    const out = await read(h, { kind: "today" });
    expect(out.rows).toHaveLength(1);
    expect(out.truncated).toBe(true);
    expect(out.notes.join(" ")).toMatch(/size cap/u);
  });
});
