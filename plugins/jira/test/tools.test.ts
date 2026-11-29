import { afterEach, describe, expect, it } from "vitest";
import { SITE_CLOUD, SITE_DC } from "./fixtures.ts";
import { createHarness, type Flavor, type Route } from "./harness.ts";

const SITES = { cloud: SITE_CLOUD, datacenter: SITE_DC };

let harness: ReturnType<typeof createHarness> | undefined;
afterEach(() => harness?.cleanup());
const start = (flavor: Flavor, settings?: Record<string, unknown>, routes: Route[] = []) => {
  harness = createHarness({ flavor, routes, ...(settings ? { settings } : {}) });
  return harness;
};
type Table = {
  type: string;
  summary: string;
  count: number;
  truncated: boolean;
  columns: string[];
  rows: string[][];
  notes: string[];
};
type View = {
  type: string;
  key: string;
  url: string;
  summary: string;
  text: string;
  meta: { key: string; value: string }[];
  rows: string[][];
  truncated: boolean;
  notes: string[];
};
const search = (h: ReturnType<typeof createHarness>, input: unknown = {}) =>
  h.invoke("jira_search", input) as Promise<unknown> as Promise<Table>;
const get = (h: ReturnType<typeof createHarness>, input: unknown) =>
  h.invoke("jira_get", input) as Promise<unknown> as Promise<View>;

describe.each([
  ["cloud", "https://acme.atlassian.net/rest/api/3"],
  ["datacenter", "https://jira.example.org/jira/rest/api/2"],
] as const)("%s call shapes", (flavor, api) => {
  it("searches by JQL with a GET to the version's search endpoint, no body, and only the fields a list shows", async () => {
    const h = start(flavor);
    const out = await search(h, { jql: "project = ENG ORDER BY created", limit: 7 });
    const [sent] = h.sent;
    expect(h.sent).toHaveLength(1);
    expect(sent).toMatchObject({ method: "GET", destination: "jira-get", body: undefined });
    const url = new URL(sent?.url ?? "");
    expect(url.origin + url.pathname).toBe(
      `${api}${flavor === "cloud" ? "/search/jql" : "/search"}`,
    );
    expect(Object.fromEntries(url.searchParams)).toEqual({
      jql: "project = ENG ORDER BY created",
      maxResults: "7",
      fields: "summary,status,assignee,priority,issuetype,labels,project,updated,duedate",
    });
    expect(sent?.headers).toEqual({ Accept: "application/json" });
    expect(out.type).toBe("jira.issues");
    expect(out.columns).toEqual([
      "Key",
      "Summary",
      "Status",
      "Priority",
      "Type",
      "Assignee",
      "Labels",
    ]);
    expect(out.count).toBe(5);
    expect(out.rows[0]).toEqual([
      "ENG-1",
      "Fix the header",
      "In Progress",
      "High",
      "Task",
      "Jarod K",
      "bug",
    ]);
    expect(out.rows[3]?.[5]).toBe("Ana L");
  });

  it("lists my open issues by default and names no credential of its own", async () => {
    const h = start(flavor);
    const out = await search(h);
    const url = new URL(h.sent[0]?.url ?? "");
    expect(url.searchParams.get("jql")).toBe(
      "assignee = currentUser() AND statusCategory != Done ORDER BY updated DESC",
    );
    expect(url.searchParams.get("maxResults")).toBe("10");
    expect(out.rows.map((row) => row[0])).toEqual(["ENG-1", "ENG-2", "ENG-5"]);
    // Credentials belong to the destination: the plugin never puts one in a request.
    expect(Object.keys(h.sent[0]?.headers ?? {}).map((name) => name.toLowerCase())).not.toContain(
      "authorization",
    );
  });

  it("searches words in the default project, quoting them, and by a named preset", async () => {
    const h = start(flavor, {
      destinations: [
        {
          destinationId: "jira-get",
          destinationRevision: "r1",
          method: "GET",
          url: `${SITES[flavor]}/`,
        },
      ],
      project: "eng",
      jqlPresets: { "Review queue": 'status = "In Review" ORDER BY updated' },
    });
    await search(h, { text: 'say "hi" \\ there' });
    expect(new URL(h.sent[0]?.url ?? "").searchParams.get("jql")).toBe(
      'project = ENG AND text ~ "say \\"hi\\" \\\\ there" ORDER BY updated DESC',
    );
    const out = await search(h, { preset: "review QUEUE" });
    expect(new URL(h.sent[1]?.url ?? "").searchParams.get("jql")).toBe(
      'status = "In Review" ORDER BY updated',
    );
    expect(out.summary).toContain("Review queue");
    await expect(search(h, { preset: "nope" })).rejects.toThrow(
      /No preset “nope”. Presets: Review queue/u,
    );
    await expect(search(h, { jql: "a", text: "b" })).rejects.toThrow(/only one of/u);
  });

  it("says when there are more matches than were asked for", async () => {
    const h = start(flavor, undefined, [
      {
        match: flavor === "cloud" ? "GET /search/jql" : "GET /search",
        reply: {
          status: 200,
          body:
            flavor === "cloud"
              ? { issues: [], isLast: false, nextPageToken: "t" }
              : { startAt: 0, total: 99, issues: [] },
        },
      },
    ]);
    const out = await search(h, { jql: "x", limit: 3 });
    expect(out.notes).toEqual(["More than 3 match; raise limit or narrow the query."]);
  });

  it("views an issue: fields, the description as markdown and the newest comments first", async () => {
    const h = start(flavor);
    const out = await get(h, { key: "eng-1" });
    expect(
      h.sent.map(
        (entry) =>
          `${entry.method} ${new URL(entry.url).pathname.slice(new URL(api).pathname.length)}`,
      ),
    ).toEqual(["GET /issue/ENG-1", "GET /issue/ENG-1/comment", "GET /issue/ENG-1/transitions"]);
    const issueUrl = new URL(h.sent[0]?.url ?? "");
    expect(issueUrl.searchParams.get("fields")).toBe(
      "summary,status,assignee,priority,issuetype,labels,project,updated,duedate,description",
    );
    const commentUrl = new URL(h.sent[1]?.url ?? "");
    expect(Object.fromEntries(commentUrl.searchParams)).toEqual({
      orderBy: "-created",
      maxResults: "5",
    });
    expect(out).toMatchObject({
      type: "jira.issue",
      key: "ENG-1",
      url: `${SITES[flavor]}/browse/ENG-1`,
      summary: "ENG-1 Fix the header",
    });
    expect(out.text).toContain("## Symptoms");
    expect(out.text).toContain("**jumps**");
    expect(out.text).toContain("[the ticket](https://example.org/t)");
    expect(out.meta).toEqual(
      expect.arrayContaining([
        { key: "Status", value: "In Progress" },
        { key: "Priority", value: "High" },
        { key: "Assignee", value: "Jarod K" },
        { key: "Labels", value: "bug" },
        { key: "Due", value: "2026-12-01" },
      ]),
    );
    expect(out.rows.map((row) => row[0])).toEqual(["Ana L", "Jarod K"]);
    expect(out.rows[0]?.[2]).toContain("Reproduced on");
    expect(out.rows[0]?.[2]).toContain("`Safari`");
  });

  it("an issue with no description reads as empty, and one that does not exist is refused with Jira's words", async () => {
    const h = start(flavor);
    expect((await get(h, { key: "ENG-2" })).text).toBe("");
    await expect(get(h, { key: "ENG-404" })).rejects.toThrow(
      /HTTP 404: Issue does not exist.*Not found: the issue or project/su,
    );
    await expect(get(h, { key: "no-key" })).rejects.toThrow(/not an issue key/u);
  });

  it("keeps only as many comments and characters of description as the settings allow", async () => {
    const small = start(flavor, {
      destinations: [
        {
          destinationId: "jira-get",
          destinationRevision: "r1",
          method: "GET",
          url: `${SITES[flavor]}/`,
        },
      ],
      commentsShown: 0,
      descriptionChars: 100,
    });
    const out = await get(small, { key: "ENG-1" });
    expect(out.rows).toEqual([]);
    expect(out.text.length).toBeLessThanOrEqual(100);
    expect(out.text.endsWith("…")).toBe(true);
    expect(small.sent.some((entry) => entry.url.includes("/comment"))).toBe(false);
  });
});

