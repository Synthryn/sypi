import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { originProject } from "../src/git.ts";
import { COMMENTS, ENCODED, page, PR, STEPS } from "./fixtures.ts";
import { createHarness, ENDPOINT, P, SETTINGS, type Harness, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, workspace?: string, settings = {}) =>
  createHarness({
    settings: { ...SETTINGS, ...settings },
    routes,
    ...(workspace ? { workspace } : {}),
  });
const checkout = (remote: string): string => {
  const dir = mkdtempSync(join(tmpdir(), "bitbucket-checkout-"));
  mkdirSync(join(dir, ".git"));
  writeFileSync(
    join(dir, ".git", "config"),
    `[core]\n\tbare = false\n[remote "origin"]\n\turl = ${remote}\n\tfetch = +refs/heads/*:refs/remotes/origin/*\n`,
  );
  return dir;
};
const status = async (h: Harness, text?: string) =>
  ((await h.command(text)) as unknown as { status: string }).status;
const PRS = `${P}/pullrequests`;
const mine = { repo: "acme/web" };

describe("repository detection", () => {
  it("reads the origin remote when it is on the connected Bitbucket: ssh, https and .git", () => {
    expect(originProject(checkout("git@bitbucket.test:acme/web.git"), ENDPOINT)).toBe("acme/web");
    expect(originProject(checkout("https://ana@bitbucket.test/acme/web.git"), ENDPOINT)).toBe(
      "acme/web",
    );
    expect(originProject(checkout("ssh://git@bitbucket.test:7999/acme/web"), ENDPOINT)).toBe(
      "acme/web",
    );
  });
  it("treats api.bitbucket.org as bitbucket.org", () => {
    const api = "https://api.bitbucket.org/2.0";
    expect(originProject(checkout("git@bitbucket.org:acme/web.git"), api)).toBe("acme/web");
    expect(originProject(checkout("git@github.com:acme/web.git"), api)).toBeUndefined();
  });
  it("ignores another host, a path that is no repository, no remote and a non-checkout", () => {
    expect(originProject(checkout("git@github.com:acme/web.git"), ENDPOINT)).toBeUndefined();
    expect(
      originProject(checkout("git@bitbucket.test:acme/team/web.git"), ENDPOINT),
    ).toBeUndefined();
    expect(originProject(mkdtempSync(join(tmpdir(), "bitbucket-none-")), ENDPOINT)).toBeUndefined();
    expect(originProject("/nonexistent-bitbucket-workspace", ENDPOINT)).toBeUndefined();
  });
  it("is what /bitbucket uses without a repository, and an explicit repository wins", async () => {
    const h = start(
      { "GET /repositories/other/place/pullrequests": { body: page([PR]) } },
      checkout("git@bitbucket.test:acme/web.git"),
    );
    expect(await status(h)).toBe("shown");
    expect(h.panel()).toContain("Bitbucket · acme/web");
    expect(h.calls(`GET ${PRS}`)).toHaveLength(1);
    await h.command("prs other/place");
    expect(h.panel()).toContain("Bitbucket · other/place");
  });
  it("says what to do when there is no repository at all", async () => {
    expect(await status(start(), "")).toMatch(/No repository/u);
  });
});

