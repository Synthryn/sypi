import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { originProject } from "../src/git.ts";
import { ISSUE, MR, NOTES } from "./fixtures.ts";
import { createHarness, ENDPOINT, P, SETTINGS, type Harness, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, workspace?: string, settings = {}) =>
  createHarness({
    settings: { ...SETTINGS, ...settings },
    routes,
    ...(workspace ? { workspace } : {}),
  });
const checkout = (remote: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "gitlab-checkout-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(
    join(dir, ".git", "config"),
    `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${remote}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`,
  );
  return dir;
};
const status = async (h: Harness, text?: string) =>
  ((await h.command(text)) as unknown as { status: string }).status;

describe("project detection", () => {
  it("reads the origin remote when it is on the connected GitLab: ssh, https, subgroups and .git", () => {
    expect(originProject(checkout("git@gitlab.test:acme/web.git"), ENDPOINT)).toBe("acme/web");
    expect(originProject(checkout("https://oauth2:tok@gitlab.test/acme/web.git"), ENDPOINT)).toBe(
      "acme/web",
    );
    expect(originProject(checkout("ssh://git@gitlab.test:2222/acme/team/web"), ENDPOINT)).toBe(
      "acme/team/web",
    );
  });
  it("ignores another host, no remote and a directory that is no checkout", () => {
    expect(originProject(checkout("git@github.com:acme/web.git"), ENDPOINT)).toBeUndefined();
    expect(originProject(mkdtempSync(join(tmpdir(), "gitlab-none-")), ENDPOINT)).toBeUndefined();
    expect(originProject("/nonexistent-gitlab-workspace", ENDPOINT)).toBeUndefined();
  });
  it("is what /gitlab uses without a project, and an explicit project wins", async () => {
    const h = start(
      {
        "GET /projects/other%2Fplace/issues": { body: [ISSUE] },
      },
      checkout("git@gitlab.test:acme/web.git"),
    );
    expect(await status(h)).toBe("shown");
    expect(h.panel()).toContain("GitLab · acme/web");
    expect(h.calls(`GET ${P}/merge_requests`)).toHaveLength(1);
    await h.command("issues other/place");
    expect(h.panel()).toContain("GitLab · other/place");
    expect(h.calls("GET /projects/other%2Fplace/issues")).toHaveLength(1);
  });
  it("says what to do when there is no project at all", async () => {
    expect(await status(start(), "")).toMatch(/No project/u);
  });
});

