import { describe, expect, it } from "vitest";
import * as f from "./fixtures.ts";
import { createHarness, ID, SETTINGS, type Harness, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, settings: Record<string, unknown> = SETTINGS) =>
  createHarness({ settings, routes });
const sentWrites = (h: Harness) => h.sent.filter((entry) => !entry.call.startsWith("GET"));
const BASE = "https://api.clickup.test/api/v2";
const NOON = Date.parse("2025-12-04T12:00:00Z");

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

describe("clickup_update", () => {
  it("changes a status: a card with the exact body, nothing sent before Approve, then exactly that body", async () => {
    const h = start();
    const call = h.invoke("clickup_update", { action: "status", id: ID, status: "In Review" });
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Fix the checkout 5xx alert → in review");
    expect(h.panel()).toContain(`PUT ${BASE}/task/${ID}`);
    expect(h.panel()).toContain('{\n "status": "in review"\n}');
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(approve);
    expect((await call) as unknown as Outcome).toMatchObject({
      status: "posted",
      note: "Fix the checkout 5xx alert is now in review",
    });
    expect(h.calls(`PUT /task/${ID}`)).toHaveLength(1);
    expect(h.calls(`PUT /task/${ID}`)[0]?.body).toEqual({ status: "in review" });
    expect(h.calls(`PUT /task/${ID}`)[0]?.destination).toBe("clickup-put");
    expect(h.calls(`PUT /task/${ID}`)[0]?.headers["Content-Type"]).toBe("application/json");
  });

  it("refuses a status the list does not have, naming the ones it has, and a no-op", async () => {
    const h = start();
    await expect(
      h.invoke("clickup_update", { action: "status", id: ID, status: "shipped" }),
    ).rejects.toThrow(
      /not a status of Sprint 12: to do, in progress, in review, blocked, complete/u,
    );
    await expect(
      h.invoke("clickup_update", { action: "status", id: ID, status: "in progress" }),
    ).rejects.toThrow(/already in progress/u);
    expect(sentWrites(h)).toHaveLength(0);
  });

  it("sets a due date as noon UTC without a time, and clears it with none", async () => {
    const h = start();
    const call = h.invoke("clickup_update", { action: "due", id: ID, due_on: "2025-12-04" });
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Due 2025-12-04: Fix the checkout 5xx alert");
    expect(h.panel()).toContain(`"due_date": ${NOON}`);
    expect(h.panel()).toContain('"due_date_time": false');
    await h.press(approve);
    expect(((await call) as unknown as Outcome).note).toBe(
      "Fix the checkout 5xx alert is due 2025-12-04",
    );
    expect(h.calls(`PUT /task/${ID}`)[0]?.body).toEqual({ due_date: NOON, due_date_time: false });
    const clear = h.invoke("clickup_update", { action: "due", id: ID, due_on: "none" });
    await h.press(await waitFor(h, "approve-"));
    await clear;
    expect(h.calls(`PUT /task/${ID}`)[1]?.body).toEqual({ due_date: null });
  });

  it("refuses a due date that is not a date, or missing", async () => {
    const h = start();
    for (const due_on of ["2025-13-40", "12/4", "2025-02-30", undefined])
      await expect(
        h.invoke("clickup_update", { action: "due", id: ID, ...(due_on ? { due_on } : {}) }),
      ).rejects.toThrow(/due_on/u);
    expect(h.sent.filter((entry) => entry.call.startsWith("GET /task/"))).toHaveLength(0);
  });

  it("comments: the exact text on the card, sent as comment_text without notifying everyone", async () => {
    const h = start();
    const text = "Rolling back.\n\n- a\n- “b”";
    const call = h.invoke("clickup_update", { action: "comment", id: ID, text });
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Comment on Fix the checkout 5xx alert");
    expect(h.panel()).toContain(`POST ${BASE}/task/${ID}/comment`);
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(approve);
    expect(((await call) as unknown as Outcome).note).toMatch(/commented on .*comment 458200/u);
    expect(h.calls(`POST /task/${ID}/comment`)[0]?.body).toEqual({
      comment_text: text,
      notify_all: false,
    });
  });

  it("creates a task in a list assigned to me, the whole body on the card", async () => {
    const h = start();
    const call = h.invoke("clickup_update", {
      action: "create",
      list_id: f.SPRINT.id,
      name: "Draft the changelog",
      description: "From the release branch.",
      due_on: "2025-12-04",
    });
    const approve = await waitFor(h, "approve-");
    const body = {
      name: "Draft the changelog",
      description: "From the release branch.",
      assignees: [183],
      due_date: NOON,
      due_date_time: false,
    };
    expect(h.panel()).toContain("Approve: Create “Draft the changelog”");
    expect(h.panel()).toContain(`in Sprint 12 · POST ${BASE}/list/${f.SPRINT.id}/task`);
    expect(h.panel()).toContain('"assignees": [\n 183\n ]');
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(approve);
    expect(((await call) as unknown as Outcome).note).toBe(
      "created “Draft the changelog” (86new99)",
    );
    expect(h.calls(`POST /list/${f.SPRINT.id}/task`)[0]?.body).toEqual(body);
  });

  it("refuses a bad create before any card", async () => {
    const h = start();
    const bad = (args: Record<string, unknown>, why: RegExp) =>
      expect(
        h.invoke("clickup_update", { action: "create", list_id: f.SPRINT.id, ...args }),
      ).rejects.toThrow(why);
    await bad({}, /name is required/u);
    await bad({ name: "x", due_on: "2025-13-40" }, /due_on/u);
    await bad({ name: "x", list_id: "abc" }, /list id/u);
    await bad({ name: "x".repeat(501) }, /limit is 500/u);
    expect(sentWrites(h)).toHaveLength(0);
  });

  it("Discard sends nothing and tells the model", async () => {
    const h = start();
    const call = h.invoke("clickup_update", { action: "status", id: ID, status: "blocked" });
    await h.press(await waitFor(h, "discard-"));
    expect(((await call) as unknown as Outcome).status).toBe("discarded");
    expect(sentWrites(h)).toHaveLength(0);
  });

  it("expires without an answer and sends nothing", async () => {
    const h = start();
    const out = (await h.invoke(
      "clickup_update",
      { action: "status", id: ID, status: "blocked" },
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
    await expect(
      h.invoke("clickup_update", { action: "status", id: ID, status: "blocked" }),
    ).rejects.toThrow(/No POST destination/u);
  });

  it("reports a server error after Approve as not confirmed, outcome unknown", async () => {
    const h = start({ [`PUT /task/${ID}`]: { status: 503, body: { err: "busy" } } });
    const call = h.invoke("clickup_update", { action: "status", id: ID, status: "blocked" });
    await h.press(await waitFor(h, "approve-"));
    const out = (await call) as unknown as Outcome;
    expect(out.status).toBe("failed");
    expect(out.note).toMatch(/Not confirmed: HTTP 503: busy/u);
  });
});

describe("the panel's own changes", () => {
  it("a status button stages the same card, Approve sends it, then the task is read again", async () => {
    const h = start();
    await h.command(ID);
    await h.press("status:2");
    expect(h.panel()).toContain("Approve: Fix the checkout 5xx alert → in review");
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(`PUT /task/${ID}`)).toHaveLength(1);
    // Opened, looked up for the card, read again after the change.
    expect(h.calls(`GET /task/${ID}`)).toHaveLength(3);
    // The current status is refused as a no-op.
    await h.press("status:1");
    expect(h.panel()).toContain("already in progress");
  });

  it("the quick due buttons count days from today in the account's zone, and No date clears", async () => {
    const h = start();
    await h.command(ID);
    await h.press("due:7");
    expect(h.panel()).toContain("Due 2025-11-28");
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(`PUT /task/${ID}`)[0]?.body).toEqual({
      due_date: Date.parse("2025-11-28T12:00:00Z"),
      due_date_time: false,
    });
    await h.press("due:none");
    expect(h.panel()).toContain("Clear the due date of");
    await h.press(await waitFor(h, "discard-"));
    expect(h.calls(`PUT /task/${ID}`)).toHaveLength(1);
  });

  it("the due field stages a due date card; a refusal keeps the text", async () => {
    const h = start();
    await h.command(ID);
    await h.type("due", " 2025-12-04 ");
    expect(h.panel()).toContain(`"due_date": ${NOON}`);
    await h.press(await waitFor(h, "discard-"));
    await h.type("due", "soon");
    expect(h.panel()).toContain("due_on is a date");
    expect(node(h, "due")?.value).toBe("soon");
  });

  it("the Comment field stages a comment card with the exact text; a refusal keeps the text", async () => {
    const h = start();
    await h.command(ID);
    await h.type("compose", "  On it.  ");
    expect(h.panel()).toContain("Approve: Comment on Fix the checkout 5xx alert");
    expect(h.panel()).toContain('"comment_text": "On it."');
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(`POST /task/${ID}/comment`)[0]?.body).toEqual({
      comment_text: "On it.",
      notify_all: false,
    });
    await h.type("compose", "   ");
    expect(h.panel()).toContain("text is required");
  });

  it("the New task field on a list stages a create in that list", async () => {
    const h = start();
    await h.command(`list ${f.SPRINT.id}`);
    await h.type("compose", "Call the bank");
    expect(h.panel()).toContain("Approve: Create “Call the bank”");
    expect(h.panel()).toContain("in Sprint 12");
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(`POST /list/${f.SPRINT.id}/task`)[0]?.body).toEqual({
      name: "Call the bank",
      assignees: [183],
    });
  });

  it("a field on my tasks or the workspaces is refused", async () => {
    const h = start();
    await h.command();
    expect(h.panelIds()).not.toContain("compose");
    await h.type("compose", "x");
    expect(h.panel()).toContain("Open a task, or a list, first.");
    await expect(h.type("elsewhere", "x")).rejects.toThrow(/Unsupported/u);
  });
});

const node = (h: Harness, id: string) => h.nodes().find((entry) => entry.nodeId === id);
