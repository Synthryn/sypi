import { afterEach, describe, expect, it } from "vitest";
import { createHarness, SETTINGS, type HarnessOptions } from "./harness.ts";

let harness: ReturnType<typeof createHarness> | undefined;
afterEach(() => harness?.cleanup());
const start = (settings: Record<string, unknown> = {}, extra: HarnessOptions = {}) => {
  harness = createHarness({ settings: { ...SETTINGS, ...settings }, ...extra });
  return harness;
};
const issueRequest = (h: ReturnType<typeof createHarness>) =>
  h.sent.findLast((entry) => entry.url.pathname.endsWith("/issues/"))?.url.searchParams;

describe("/errors", () => {
  it("groups unresolved issues by project with counts, the busiest project first", async () => {
    const h = start();
    await h.command();
    const groups = h.panelNodes("group").filter((node) => node.nodeId.startsWith("project-"));
    expect(groups.map((node) => node.label)).toEqual([
      "api-gateway (1 issue · 1500 events)",
      "web (2 issues · 420 events)",
    ]);
    expect(groups[1]?.children?.map((node) => node.label)).toEqual([
      "WEB-1A  KeyError: 'user'  ·  412×",
      "WEB-2B  TimeoutError: upstream  ·  8×",
    ]);
    expect(h.panelIds()).toContain("open:1001");
    expect(h.panelIds()).toContain("refresh");
  });

  it("lists as many issues per project as panelItems allows and says how many are hidden", async () => {
    const h = start({ panelItems: 1 });
    await h.command();
    expect(h.panel()).toContain("WEB-1A");
    expect(h.panel()).not.toContain("WEB-2B");
    expect(h.panel()).toContain("… 1 more not shown");
    expect(issueRequest(h)?.get("limit")).toBe("30");
  });

  it("fetches as many issues as panelFetch says", async () => {
    const h = start({ panelFetch: 7 });
    await h.command();
    expect(issueRequest(h)?.get("limit")).toBe("7");
  });

  it("narrows to one project with /errors project SLUG and back with no slug", async () => {
    const h = start();
    await h.command("project web");
    expect(issueRequest(h)?.getAll("project")).toEqual(["11"]);
    expect(h.panel()).not.toContain("api-gateway");
    await h.press("refresh");
    expect(issueRequest(h)?.getAll("project")).toEqual(["11"]);
    await h.command("project");
    expect(h.panel()).toContain("api-gateway");
    const status = await h.command("project nope");
    expect(String((status as { status?: unknown }).status)).toMatch(/No project “nope”/u);
  });

  it("says when nothing is unresolved", async () => {
    const h = start();
    h.sent.length = 0;
    const quiet = createHarness({
      settings: SETTINGS,
      routes: [
        { method: "GET", match: "/organizations/acme/issues/", reply: { status: 200, body: [] } },
      ],
    });
    harness = quiet;
    await quiet.command();
    expect(quiet.panel()).toContain("No unresolved errors.");
    h.cleanup();
  });

  it("says it is not connected before any destination exists", async () => {
    const h = createHarness({ settings: null });
    harness = h;
    expect(String(((await h.command()) as { status?: unknown }).status)).toMatch(/not connected/u);
  });
});

