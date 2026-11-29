import { describe, expect, it } from "vitest";
import { Bitbucket, type HttpResponse } from "../src/api.ts";
import { COMMENTS, DIFFSTAT, ENCODED, FAILED, page, PR } from "./fixtures.ts";
import { createHarness, ENDPOINT, P, SETTINGS, type Harness, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, settings: Record<string, unknown> = {}) =>
  createHarness({ settings: { ...SETTINGS, ...settings }, routes });
interface Result {
  type: string;
  repo: string;
  summary: string;
  meta: { key: string; value: string }[];
  columns: string[];
  rows: string[][];
  text: string;
  truncated: boolean;
  next: string;
  notes: string[];
}
const read = async (h: Harness, input: unknown) =>
  (await h.invoke("bitbucket_read", input)) as unknown as Result;
const mine = { repo: "acme/web" };
const meta = (found: Result, key: string) => found.meta.find((entry) => entry.key === key)?.value;
const PRS = `${P}/pullrequests`;
const error = (message: string) => ({ type: "error", error: { message } });

describe("bitbucket_read lists", () => {
  it("lists repositories of the workspace, newest change first", async () => {
    const h = start();
    const found = await read(h, { kind: "repository", workspace: "acme", limit: 5 });
    expect(found.columns).toEqual(["Repository", "Access", "Language", "Branch", "Updated"]);
    expect(found.rows).toEqual([
      ["acme/web", "private", "typescript", "main", "2025-11-21"],
      ["acme/docs", "public", "", "master", "2025-11-10"],
    ]);
    const [asked] = h.calls("GET /repositories/acme");
    expect(asked?.query.get("pagelen")).toBe("5");
    expect(asked?.query.get("sort")).toBe("-updated_on");
  });

  it("takes the workspace from the repository, else from the setting", async () => {
    const h = start({}, { workspace: "acme" });
    await read(h, { kind: "repository" });
    await read(h, { kind: "repository", repo: "acme/web" });
    expect(h.calls("GET /repositories/acme")).toHaveLength(2);
    await expect(read(start(), { kind: "repository" })).rejects.toThrow(/No workspace/u);
  });

  it("lists pull requests with author, reviewers, approvals and the build state, asking for small fields", async () => {
    const h = start();
    const found = await read(h, { kind: "pull_request", ...mine, limit: 5 });
    expect(found.columns).toEqual([
      "Number",
      "Title",
      "State",
      "Author",
      "Reviewers",
      "Build",
      "Updated",
    ]);
    expect(found.rows).toEqual([
      ["#12", "Add the login page", "open", "ana", "ben ✓, cy", "failed", "2025-11-21"],
      ["#13", "Rework the header", "open", "ana", "", "–", "2025-11-18"],
    ]);
    expect(found.summary).toBe("2 pull requests (open) in acme/web");
    const [asked] = h.calls(`GET ${PRS}`);
    expect(asked?.query.get("pagelen")).toBe("5");
    expect(asked?.query.get("state")).toBe("OPEN");
    expect(asked?.query.get("sort")).toBe("-updated_on");
    const wanted = asked?.query.get("fields") ?? "";
    expect(wanted).toContain("values.participants.approved");
    expect(wanted).not.toContain("values.description");
    // Every field of a page is a value's, except the page's own `next` and `size`.
    expect(wanted.split(",").filter((part) => !/^(next|size|values\..+)$/u.test(part))).toEqual([]);
    expect(wanted).toContain("values.author.display_name");
    expect(wanted.length).toBeLessThan(600);
  });

  it("filters by state: merged and declined", async () => {
    const h = start();
    const merged = await read(h, { kind: "pull_request", ...mine, state: "merged" });
    expect(merged.rows[0]?.[0]).toBe("#9");
    expect(merged.rows[0]?.[5]).toBe("success");
    expect((await read(h, { kind: "pull_request", ...mine, state: "declined" })).rows[0]?.[0]).toBe(
      "#8",
    );
  });

  it("lists pipelines newest first with their state, ref and commit", async () => {
    const h = start();
    const found = await read(h, { kind: "pipeline", ...mine });
    expect(found.columns).toEqual(["Number", "Status", "Ref", "Commit", "Created"]);
    expect(found.rows).toEqual([
      ["32", "running", "main", "01234567", "2025-11-21"],
      ["31", "failed", "feature/login", "01234567", "2025-11-20"],
      ["30", "success", "main", "01234567", "2025-11-19"],
    ]);
    expect(h.calls(`GET ${P}/pipelines/`)[0]?.query.get("sort")).toBe("-created_on");
  });

  it("pages through the next link: the result carries a path, and passing it reads that page", async () => {
    const h = start({
      [`GET ${PRS}`]: ({ query }) =>
        query.get("page") === "2"
          ? { body: page([{ ...PR, id: 20, title: "Second page" }]) }
          : { body: page([PR], `${P}/pullrequests?pagelen=1&page=2&state=OPEN`, 2) },
    });
    const first = await read(h, { kind: "pull_request", ...mine, limit: 1 });
    expect(first.next).toBe(`${P}/pullrequests?pagelen=1&page=2&state=OPEN`);
    expect(first.notes[0]).toMatch(/pass `next`/u);
    const second = await read(h, { kind: "pull_request", ...mine, next: first.next });
    expect(second.rows.map((row) => row[0])).toEqual(["#20"]);
    expect(second.next).toBe("");
    expect(h.sent.at(-2)?.url).toBe(`${ENDPOINT}${first.next}`);
  });

  it("refuses a next that is not a path below the API root", async () => {
    const h = start();
    for (const next of [
      "https://evil.test/x",
      "/users/ana",
      "/repositories/../users",
      "/repositories/a%25b",
    ])
      await expect(read(h, { kind: "pull_request", ...mine, next })).rejects.toThrow(/next is/u);
    expect(h.sent).toHaveLength(0);
  });

  it("drops a next link that points off the API", async () => {
    const h = start({
      [`GET ${PRS}`]: { body: { ...page([PR]), next: "https://evil.test/2.0/x?page=2" } },
    });
    expect((await read(h, { kind: "pull_request", ...mine })).next).toBe("");
  });

  it("drops the half-read last row of a response the host cut, and says so", async () => {
    const whole = JSON.stringify(page([PR, { ...PR, id: 20 }, { ...PR, id: 21 }]));
    const h = start({
      [`GET ${PRS}`]: { body: whole.slice(0, whole.length - 400), truncated: true },
    });
    const found = await read(h, { kind: "pull_request", ...mine });
    expect(found.truncated).toBe(true);
    expect(found.rows.map((row) => row[0])).toEqual(["#12", "#20"]);
  });

  it("keeps the list when a build lookup fails", async () => {
    const h = start({
      [`GET ${PRS}/12/statuses`]: { status: 500, body: { type: "error", error: { message: "x" } } },
    });
    expect((await read(h, { kind: "pull_request", ...mine })).rows[0]?.[5]).toBe("–");
  });
});

