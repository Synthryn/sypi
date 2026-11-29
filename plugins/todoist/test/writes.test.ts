import { describe, expect, it } from "vitest";
import * as f from "./fixtures.ts";
import { createHarness, ID, SETTINGS, type Harness, type Route } from "./harness.ts";

const start = (routes: Record<string, Route> = {}, settings: Record<string, unknown> = SETTINGS) =>
  createHarness({ settings, routes });
const sentWrites = (h: Harness) => h.sent.filter((entry) => !entry.call.startsWith("GET"));
const BASE = "https://api.todoist.test/rest/v2";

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
const update = (h: Harness, input: Record<string, unknown>) => h.invoke("todoist_update", input);
const approved = async (h: Harness, call: Promise<unknown>) => {
  await h.press(await waitFor(h, "approve-"));
  return (await call) as Outcome;
};

describe("todoist_update", () => {
  it("completes: a card with the request line, nothing sent before Approve, then one POST to /close", async () => {
    const h = start();
    const call = update(h, { action: "complete", id: ID });
    const approve = await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Complete Fix the checkout 5xx alert");
    expect(h.panel()).toContain(`POST ${BASE}/tasks/${ID}/close`);
    expect(h.panel()).toContain("(no request body)");
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(approve);
    expect(await call).toMatchObject({
      status: "posted",
      note: "Fix the checkout 5xx alert is complete",
    });
    const sent = h.calls(`POST /tasks/${ID}/close`);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.destination).toBe("todoist-post");
    expect(sent[0]?.headers["Content-Type"]).toBeUndefined();
    expect(h.panel()).toContain("Done: Complete Fix the checkout 5xx alert");
  });

  it("reopens a completed task by id (the API no longer serves it), and refuses an active one", async () => {
    const h = start();
    const call = update(h, { action: "reopen", id: f.DONE_ID });
    expect(((await approved(h, call)) as Outcome).note).toBe(`${f.DONE_ID} is incomplete`);
    expect(h.calls(`POST /tasks/${f.DONE_ID}/reopen`)).toHaveLength(1);
    await expect(update(h, { action: "reopen", id: ID })).rejects.toThrow(/already incomplete/u);
    await expect(update(h, { action: "complete", id: f.DONE_ID })).rejects.toThrow(/HTTP 404/u);
  });

  it("edits: only what differs goes in the body, exactly as the card shows it", async () => {
    const h = start();
    const call = update(h, {
      action: "update",
      id: ID,
      content: "Fix the checkout 5xx alert",
      priority: "p4",
      due_string: "tomorrow 5pm",
      labels: ["urgent", "oncall"],
    });
    await waitFor(h, "approve-");
    expect(h.panel()).toContain(
      "Approve: Edit labels, priority, due date of Fix the checkout 5xx alert",
    );
    expect(h.panel()).toContain(`POST ${BASE}/tasks/${ID}`);
    expect(h.panel()).toContain('"due_string": "tomorrow 5pm"');
    expect(sentWrites(h)).toHaveLength(0);
    expect((await approved(h, call)).status).toBe("posted");
    expect(h.calls(`POST /tasks/${ID}`)[0]?.body).toEqual({
      priority: 1,
      due_string: "tomorrow 5pm",
      labels: ["urgent", "oncall"],
    });
    expect(h.calls(`POST /tasks/${ID}`)[0]?.headers["Content-Type"]).toBe("application/json");
  });

  it("refuses an edit that changes nothing or names nothing, and a bad priority", async () => {
    const h = start();
    await expect(update(h, { action: "update", id: ID, priority: "p1" })).rejects.toThrow(
      /already has that/u,
    );
    await expect(update(h, { action: "update", id: ID })).rejects.toThrow(/Name what to change/u);
    await expect(update(h, { action: "update", id: ID, priority: "urgent" })).rejects.toThrow(
      /p1 \(urgent\)/u,
    );
    await expect(update(h, { action: "update", id: ID, project_id: f.WORK.id })).rejects.toThrow(
      /new task/u,
    );
    await expect(update(h, { action: "update", id: ID, due_string: " " })).rejects.toThrow(
      /due_string/u,
    );
    expect(sentWrites(h)).toHaveLength(0);
  });

  it("comments: the exact text on the card, sent with the task id", async () => {
    const h = start();
    const text = "Rolling back.\n\n- a\n- “b”";
    const call = update(h, { action: "comment", id: ID, text });
    await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Comment on Fix the checkout 5xx alert");
    expect(h.panel()).toContain(`POST ${BASE}/comments`);
    expect(sentWrites(h)).toHaveLength(0);
    expect((await approved(h, call)).note).toMatch(/commented on .*comment 7009/u);
    expect(h.calls("POST /comments")[0]?.body).toEqual({ task_id: ID, content: text });
  });

  it("creates a task with a natural-language due string passed through, in a project, the whole body on the card", async () => {
    const h = start();
    const call = update(h, {
      action: "create",
      content: "Draft the changelog",
      description: "From the release branch.",
      project_id: f.WORK.id,
      labels: ["calls"],
      priority: "p2",
      due_string: "every friday at 4pm",
    });
    await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Create “Draft the changelog”");
    expect(h.panel()).toContain(`in Work · POST ${BASE}/tasks`);
    expect(h.panel()).toContain('"due_string": "every friday at 4pm"');
    expect(sentWrites(h)).toHaveLength(0);
    expect((await approved(h, call)).note).toBe("created “Draft the changelog” (6001000099)");
    expect(h.calls("POST /tasks")[0]?.body).toEqual({
      content: "Draft the changelog",
      description: "From the release branch.",
      project_id: f.WORK.id,
      labels: ["calls"],
      priority: 3,
      due_string: "every friday at 4pm",
    });
  });

  it("refuses a bad create before any card", async () => {
    const h = start();
    const bad = (args: Record<string, unknown>, why: RegExp) =>
      expect(update(h, { action: "create", ...args })).rejects.toThrow(why);
    await bad({}, /content is required/u);
    await bad({ content: "x", project_id: "a b" }, /project id/u);
    await bad({ content: "x", project_id: "999" }, /HTTP 404/u);
    await bad({ content: "x".repeat(501) }, /limit is 500/u);
    await bad({ content: "x", labels: [1] }, /labels/u);
    expect(sentWrites(h)).toHaveLength(0);
  });

  it("turns a todo list into tasks behind one approval: every body on the card, sent in order", async () => {
    const h = start();
    const items = [
      { content: "Write the spec", priority: "p1" },
      { content: "Review the spec", due_string: "friday", project_id: f.WORK.id },
      { content: "Ship it", labels: ["calls"] },
    ];
    const call = update(h, { action: "create_many", items });
    await waitFor(h, "approve-");
    expect(h.panel()).toContain("Approve: Create 3 tasks");
    expect(h.panel()).toContain(`POST ${BASE}/tasks, once per task, in this order`);
    for (const one of items) expect(h.panel()).toContain(`"content": "${one.content}"`);
    expect(sentWrites(h)).toHaveLength(0);
    expect((await approved(h, call)).note).toBe("created 3 tasks");
    expect(h.calls("POST /tasks").map((sent) => sent.body["content"])).toEqual(
      items.map((one) => one.content),
    );
    expect(h.calls("POST /tasks")[0]?.body).toEqual({ content: "Write the spec", priority: 4 });
  });

  it("stops a batch at the first failure and says how far it got", async () => {
    let posts = 0;
    const h = start({
      "POST /tasks": ({ body }) =>
        ++posts === 2
          ? { status: 400, body: "Invalid due string" }
          : { body: { ...f.NODUE, id: `60019${posts}`, content: body["content"] } },
    });
    const call = update(h, {
      action: "create_many",
      items: [
        { content: "One" },
        { content: "Two", due_string: "never o'clock" },
        { content: "Three" },
      ],
    });
    const out = await approved(h, call);
    expect(out.status).toBe("failed");
    expect(out.note).toMatch(
      /Not confirmed: created 1 of 3; stopped at “Two”: HTTP 400: Invalid due string/u,
    );
    expect(h.calls("POST /tasks")).toHaveLength(2);
  });

  it("refuses a bad batch before any card", async () => {
    const h = start();
    const bad = (items: unknown, why: RegExp) =>
      expect(update(h, { action: "create_many", items })).rejects.toThrow(why);
    await bad(undefined, /1 to 25/u);
    await bad([], /1 to 25/u);
    await bad(
      Array.from({ length: 26 }, () => ({ content: "x" })),
      /1 to 25/u,
    );
    await bad([{ content: "ok" }, "nope"], /items\[1\]/u);
    await bad([{ content: "ok" }, {}], /content is required/u);
    await bad(
      [
        { content: "x", project_id: "999" },
        { content: "y", project_id: f.WORK.id },
      ],
      /No project 999/u,
    );
    await bad(
      Array.from({ length: 25 }, () => ({ content: "x".repeat(400) })),
      /too long to show/u,
    );
    expect(sentWrites(h)).toHaveLength(0);
  });

  it("Discard sends nothing and tells the model", async () => {
    const h = start();
    const call = update(h, { action: "complete", id: ID });
    await h.press(await waitFor(h, "discard-"));
    expect(((await call) as unknown as Outcome).status).toBe("discarded");
    expect(sentWrites(h)).toHaveLength(0);
  });

  it("expires without an answer and sends nothing", async () => {
    const h = start();
    const out = (await h.invoke(
      "todoist_update",
      { action: "complete", id: ID },
      3010,
    )) as unknown as Outcome;
    expect(out.status).toBe("expired");
    expect(sentWrites(h)).toHaveLength(0);
  });

  it("is refused up front when no POST destination covers it", async () => {
    const readOnly = {
      ...SETTINGS,
      destinations: SETTINGS.destinations.filter((entry) => entry.method === "GET"),
    };
    const h = start({}, readOnly);
    await expect(update(h, { action: "complete", id: ID })).rejects.toThrow(/No POST destination/u);
  });

  it("reports a server error after Approve as not confirmed, outcome unknown", async () => {
    const h = start({ [`POST /tasks/${ID}/close`]: { status: 503, body: "busy" } });
    const call = update(h, { action: "complete", id: ID });
    const out = await approved(h, call);
    expect(out.status).toBe("failed");
    expect(out.note).toMatch(/Not confirmed: HTTP 503: busy/u);
  });
});

