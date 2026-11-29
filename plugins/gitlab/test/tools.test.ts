import { describe, expect, it } from "vitest";
import { Gitlab, type HttpResponse } from "../src/api.ts";
import { DIFFS, ISSUE, MR, NOTES, PROJECTS } from "./fixtures.ts";
import { createHarness, P, SETTINGS, type Harness, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, settings: Record<string, unknown> = {}) =>
  createHarness({ settings: { ...SETTINGS, ...settings }, routes });
interface Result {
  type: string;
  project: string;
  summary: string;
  meta: { key: string; value: string }[];
  columns: string[];
  rows: string[][];
  text: string;
  truncated: boolean;
  notes: string[];
}
const read = async (h: Harness, input: unknown) =>
  (await h.invoke("gitlab_read", input)) as unknown as Result;
const mine = { project: "acme/web" };
const meta = (found: Result, key: string) => found.meta.find((entry) => entry.key === key)?.value;

describe("gitlab_read lists", () => {
  it("lists merge requests with their pipeline, newest change first, asking for one row more than shown", async () => {
    const h = start();
    const found = await read(h, { kind: "merge_request", ...mine, limit: 5 });
    expect(found.columns).toEqual(["Number", "Title", "State", "Author", "Pipeline", "Updated"]);
    expect(found.rows).toEqual([
      ["!12", "Add the login page", "opened", "ana", "failed", "2025-11-21"],
      ["!13", "Draft: rework the header", "opened", "ana", "–", "2025-11-18"],
    ]);
    expect(found.summary).toBe("2 merge requests (opened) in acme/web");
    const [asked] = h.calls(`GET ${P}/merge_requests`);
    expect(asked?.query.get("per_page")).toBe("6");
    expect(asked?.query.get("state")).toBe("opened");
    expect(asked?.query.get("order_by")).toBe("updated_at");
  });

  it("filters by state, lists issues with labels and pipelines with their ref", async () => {
    const h = start();
    expect((await read(h, { kind: "merge_request", ...mine, state: "merged" })).rows[0]?.[0]).toBe(
      "!9",
    );
    const issues = await read(h, { kind: "issue", ...mine, state: "closed" });
    expect(issues.rows).toEqual([["#6", "Old typo", "closed", "jarod", "", "2025-11-20"]]);
    const pipelines = await read(h, { kind: "pipeline", ...mine, status: "failed" });
    expect(pipelines.columns).toEqual(["Id", "Status", "Ref", "Commit", "Created"]);
    expect(pipelines.rows).toEqual([["9001", "failed", "feature/login", "01234567", "2025-11-20"]]);
    expect(h.calls(`GET ${P}/pipelines`)[0]?.query.get("status")).toBe("failed");
  });

  it("says more exist when GitLab returned more than the limit", async () => {
    const h = start({
      [`GET ${P}/issues`]: { body: [ISSUE, { ...ISSUE, iid: 8 }, { ...ISSUE, iid: 9 }] },
    });
    const found = await read(h, { kind: "issue", ...mine, limit: 2 });
    expect(found.rows).toHaveLength(2);
    expect(found.notes[0]).toMatch(/More exist/u);
  });

  it("drops the half-read last row of a response the host cut, and says so", async () => {
    const whole = JSON.stringify([MR, { ...MR, iid: 20 }]);
    const h = start({
      [`GET ${P}/merge_requests`]: { body: whole.slice(0, whole.length - 200), truncated: true },
    });
    const found = await read(h, { kind: "merge_request", ...mine });
    expect(found.truncated).toBe(true);
    expect(found.rows.map((row) => row[0])).toEqual(["!12"]);
  });
});

