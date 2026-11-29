import { describe, expect, it } from "vitest";
import * as f from "./fixtures.ts";
import { createHarness, ID, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}) => createHarness({ routes });
interface Out {
  type: string;
  summary: string;
  meta: { key: string; value: string }[];
  columns: string[];
  rows: string[][];
  text: string;
  truncated: boolean;
  page: number;
  has_more: boolean;
  notes: string[];
}
const read = async (h: ReturnType<typeof start>, input: unknown) =>
  (await h.invoke("clickup_read", input)) as unknown as Out;
const MINE = `GET /team/${f.TEAM.id}/task`;

describe("clickup_read", () => {
  it("lists my open tasks with the id column, status, priority and the due date as it reads today", async () => {
    const h = start();
    const out = await read(h, { kind: "my_tasks" });
    expect(out.type).toBe("clickup.tasks");
    expect(out.summary).toBe("4 tasks (assigned to me, open, page 0)");
    expect(out.columns).toEqual(["Id", "Name", "Status", "Priority", "Due", "Assignees", "List"]);
    expect(out.rows[0]).toEqual([
      ID,
      "Fix the checkout 5xx alert",
      "in progress",
      "urgent",
      "2025-11-19 (Overdue 2d)",
      "Jarod",
      "Sprint 12",
    ]);
    expect(out.rows[1]?.[4]).toBe("2025-11-21 (Today)");
    expect(out.rows[3]?.slice(3, 5)).toEqual(["–", "–"]);
    const call = h.calls(MINE)[0];
    expect(call?.query.getAll("assignees[]")).toEqual(["183"]);
    expect(call?.query.get("include_closed")).toBe("false");
    expect(call?.query.get("page")).toBe("0");
    expect(call?.headers["Accept"]).toBe("application/json");
    expect(h.panel()).toContain("Fix the checkout 5xx alert");
  });

  it("pages by number: has_more out, page + 1 in", async () => {
    const h = start({
      [MINE]: ({ query }) => ({
        body: { tasks: [f.TASK], last_page: query.get("page") === "1" },
      }),
    });
    const first = await read(h, { kind: "my_tasks" });
    expect(first).toMatchObject({ page: 0, has_more: true });
    expect(first.notes[0]).toMatch(/page \+ 1/u);
    const second = await read(h, { kind: "my_tasks", page: 1 });
    expect(second).toMatchObject({ page: 1, has_more: false });
    expect(h.calls(MINE)[1]?.query.get("page")).toBe("1");
  });

  it("lists workspaces, a workspace's spaces and a space's lists with folders", async () => {
    const h = start();
    const teams = await read(h, { kind: "teams" });
    expect(teams.rows).toEqual([
      [f.TEAM.id, "Acme"],
      [f.TEAM2.id, "Side"],
    ]);
    const spaces = await read(h, { kind: "spaces" });
    expect(spaces.rows).toEqual([
      [f.SPACE.id, "Engineering"],
      [f.SPACE2.id, "Marketing"],
    ]);
    expect(h.calls(`GET /team/${f.TEAM.id}/space`)[0]?.query.get("archived")).toBe("false");
    const lists = await read(h, { kind: "lists", id: f.SPACE.id });
    expect(lists.columns).toEqual(["Id", "Name", "Folder", "Tasks"]);
    expect(lists.rows).toEqual([
      [f.LAUNCH.id, "Launch plan", "–", "2"],
      [f.SPRINT.id, "Sprint 12", "Platform", "4"],
      [f.BACKLOG.id, "Backlog", "Platform", "17"],
    ]);
  });

  it("reads one list's open tasks", async () => {
    const h = start();
    const out = await read(h, { kind: "tasks", id: f.LAUNCH.id });
    expect(out.summary).toBe("2 tasks (Launch plan, open, page 0)");
    expect(h.calls(`GET /list/${f.LAUNCH.id}/task`)[0]?.query.get("include_closed")).toBe("false");
  });

  it("reads one task: facts, the statuses it can take, description, subtasks, checklist and comments oldest first", async () => {
    const h = start();
    const out = await read(h, { kind: "task", id: ID });
    expect(out.type).toBe("clickup.task");
    expect(out.meta).toContainEqual({ key: "Due", value: "2025-11-19 (Overdue 2d)" });
    expect(out.meta).toContainEqual({
      key: "Statuses",
      value: "to do, in progress, in review, blocked, complete",
    });
    expect(out.meta).toContainEqual({ key: "List", value: `Sprint 12 (${f.SPRINT.id})` });
    expect(out.text).toContain("Check the dashboards first.");
    expect(out.text).toContain("— [complete] Roll back the deploy (86a1b2c11)");
    expect(out.text).toContain("— [ ] Verify the graphs");
    expect(out.text.indexOf("Looking at the dashboards.")).toBeLessThan(
      out.text.indexOf("Rolling back the 14:02 deploy."),
    );
    expect(h.panel()).toContain("Fix the checkout 5xx alert");
    expect(h.calls(`GET /task/${ID}`)[0]?.query.get("include_subtasks")).toBe("true");
  });

  it("refuses a missing or malformed id, an unknown kind and a bad page before any request", async () => {
    const h = start();
    await expect(read(h, { kind: "task" })).rejects.toThrow(/id is required/u);
    await expect(read(h, { kind: "task", id: "a b" })).rejects.toThrow(/id is required/u);
    await expect(read(h, { kind: "lists", id: "abc" })).rejects.toThrow(/space id/u);
    await expect(read(h, { kind: "projects" })).rejects.toThrow(/kind is one of/u);
    await expect(read(h, { kind: "my_tasks", page: -1 })).rejects.toThrow(/page/u);
    expect(h.sent).toHaveLength(0);
  });

  it("explains a ClickUp error with its own message and a hint", async () => {
    const h = start({
      [MINE]: { status: 401, body: { err: "Token invalid", ECODE: "OAUTH_025" } },
    });
    await expect(read(h, { kind: "my_tasks" })).rejects.toThrow(
      /HTTP 401: Token invalid: ClickUp refused the token/u,
    );
  });

  it("drops a task the host cut in half and says so", async () => {
    const full = JSON.stringify({ tasks: [f.TASK, f.TODAY], last_page: true });
    const h = start({
      [MINE]: { body: full.slice(0, full.indexOf("Write the launch") + 6), truncated: true },
    });
    const out = await read(h, { kind: "my_tasks" });
    expect(out.rows).toHaveLength(1);
    expect(out.truncated).toBe(true);
    expect(out.has_more).toBe(true);
    expect(out.notes.join(" ")).toMatch(/size cap/u);
  });
});
