import { afterEach, describe, expect, it } from "vitest";
import { SITE_CLOUD, SITE_DC } from "./fixtures.ts";
import { createHarness, type Flavor, type Route } from "./harness.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

let harness: ReturnType<typeof createHarness> | undefined;
afterEach(() => harness?.cleanup());
const start = (
  flavor: Flavor = "cloud",
  settings?: Record<string, unknown>,
  routes: Route[] = [],
) => {
  harness = createHarness({ flavor, routes, ...(settings ? { settings } : {}) });
  return harness;
};
type Outcome = { status: string; action: string; target: string; preview: string; note: string };
type H = ReturnType<typeof createHarness>;
const SITES = { cloud: SITE_CLOUD, datacenter: SITE_DC };

const button = (h: H, kind: string) => h.panelIds().find((entry) => entry.startsWith(`${kind}-`));
/** The card's `kind` button, once the panel shows it. */
const shownButton = (h: H, kind: string) =>
  eventually(() => {
    const id = button(h, kind);
    if (id === undefined) throw new Error(`no ${kind} button`);
    return id;
  });
/** Runs a write tool, presses `kind` (approve or discard) on its staged card once it shows, and returns the answer. */
async function decide(h: H, tool: string, input: unknown, kind: string) {
  const call = h.invoke(tool, input) as Promise<unknown> as Promise<Outcome>;
  await h.press(await shownButton(h, kind));
  return call;
}
const doc = (...content: unknown[]) => ({ type: "doc", version: 1, content });