describe("/gitlab", () => {
  it("tells how to connect while the package has no destinations", async () => {
    const h = start({}, undefined, { destinations: [] });
    expect(await status(h)).toMatch(/not connected/u);
    expect(h.panel()).toContain("Connect GitLab");
    expect(h.panelIds().slice(1)).toEqual([
      "connect",
      "connect-why",
      "client:connect:api",
      "refresh",
    ]);
  });

  it("lists merge requests as a phone-sized column: one button and one line of facts a row", async () => {
    const h = start({}, undefined, { project: "acme/web" });
    await h.command();
    expect(h.panel()).toContain("!12 Add the login page");
    expect(h.panel()).toContain("opened · @ana · 2025-11-21 · ✗ failed");
    expect(h.panel()).toContain("draft · opened");
    expect(h.panelIds()).toEqual(
      expect.arrayContaining([
        "tab:merge_request",
        "tab:issue",
        "tab:pipeline",
        "state:opened",
        "state:merged",
        "open:0",
        "open:1",
        "refresh",
      ]),
    );
    expect(h.nodes().find((node) => node.nodeId === "tab:merge_request")).toMatchObject({
      label: "Merge requests",
      selected: true,
    });
    expect(h.nodes().find((node) => node.nodeId === "tab:issue")).toMatchObject({
      selected: false,
    });
  });

  it("reads its words in any order: kind, state, project, number", async () => {
    const h = start();
    await h.command("closed issues acme/web");
    expect(h.calls(`GET ${P}/issues`)[0]?.query.get("state")).toBe("closed");
    await h.command("pipelines failed");
    expect(h.calls(`GET ${P}/pipelines`)[0]?.query.get("status")).toBe("failed");
    await h.command("#7");
    expect(h.panel()).toContain("#7 Login fails on Safari");
    await h.command("!12");
    expect(h.panel()).toContain("!12 Add the login page");
    await h.command("9001");
    expect(h.panel()).toContain("Pipeline #9001");
  });

  it("refuses words it does not know", async () => {
    expect(await status(start({}, undefined, { project: "acme/web" }), "frobnicate")).toMatch(
      /^Use \/gitlab/u,
    );
  });

  it("opens a row, goes Back to the list it came from without asking again, and a tab switches lists", async () => {
    const h = start({}, undefined, { project: "acme/web" });
    await h.command();
    await h.press("open:0");
    expect(h.panel()).toContain("!12 Add the login page");
    expect(h.panel()).toContain("feature/login → main · 3 files · +6 −3");
    expect(h.panel()).toContain("Pipeline failed");
    expect(h.panel()).toContain("src/login.ts +3 −1");
    expect(h.panel()).toContain("Please add a test");
    expect(h.panelIds()).toEqual(
      expect.arrayContaining([
        "back",
        "pipeline:9001",
        "compose",
        "client:open:https://gitlab.test/acme/web/-/merge_requests/12",
      ]),
    );
    // The client draws the first button as primary: Open leads and Back is the last of the actions.
    const ids = h.panelIds();
    expect(ids.indexOf("back")).toBeGreaterThan(ids.indexOf("pipeline:9001"));
    expect(ids.indexOf("back")).toBeLessThan(ids.indexOf("compose"));
    expect(ids.findIndex((id) => id.startsWith("client:open:"))).toBeLessThan(ids.indexOf("back"));
    const lists = h.calls(`GET ${P}/merge_requests`).length;
    await h.press("back");
    expect(h.calls(`GET ${P}/merge_requests`)).toHaveLength(lists);
    expect(h.panelIds()).toContain("open:1");
    await h.press("tab:issue");
    expect(h.panel()).toContain("#7 Login fails on Safari");
    await h.press("state:closed");
    expect(h.panel()).toContain("#6 Old typo");
    expect(h.nodes().find((node) => node.nodeId === "state:closed")).toMatchObject({
      label: "Closed",
      selected: true,
    });
  });

  it("goes from a merge request to its pipeline and its jobs, and back to the list", async () => {
    const h = start({}, undefined, { project: "acme/web" });
    await h.command("!12");
    await h.press("pipeline:9001");
    expect(h.panel()).toContain("✗ rspec");
    expect(h.panel()).toContain("test · failed");
    expect(h.panel()).toContain("slow-e2e");
    expect(h.panel()).toContain("test · failed · allowed to fail");
    await h.press("back");
    expect(h.panelIds()).toContain("open:0");
  });

  it("reloads what it shows on Refresh, an item as an item", async () => {
    const h = start({}, undefined, { project: "acme/web" });
    await h.command("#7");
    await h.press("refresh");
    expect(h.calls(`GET ${P}/issues/7`)).toHaveLength(2);
  });

  it("shows a failed read as a notice instead of failing the press", async () => {
    const h = start(
      { [`GET ${P}/issues`]: { status: 401, body: { message: "401 Unauthorized" } } },
      undefined,
      { project: "acme/web" },
    );
    expect(await status(h, "issues")).toMatch(/GitLab refused the token/u);
    expect(h.panel()).toContain("GitLab refused the token");
  });

  it("draws what a model read, so the panel shows it", async () => {
    const h = start();
    await h.invoke("gitlab_read", { kind: "pipeline", project: "acme/web", number: 9001 });
    expect(h.panel()).toContain("Pipeline #9001");
  });

  it("falls back to plain text for badges when the client draws none", async () => {
    const h = createHarness({ settings: SETTINGS, badges: false });
    await h.command("!12 acme/web");
    expect(h.nodes().some((node) => node.kind === "badges")).toBe(false);
    expect(h.panel()).toContain("opened · Pipeline failed");
    const drawn = start();
    await drawn.command("!12 acme/web");
    expect(drawn.nodes().some((node) => node.kind === "badges")).toBe(true);
  });

  it("offers no browser button for a link that is not https", async () => {
    const h = start({
      [`GET ${P}/issues/7`]: {
        body: { ...ISSUE, web_url: "http://gitlab.test/acme/web/-/issues/7" },
      },
    });
    await h.command("#7 acme/web");
    expect(h.panelIds().some((id) => id.startsWith("client:open:"))).toBe(false);
  });
});

describe("the host's limits on a view", () => {
  it("keeps a full panel within 128 nodes and 16 KiB with the biggest settings and the longest texts", async () => {
    const long = "word ".repeat(2000);
    const many = Array.from({ length: 30 }, (_, at) => ({ ...MR, iid: 100 + at, title: long }));
    const notes = Array.from({ length: 60 }, (_, at) => ({ ...NOTES[0], id: 10 + at, body: long }));
    const h = start(
      {
        [`GET ${P}/merge_requests`]: { body: many },
        [`GET ${P}/merge_requests/12`]: { body: { ...MR, description: long } },
        [`GET ${P}/merge_requests/12/notes`]: { body: notes },
      },
      undefined,
      { project: "acme/web", panelRows: 20, comments: 20, textChars: 4000 },
    );
    await h.command();
    expect(h.panelIds().filter((id) => id.startsWith("open:")).length).toBeGreaterThan(0);
    await h.command("!12");
    expect(h.panelIds()).toContain("compose");
    // The harness refuses a publication over 128 nodes or 16 KiB; reaching here means both held.
    expect(h.panels.length).toBeGreaterThan(1);
  });

  it("shows only as many jobs as fit and says more exist", async () => {
    const jobs = Array.from({ length: 30 }, (_, at) => ({
      id: 800 + at,
      name: `job-${at}`,
      stage: "test",
      status: "failed",
      allow_failure: false,
    }));
    const h = start({ [`GET ${P}/pipelines/9001/jobs`]: { body: jobs } }, undefined, {
      project: "acme/web",
      panelRows: 20,
    });
    await h.command("9001 pipelines");
    expect(h.panel()).toContain("job-0");
    expect(h.panel()).toContain("… more jobs not shown");
  });
});
