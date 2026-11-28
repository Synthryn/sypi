import { symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createHarness, SETTINGS, type Route } from "./harness.ts";
import { OUTSIDE } from "./fixtures.ts";

let harness: ReturnType<typeof createHarness> | undefined;
afterEach(() => harness?.cleanup());
const start = (settings: Record<string, unknown> = {}, routes: Route[] = []) => {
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
type View = {
  text: string;
  rows: string[][];
  notes: string[];
  meta: { key: string; value: string }[];
  identifier: string;
  truncated: boolean;
};
const call = async <T>(h: ReturnType<typeof createHarness>, tool: string, input: unknown) =>
  (await h.invoke(tool, input)) as unknown as T;
const issuesRequest = (h: ReturnType<typeof createHarness>) =>
  h.sent.findLast((entry) => entry.url.pathname.endsWith("/issues/"))?.url.searchParams;
const outside = (): Route => ({
  method: "GET",
  match: "/events/latest/",
  reply: { status: 200, body: OUTSIDE },
});

describe("listing", () => {
  it("lists projects and issues from the documented shapes", async () => {
    const h = start();
    expect((await call<Table>(h, "errors.project.list", {})).rows).toEqual([
      ["web", "Web", "python"],
      ["api-gateway", "Api Gateway", "node"],
    ]);
    const issues = await call<Table>(h, "errors.issue.list", {});
    expect(issues.summary).toBe("3 issues");
    expect(issues.rows[0]).toEqual([
      "WEB-1A",
      "KeyError: 'user'",
      "web",
      "error",
      "412",
      "37",
      "2026-11-27T10:15",
      "–",
    ]);
    expect(issues.rows[2]?.[7]).toBe("Ana L");
  });

  it("asks the service for unresolved issues and sends every filter as the service takes it", async () => {
    const h = start();
    const found = await call<Table>(h, "errors.issue.list", {
      project: "Api Gateway",
      environment: "production",
      release: "web@1.4.2",
      limit: 4,
    });
    expect(issuesRequest(h)?.get("query")).toBe('is:unresolved release:"web@1.4.2"');
    expect(issuesRequest(h)?.getAll("project")).toEqual(["12"]);
    expect(issuesRequest(h)?.get("environment")).toBe("production");
    expect(issuesRequest(h)?.get("limit")).toBe("4");
    expect(found.summary).toBe(
      "1 issue (project=Api Gateway, environment=production, release=web@1.4.2)",
    );
  });

  it("sends only through the consented destination, with no secret header", async () => {
    const h = start();
    await call(h, "errors.issue.list", {});
    for (const entry of h.sent) {
      expect(entry.destination).toBe("tracker-get");
      expect(entry.url.origin).toBe("https://errors.test");
      expect(Object.keys(entry.headers).toSorted()).toEqual(["Accept"]);
    }
  });

  it("uses the configured project, environment, search, sort and period when a call names none", async () => {
    const h = start({
      project: "web",
      environment: "staging",
      query: "is:unresolved level:error",
      sort: "freq",
      statsPeriod: "24h",
    });
    await call(h, "errors.issue.list", {});
    const params = issuesRequest(h);
    expect(params?.getAll("project")).toEqual(["11"]);
    expect(params?.get("environment")).toBe("staging");
    expect(params?.get("query")).toBe("is:unresolved level:error");
    expect(params?.get("sort")).toBe("freq");
    expect(params?.get("statsPeriod")).toBe("24h");
    await call(h, "errors.issue.list", { query: "is:ignored", project: "api-gateway" });
    expect(issuesRequest(h)?.get("query")).toBe("is:ignored");
    expect(issuesRequest(h)?.getAll("project")).toEqual(["12"]);
  });

  it("changes the default row count with the limit setting", async () => {
    const h = start({ limit: 2 });
    await call(h, "errors.issue.list", {});
    expect(issuesRequest(h)?.get("limit")).toBe("2");
  });

  it("names the projects that exist when the project is wrong", async () => {
    const h = start();
    await expect(h.invoke("errors.issue.list", { project: "nope" })).rejects.toThrow(
      /No project “nope”. Projects: web, api-gateway/u,
    );
  });

  it("says more exist when the service offers a next page, and keeps the rows of a response cut short", async () => {
    const link =
      '<https://errors.test/api/0/organizations/acme/issues/?cursor=1>; rel="next"; results="true"; cursor="1"';
    const h = start({}, [
      {
        method: "GET",
        match: "/organizations/acme/issues/",
        reply: { status: 200, headers: { link }, body: "" },
      },
    ]);
    // An empty body is not JSON: the call says so instead of inventing rows.
    await expect(h.invoke("errors.issue.list", {})).rejects.toThrow(/empty or not JSON/u);
    const cut = start({}, [
      {
        method: "GET",
        match: "/organizations/acme/issues/",
        reply: {
          status: 200,
          headers: { link },
          truncated: true,
          body: `[${JSON.stringify(ISSUE_ONE)},{"id":"2","shortId":"WE`,
        },
      },
    ]);
    const found = await call<Table>(cut, "errors.issue.list", { limit: 1 });
    expect(found.rows.map((row) => row[0])).toEqual(["WEB-1A"]);
    expect(found.truncated).toBe(true);
    expect(found.notes.join(" ")).toMatch(/More than 1 match/u);
  });

  it("lists an issue's events", async () => {
    const h = start();
    const events = await call<Table>(h, "errors.event.list", {
      issue: "WEB-1A",
      environment: "production",
    });
    expect(events.rows[0]).toEqual([
      "ff00",
      "2026-11-27T10:15:00",
      "production",
      "web@1.4.2",
      "sam",
      "KeyError: 'user'",
    ]);
    expect(events.rows[1]?.[2]).toBe("staging");
    const request = h.sent.findLast((entry) => entry.url.pathname.endsWith("/events/"));
    expect(request?.url.searchParams.get("environment")).toBe("production");
  });
});

const ISSUE_ONE = {
  id: "1001",
  shortId: "WEB-1A",
  title: "KeyError: 'user'",
  project: { id: "11", slug: "web" },
};

describe("connection", () => {
  it("uses the only organization the token sees when none is set, and asks when there are several", async () => {
    const h = start({ organization: "" });
    await call(h, "errors.project.list", {});
    expect(h.sent.map((entry) => entry.url.pathname)).toEqual([
      "/api/0/organizations/",
      "/api/0/organizations/acme/projects/",
    ]);
    const many = start({ organization: "" }, [
      {
        method: "GET",
        match: "/organizations/",
        reply: { status: 200, body: [{ slug: "a" }, { slug: "b" }] },
      },
    ]);
    // The route above shadows only the bare organization list.
    await expect(many.invoke("errors.project.list", {})).rejects.toThrow(/Set organization.*a, b/u);
  });

  it("explains an unauthenticated token and a withheld body", async () => {
    const denied = start({}, [
      {
        method: "GET",
        match: "/projects/",
        reply: { status: 401, body: { detail: "Invalid token" } },
      },
    ]);
    await expect(denied.invoke("errors.project.list", {})).rejects.toThrow(
      /HTTP 401: Invalid token: .*auth token/u,
    );
    const withheld = start({}, [
      {
        method: "GET",
        match: "/projects/",
        reply: { status: 200, body: "", withheld: "credentialed-response" },
      },
    ]);
    await expect(withheld.invoke("errors.project.list", {})).rejects.toThrow(
      /withheld the response body/u,
    );
  });

  it("refuses without settings and without a destination for GET", async () => {
    harness = createHarness({ settings: null });
    await expect(harness.invoke("errors.project.list", {})).rejects.toThrow(/not connected/u);
    const put = SETTINGS.destinations[1];
    await expect(start({ destinations: [put] }).invoke("errors.project.list", {})).rejects.toThrow(
      /No GET destination covers https:\/\/errors.test\/api\/0\//u,
    );
  });
});

describe("viewing an issue", () => {
  it("resolves a short id and shows the stack trace, newest in-app frame first, mapped to workspace files", async () => {
    const h = start();
    const view = await call<View>(h, "errors.issue.view", { issue: "WEB-1A" });
    expect(h.sent.some((entry) => entry.url.pathname.endsWith("/shortids/WEB-1A/"))).toBe(true);
    expect(view.identifier).toBe("WEB-1A");
    expect(view.rows).toEqual([
      ["handler", "/srv/app/src/app/views.py:4", "src/app/views.py"],
      ["dispatch", "/srv/app/src/app/server.py:4", "src/app/server.py"],
    ]);
    // The failing line comes from the workspace file (double quotes), marked.
    expect(view.text).toContain("KeyError: 'user'");
    expect(view.text).toContain("Code from the workspace file at /srv/app/src/app/views.py:4:");
    expect(view.text).toContain("> 4 | ");
    expect(view.text).toContain('return session["user"]');
    expect(view.meta).toContainEqual({ key: "Environment", value: "production" });
    expect(view.meta).toContainEqual({ key: "Release", value: "web@1.4.2" });
  });

  it("takes a numeric id without the short id lookup", async () => {
    const h = start();
    await call(h, "errors.issue.view", { issue: "1001" });
    expect(h.sent.some((entry) => entry.url.pathname.includes("/shortids/"))).toBe(false);
  });

  it("lists library frames too when inAppOnly is off", async () => {
    const h = start({ inAppOnly: false });
    const view = await call<View>(h, "errors.issue.view", { issue: "1001" });
    expect(view.rows.map((row) => row[0])).toEqual([
      "handler",
      "dispatch",
      "full_dispatch_request",
    ]);
    expect(view.rows[2]?.[2]).toBe("–");
  });

  it("limits the frames with framesShown, the marker with markGlyph and the lines with frameContext", async () => {
    const h = start({ framesShown: 1, markGlyph: "=>", frameContext: 1 });
    const view = await call<View>(h, "errors.issue.view", { issue: "1001" });
    expect(view.rows).toHaveLength(1);
    expect(view.text).toContain("=> 4 | ");
    expect(view.text).toContain("3 |");
    expect(view.text).not.toContain("2 |");
    expect(view.text).toContain("5 |");
  });

  it("uses the event's own lines when workspace files are turned off", async () => {
    const h = start({ localFiles: false });
    const view = await call<View>(h, "errors.issue.view", { issue: "1001" });
    expect(view.text).toContain("Code from the event");
    expect(view.text).toContain("return session['user']");
    expect(view.rows[0]?.[2]).toBe("–");
  });

  it("matches a path only when enough trailing segments agree, and rewrites prefixes with pathMap", async () => {
    const strict = start({ mapMinSegments: 4 });
    expect((await call<View>(strict, "errors.issue.view", { issue: "1001" })).rows[0]?.[2]).toBe(
      "–",
    );
    const mapped = start({ mapMinSegments: 8, pathMap: [{ from: "/srv/app/", to: "" }] });
    expect((await call<View>(mapped, "errors.issue.view", { issue: "1001" })).rows[0]?.[2]).toBe(
      "src/app/views.py",
    );
  });

  it("shows the event's lines when the file is not in the workspace, and says so", async () => {
    const h = start({}, [outside()]);
    const view = await call<View>(h, "errors.issue.view", { issue: "1001" });
    expect(view.rows).toEqual([["run", "/opt/other/lib/thing.py:77", "–"]]);
    expect(view.text).toContain("Code from the event at /opt/other/lib/thing.py:77:");
    expect(view.text).toContain("> 77 | ");
    expect(view.text).toContain("  76 | ");
  });

  it("never maps a path that climbs out of the workspace or through a link that leaves it", async () => {
    const h = start({}, [
      {
        method: "GET",
        match: "/events/latest/",
        reply: {
          status: 200,
          body: {
            ...OUTSIDE,
            entries: [
              {
                type: "exception",
                data: {
                  values: [
                    {
                      type: "E",
                      value: "x",
                      stacktrace: {
                        frames: [
                          { filename: "/x/../../etc/passwd", lineNo: 1, inApp: true },
                          { filename: "/x/src/app/leak.py", lineNo: 1, inApp: true },
                        ],
                      },
                    },
                  ],
                },
              },
            ],
          },
        },
      },
    ]);
    writeFileSync(join(h.dir, "..", "sypi-et-secret.py"), "secret = 1\n");
    symlinkSync(join(h.dir, "..", "sypi-et-secret.py"), join(h.dir, "src/app/leak.py"));
    const view = await call<View>(h, "errors.issue.view", { issue: "1001" });
    expect(view.rows.map((row) => row[2])).toEqual(["–", "–"]);
    expect(view.text).not.toContain("secret");
  });

  it("says when the issue has no stored event", async () => {
    const h = start({}, [
      { method: "GET", match: "/events/latest/", reply: { status: 404, body: { detail: "none" } } },
    ]);
    const view = await call<View>(h, "errors.issue.view", { issue: "1001" });
    expect(view.rows).toEqual([]);
    expect(view.notes.join(" ")).toMatch(/no stored event/u);
  });
});