describe("/bitbucket", () => {
  it("tells how to connect while the package has no destinations", async () => {
    const h = start({}, undefined, { destinations: [] });
    expect(await status(h)).toMatch(/not connected/u);
  });

  it("lists pull requests as a phone-sized column: a button, the facts, the reviewers", async () => {
    const h = start({}, undefined, { repo: "acme/web" });
    await h.command();
    expect(h.panel()).toContain("#12 Add the login page");
    expect(h.panel()).toContain("@ana · 2025-11-21\nBuild ✗ failed · 1/2 approved\n✓ ben · cy");
    expect(h.panel()).toContain("draft · @ana · 2025-11-18");
    expect(h.panelIds()).toEqual(
      expect.arrayContaining([
        "tab:repository",
        "tab:pull_request",
        "tab:pipeline",
        "state:open",
        "state:merged",
        "state:declined",
        "open:0",
        "open:1",
        "refresh",
      ]),
    );
    expect(h.nodes().find((node) => node.nodeId === "tab:pull_request")?.label).toBe(
      "● Pull requests",
    );
  });

  it("reads its words in any order: kind, state, repository, number", async () => {
    const h = start();
    await h.command("declined prs acme/web");
    expect(h.calls(`GET ${PRS}`)[0]?.query.get("state")).toBe("DECLINED");
    await h.command("pipelines");
    expect(h.panel()).toContain("#31 feature/login");
    await h.command("#12");
    expect(h.panel()).toContain("#12 Add the login page");
    await h.command("31 pipelines");
    expect(h.panel()).toContain("Pipeline #31");
    await h.command("repos");
    expect(h.panel()).toContain("acme/docs");
  });

  it("refuses words it does not know", async () => {
    expect(await status(start({}, undefined, { repo: "acme/web" }), "frobnicate")).toMatch(
      /^Use \/bitbucket/u,
    );
  });

  it("opens a pull request with its facts, goes Back without asking again, and tabs and states switch lists", async () => {
    const h = start({}, undefined, { repo: "acme/web" });
    await h.command();
    await h.press("open:0");
    expect(h.panel()).toContain("#12 Add the login page");
    expect(h.panel()).toContain("feature/login → main · 3 files · +6 −3");
    expect(h.panel()).toContain("Reviewers: ✓ ben · cy");
    expect(h.panel()).toContain("Unit tests · ✗ failed");
    expect(h.panel()).toContain("src/login.ts +3 −1");
    expect(h.panel()).toContain("Please add a test");
    expect(h.panelIds()).toEqual(
      expect.arrayContaining([
        "back",
        "act:approve",
        "act:unapprove",
        "act:merge",
        "compose",
        "client:open:https://bitbucket.test/acme/web/pull-requests/12",
      ]),
    );
    const lists = h.calls(`GET ${PRS}`).length;
    await h.press("back");
    expect(h.calls(`GET ${PRS}`)).toHaveLength(lists);
    expect(h.panelIds()).toContain("open:1");
    await h.press("state:merged");
    expect(h.panel()).toContain("#9 Fix the build");
    expect(h.nodes().find((node) => node.nodeId === "state:merged")?.label).toBe("● Merged");
    await h.press("tab:pipeline");
    expect(h.panel()).toContain("✗ #31 feature/login");
    expect(h.panel()).toContain("failed · 01234567 · 2025-11-20 · @ana");
  });

  it("offers no approve or merge on a pull request that is not open", async () => {
    const h = start({}, undefined, { repo: "acme/web" });
    await h.command("merged");
    await h.press("open:0");
    expect(h.panelIds().some((id) => id.startsWith("act:"))).toBe(false);
  });

  it("opens a repository from the repositories tab onto its pull requests", async () => {
    const h = start({}, undefined, { workspace: "acme" });
    await h.command("repos");
    expect(h.panel()).toContain("private · typescript · main · 2025-11-21");
    await h.press("open:1");
    expect(h.panel()).toContain("Bitbucket · acme/docs");
    expect(h.calls("GET /repositories/acme/docs/pullrequests")).toHaveLength(1);
  });

  it("opens a pipeline from its row with its steps, and goes back to the list", async () => {
    const h = start({}, undefined, { repo: "acme/web" });
    await h.command("pipelines");
    await h.press("open:1");
    expect(h.panel()).toContain("Pipeline #31");
    expect(h.panel()).toContain("✗ Test");
    expect(h.panel()).toContain("failed · 200 s");
    expect(h.panelIds()).toContain("act:rerun");
    await h.press("back");
    expect(h.panelIds()).toContain("open:0");
  });

  it("shows the next page on Next page, and the first again on Refresh", async () => {
    const h = start(
      {
        [`GET ${PRS}`]: ({ query }) =>
          query.get("page") === "2"
            ? { body: page([{ ...PR, id: 20, title: "Second page" }]) }
            : { body: page([PR], `${P}/pullrequests?pagelen=8&page=2&state=OPEN`) },
      },
      undefined,
      { repo: "acme/web" },
    );
    await h.command();
    expect(h.panelIds()).toContain("more");
    await h.press("more");
    expect(h.panel()).toContain("#20 Second page");
    expect(h.panel()).not.toContain("#12 Add the login page");
    expect(h.panelIds()).not.toContain("more");
    await h.press("refresh");
    expect(h.panel()).toContain("#12 Add the login page");
    expect(h.panelIds()).toContain("more");
  });

  it("reloads what it shows on Refresh, a pull request as one", async () => {
    const h = start({}, undefined, { repo: "acme/web" });
    await h.command("#12");
    await h.press("refresh");
    expect(h.calls(`GET ${PRS}/12`)).toHaveLength(2);
  });

  it("shows a failed read as a notice instead of failing the press", async () => {
    const h = start(
      { [`GET ${PRS}`]: { status: 401, body: { type: "error", error: { message: "no" } } } },
      undefined,
      { repo: "acme/web" },
    );
    expect(await status(h, "prs")).toMatch(/Bitbucket refused the credentials/u);
    expect(h.panel()).toContain("Bitbucket refused the credentials");
  });

  it("draws what a model read, so the panel shows it", async () => {
    const h = start();
    await h.invoke("bitbucket_read", { kind: "pipeline", ...mine, number: 31 });
    expect(h.panel()).toContain("Pipeline #31");
  });

  it("falls back to plain text for badges when the client draws none", async () => {
    const h = createHarness({ settings: SETTINGS, badges: false });
    await h.command("#12 acme/web");
    expect(h.nodes().some((node) => node.kind === "badges")).toBe(false);
    expect(h.panel()).toContain("open · Build failed · 1/2 approved");
    const drawn = start();
    await drawn.command("#12 acme/web");
    expect(drawn.nodes().some((node) => node.kind === "badges")).toBe(true);
  });

  it("offers no browser button for a link that is not https", async () => {
    const h = start({
      [`GET ${PRS}/12`]: {
        body: {
          ...PR,
          links: { html: { href: "http://bitbucket.test/acme/web/pull-requests/12" } },
        },
      },
    });
    await h.command("#12 acme/web");
    expect(h.panelIds().some((id) => id.startsWith("client:open:"))).toBe(false);
  });
});