describe("gitlab_read of one merge request, issue or pipeline", () => {
  it("shows a merge request: branches, files, line counts from the diffs, pipeline, description and comments", async () => {
    const h = start();
    const found = await read(h, { kind: "merge_request", ...mine, number: 12 });
    expect(found.summary).toBe("!12 Add the login page (opened)");
    expect(meta(found, "Branches")).toBe("feature/login → main");
    expect(meta(found, "Files changed")).toBe("3");
    expect(meta(found, "Lines")).toBe("+6 −3");
    expect(meta(found, "Pipeline")).toBe("#9001 failed");
    expect(meta(found, "Conflicts")).toBe("no");
    expect(found.columns).toEqual(["File", "Added", "Removed"]);
    expect(found.rows).toEqual([
      ["src/login.ts", "3", "1"],
      ["src/form.ts", "1", "0"],
      ["README.md", "2", "2"],
    ]);
    expect(found.text).toContain("Adds /login.");
    // System notes ("added 1 commit") are not comments; the comments read oldest first.
    expect(found.text).toContain(
      "Comments (latest 2 of 3):\n— jarod 2025-11-20: Please add a test\n— jarod 2025-11-21: Looks good to me",
    );
    expect(found.text).not.toContain("added 1 commit");
    expect(found.truncated).toBe(false);
  });

  it("marks the line counts partial when more files exist than were summed", async () => {
    const files = Array.from({ length: 40 }, (_, at) => ({ ...DIFFS[1], new_path: `f${at}.ts` }));
    const found = await read(start({ [`GET ${P}/merge_requests/12/diffs`]: { body: files } }), {
      kind: "merge_request",
      ...mine,
      number: 12,
    });
    expect(meta(found, "Lines")).toBe("+30 −0 (partial)");
    expect(found.notes.join(" ")).toMatch(/first files only/u);
    expect(found.truncated).toBe(true);
  });

  it("shows an issue without merge-request fields", async () => {
    const found = await read(start(), { kind: "issue", ...mine, number: 7 });
    expect(found.type).toBe("gitlab.issue");
    expect(found.meta.map((entry) => entry.key)).toEqual([
      "State",
      "Author",
      "Labels",
      "Updated",
      "Link",
    ]);
    expect(found.text).toContain("Safari 17 shows a blank page.");
    expect(found.rows).toEqual([]);
  });

  it("shows a pipeline with its jobs and who started it", async () => {
    const found = await read(start(), { kind: "pipeline", ...mine, number: 9001 });
    expect(found.summary).toBe("Pipeline 9001 failed on feature/login: 4 jobs, 2 failed");
    expect(meta(found, "Started by")).toBe("ana");
    expect(meta(found, "Duration")).toBe("312 s");
    expect(found.rows).toEqual([
      ["77001", "lint", "test", "success"],
      ["77002", "rspec", "test", "failed"],
      ["77003", "slow-e2e", "test", "failed (allowed)"],
      ["77004", "deploy", "deploy", "manual"],
    ]);
  });

  it("asks for the comments only up to the setting, and not at all when it is 0", async () => {
    const h = start({}, { comments: 0 });
    const found = await read(h, { kind: "issue", ...mine, number: 7 });
    expect(found.text).not.toContain("Comments");
    expect(h.calls(`GET ${P}/issues/7/notes`)).toHaveLength(0);
  });

  it("reports GitLab's refusals in words, with what to do", async () => {
    const h = start({
      [`GET ${P}/merge_requests/12`]: { status: 404, body: { message: "404 Not found" } },
      [`GET ${P}/issues/7`]: { status: 401, body: { message: "401 Unauthorized" } },
      [`GET ${P}/pipelines/9001`]: { status: 403, body: { error: "insufficient_scope" } },
    });
    await expect(read(h, { kind: "merge_request", ...mine, number: 12 })).rejects.toThrow(
      /404 Not found: Not found, or the token cannot see it/u,
    );
    await expect(read(h, { kind: "issue", ...mine, number: 7 })).rejects.toThrow(/Bearer scheme/u);
    await expect(read(h, { kind: "pipeline", ...mine, number: 9001 })).rejects.toThrow(
      /insufficient_scope: The token may not do this/u,
    );
  });

  it("refuses a body the host withheld, naming why", async () => {
    const h = start({
      [`GET ${P}/issues`]: { body: "", withheld: "credential-bearing response withheld" },
    });
    await expect(read(h, { kind: "issue", ...mine })).rejects.toThrow(
      /withheld the response body/u,
    );
  });

  it("rejects what is not a valid call before any request", async () => {
    const h = start();
    await expect(read(h, { kind: "branch", ...mine })).rejects.toThrow(/kind is/u);
    await expect(read(h, { kind: "issue", project: "nope" })).rejects.toThrow(
      /not a project path/u,
    );
    await expect(read(h, { kind: "issue", ...mine, state: "bogus" })).rejects.toThrow(
      /state is one of/u,
    );
    await expect(read(h, { kind: "issue", ...mine, number: 0 })).rejects.toThrow(/positive/u);
    await expect(read(h, { kind: "issue", ...mine, limit: 31 })).rejects.toThrow(/at most 30/u);
    expect(h.sent).toHaveLength(0);
  });

  it("names no project when there is none to use", async () => {
    await expect(read(start(), { kind: "issue" })).rejects.toThrow(/No project/u);
  });

  it("uses the package's project setting, and an explicit one over it", async () => {
    const h = start(
      {
        "GET /projects": ({ query }) => ({
          body:
            query.get("search") === "other/place"
              ? [{ id: 5, path_with_namespace: "other/place" }]
              : PROJECTS,
        }),
        "GET /projects/5/issues": { body: [] },
      },
      { project: "acme/web" },
    );
    await read(h, { kind: "issue" });
    expect(h.calls(`GET ${P}/issues`)).toHaveLength(1);
    await read(h, { kind: "issue", project: "other/place" });
    expect(h.calls("GET /projects/5/issues")).toHaveLength(1);
  });

  it("looks a project path up once for its id, matching the path exactly, and uses the id from then on", async () => {
    const h = start();
    await read(h, { kind: "issue", ...mine });
    await read(h, { kind: "pipeline", ...mine });
    await read(h, { kind: "merge_request", ...mine, number: 12 });
    const lookups = h.calls("GET /projects");
    expect(lookups).toHaveLength(1);
    expect(lookups[0]?.query.get("search")).toBe("acme/web");
    expect(lookups[0]?.query.get("search_namespaces")).toBe("true");
    // The decoys with a similar path were not taken; the exact one (id 4242) was.
    expect(
      h.sent.every(
        (entry) => entry.call === "GET /projects" || entry.url.includes("/projects/4242/"),
      ),
    ).toBe(true);
  });

  it("asks once even when a merge request's reads run together", async () => {
    const h = start();
    await read(h, { kind: "merge_request", ...mine, number: 12 });
    expect(h.calls("GET /projects")).toHaveLength(1);
  });

  it("finds a project in a subgroup by its full path, and takes a numeric id without a lookup", async () => {
    const h = start({
      "GET /projects": { body: [{ id: 77, path_with_namespace: "acme/team/web" }] },
      "GET /projects/77/issues": { body: [] },
      "GET /projects/4242/issues": { body: [ISSUE] },
    });
    await read(h, { kind: "issue", project: "acme/team/web" });
    expect(h.calls("GET /projects/77/issues")).toHaveLength(1);
    const found = await read(h, { kind: "issue", project: "4242" });
    expect(found.project).toBe("4242");
    expect(h.calls("GET /projects")).toHaveLength(1);
  });

  it("says so when no visible project has that path, and asks again next time", async () => {
    const h = start({ "GET /projects": { body: [] } });
    await expect(read(h, { kind: "issue", ...mine })).rejects.toThrow(
      /No project “acme\/web” that the token can see/u,
    );
    await expect(read(h, { kind: "issue", ...mine })).rejects.toThrow(/No project/u);
    expect(h.calls("GET /projects")).toHaveLength(2);
  });

  it("never puts an encoded slash in a request path: the host refuses those", async () => {
    const h = start();
    await read(h, { kind: "merge_request", ...mine, number: 12 });
    await read(h, { kind: "issue", project: "4242" });
    expect(h.sent.length).toBeGreaterThan(3);
    expect(h.sent.every((entry) => !/%2f|%5c/iu.test(new URL(entry.url).pathname))).toBe(true);
  });

  it("never sets an Authorization header: the destination's credential is the host's", async () => {
    const h = start();
    await read(h, { kind: "issue", ...mine });
    expect(Object.keys(h.sent[0]?.headers ?? {}).toSorted()).toEqual(["Accept", "User-Agent"]);
  });
});

