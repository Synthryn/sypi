import { describe, expect, it } from "vitest";
import * as f from "./fixtures.ts";
import { createHarness, ID, SETTINGS, type Harness, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, settings: Record<string, unknown> = SETTINGS) =>
  createHarness({ settings, routes });
const sentWrites = (h: Harness) => h.sent.filter((entry) => !entry.call.startsWith("GET"));
const BASE = "https://app.asana.test/api/1.0";

/** The id of the first panel node whose id starts with `prefix`, waiting for the panel to show it. */
async function waitFor(h: Harness, prefix: string): Promise<string> {
  for (let tries = 0; tries < 200; tries++) {
    const found = h.panelIds().find((id) => id.startsWith(prefix));
    if (found) return found;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error(`no ${prefix} in ${h.panelIds().join(", ")}`);
}
interface Outcome {
  status: string;
  action: string;
  target: string;
  preview: string;
  note: string;
}

describe("asana_update", () => {
  it("completes: a card with the exact body, nothing sent before Approve, then exactly that body", async () => {
    const h = start();
    const call = h.invoke("asana_update", { action: "complete", id: ID });
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Complete Fix the checkout 5xx alert");
    expect(h.panel()).toContain(`PUT ${BASE}/tasks/${ID}`);
    expect(h.panel()).toContain('{\n "data": {\n "completed": true\n }\n}');
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(approve);
    const done = (await call) as unknown as Outcome;
    expect(done).toMatchObject({
      status: "posted",
      note: "Fix the checkout 5xx alert is complete",
    });
    expect(h.calls(`PUT /tasks/${ID}`)).toHaveLength(1);
    expect(h.calls(`PUT /tasks/${ID}`)[0]?.body).toEqual({ data: { completed: true } });
    expect(h.calls(`PUT /tasks/${ID}`)[0]?.destination).toBe("asana-put");
    expect(h.calls(`PUT /tasks/${ID}`)[0]?.headers["Content-Type"]).toBe("application/json");
    expect(h.panel()).toContain("Done: Complete Fix the checkout 5xx alert");
  });

  it("reopens a completed task, and refuses a no-op before any card", async () => {
    const h = start();
    const call = h.invoke("asana_update", { action: "uncomplete", id: f.DONE.gid });
    await h.press(await waitFor(h, "approve-"));
    expect(((await call) as unknown as Outcome).note).toBe("Ship the beta is incomplete");
    expect(h.calls(`PUT /tasks/${f.DONE.gid}`)[0]?.body).toEqual({ data: { completed: false } });
    await expect(h.invoke("asana_update", { action: "uncomplete", id: ID })).rejects.toThrow(
      /already incomplete/u,
    );
    await expect(h.invoke("asana_update", { action: "complete", id: f.DONE.gid })).rejects.toThrow(
      /already complete/u,
    );
  });

  it("comments: the exact text on the card, sent as the story's text", async () => {
    const h = start();
    const text = "Rolling back.\n\n- a\n- “b”";
    const call = h.invoke("asana_update", { action: "comment", id: ID, text });
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Comment on Fix the checkout 5xx alert");
    expect(h.panel()).toContain(`POST ${BASE}/tasks/${ID}/stories`);
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(approve);
    expect(((await call) as unknown as Outcome).note).toMatch(
      /commented on .*story 1400000000000009/u,
    );
    expect(h.calls(`POST /tasks/${ID}/stories`)[0]?.body).toEqual({ data: { text } });
  });

  it("creates a task assigned to me in the workspace and a project, the whole body on the card", async () => {
    const h = start();
    const call = h.invoke("asana_update", {
      action: "create",
      name: "Draft the changelog",
      notes: "From the release branch.",
      due_on: "2025-12-04",
      project: f.LAUNCH.gid,
    });
    const approve = await waitFor(h, "approve-");
    const body = {
      name: "Draft the changelog",
      workspace: f.WORKSPACE.gid,
      assignee: "me",
      projects: [f.LAUNCH.gid],
      notes: "From the release branch.",
      due_on: "2025-12-04",
    };
    expect(h.panel()).toContain("Approve: Create “Draft the changelog”");
    expect(h.panel()).toContain(`in Launch · POST ${BASE}/tasks`);
    const strings = Object.entries(body).filter(
      (entry): entry is [string, string] => typeof entry[1] === "string",
    );
    for (const [key, value] of strings) expect(h.panel()).toContain(`"${key}": "${value}"`);
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(approve);
    expect(((await call) as unknown as Outcome).note).toBe(
      "created “Draft the changelog” (1200000000000099)",
    );
    expect(h.calls("POST /tasks")[0]?.body).toEqual({ data: body });
  });

  it("refuses a bad create before any card", async () => {
    const h = start();
    const bad = (args: Record<string, unknown>, why: RegExp) =>
      expect(h.invoke("asana_update", { action: "create", ...args })).rejects.toThrow(why);
    await bad({}, /name is required/u);
    await bad({ name: "x", due_on: "2025-13-40" }, /due_on/u);
    await bad({ name: "x", project: "abc" }, /project id/u);
    await bad({ name: "x".repeat(501) }, /limit is 500/u);
    expect(sentWrites(h)).toHaveLength(0);
  });

  it("Discard sends nothing and tells the model", async () => {
    const h = start();
    const call = h.invoke("asana_update", { action: "complete", id: ID });
    await h.press(await waitFor(h, "discard-"));
    expect(((await call) as unknown as Outcome).status).toBe("discarded");
    expect(sentWrites(h)).toHaveLength(0);
  });

  it("expires without an answer and sends nothing", async () => {
    const h = start();
    const out = (await h.invoke(
      "asana_update",
      { action: "complete", id: ID },
      3010,
    )) as unknown as Outcome;
    expect(out.status).toBe("expired");
    expect(sentWrites(h)).toHaveLength(0);
  });

  it("is refused up front when no POST or PUT destination covers it", async () => {
    const readOnly = {
      ...SETTINGS,
      destinations: SETTINGS.destinations.filter((entry) => entry.method === "GET"),
    };
    const h = start({}, readOnly);
    await expect(h.invoke("asana_update", { action: "complete", id: ID })).rejects.toThrow(
      /No POST destination/u,
    );
  });

  it("reports a server error after Approve as not confirmed, outcome unknown", async () => {
    const h = start({
      [`PUT /tasks/${ID}`]: { status: 503, body: { errors: [{ message: "busy" }] } },
    });
    const call = h.invoke("asana_update", { action: "complete", id: ID });
    await h.press(await waitFor(h, "approve-"));
    const out = (await call) as unknown as Outcome;
    expect(out.status).toBe("failed");
    expect(out.note).toMatch(/Not confirmed: HTTP 503: busy/u);
  });
});

describe("the panel's own changes", () => {
  it("Complete stages the same card and Approve completes, then the task is read again", async () => {
    const h = start();
    await h.command(ID);
    await h.press("complete");
    expect(h.panel()).toContain("Approve: Complete Fix the checkout 5xx alert");
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(`PUT /tasks/${ID}`)).toHaveLength(1);
    // Opened, looked up for the card, read again after the change.
    expect(h.calls(`GET /tasks/${ID}`)).toHaveLength(3);
  });

  it("the Comment field stages a comment card with the exact text; a refusal keeps the text", async () => {
    const h = start();
    await h.command(ID);
    await h.type("compose", "  On it.  ");
    expect(h.panel()).toContain("Approve: Comment on Fix the checkout 5xx alert");
    expect(h.panel()).toContain('"text": "On it."');
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(`POST /tasks/${ID}/stories`)[0]?.body).toEqual({ data: { text: "On it." } });
    await h.type("compose", "   ");
    expect(h.panel()).toContain("text is required");
  });

  it("the New task field on my tasks stages a create; in a project it names that project", async () => {
    const h = start();
    await h.command();
    await h.type("compose", "Call the bank");
    expect(h.panel()).toContain("Approve: Create “Call the bank”");
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls("POST /tasks")[0]?.body).toEqual({
      data: { name: "Call the bank", workspace: f.WORKSPACE.gid, assignee: "me" },
    });
    await h.command(`project ${f.LAUNCH.gid}`);
    await h.type("compose", "Plan the demo");
    expect(h.panel()).toContain("in Launch");
    await h.press(await waitFor(h, "discard-"));
    expect(h.calls("POST /tasks")).toHaveLength(1);
  });

  it("a field on the projects list is refused", async () => {
    const h = start();
    await h.press("tab:projects").catch(() => undefined);
    await h.command("projects");
    expect(h.panelIds()).not.toContain("compose");
    await h.type("compose", "x");
    expect(h.panel()).toContain("Open a task or your task list first.");
  });
});