describe("the host's limits on a view", () => {
  it("keeps a full panel within 128 nodes and 16 KiB with the biggest settings and the longest texts", async () => {
    const long = "word ".repeat(2000);
    const many = Array.from({ length: 30 }, (_, at) => ({ ...PR, id: 100 + at, title: long }));
    const notes = Array.from({ length: 60 }, (_, at) => ({
      ...COMMENTS[0],
      id: 10 + at,
      content: { raw: long },
    }));
    const h = start(
      {
        [`GET ${PRS}`]: { body: page(many) },
        [`GET ${PRS}/12`]: { body: { ...PR, description: long } },
        [`GET ${PRS}/12/comments`]: { body: page(notes) },
      },
      undefined,
      { repo: "acme/web", panelRows: 20, comments: 20, textChars: 4000 },
    );
    await h.command();
    expect(h.panelIds().filter((id) => id.startsWith("open:")).length).toBeGreaterThan(0);
    await h.command("#12");
    expect(h.panelIds()).toContain("compose");
    // The harness refuses a publication over 128 nodes or 16 KiB; reaching here means both held.
    expect(h.panels.length).toBeGreaterThan(1);
  });

  it("shows only as many steps as fit and says more exist", async () => {
    const steps = Array.from({ length: 30 }, (_, at) => ({ ...STEPS[1], name: `step-${at}` }));
    const h = start(
      { [`GET ${P}/pipelines/${ENCODED}/steps/`]: { body: page(steps, `${P}/x?page=2`) } },
      undefined,
      { repo: "acme/web", panelRows: 20 },
    );
    await h.command("31 pipelines");
    expect(h.panel()).toContain("step-0");
    expect(h.panel()).toContain("… more steps not shown");
  });
});