describe("an opened issue", () => {
  it("shows the exception, the failing code from the workspace with its line marked, and the frames", async () => {
    const h = start();
    await h.command("WEB-1A");
    const code = h.panelNodes("code")[0];
    expect(code?.language).toBe("python");
    expect(code?.text).toBe(
      [
        "  1 | def handler(request):",
        "  2 |     session = load()",
        "  3 |     # the cookie may be missing",
        '> 4 |     return session["user"]',
        "  5 | ",
        "  6 | def other():",
        "  7 |     pass",
      ].join("\n"),
    );
    expect(h.panel()).toContain("KeyError: 'user'");
    expect(h.panel()).toContain("src/app/views.py:4 in your workspace");
    expect(h.panel()).toContain("handler /srv/app/src/app/views.py:4 → src/app/views.py");
    expect(h.panel()).toContain("[danger:error]");
    expect(h.panel()).toContain("[warning:unresolved]");
    expect(h.panel()).toContain("[neutral:412 events]");
  });

  it("opens from a button in the list and from the model's view tool", async () => {
    const h = start();
    await h.command();
    await h.press("open:1001");
    expect(h.panelNodes("code")).toHaveLength(1);
    await h.press("close");
    expect(h.panelNodes("code")).toHaveLength(0);
    await h.invoke("errors.issue.view", { issue: "1001" });
    expect(h.panelNodes("code")).toHaveLength(1);
  });

  it("opens a mapped frame in the editor at the failing line, and says when there is no editor", async () => {
    const h = start();
    await h.command("1001");
    expect(h.panel()).toContain("Open src/app/views.py:4");
    expect(h.panel()).toContain("Open src/app/server.py:4");
    await h.press("frame:0");
    expect(h.opened).toEqual([{ path: "src/app/views.py", line: 4 }]);
    expect(h.panel()).toContain("Opened src/app/views.py:4 in the editor.");
    const bare = start({}, { editor: false });
    await bare.command("1001");
    await bare.press("frame:1");
    expect(bare.panel()).toContain("No editor is available in your client: src/app/server.py:4");
  });

  it("offers no open buttons when openButton is off, and none for a frame that is not in the workspace", async () => {
    const off = start({ openButton: false });
    await off.command("1001");
    expect(off.panelIds().some((id) => id.startsWith("frame:"))).toBe(false);
    const away = start({ localFiles: false });
    await away.command("1001");
    expect(away.panelIds().some((id) => id.startsWith("frame:"))).toBe(false);
    expect(away.panel()).toContain("as the event recorded it (that file is not in your workspace)");
  });

  it("puts a request to fix the error in the message, from the template and the mapped frame", async () => {
    const h = start();
    await h.command("1001");
    const insert = h.panelIds().find((id) => id.startsWith("client:insert:")) ?? "";
    expect(insert).toBe(
      "client:insert:Fix this error from web (WEB-1A, 412 events): KeyError: 'user'. It is raised at src/app/views.py:4. Details: https://errors.test/organizations/acme/issues/1001/",
    );
    expect(h.panelIds()).toContain(
      "client:copy:https://errors.test/organizations/acme/issues/1001/",
    );
    const other = start({ fixTemplate: "Please look at {frame} ({level}) {id}" });
    await other.command("1001");
    expect(other.panelIds()).toContain(
      "client:insert:Please look at src/app/views.py:4 (error) WEB-1A",
    );
  });

  it("cuts a long title so the request still fits a node id", async () => {
    const long = {
      id: "3001",
      shortId: "WEB-9",
      title: `Boom ${"x".repeat(400)}`,
      project: { id: "11", slug: "web" },
      status: "unresolved",
      count: "1",
      level: "error",
      permalink: "https://errors.test/i/3001/",
    };
    const h = start(
      {},
      { routes: [{ method: "GET", match: "/issues/3001/", reply: { status: 200, body: long } }] },
    );
    await h.command("3001");
    const insert = h.panelIds().find((id) => id.startsWith("client:insert:")) ?? "";
    expect(Buffer.byteLength(insert)).toBeLessThanOrEqual(256);
    expect(insert).toContain("Boom xxx");
    expect(insert).toContain("…");
  });

  it("leaves out the buttons clientButtons does not list", async () => {
    const h = start({ clientButtons: [] });
    await h.command("1001");
    expect(h.panelIds().some((id) => id.startsWith("client:"))).toBe(false);
    const copy = start({ clientButtons: ["copy"] });
    await copy.command("1001");
    expect(copy.panelIds().filter((id) => id.startsWith("client:"))).toEqual([
      "client:copy:https://errors.test/organizations/acme/issues/1001/",
    ]);
  });

  it("colours the chips with the tone settings", async () => {
    const h = start({ levelTones: { error: "success" }, statusTones: { unresolved: "info" } });
    await h.command("1001");
    expect(h.panel()).toContain("[success:error]");
    expect(h.panel()).toContain("[info:unresolved]");
  });

  it("draws plain text when the client does not draw code or badges", async () => {
    const h = start({}, { drawn: { badges: false, code: false } });
    await h.command("1001");
    expect(h.panelNodes("code")).toHaveLength(0);
    expect(h.panelNodes("badges")).toHaveLength(0);
    expect(h.panel()).toContain('> 4 | return session["user"]');
    expect(h.panel()).toContain("error · unresolved · 412 events · 37 users");
  });

  it("refuses a press that is no longer available instead of guessing", async () => {
    const h = start();
    await h.command("1001");
    await h.press("move:9999:0");
    expect(h.panel()).toContain("That action is no longer available.");
    await h.press("client:insert:x");
    expect(h.panel()).toContain("turn on Plugins > Buttons that fill the message");
    await h.press("frame:9");
    expect(h.panel()).toContain("That action is no longer available.");
  });
});