describe("failure handling", () => {
  it("names the cause of an authentication failure and how to fix the token", async () => {
    const h = start("cloud", undefined, [
      {
        match: /^GET \/search/u,
        reply: {
          status: 401,
          body: { message: "Basic authentication with passwords is deprecated" },
        },
      },
    ]);
    await expect(search(h)).rejects.toThrow(
      /HTTP 401: Basic authentication.*basic.*email.*Bearer/su,
    );
  });

  it("reports Jira's field errors and rate limits", async () => {
    const h = start("cloud", undefined, [
      {
        match: /^GET \/search/u,
        reply: {
          status: 400,
          body: { errorMessages: ["Error in the JQL Query"], errors: { jql: "bad field" } },
        },
      },
    ]);
    await expect(search(h, { jql: "((" })).rejects.toThrow(
      /HTTP 400: Error in the JQL Query; bad field/u,
    );
    harness?.cleanup();
    const limited = start("cloud", undefined, [
      { match: /^GET \/search/u, reply: { status: 429, body: "" } },
    ]);
    await expect(search(limited)).rejects.toThrow(/rate limit/u);
  });

  it("flags a response the host cut and refuses one it withheld", async () => {
    const whole = JSON.stringify({
      issues: [
        { key: "ENG-1", fields: { summary: "a" } },
        { key: "ENG-2", fields: { summary: "b" } },
      ],
      isLast: true,
    });
    const h = start("cloud", undefined, [
      {
        match: "GET /search/jql",
        reply: { status: 200, body: whole.slice(0, whole.indexOf('"ENG-2"') + 4), truncated: true },
      },
    ]);
    const out = await search(h);
    expect(out.truncated).toBe(true);
    expect(out.rows.map((row) => row[0])).toEqual(["ENG-1"]);
    harness?.cleanup();
    const withheld = start("cloud", undefined, [
      { match: "GET /search/jql", reply: { status: 200, body: "", withheld: "credentialed" } },
    ]);
    await expect(search(withheld)).rejects.toThrow(/withheld the response body/u);
  });

  it("refuses a read no destination covers, naming how to connect", async () => {
    const h = start("cloud", {
      destinations: [
        {
          destinationId: "jira-post",
          destinationRevision: "r1",
          method: "POST",
          url: "https://acme.atlassian.net/",
        },
      ],
    });
    await expect(search(h)).rejects.toThrow(/No GET destination covers .*Connect an HTTP API/su);
    expect(h.sent).toEqual([]);
  });

  it("asks to connect when the package has no destinations", async () => {
    const h = start("cloud", { destinations: [] });
    await expect(search(h)).rejects.toThrow(/Jira is not connected/u);
  });
});