const answer = (status: number, body: string, truncated = false): HttpResponse => ({
  status,
  body,
  truncated,
});
describe("the client", () => {
  it("keeps a failed write's outcome unknown on a server error, and a read's none", async () => {
    const api = new Gitlab(async () => answer(502, "<html>bad gateway</html>"));
    await expect(api.comment("1", "issue", 1, "hi")).rejects.toMatchObject({
      effects: "unknown",
    });
    await expect(api.item("1", "issue", 1)).rejects.toMatchObject({ effects: "none" });
  });
  it("treats a 4xx on a write as not delivered", async () => {
    const api = new Gitlab(async () => answer(403, '{"message":"403 Forbidden"}'));
    await expect(api.comment("1", "issue", 1, "hi")).rejects.toMatchObject({ effects: "none" });
  });
  it("accepts an empty answer to a write the server accepted", async () => {
    const api = new Gitlab(async () => answer(201, "", true));
    await expect(api.retry("1", 5)).resolves.toBeUndefined();
  });
  it("reads a note list through the fixtures' shapes", async () => {
    const api = new Gitlab(async () => answer(200, JSON.stringify(NOTES)));
    expect((await api.notes("1", "merge_request", 1, 5)).items.map((entry) => entry.body)).toEqual([
      "Please add a test",
      "Looks good to me",
    ]);
  });
});
