import { afterEach, describe, expect, it } from "vitest";
import { createHarness, scope, SETTINGS, type Route } from "./harness.ts";
import { SPACE } from "./fixtures.ts";

let harness: ReturnType<typeof createHarness> | undefined;
afterEach(() => harness?.cleanup());
const start = (settings: Record<string, unknown> = {}, routes: Record<string, Route> = {}) => {
  harness = createHarness({ settings: { ...SETTINGS, ...settings }, routes });
  return harness;
};
const groups = (h: ReturnType<typeof createHarness>) =>
  h
    .panel()
    .split("\n")
    .filter((line) => /\(\d+\)$/u.test(line));
async function until<T>(read: () => T | undefined): Promise<T> {
  for (let tries = 0; tries < 200; tries++) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("timed out");
}
type Instructions = { status: string; value?: { instructions: string[] } };

describe("/plane", () => {
  it("shows my open items grouped by state in the order of the open groups", async () => {
    const h = start();
    await h.command();
    expect(groups(h)).toEqual(["In Progress (2)", "Todo (2)"]);
    const text = h.panel();
    expect(text).toContain("WEB-1 Fix the header · high");
    expect(text).toContain("WEB-5 Ship the footer");
    expect(text).toContain("API-1 Rate limit the API");
    // Not mine (WEB-4), not open (WEB-3).
    expect(text).not.toContain("Research search");
    expect(text).not.toContain("Update the docs");
    expect(h.panelIds()).toEqual(expect.arrayContaining(["open:WEB-1", "link:WEB-1", "refresh"]));
    expect(h.panelIds().filter((id) => id.startsWith("link:"))).toHaveLength(4);
    expect(h.panels.at(-1)?.required).toEqual(["group", "button"]);
  });

  it("openGroups chooses which states count as open and in what order", async () => {
    const reversed = start({ openGroups: ["unstarted", "started"] });
    await reversed.command();
    expect(groups(reversed)).toEqual(["Todo (2)", "In Progress (2)"]);
    const done = start({ openGroups: ["completed"] });
    await done.command();
    expect(groups(done)).toEqual(["Done (1)"]);
    const none = start({ openGroups: ["backlog"] });
    await none.command();
    expect(none.panel()).toContain("No open work items assigned to you.");
  });

  it("panelItems limits the rows under a state but not its count, and panelProjects the projects scanned", async () => {
    const h = start({ panelItems: 1 });
    await h.command();
    expect(groups(h)).toEqual(["In Progress (2)", "Todo (2)"]);
    expect(h.panelIds().filter((id) => id.startsWith("open:"))).toHaveLength(2);
    const one = start({ panelProjects: 1 });
    await one.command();
    expect(groups(one)).toEqual(["In Progress (2)", "Todo (1)"]);
    expect(one.panel()).not.toContain("API-1");
  });

  it("opens an item from its button, with the states it can move to", async () => {
    const h = start();
    await h.command();
    await h.press("open:WEB-1");
    const text = h.panel();
    expect(text).toContain("WEB-1 Fix the header");
    expect(text).toContain("Reproduced on Safari.");
    expect(text).toContain("The header jumps on scroll.");
    expect(h.panelIds().filter((id) => id.startsWith("move:WEB-1:"))).toHaveLength(4);
    expect(text).not.toContain("→ In Progress");
    await h.press("close");
    expect(h.panel()).not.toContain("Reproduced on Safari.");
    await h.command("WEB-2");
    expect(h.panel()).toContain("WEB-2 Add dark mode");
  });

  it("a move button proposes the change; Post sends it, Discard does not", async () => {
    const h = start();
    await h.press("open:WEB-1");
    await h.press("move:WEB-1:2");
    expect(h.writes()).toEqual([]);
    expect(h.panel()).toContain("Approve: Update WEB-1");
    expect(h.panel()).toContain("State: In Progress → Done");
    const id = h.panelIds().find((entry) => entry.startsWith("discard-")) ?? "";
    await h.press(id);
    expect(h.writes()).toEqual([]);
    expect(h.panelIds().some((entry) => entry.startsWith("approve-"))).toBe(false);
    await h.press("move:WEB-1:2");
    await h.press(h.panelIds().find((entry) => entry.startsWith("approve-")) ?? "");
    expect(h.writes()).toHaveLength(1);
    expect(JSON.parse(h.writes()[0]?.body ?? "{}")).toEqual({ state: "s-done" });
    expect(h.panel()).toContain("Done: Update WEB-1 (HTTP 200: updated WEB-1)");
  });

  it("explains itself when not connected or when given something it does not know", async () => {
    const off = createHarness({ settings: null });
    harness = off;
    await off.command();
    expect(off.panel()).toBe("");
    expect(await off.command()).toMatchObject({ status: expect.stringContaining("not connected") });
    const h = start();
    await h.command("nonsense words");
    expect(h.panel()).toContain("Use /plane, /plane PROJ-12");
    await h.command("WEB-404");
    expect(h.panel()).toContain("HTTP 404");
  });
});