describe("the panel's own changes", () => {
  it("Complete stages a card; Approve completes and shows the list again with a way to reopen", async () => {
    // Like Todoist: once completed, the task is no longer served by id.
    let closed = false;
    const h = start({
      [`GET /tasks/${ID}`]: () =>
        closed ? { status: 404, body: "Task not found" } : { body: f.TASK },
      [`POST /tasks/${ID}/close`]: () => {
        closed = true;
        return { status: 204, body: "" };
      },
      [`POST /tasks/${ID}/reopen`]: { status: 204, body: "" },
    });
    await h.command(ID);
    await h.press("complete");
    expect(h.panel()).toContain("Approve: Complete Fix the checkout 5xx alert");
    expect(sentWrites(h)).toHaveLength(0);
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(`POST /tasks/${ID}/close`)).toHaveLength(1);
    // The completed task is no longer served by id: the list is shown, with Completed here.
    expect(h.panelIds()).toContain("tab:today");
    expect(h.nodes().find((entry) => entry.nodeId === "undo:0")?.label).toBe(
      "Reopen: Fix the checkout 5xx alert",
    );
    await h.press("undo:0");
    expect(h.panel()).toContain("Approve: Reopen Fix the checkout 5xx alert");
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(`POST /tasks/${ID}/reopen`)).toHaveLength(1);
    expect(h.panelIds()).not.toContain("undo:0");
  });

  it("the priority buttons stage an edit, and the current one is refused as no change", async () => {
    const h = start();
    await h.command(ID);
    await h.press("prio:1");
    expect(h.panel()).toContain("already has that");
    await h.press("prio:3");
    expect(h.panel()).toContain("Approve: Edit priority of Fix the checkout 5xx alert");
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(`POST /tasks/${ID}`)[0]?.body).toEqual({ priority: 2 });
  });

  it("the Rename and Due fields stage edits with the exact text", async () => {
    const h = start();
    await h.command(ID);
    await h.type("edit-content", "  Fix the checkout alert  ");
    expect(h.panel()).toContain('"content": "Fix the checkout alert"');
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls(`POST /tasks/${ID}`)[0]?.body).toEqual({ content: "Fix the checkout alert" });
    await h.type("edit-due", "tomorrow 5pm");
    expect(h.panel()).toContain("Approve: Edit due date of");
    await h.press(await waitFor(h, "discard-"));
    expect(h.calls(`POST /tasks/${ID}`)).toHaveLength(1);
    await h.type("edit-content", "   ");
    expect(h.panel()).toContain("content is required");
  });

  it("the Comment field stages a comment card with the exact text; a refusal keeps the text", async () => {
    const h = start();
    await h.command(ID);
    await h.type("compose", "  On it.  ");
    expect(h.panel()).toContain("Approve: Comment on Fix the checkout 5xx alert");
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls("POST /comments")[0]?.body).toEqual({ task_id: ID, content: "On it." });
    await h.type("compose", "   ");
    expect(h.panel()).toContain("text is required");
  });

  it("quick add: on Today the task is due today; the Due field's words are passed through as due_string", async () => {
    const h = start();
    await h.command();
    await h.type("compose", "Call the bank");
    expect(h.panel()).toContain("Approve: Create “Call the bank”");
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls("POST /tasks")[0]?.body).toEqual({
      content: "Call the bank",
      due_string: "today",
    });
    await h.type("quick-due", "every weekday at 9am");
    expect(h.panel()).toContain("The next new task is due every weekday at 9am.");
    expect(h.nodes().find((entry) => entry.nodeId === "quick-due")?.value).toBe(
      "every weekday at 9am",
    );
    await h.type("compose", "Stand-up notes");
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls("POST /tasks")[1]?.body).toEqual({
      content: "Stand-up notes",
      due_string: "every weekday at 9am",
    });
    // The due string was used once.
    expect(h.nodes().find((entry) => entry.nodeId === "quick-due")?.value).toBe("");
  });

  it("quick add in a project names it, under a label carries it, in Upcoming sets no date", async () => {
    const h = start();
    await h.command("project work");
    await h.type("compose", "Plan the demo");
    expect(h.panel()).toContain("in Work");
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls("POST /tasks")[0]?.body).toEqual({
      content: "Plan the demo",
      project_id: f.WORK.id,
    });
    await h.command("label calls");
    await h.type("compose", "Phone Ana");
    await h.press(await waitFor(h, "discard-"));
    await h.command("upcoming");
    await h.type("compose", "Someday");
    await h.press(await waitFor(h, "approve-"));
    expect(h.calls("POST /tasks").map((sent) => sent.body)).toEqual([
      { content: "Plan the demo", project_id: f.WORK.id },
      { content: "Someday" },
    ]);
  });

  it("a field on the projects list is refused", async () => {
    const h = start();
    await h.command("projects");
    expect(h.panelIds()).not.toContain("compose");
    await h.type("compose", "x");
    expect(h.panel()).toContain("Open a task or a task list first.");
    await h.type("quick-due", "tomorrow");
    expect(h.panel()).toContain("Open a task list first.");
    await expect(h.type("elsewhere", "x")).rejects.toThrow(/Unsupported/u);
  });
});