describe("changes need the user's word", () => {
  it("sends nothing until Post, then POSTs exactly the previewed comment: a document on Cloud", async () => {
    const h = start("cloud");
    const call = h.invoke("jira_comment", {
      key: "eng-1",
      body: "Fixed in **PR 12**.\n\nThanks!",
    }) as Promise<unknown> as Promise<Outcome>;
    await shownButton(h, "approve");
    expect(h.mutations()).toEqual([]);
    expect(h.panel()).toContain("Approve: Comment on ENG-1");
    expect(h.panel()).toContain("Fixed in **PR 12**.");
    await h.press(button(h, "approve") ?? "");
    const outcome = await call;
    expect(outcome).toMatchObject({ status: "posted", note: "commented on ENG-1" });
    expect(h.mutations()).toEqual([
      {
        destination: "jira-post",
        method: "POST",
        url: "https://acme.atlassian.net/rest/api/3/issue/ENG-1/comment",
        headers: { Accept: "application/json", "Content-Type": "application/json" },
        body: {
          body: doc(
            {
              type: "paragraph",
              content: [
                { type: "text", text: "Fixed in " },
                { type: "text", text: "PR 12", marks: [{ type: "strong" }] },
                { type: "text", text: "." },
              ],
            },
            { type: "paragraph", content: [{ type: "text", text: "Thanks!" }] },
          ),
        },
      },
    ]);
    expect(h.panel()).toContain("Done: Comment on ENG-1 (commented on ENG-1)");
  });

  it("sends the comment text as it is on Data Center, to the v2 endpoint under the context path", async () => {
    const h = start("datacenter");
    const outcome = await decide(
      h,
      "jira_comment",
      { key: "ENG-1", body: "h2. Note\nSee {{x}}" },
      "approve",
    );
    expect(outcome.status).toBe("posted");
    expect(h.mutations()[0]).toMatchObject({
      method: "POST",
      url: "https://jira.example.org/jira/rest/api/2/issue/ENG-1/comment",
      body: { body: "h2. Note\nSee {{x}}" },
    });
  });

  it.each(["cloud", "datacenter"] as const)(
    "%s: Discard sends nothing and tells the model so",
    async (flavor) => {
      const h = start(flavor);
      const outcome = await decide(h, "jira_comment", { key: "ENG-1", body: "Nope" }, "discard");
      expect(outcome.status).toBe("discarded");
      expect(h.mutations()).toEqual([]);
      expect(h.panel()).toContain("Discarded: Comment on ENG-1");
    },
  );

  it("shows a long comment whole, to its last paragraph, before Post", async () => {
    const h = start();
    const body = `${"A paragraph.\n\n".repeat(200)}The last paragraph.`;
    const call = h.invoke("jira_comment", { key: "ENG-1", body });
    await shownButton(h, "approve");
    expect(h.panel()).toContain(body);
    expect(h.mutations()).toEqual([]);
    await h.press(button(h, "discard") ?? "");
    await call;
  });

  it("an unanswered proposal expires without sending, and its buttons are gone", async () => {
    const h = start();
    const outcome = (await h.invoke(
      "jira_comment",
      { key: "ENG-1", body: "Late" },
      3010,
    )) as unknown as Outcome;
    expect(outcome.status).toBe("expired");
    expect(h.mutations()).toEqual([]);
    expect(button(h, "approve")).toBeUndefined();
  });

  it.each(["cloud", "datacenter"] as const)(
    "%s: a transition is found by name, id or target status and POSTed by id",
    async (flavor) => {
      const h = start(flavor);
      const call = h.invoke("jira_transition", {
        key: "ENG-1",
        transition: "done",
      }) as Promise<unknown> as Promise<Outcome>;
      await shownButton(h, "approve");
      expect(h.panel()).toContain("Approve: Move ENG-1 to Done");
      expect(h.panel()).toContain("Status: In Progress → Done");
      expect(h.mutations()).toEqual([]);
      await h.press(button(h, "approve") ?? "");
      expect(await call).toMatchObject({ status: "posted", note: "moved ENG-1 to Done" });
      expect(h.mutations()).toHaveLength(1);
      expect(h.mutations()[0]).toMatchObject({
        method: "POST",
        url: `${SITES[flavor]}/rest/api/${flavor === "cloud" ? 3 : 2}/issue/ENG-1/transitions`,
        body: { transition: { id: "31" } },
      });
      harness?.cleanup();
      const byId = start(flavor);
      await decide(byId, "jira_transition", { key: "ENG-1", transition: "41" }, "approve");
      expect(byId.mutations()[0]?.body).toEqual({ transition: { id: "41" } });
      harness?.cleanup();
      const byName = start(flavor);
      await decide(
        byName,
        "jira_transition",
        { key: "ENG-1", transition: "Send to review" },
        "approve",
      );
      expect(byName.mutations()[0]?.body).toEqual({ transition: { id: "41" } });
    },
  );

  it("a transition that is not available names the ones that are", async () => {
    const h = start();
    await expect(
      h.invoke("jira_transition", { key: "ENG-1", transition: "Blocked" }),
    ).rejects.toThrow(
      /No transition “Blocked” for ENG-1. Available: Start progress → In Progress, Done, Send to review → In Review/u,
    );
    expect(h.mutations()).toEqual([]);
  });

  it("creates an issue: fields in the shape of the version, the document for the description on Cloud", async () => {
    const h = start("cloud");
    const call = h.invoke("jira_create", {
      project: "eng",
      summary: "Fix footer links",
      description: "First line\n\n- one\n- two",
      type: "Bug",
      priority: "High",
      labels: ["ui", "footer"],
    }) as Promise<unknown> as Promise<Outcome>;
    await shownButton(h, "approve");
    expect(h.mutations()).toEqual([]);
    expect(h.panel()).toContain("Approve: Create issue");
    expect(h.panel()).toContain("Type: Bug");
    expect(h.panel()).toContain("Labels: ui, footer");
    await h.press(button(h, "approve") ?? "");
    const outcome = await call;
    expect(outcome).toMatchObject({
      status: "posted",
      action: "Create issue",
      note: "created ENG-9",
    });
    expect(h.mutations()[0]).toMatchObject({
      method: "POST",
      url: "https://acme.atlassian.net/rest/api/3/issue",
    });
    expect(h.mutations()[0]?.body).toEqual({
      fields: {
        project: { key: "ENG" },
        summary: "Fix footer links",
        issuetype: { name: "Bug" },
        description: doc(
          { type: "paragraph", content: [{ type: "text", text: "First line" }] },
          {
            type: "bulletList",
            content: [
              {
                type: "listItem",
                content: [{ type: "paragraph", content: [{ type: "text", text: "one" }] }],
              },
              {
                type: "listItem",
                content: [{ type: "paragraph", content: [{ type: "text", text: "two" }] }],
              },
            ],
          },
        ),
        priority: { name: "High" },
        labels: ["ui", "footer"],
      },
    });
  });

  it("creates on Data Center with a text description, the default project and issue type", async () => {
    const h = start("datacenter", {
      destinations: [
        { destinationId: "jira-get", destinationRevision: "r1", method: "GET", url: `${SITE_DC}/` },
        {
          destinationId: "jira-post",
          destinationRevision: "r1",
          method: "POST",
          url: `${SITE_DC}/`,
        },
      ],
      project: "ops",
      issueType: "Story",
    });
    const outcome = await decide(
      h,
      "jira_create",
      { summary: "Rotate keys", description: "Every 90 days" },
      "approve",
    );
    expect(outcome.status).toBe("posted");
    expect(h.mutations()[0]).toMatchObject({ url: `${SITE_DC}/rest/api/2/issue` });
    expect(h.mutations()[0]?.body).toEqual({
      fields: {
        project: { key: "OPS" },
        summary: "Rotate keys",
        issuetype: { name: "Story" },
        description: "Every 90 days",
      },
    });
  });

  it("refuses what is incomplete before showing anything", async () => {
    const h = start();
    await expect(h.invoke("jira_create", { summary: "x" })).rejects.toThrow(
      /Name the project key/u,
    );
    await expect(h.invoke("jira_create", { project: "ENG", summary: " " })).rejects.toThrow(
      /summary is required/u,
    );
    await expect(
      h.invoke("jira_create", { project: "ENG", summary: "x", labels: ["a b"] }),
    ).rejects.toThrow(/cannot contain spaces/u);
    await expect(h.invoke("jira_comment", { key: "ENG-1", body: " " })).rejects.toThrow(
      /body is required/u,
    );
    await expect(h.invoke("jira_transition", { key: "ENG-1", transition: "" })).rejects.toThrow(
      /transition is required/u,
    );
    expect(h.panels).toHaveLength(0);
    expect(h.mutations()).toEqual([]);
  });

  it("reports a failed Post as not confirmed, with Jira's words and whether it may have landed", async () => {
    const down = start("cloud", undefined, [
      { match: /^POST \/issue\/.*\/comment$/u, reply: { status: 502, body: "bad gateway" } },
    ]);
    const outcome = await decide(down, "jira_comment", { key: "ENG-1", body: "hi" }, "approve");
    expect(outcome.status).toBe("failed");
    expect(outcome.note).toMatch(/Not confirmed: HTTP 502/u);
    harness?.cleanup();
    const refused = start("cloud", undefined, [
      {
        match: /^POST \/issue\/.*\/transitions$/u,
        reply: { status: 400, body: { errorMessages: ["Transition is not valid"], errors: {} } },
      },
    ]);
    const second = await decide(
      refused,
      "jira_transition",
      { key: "ENG-1", transition: "Done" },
      "approve",
    );
    expect(second.status).toBe("failed");
    expect(second.note).toMatch(/Not confirmed: HTTP 400: Transition is not valid/u);
  });

  it("accepts a write whose body the destination withheld, as long as the status is a success", async () => {
    const h = start("cloud", undefined, [
      { match: "POST /issue", reply: { status: 201, body: "", withheld: "credentialed" } },
    ]);
    const outcome = await decide(h, "jira_create", { project: "ENG", summary: "x" }, "approve");
    expect(outcome).toMatchObject({ status: "posted", note: "created" });
  });

  it("refuses a proposal the destinations do not cover before showing anything", async () => {
    const h = start("cloud", {
      destinations: [
        {
          destinationId: "jira-get",
          destinationRevision: "r1",
          method: "GET",
          url: "https://acme.atlassian.net/",
        },
      ],
    });
    await expect(h.invoke("jira_comment", { key: "ENG-1", body: "hi" })).rejects.toThrow(
      /No POST destination covers/u,
    );
    expect(h.panels).toHaveLength(0);
  });

  it("the panel's own move buttons stage the same card and Post sends the move", async () => {
    const h = start();
    await h.command("ENG-1");
    const move = h.panelNodes("button").find((node) => node.label === "Move to Done");
    await h.press(move?.nodeId ?? "");
    expect(h.mutations()).toEqual([]);
    await h.press(button(h, "approve") ?? "");
    expect(h.mutations()[0]?.body).toEqual({ transition: { id: "31" } });
  });
});