describe("linking an item to the session", () => {
  it("/plane link stores it per session, shows it in the status line and the panel", async () => {
    const h = start();
    await h.command("link web-2");
    expect(h.links.get("s")).toMatchObject({
      identifier: "WEB-2",
      title: "Add dark mode",
      state: "Todo",
    });
    expect(h.statuses).toEqual([{ session: "s", text: "WEB-2 · Todo" }]);
    expect(h.panel()).toContain("Linked to this session");
    expect(h.panel()).toContain("WEB-2 Add dark mode · Todo");
    await h.press("linked-open");
    expect(h.panel()).toContain("WEB-2 Add dark mode");
  });

  it("the link tool links and unlinks, and a failure is reported without throwing", async () => {
    const h = start();
    expect(await h.invoke("plane.link", { identifier: "WEB-1" })).toMatchObject({
      status: "linked",
      identifier: "WEB-1",
    });
    expect(h.statuses.map((s) => s.text)).toEqual(["WEB-1 · In Progress"]);
    expect(await h.invoke("plane.link", { identifier: "WEB-2" })).toMatchObject({
      status: "linked",
    });
    expect(h.statuses.map((s) => s.text)).toEqual(["WEB-1 · In Progress", "WEB-2 · Todo"]);
    expect(await h.invoke("plane.link", { unlink: true })).toMatchObject({ status: "unlinked" });
    expect(h.statuses.map((s) => s.text)).toEqual(["WEB-1 · In Progress", "WEB-2 · Todo", ""]);
    expect(h.links.get("s")).toBeUndefined();
    expect(await h.invoke("plane.link", { identifier: "WEB-404" })).toMatchObject({
      status: "failed",
      note: expect.stringContaining("HTTP 404"),
    });
    expect(await h.invoke("plane.link", {})).toMatchObject({ status: "failed" });
  });

  it("the panel's Link and Unlink buttons do the same", async () => {
    const h = start();
    await h.command();
    await h.press("link:WEB-5");
    expect(h.links.get("s")?.identifier).toBe("WEB-5");
    await h.press("unlink");
    expect(h.links.get("s")).toBeUndefined();
    expect(h.panel()).not.toContain("Linked to this session");
  });

  it("each message shows the status line of the session that sent it, and nothing for one with no link", async () => {
    const h = start();
    await h.command("link WEB-1");
    const other = { scope: { ...scope, sessionId: "other" } };
    // A session with no link has nothing to show or to clear.
    await h.hook("message.before_request", other);
    expect(h.statuses).toEqual([{ session: "s", text: "WEB-1 · In Progress" }]);
    // The linked session's own message repeats nothing it already showed.
    await h.hook("message.before_request");
    expect(h.statuses).toHaveLength(1);
    // A link made elsewhere (another process) is shown the next time this session speaks.
    h.links.set("other", {
      identifier: "WEB-5",
      title: "Ship the footer",
      state: "In Progress",
      linkedAt: 1,
    });
    await h.hook("message.before_request", other);
    expect(h.statuses.at(-1)).toEqual({ session: "other", text: "WEB-5 · In Progress" });
  });

  it("notes the linked item to the model on each request, and to nobody else", async () => {
    const h = start();
    expect(await h.hook("model.before_request")).toEqual({ status: "unchanged" });
    await h.command("link WEB-1");
    const noted = (await h.hook("model.before_request")) as Instructions;
    expect(noted.value?.instructions[0]).toBe("base");
    expect(noted.value?.instructions[1]).toContain("WEB-1 “Fix the header” (state: In Progress)");
    expect(
      await h.hook("model.before_request", { scope: { ...scope, sessionId: "other" } }),
    ).toEqual({ status: "unchanged" });
  });

  it("linkInPrompt, statusSegment and segmentFormat are settings", async () => {
    const quiet = start({ linkInPrompt: false });
    await quiet.command("link WEB-1");
    expect(await quiet.hook("model.before_request")).toEqual({ status: "unchanged" });
    const hidden = start({ statusSegment: false });
    await hidden.command("link WEB-1");
    await hidden.hook("message.before_request");
    expect(hidden.statuses).toEqual([]);
    expect(hidden.panel()).toContain("Linked to this session");
    const custom = start({ segmentFormat: "[{identifier}] {title} ({state})" });
    await custom.command("link WEB-1");
    expect(custom.statuses.map((s) => s.text)).toEqual(["[WEB-1] Fix the header (In Progress)"]);
  });

  it("a hook never fails a request, even when Plane is not connected or the host refuses", async () => {
    const off = createHarness({ settings: null });
    harness = off;
    expect(await off.hook("model.before_request")).toEqual({ status: "unchanged" });
    expect(await off.hook("message.before_request")).toEqual({ status: "unchanged" });
  });

  it("only a published panel can be pressed: an unknown press is reported in the panel", async () => {
    const h = start();
    await h.press("bogus");
    await until(() => (h.panels.length > 0 ? true : undefined));
    expect(h.panel()).toContain("That action is no longer available.");
    void SPACE;
  });
});

describe("what one published view may hold", () => {
  it("keeps a crowded panel inside the host's node and group limits and says what it left out", async () => {
    const many = Array.from({ length: 60 }, (_, at) => ({
      id: `i-${at}`,
      name: `Task ${at}`,
      sequence_id: at + 100,
      priority: "none",
      state: { id: `s-${at % 12}`, name: `State ${at % 12}`, group: "started" },
      assignees: [{ id: "u-me", display_name: "jarod" }],
      labels: [],
      project: "p-web",
    }));
    const h = start(
      { panelItems: 10, scanPages: 1, perPage: 100 },
      {
        [`GET ${SPACE}/projects/p-web/work-items/`]: {
          status: 200,
          body: { results: many, next_page_results: false },
        },
      },
    );
    await h.command();
    const nodes = h.panelIds().length;
    expect(nodes).toBeLessThanOrEqual(128);
    expect(h.panel()).toMatch(/… \d+ more not shown/u);
    const top = h.panels.at(-1)?.root.children ?? [];
    expect(top.length).toBeLessThanOrEqual(32);
    expect(top.every((node) => (node.children?.length ?? 0) <= 32)).toBe(true);
  });
});
