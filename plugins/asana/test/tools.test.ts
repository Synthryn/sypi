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
  (await h.invoke("asana_read", input)) as unknown as Out;

describe("asana_read", () => {
  it("lists my incomplete tasks with the id column and the due date as it reads today", async () => {
    const h = start();
    const out = await read(h, { kind: "tasks" });
    expect(out.type).toBe("asana.tasks");
    expect(out.summary).toBe("4 tasks (assigned to me, incomplete)");
    expect(out.columns).toEqual(["Id", "Name", "Due", "Done", "Project", "Assignee"]);
    expect(out.rows[0]).toEqual([
      ID,
      "Fix the checkout 5xx alert",
      "Overdue 2d",
      "no",
      "Payments",
      "Jarod",
    ]);
    expect(out.rows[1]?.[2]).toBe("Today");
    expect(out.rows[3]?.slice(2, 5)).toEqual(["–", "no", "–"]);
    const call = h.calls("GET /tasks")[0];
    expect(call?.query.get("assignee")).toBe("me");
    expect(call?.query.get("workspace")).toBe(f.WORKSPACE.gid);
    expect(call?.query.get("completed_since")).toBe("now");
    expect(call?.query.get("limit")).toBe("10");
    expect(call?.query.get("opt_fields")).toContain("due_on");
    expect(call?.headers["Accept"]).toBe("application/json");
  });

  it("asks the account for its workspace once, and not at all when the settings name one", async () => {
    const h = start();
    await read(h, { kind: "tasks" });
    await read(h, { kind: "projects" });
    expect(h.calls("GET /users/me")).toHaveLength(1);
    const named = createHarness({
      settings: { ...SETTINGS, workspace: "1000000000000002" },
    });
    await named.invoke("asana_read", { kind: "tasks" });
    expect(named.calls("GET /users/me")).toHaveLength(0);
    expect(named.calls("GET /tasks")[0]?.query.get("workspace")).toBe("1000000000000002");
  });

  it("pages with offset tokens: next_offset out, offset in", async () => {
    const h = start({
      "GET /tasks": ({ query }) => ({
        body: {
          data: [f.TASK],
          ...(query.get("offset")
            ? {}
            : { next_page: { offset: "eyJ0eXAi.abc-_=", path: "", uri: "" } }),
        },
      }),
    });
    const first = await read(h, { kind: "tasks", limit: 1 });
    expect(first.next_offset).toBe("eyJ0eXAi.abc-_=");
    expect(first.notes[0]).toMatch(/next_offset/u);
    const second = await read(h, { kind: "tasks", limit: 1, offset: first.next_offset });
    expect(second.next_offset).toBe("");
    expect(h.calls("GET /tasks")[1]?.query.get("offset")).toBe("eyJ0eXAi.abc-_=");
    expect(h.calls("GET /tasks")[1]?.query.get("limit")).toBe("1");
  });

  it("refuses an offset that is not a token", async () => {
    const h = start();
    await expect(read(h, { kind: "tasks", offset: "a b&c" })).rejects.toThrow(/offset/u);
    expect(h.sent).toHaveLength(0);
  });

  it("lists projects and one project's tasks", async () => {
    const h = start();
    const projects = await read(h, { kind: "projects" });
    expect(projects.columns).toEqual(["Id", "Name", "Owner", "Colour"]);
    expect(projects.rows).toEqual([
      [f.PAYMENTS.gid, "Payments", "Ana L", "light-green"],
      [f.LAUNCH.gid, "Launch", "–", "dark-blue"],
    ]);
    expect(h.calls("GET /projects")[0]?.query.get("archived")).toBe("false");
    const tasks = await read(h, { kind: "project_tasks", id: f.LAUNCH.gid });
    expect(tasks.summary).toBe("2 tasks (Launch, incomplete)");
    expect(h.calls(`GET /projects/${f.LAUNCH.gid}/tasks`)[0]?.query.get("completed_since")).toBe(
      "now",
    );
  });

  it("reads one task: facts, notes, subtasks and only the comments, not the system stories", async () => {
    const h = start();
    const out = await read(h, { kind: "task", id: ID });
    expect(out.type).toBe("asana.task");
    expect(out.meta).toContainEqual({ key: "Due", value: "2025-11-19 (Overdue 2d)" });
    expect(out.meta).toContainEqual({ key: "Projects", value: "Payments" });
    expect(out.text).toContain("Check the dashboards first.");
    expect(out.text).toContain("— [x] Roll back the deploy (1200000000000011)");
    expect(out.text).toContain("— [ ] Write the postmortem (1200000000000012)");
    expect(out.text).toContain("— Jarod 2025-11-21 09:05: Rolling back the 14:02 deploy.");
    expect(out.text).not.toContain("assigned to Jarod");
    expect(h.panel()).toContain("Fix the checkout 5xx alert");
    expect(h.calls(`GET /tasks/${ID}`)[0]?.query.get("opt_fields")).toContain("notes");
  });

  it("refuses a missing or malformed id and an unknown kind before any request", async () => {
    const h = start();
    await expect(read(h, { kind: "task" })).rejects.toThrow(/id is required/u);
    await expect(read(h, { kind: "task", id: "abc" })).rejects.toThrow(/digits/u);
    await expect(read(h, { kind: "teams" })).rejects.toThrow(/kind is one of/u);
    await expect(read(h, { kind: "tasks", limit: 26 })).rejects.toThrow(/at most 25/u);
    expect(h.sent).toHaveLength(0);
  });

  it("explains an Asana error with its own message and a hint", async () => {
    const h = start({
      "GET /tasks": { status: 401, body: { errors: [{ message: "Not Authorized" }] } },
    });
    await expect(read(h, { kind: "tasks" })).rejects.toThrow(
      /HTTP 401: Not Authorized: Asana refused the token/u,
    );
  });

  it("drops a task the host cut in half and says so", async () => {
    const full = JSON.stringify({ data: [f.TASK, f.TODAY] });
    const h = start({
      "GET /tasks": { body: full.slice(0, full.indexOf('"Write') + 6), truncated: true },
    });
    const out = await read(h, { kind: "tasks" });
    expect(out.rows).toHaveLength(1);
    expect(out.truncated).toBe(true);
    expect(out.notes.join(" ")).toMatch(/size cap/u);
  });
});