describe("a card too large for a plugin frame", () => {
  const comment = (h: H, body: string) =>
    h.invoke("jira_comment", { key: "ENG-1", body }) as Promise<unknown> as Promise<Outcome>;

  it("is refused without staging, and the next change still works", async () => {
    const h = start();
    await expect(comment(h, "long line\n".repeat(7000))).rejects.toThrow(
      "too long to show, split it",
    );
    expect(
      await decide(h, "jira_comment", { key: "ENG-1", body: "Short" }, "approve"),
    ).toMatchObject({ status: "posted" });
  });

  it("is dropped when the host refuses the publication", async () => {
    harness = createHarness({ flavor: "cloud", frameBytes: 10_000 });
    const h = harness;
    await expect(comment(h, "x".repeat(20_000))).rejects.toThrow("too long to show, split it");
    expect(
      await decide(h, "jira_comment", { key: "ENG-1", body: "Short" }, "approve"),
    ).toMatchObject({ status: "posted" });
  });

  it("does not stay when the person started it from the panel", async () => {
    const h = start();
    await h.command("ENG-1");
    const move = h.panelNodes("button").find((node) => node.label === "Move to Done")?.nodeId ?? "";
    h.refuseNextPanel();
    const failed = await h.press(move).then(() => "", String);
    await h.press("approve-w1");
    expect(h.mutations()).toEqual([]);
    expect(button(h, "approve")).toBeUndefined();
    expect(failed).toContain("Nothing was sent: the change is too long to show, split it.");
    await h.press(move);
    await h.press(button(h, "approve") ?? "");
    expect(h.mutations()).toHaveLength(1);
  });

  it("does not stay when the person started it with a command", async () => {
    const h = start();
    h.refuseNextPanel();
    const failed = await h.command("comment ENG-1 Never seen").then(() => "", String);
    await h.press("approve-w1");
    expect(h.mutations()).toEqual([]);
    expect(button(h, "approve")).toBeUndefined();
    expect(failed).toContain("Nothing was sent: the change is too long to show, split it.");
  });

  it("shows large cards that wait together one after the other", async () => {
    const h = start();
    const calls = [comment(h, "a".repeat(30_000)), comment(h, "b".repeat(30_000))];
    await eventually(() => expect(h.panelIds()).toContain("more-waiting"));
    await h.press(button(h, "discard") ?? "");
    await h.press(await shownButton(h, "discard"));
    expect((await Promise.all(calls)).map((outcome) => outcome.status)).toEqual([
      "discarded",
      "discarded",
    ]);
  });
});