describe("bitbucket_read of one pull request or pipeline", () => {
  it("shows a pull request: branches, reviewers, approvals, build, files, lines, description and comments", async () => {
    const h = start();
    const found = await read(h, { kind: "pull_request", ...mine, number: 12 });
    expect(found.summary).toBe("#12 Add the login page (open)");
    expect(meta(found, "Branches")).toBe("feature/login → main");
    expect(meta(found, "Reviewers")).toBe("ben (approved), cy");
    expect(meta(found, "Approvals")).toBe("1 of 2 reviewers");
    expect(meta(found, "Build")).toBe("failed");
    expect(meta(found, "Files changed")).toBe("3");
    expect(meta(found, "Lines")).toBe("+6 −3");
    expect(meta(found, "Tasks")).toBe("1 open");
    expect(found.columns).toEqual(["File", "Status", "Added", "Removed"]);
    expect(found.rows[1]).toEqual(["src/form.ts", "added", "1", "0"]);
    expect(found.text).toContain("Adds /login.");
    expect(found.text).toContain("— Unit tests: failed\n— E2E: running");
    // A deleted comment is not shown; the comments read oldest first.
    expect(found.text).toContain(
      "Comments (latest 2 of 3):\n— ben 2025-11-20: Please add a test\n— ben 2025-11-21: Looks good to me",
    );
    expect(found.text).not.toContain("removed");
    expect(found.truncated).toBe(false);
    expect(h.calls(`GET ${PRS}/12/comments`)[0]?.query.get("sort")).toBe("-created_on");
  });

  it("marks the line counts partial when Bitbucket lists more files than arrived", async () => {
    const found = await read(
      start({ [`GET ${PRS}/12/diffstat`]: { body: page(DIFFSTAT, undefined, 90) } }),
      { kind: "pull_request", ...mine, number: 12 },
    );
    expect(meta(found, "Files changed")).toBe("90");
    expect(meta(found, "Lines")).toBe("+6 −3 (partial)");
    expect(found.notes.join(" ")).toMatch(/first files only/u);
    expect(found.truncated).toBe(true);
  });

  it("shows a pipeline by its build number with its steps", async () => {
    const h = start();
    const found = await read(h, { kind: "pipeline", ...mine, number: 31 });
    expect(found.summary).toBe("Pipeline 31 failed on feature/login: 4 steps, 1 failed");
    expect(meta(found, "Started by")).toBe("ana");
    expect(meta(found, "Duration")).toBe("312 s");
    expect(found.rows).toEqual([
      ["Install", "success", "40 s"],
      ["Test", "failed", "200 s"],
      ["Deploy", "pending", ""],
      ["Docs", "stopped", ""],
    ]);
    // Bitbucket's routes take the uuid; it goes in encoded.
    expect(h.calls(`GET ${P}/pipelines/${ENCODED}/steps/`)).toHaveLength(1);
  });

  it("says so when the pipeline is not among the newest", async () => {
    await expect(read(start(), { kind: "pipeline", ...mine, number: 5 })).rejects.toThrow(
      /No pipeline 5 among the latest 100/u,
    );
  });

  it("asks for the comments only up to the setting, and not at all when it is 0", async () => {
    const h = start({}, { comments: 0 });
    const found = await read(h, { kind: "pull_request", ...mine, number: 12 });
    expect(found.text).not.toContain("Comments");
    expect(h.calls(`GET ${PRS}/12/comments`)).toHaveLength(0);
  });

  it("reports Bitbucket's refusals in words, with what to do", async () => {
    const h = start({
      [`GET ${PRS}/12`]: { status: 404, body: error("No pull request") },
      [`GET ${PRS}`]: { status: 401, body: error("Bad credentials") },
      [`GET ${P}/pipelines/`]: { status: 403, body: error("Forbidden") },
    });
    await expect(read(h, { kind: "pull_request", ...mine, number: 12 })).rejects.toThrow(
      /404: No pull request: Not found, or the credentials cannot see it/u,
    );
    await expect(read(h, { kind: "pull_request", ...mine })).rejects.toThrow(/basic scheme/u);
    await expect(read(h, { kind: "pipeline", ...mine })).rejects.toThrow(
      /Forbidden: The credentials may not do this/u,
    );
  });

  it("refuses a body the host withheld, naming why", async () => {
    const h = start({
      [`GET ${PRS}`]: { body: "", withheld: "credential-bearing response withheld" },
    });
    await expect(read(h, { kind: "pull_request", ...mine })).rejects.toThrow(
      /withheld the response body/u,
    );
  });

  it("rejects what is not a valid call before any request", async () => {
    const h = start();
    await expect(read(h, { kind: "branch", ...mine })).rejects.toThrow(/kind is/u);
    await expect(read(h, { kind: "pipeline", repo: "nope" })).rejects.toThrow(/not a repository/u);
    await expect(read(h, { kind: "pipeline", repo: "a/b/c" })).rejects.toThrow(/not a repository/u);
    await expect(read(h, { kind: "pull_request", ...mine, state: "all" })).rejects.toThrow(
      /state is one of/u,
    );
    await expect(read(h, { kind: "pull_request", ...mine, number: 0 })).rejects.toThrow(
      /positive/u,
    );
    await expect(read(h, { kind: "pull_request", ...mine, limit: 31 })).rejects.toThrow(
      /at most 30/u,
    );
    await expect(read(h, { kind: "repository", ...mine, number: 1 })).rejects.toThrow(/as a list/u);
    expect(h.sent).toHaveLength(0);
  });

  it("names no repository when there is none to use", async () => {
    await expect(read(start(), { kind: "pipeline" })).rejects.toThrow(/No repository/u);
  });

  it("uses the package's repo setting, and an explicit one over it", async () => {
    const h = start(
      { "GET /repositories/other/place/pipelines/": { body: page([]) } },
      { repo: "acme/web" },
    );
    await read(h, { kind: "pipeline" });
    expect(h.calls(`GET ${P}/pipelines/`)).toHaveLength(1);
    await read(h, { kind: "pipeline", repo: "other/place" });
    expect(h.calls("GET /repositories/other/place/pipelines/")).toHaveLength(1);
  });

  it("never sets an Authorization header: the destination's credential is the host's", async () => {
    const h = start();
    await read(h, { kind: "pipeline", ...mine });
    expect(Object.keys(h.sent[0]?.headers ?? {}).toSorted()).toEqual(["Accept", "User-Agent"]);
  });
});

