import { afterEach, describe, expect, it } from "vitest";
import { createHarness, SETTINGS, type Route } from "./harness.ts";
import { SPACE } from "./fixtures.ts";

let harness: ReturnType<typeof createHarness> | undefined;
afterEach(() => harness?.cleanup());
const start = (settings: Record<string, unknown> = {}, routes: Record<string, Route> = {}) => {
  harness = createHarness({ settings: { ...SETTINGS, ...settings }, routes });
  return harness;
};
type Outcome = { status: string; action: string; target: string; preview: string; note: string };

/** Runs a write tool, presses `button` on its staged card once it shows, and returns the tool's answer. */
async function decide(
  h: ReturnType<typeof createHarness>,
  tool: string,
  input: unknown,
  button: string,
) {
  const call = h.invoke(tool, input) as Promise<unknown> as Promise<Outcome>;
  const id = await until(() => h.panelIds().find((entry) => entry.startsWith(`${button}-`)));
  await h.press(id);
  return call;
}
async function until<T>(read: () => T | undefined): Promise<T> {
  for (let tries = 0; tries < 200; tries++) {
    const value = read();
    if (value !== undefined) return value;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error("timed out");
}
const body = (h: ReturnType<typeof createHarness>) =>
  JSON.parse(h.writes()[0]?.body ?? "null") as Record<string, unknown>;

describe("changes need the user's word", () => {
  it("sends nothing until Post, then sends exactly the previewed item with ids resolved from names", async () => {
    const h = start();
    const call = h.invoke("plane.item.create", {
      project: "WEB",
      title: "Fix <footer> & links",
      description: "First line\nsecond line\n\nNew paragraph",
      state: "todo",
      priority: "high",
      assignees: ["me", "ana"],
      labels: ["bug"],
    }) as Promise<unknown> as Promise<Outcome>;
    await until(() => h.panelIds().find((id) => id.startsWith("approve-")));
    expect(h.writes()).toEqual([]);
    expect(h.panel()).toContain("Approve: Create work item");
    expect(h.panel()).toContain("State: Todo");
    expect(h.panel()).toContain("Assignees: jarod, ana");
    await h.press(h.panelIds().find((id) => id.startsWith("approve-")) ?? "");
    const outcome = await call;
    expect(outcome).toMatchObject({ status: "posted", action: "Create work item" });
    expect(outcome.note).toBe("HTTP 201: created WEB-9");
    expect(h.writes()).toHaveLength(1);
    expect(h.writes()[0]).toMatchObject({ method: "POST", destination: "tracker-post" });
    expect(h.writes()[0]?.url.pathname).toBe(`${SPACE}/projects/p-web/work-items/`);
    expect(h.writes()[0]?.headers).toEqual({
      Accept: "application/json",
      "Content-Type": "application/json",
    });
    expect(body(h)).toEqual({
      name: "Fix <footer> & links",
      description_html: "<p>First line<br />second line</p><p>New paragraph</p>",
      state: "s-todo",
      priority: "high",
      assignees: ["u-me", "u-ana"],
      labels: ["l-bug"],
    });
    expect(h.panel()).toContain("Done: Create work item (HTTP 201: created WEB-9)");
  });

  it("Discard sends nothing and tells the model so", async () => {
    const h = start();
    const outcome = await decide(
      h,
      "plane.item.create",
      { project: "WEB", title: "Nope" },
      "discard",
    );
    expect(outcome.status).toBe("discarded");
    expect(h.writes()).toEqual([]);
    expect(h.panel()).toContain("Discarded: Create work item");
  });

  it("an unanswered proposal expires without sending, and its buttons are gone", async () => {
    const h = start();
    const outcome = (await h.invoke(
      "plane.item.comment",
      { identifier: "WEB-1", body: "hi" },
      3100,
    )) as unknown as Outcome;
    expect(outcome).toMatchObject({ status: "expired" });
    expect(h.writes()).toEqual([]);
    expect(h.panelIds().some((id) => id.startsWith("approve-"))).toBe(false);
    expect(h.panel()).toContain("Expired: Comment on WEB-1");
  });

  it("shows what an update changes, and PATCHes only that", async () => {
    const h = start();
    const outcome = await decide(
      h,
      "plane.item.update",
      {
        identifier: "web-1",
        state: "Done",
        priority: "low",
        labels: ["ui"],
        title: "Fix the header",
      },
      "approve",
    );
    expect(outcome.status).toBe("posted");
    expect(outcome.preview).toBe(
      ["State: In Progress → Done", "Priority: high → low", "Labels: bug → ui"].join("\n"),
    );
    expect(h.writes()[0]).toMatchObject({ method: "PATCH", destination: "tracker-patch" });
    expect(h.writes()[0]?.url.pathname).toBe(`${SPACE}/projects/p-web/work-items/i-1/`);
    expect(body(h)).toEqual({ state: "s-done", priority: "low", labels: ["l-ui"] });
  });

  it("refuses an update that changes nothing, before asking anyone", async () => {
    const h = start();
    await expect(
      h.invoke("plane.item.update", {
        identifier: "WEB-1",
        state: "In Progress",
        priority: "high",
      }),
    ).rejects.toThrow(/nothing to change/u);
    expect(h.panels).toEqual([]);
  });

  it("comments as HTML with the text escaped", async () => {
    const h = start();
    const outcome = await decide(
      h,
      "plane.item.comment",
      { identifier: "WEB-1", body: "a < b\n\nsecond" },
      "approve",
    );
    expect(outcome.status).toBe("posted");
    expect(h.writes()[0]?.url.pathname).toBe(`${SPACE}/projects/p-web/work-items/i-1/comments/`);
    expect(body(h)).toEqual({ comment_html: "<p>a &lt; b</p><p>second</p>" });
    expect(outcome.target).toContain("http://plane.test/acme/browse/WEB-1/");
  });

  it("creates and edits states", async () => {
    const created = start();
    expect(
      (
        await decide(
          created,
          "plane.state.create",
          { project: "WEB", name: "In Review", group: "started" },
          "approve",
        )
      ).status,
    ).toBe("posted");
    expect(body(created)).toEqual({ name: "In Review", group: "started", color: "#F59E0B" });
    const edited = start();
    const outcome = await decide(
      edited,
      "plane.state.update",
      { project: "WEB", state: "todo", name: "Ready", color: "#00ff00" },
      "approve",
    );
    expect(outcome.preview).toBe("Name: Todo → Ready\nColour: #aaaaaa → #00ff00");
    expect(edited.writes()[0]).toMatchObject({ method: "PATCH" });
    expect(body(edited)).toEqual({ name: "Ready", color: "#00ff00" });
    await expect(
      start().invoke("plane.state.update", { project: "WEB", state: "Todo", name: "Todo" }),
    ).rejects.toThrow(/nothing to change/u);
  });

  it("stateColors chooses the colour a new state gets", async () => {
    const h = start({ stateColors: { started: "#112233" } });
    await decide(
      h,
      "plane.state.create",
      { project: "WEB", name: "Review", group: "started" },
      "approve",
    );
    expect(body(h)).toMatchObject({ color: "#112233" });
  });

  it("names the missing label, member or state instead of guessing", async () => {
    const h = start();
    await expect(
      h.invoke("plane.item.create", { project: "WEB", title: "x", labels: ["nope"] }),
    ).rejects.toThrow(/No label “nope”. Labels: bug, ui/u);
    await expect(
      h.invoke("plane.item.create", { project: "WEB", title: "x", assignees: ["zed"] }),
    ).rejects.toThrow(/No member “zed” in this project. Members: jarod, ana/u);
    await expect(
      h.invoke("plane.item.create", { project: "WEB", title: "x", state: "Shipped" }),
    ).rejects.toThrow(/No state “Shipped”. States: Backlog, Todo/u);
    expect(h.writes()).toEqual([]);
  });

  it("refuses up front when no write destination covers the change", async () => {
    const h = start({ writes: [{ ...SETTINGS.writes[0] }] });
    await expect(
      h.invoke("plane.item.update", { identifier: "WEB-1", state: "Done" }),
    ).rejects.toThrow(/No PATCH destination covers/u);
    expect(h.panels).toEqual([]);
    const other = start({
      writes: [{ ...SETTINGS.writes[0], url: `${SETTINGS.writes[0]?.url}projects/p-api/` }],
    });
    await expect(other.invoke("plane.item.create", { project: "WEB", title: "x" })).rejects.toThrow(
      /No POST destination covers/u,
    );
  });

  it("reports a refusal after Post without claiming success, and a server error as unconfirmed", async () => {
    const refused = start(
      {},
      {
        [`POST ${SPACE}/projects/p-web/work-items/`]: {
          status: 400,
          body: { error: "Name is required" },
        },
      },
    );
    const outcome = await decide(
      refused,
      "plane.item.create",
      { project: "WEB", title: "x" },
      "approve",
    );
    expect(outcome).toMatchObject({ status: "failed" });
    expect(outcome.note).toContain("Not confirmed: HTTP 400: Name is required");
    expect(refused.panel()).toContain("Not confirmed: Create work item");
  });

  it("an answer withheld by the destination still counts as sent", async () => {
    const h = start(
      {},
      {
        [`POST ${SPACE}/projects/p-web/work-items/`]: {
          status: 201,
          body: "",
          withheld: "credential-bearing response withheld",
        },
      },
    );
    const outcome = await decide(h, "plane.item.create", { project: "WEB", title: "x" }, "approve");
    expect(outcome).toMatchObject({ status: "posted", note: "HTTP 201: created" });
  });

  it("a button pressed twice sends once", async () => {
    const h = start();
    const call = h.invoke("plane.item.comment", {
      identifier: "WEB-1",
      body: "once",
    }) as Promise<unknown> as Promise<Outcome>;
    const id = await until(() => h.panelIds().find((entry) => entry.startsWith("approve-")));
    await h.press(id);
    await call;
    expect(h.writes()).toHaveLength(1);
    const again = await h.press(id);
    expect(again).toMatchObject({ status: expect.stringContaining("Nothing to approve") });
    expect(h.writes()).toHaveLength(1);
  });
});
