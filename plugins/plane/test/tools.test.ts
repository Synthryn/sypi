import { afterEach, describe, expect, it } from "vitest";
import { createHarness, SETTINGS, type Route } from "./harness.ts";
import { SPACE } from "./fixtures.ts";

let harness: ReturnType<typeof createHarness> | undefined;
afterEach(() => harness?.cleanup());
const start = (settings: Record<string, unknown> = {}, routes: Record<string, Route> = {}) => {
  harness = createHarness({ settings: { ...SETTINGS, ...settings }, routes });
  return harness;
};
type Table = {
  rows: string[][];
  columns: string[];
  summary: string;
  count: number;
  notes: string[];
  truncated: boolean;
};
const table = async (h: ReturnType<typeof createHarness>, tool: string, input: unknown) =>
  (await h.invoke(tool, input)) as unknown as Table;
const cells = (rows: string[][], column: number) => rows.map((row) => row[column]);

/** Every page is empty and says another follows, until a cursor is given. */
const pages = (url: URL) => ({
  status: 200,
  body: url.searchParams.get("cursor")
    ? { results: [], next_page_results: false }
    : { results: [], next_page_results: true, next_cursor: "50:1:0" },
});

describe("reading", () => {
  it("lists projects and states from the documented list shapes", async () => {
    const h = start();
    const projects = await table(h, "plane.project.list", {});
    expect(projects.rows).toEqual([
      ["WEB", "Website", "Marketing site"],
      ["API", "Backend", "–"],
    ]);
    const states = await table(h, "plane.state.list", { project: "web" });
    expect(states.rows.map((row) => row.slice(0, 2))).toEqual([
      ["Backlog", "backlog"],
      ["Todo", "unstarted"],
      ["In Progress", "started"],
      ["Done", "completed"],
      ["Cancelled", "cancelled"],
    ]);
    expect(states.summary).toBe("5 states in WEB");
  });

  it("sends every read through the read destination with the API's own query parameters", async () => {
    const h = start();
    await table(h, "plane.item.list", { project: "WEB" });
    expect(
      h.sent.every((entry) => entry.method === "GET" && entry.destination === "tracker-read"),
    ).toBe(true);
    const list = h.gets().find((entry) => entry.url.pathname.endsWith("/work-items/"));
    expect(list?.url.searchParams.get("expand")).toBe("state,assignees,labels");
    expect(list?.url.searchParams.get("per_page")).toBe("50");
    expect(
      h.sent.some((entry) =>
        Object.keys(entry.headers).some((name) => /key|authorization/iu.test(name)),
      ),
    ).toBe(false);
  });

  it("filters work items by state, assignee, label and priority together", async () => {
    const h = start({ project: "WEB" });
    expect(cells((await table(h, "plane.item.list", {})).rows, 0)).toEqual([
      "WEB-1",
      "WEB-2",
      "WEB-3",
      "WEB-4",
      "WEB-5",
    ]);
    expect(cells((await table(h, "plane.item.list", { state: "In Progress" })).rows, 0)).toEqual([
      "WEB-1",
      "WEB-5",
    ]);
    expect(
      cells((await table(h, "plane.item.list", { state: "started", assignee: "me" })).rows, 0),
    ).toEqual(["WEB-1", "WEB-5"]);
    expect(cells((await table(h, "plane.item.list", { assignee: "ana" })).rows, 0)).toEqual([
      "WEB-4",
      "WEB-5",
    ]);
    expect(
      cells(
        (await table(h, "plane.item.list", { assignee: "ana@example.org", state: "backlog" })).rows,
        0,
      ),
    ).toEqual(["WEB-4"]);
    expect(cells((await table(h, "plane.item.list", { label: "ui" })).rows, 0)).toEqual(["WEB-2"]);
    expect(cells((await table(h, "plane.item.list", { priority: "high" })).rows, 0)).toEqual([
      "WEB-1",
    ]);
    expect((await table(h, "plane.item.list", { label: "bug", state: "Todo" })).rows).toEqual([]);
  });

  it("filters by cycle through the cycle's own item list", async () => {
    const h = start();
    const found = await table(h, "plane.item.list", { project: "WEB", cycle: "sprint 12" });
    expect(cells(found.rows, 0)).toEqual(["WEB-2"]);
    expect(found.summary).toContain("cycle=sprint 12");
    expect(
      h.gets().some((entry) => entry.url.pathname.endsWith("/cycles/cy-1/cycle-issues/")),
    ).toBe(true);
  });

  it("says which cycles exist when the name is wrong, and wants one project for a cycle", async () => {
    const h = start();
    await expect(
      h.invoke("plane.item.list", { project: "WEB", cycle: "Sprint 99" }),
    ).rejects.toThrow(/No cycle “Sprint 99”.*Sprint 12/u);
    await expect(h.invoke("plane.item.list", { cycle: "Sprint 12" })).rejects.toThrow(
      /needs one project/u,
    );
  });

  it("lists everything the key can see when no project is named or configured, and notes the scan cap", async () => {
    const h = start({ panelProjects: 1 });
    const found = await table(h, "plane.item.list", {});
    expect(cells(found.rows, 0)).toEqual(["WEB-1", "WEB-2", "WEB-3", "WEB-4", "WEB-5"]);
    expect(found.notes.join(" ")).toContain("Only the first 1 of 2 projects");
    const wide = await table(start({ panelProjects: 5 }), "plane.item.list", { limit: 20 });
    expect(cells(wide.rows, 0)).toContain("API-1");
  });

  it("resolves a project by identifier, name or a lone project, and says which exist otherwise", async () => {
    const h = start();
    expect((await table(h, "plane.cycle.list", { project: "Website" })).summary).toBe(
      "1 cycle in WEB",
    );
    await expect(h.invoke("plane.cycle.list", { project: "nope" })).rejects.toThrow(
      /No project “nope”. Projects: WEB \(Website\), API \(Backend\)/u,
    );
    await expect(h.invoke("plane.module.list", {})).rejects.toThrow(/Name the project.*WEB, API/u);
    const cycles = await table(h, "plane.cycle.list", { project: "WEB", view: "current" });
    expect(cycles.rows).toEqual([["Sprint 12", "current", "2026-11-17", "2026-11-30"]]);
    expect(h.gets().at(-1)?.url.searchParams.get("cycle_view")).toBe("current");
    expect((await table(h, "plane.module.list", { project: "WEB" })).rows).toEqual([
      ["Redesign", "in_progress", "2026-11-01", "2026-12-31"],
    ]);
  });

  it("searches by title and names each hit by its identifier", async () => {
    const h = start();
    const found = await table(h, "plane.item.search", { query: "header" });
    expect(found.rows).toEqual([["WEB-1", "Fix the header"]]);
    expect(h.gets().at(-1)?.url.searchParams.get("search")).toBe("header");
    await table(h, "plane.item.search", { query: "header", project: "web", limit: 3 });
    expect(h.gets().at(-1)?.url.searchParams.get("project_id")).toBe("p-web");
    expect(h.gets().at(-1)?.url.searchParams.get("limit")).toBe("3");
  });

  it("views an item with its fields, description and newest comments", async () => {
    const h = start();
    const view = (await h.invoke("plane.item.view", { identifier: "web-1" })) as unknown as {
      identifier: string;
      url: string;
      text: string;
      meta: { key: string; value: string }[];
      rows: string[][];
    };
    expect(view.identifier).toBe("WEB-1");
    expect(view.url).toBe("http://plane.test/acme/browse/WEB-1/");
    expect(view.text).toContain("The header jumps on scroll.");
    expect(Object.fromEntries(view.meta.map((m) => [m.key, m.value]))).toMatchObject({
      State: "In Progress",
      Priority: "high",
      Assignees: "jarod",
      Labels: "bug",
      "Target date": "2026-12-01",
    });
    expect(view.rows.map((row) => [row[0], row[2]])).toEqual([
      ["ana", "Reproduced on Safari."],
      ["jarod", "Looking into it."],
    ]);
    expect(h.panel()).toContain("WEB-1 Fix the header");
    expect(h.panel()).toContain("→ Done");
  });

  it("completes a relation Plane returned only as ids from the project's own lists", async () => {
    const bare = {
      id: "i-1",
      name: "Fix the header",
      sequence_id: 1,
      project: "p-web",
      priority: "low",
      state: "s-doing",
      assignees: ["u-me"],
      labels: ["l-bug"],
    };
    const h = start({}, { [`GET ${SPACE}/work-items/WEB-1/`]: { status: 200, body: bare } });
    const view = (await h.invoke("plane.item.view", { identifier: "WEB-1" })) as unknown as {
      meta: { key: string; value: string }[];
    };
    expect(Object.fromEntries(view.meta.map((m) => [m.key, m.value]))).toMatchObject({
      State: "In Progress",
      Assignees: "jarod",
      Labels: "bug",
    });
  });

  it("keeps what a cut-off response still holds and says it was cut", async () => {
    const whole = JSON.stringify({
      results: [
        { id: "p-web", identifier: "WEB", name: "Website" },
        { id: "p-api", identifier: "API", name: "Backend" },
      ],
      next_page_results: false,
    });
    const cut = whole.slice(0, whole.indexOf('"p-api"') - 8);
    const h = start(
      {},
      { [`GET ${SPACE}/projects/`]: { status: 200, body: cut, truncated: true } },
    );
    const projects = await table(h, "plane.project.list", {});
    expect(projects.rows.map((row) => row[0])).toEqual(["WEB"]);
  });

  it("reports Plane's refusals in words and what to do about them", async () => {
    const h = start(
      {},
      {
        [`GET ${SPACE}/projects/`]: { status: 401, body: { detail: "Given API key is not valid" } },
      },
    );
    await expect(h.invoke("plane.project.list", {})).rejects.toThrow(
      /HTTP 401: Given API key is not valid: Plane refused the request as unauthenticated/u,
    );
    const limited = start({}, { [`GET ${SPACE}/projects/`]: { status: 429, body: "" } });
    await expect(limited.invoke("plane.project.list", {})).rejects.toThrow(/rate limit/u);
  });

  it("refuses a body the host withheld, and a missing item", async () => {
    const h = start(
      {},
      {
        [`GET ${SPACE}/projects/`]: {
          status: 200,
          body: "",
          withheld: "credential-bearing response withheld",
        },
      },
    );
    await expect(h.invoke("plane.project.list", {})).rejects.toThrow(/withheld the response body/u);
    const missing = start(
      {},
      { [`GET ${SPACE}/work-items/WEB-77/`]: { status: 404, body: { error: "Issue not found" } } },
    );
    await expect(missing.invoke("plane.item.view", { identifier: "WEB-77" })).rejects.toThrow(
      /HTTP 404: Issue not found/u,
    );
  });

  it("is not usable until Plane is connected, and says how to connect", async () => {
    const h = createHarness({ settings: null });
    await expect(h.invoke("plane.project.list", {})).rejects.toThrow(/Connect a work tracker/u);
    expect(h.sent).toEqual([]);
  });
});