const FAILED2 = {
  uuid: FAILED.uuid,
  id: 31,
  status: "failed" as const,
  ref: "x",
  refType: "branch",
  commit: "",
  created: "",
  duration: 0,
  by: "",
};

const answer = (status: number, body: string, truncated = false): HttpResponse => ({
  status,
  body,
  truncated,
});
describe("the client", () => {
  it("keeps a failed write's outcome unknown on a server error, and a read's none", async () => {
    const api = new Bitbucket(async () => answer(502, "<html>bad gateway</html>"), ENDPOINT);
    await expect(api.comment("a/b", 1, "hi")).rejects.toMatchObject({ effects: "unknown" });
    await expect(api.pull("a/b", 1)).rejects.toMatchObject({ effects: "none" });
  });
  it("treats a 4xx on a write as not delivered", async () => {
    const api = new Bitbucket(async () => answer(403, '{"type":"error"}'), ENDPOINT);
    await expect(api.approve("a/b", 1)).rejects.toMatchObject({ effects: "none" });
  });
  it("accepts an empty answer to a write the server accepted", async () => {
    const api = new Bitbucket(async () => answer(204, ""), ENDPOINT);
    await expect(api.unapprove("a/b", 1)).resolves.toBeUndefined();
    await expect(api.rerun("a/b", { ...FAILED2 })).resolves.toBeUndefined();
  });
  it("reads a comment page through the fixtures' shapes, oldest first, deleted ones out", async () => {
    const api = new Bitbucket(async () => answer(200, JSON.stringify(page(COMMENTS))), ENDPOINT);
    expect((await api.comments("a/b", 1, 5)).items.map((entry) => entry.body)).toEqual([
      "Please add a test",
      "Looks good to me",
    ]);
  });
});