describe("what settings change", () => {
  it("limit sets how many rows a list returns when the call gives none", async () => {
    const few = await table(start({ project: "WEB", limit: 2 }), "plane.item.list", {});
    expect(few.rows).toHaveLength(2);
    expect(
      (await table(start({ project: "WEB", limit: 4 }), "plane.item.list", {})).rows,
    ).toHaveLength(4);
    expect(
      (await table(start({ project: "WEB", limit: 4 }), "plane.item.list", { limit: 1 })).rows,
    ).toHaveLength(1);
  });

  it("project is where a call without one looks", async () => {
    expect(cells((await table(start({ project: "API" }), "plane.item.list", {})).rows, 0)).toEqual([
      "API-1",
    ]);
  });

  it("perPage and scanPages bound how far a filtered list scans", async () => {
    const route = {
      [`GET ${SPACE}/projects/p-web/work-items/`]: pages as Route,
    };
    const one = start({ project: "WEB", scanPages: 1, perPage: 25 }, route);
    const found = await table(one, "plane.item.list", { state: "Todo" });
    expect(found.rows).toEqual([]);
    expect(one.gets().filter((entry) => entry.url.pathname.endsWith("/work-items/"))).toHaveLength(
      1,
    );
    expect(
      one
        .gets()
        .find((entry) => entry.url.pathname.endsWith("/work-items/"))
        ?.url.searchParams.get("per_page"),
    ).toBe("25");
    expect(found.notes.join(" ")).toContain("only the latest 25 items were scanned");
    const three = start({ project: "WEB", scanPages: 3 }, route);
    await table(three, "plane.item.list", { state: "Todo" });
    expect(
      three.gets().filter((entry) => entry.url.pathname.endsWith("/work-items/")).length,
    ).toBeGreaterThan(1);
  });

  it("commentsShown and descriptionChars bound what a view returns", async () => {
    const view = async (settings: Record<string, unknown>) =>
      (await start(settings).invoke("plane.item.view", { identifier: "WEB-1" })) as unknown as {
        text: string;
        rows: string[][];
        notes: string[];
      };
    expect((await view({ commentsShown: 1 })).rows).toHaveLength(1);
    expect((await view({ commentsShown: 0 })).rows).toHaveLength(0);
    expect((await view({ descriptionChars: 100 })).text).toContain("See the screenshot");
    expect((await view({ descriptionChars: 100 })).text.length).toBeGreaterThan(30);
    const short = (await view({ descriptionChars: 100 })).text;
    expect(short.length).toBeLessThanOrEqual(100);
  });
});
