import { afterEach, describe, expect, it } from "vitest";
import { createHarness, SETTINGS, type Route } from "./harness.ts";
import { unified } from "../src/writes.ts";
import { eventually } from "../../../tests/helpers/eventually.ts";

let harness: ReturnType<typeof createHarness> | undefined;
afterEach(() => harness?.cleanup());
const start = (settings: Record<string, unknown> = {}, routes: Route[] = []) => {
  harness = createHarness({ settings: { ...SETTINGS, ...settings }, routes });
  return harness;
};
type Outcome = { status: string; action: string; target: string; preview: string; note: string };
type H = ReturnType<typeof createHarness>;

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
const sentInput = (h: H) => (h.mutations()[0]?.variables ?? {}) as Record<string, unknown>;

describe("changes need the user's word", () => {
  it("sends nothing until Post, then sends exactly the previewed issue with ids resolved from names", async () => {
    const h = start();
    const call = h.invoke("linear.issue.create", {
      team: "ENG",
      title: "Fix footer links",
      description: "First line\n\n**second** paragraph",
      state: "todo",
      priority: "high",
      assignee: "ana",
      labels: ["bug"],
      project: "website",
    }) as Promise<unknown> as Promise<Outcome>;
    await shownButton(h, "approve");
    expect(h.mutations()).toEqual([]);
    expect(h.panel()).toContain("Approve: Create issue");
    expect(h.panel()).toContain("State: Todo");
    expect(h.panel()).toContain("Assignee: ana");
    expect(h.panel()).toContain("Project: Website");
    await h.press(button(h, "approve") ?? "");
    const outcome = await call;
    expect(outcome).toMatchObject({ status: "posted", action: "Create issue" });
    expect(outcome.note).toBe("created ENG-9");
    expect(h.mutations()).toHaveLength(1);
    expect(h.mutations()[0]).toMatchObject({ destination: "linear-post" });
    expect(h.mutations()[0]?.query).toContain("issueCreate(input: $input)");
    expect(sentInput(h)).toEqual({
      input: {
        teamId: "t-eng",
        title: "Fix footer links",
        description: "First line\n\n**second** paragraph",
        stateId: "s-todo",
        priority: 2,
        assigneeId: "u-ana",
        labelIds: ["l-bug"],
        projectId: "pr-web",
      },
    });
    expect(h.panel()).toContain("Done: Create issue (created ENG-9)");
  });

  it("shows a long description and a long new title whole before Post", async () => {
    const h = start();
    const description = `${"A paragraph.\n\n".repeat(200)}The last paragraph.`;
    const create = h.invoke("linear.issue.create", { team: "ENG", title: "Long", description });
    await shownButton(h, "approve");
    expect(h.panel()).toContain(description);
    await h.press(button(h, "discard") ?? "");
    await create;
    const title = `${"word ".repeat(40)}end of title`;
    const update = h.invoke("linear.issue.update", {
      identifier: "ENG-1",
      title,
      description: `${"changed line\n".repeat(900)}The last line.`,
    });
    await shownButton(h, "approve");
    expect(h.panel()).toContain(title);
    expect(h.panelNodes("diff")[0]?.text).toContain("+The last line.");
    await h.press(button(h, "discard") ?? "");
    await update;
    expect(h.mutations()).toEqual([]);
  });

  it("Discard sends nothing and tells the model so", async () => {
    const h = start();
    const outcome = await decide(
      h,
      "linear.issue.create",
      { team: "ENG", title: "Nope" },
      "discard",
    );
    expect(outcome.status).toBe("discarded");
    expect(h.mutations()).toEqual([]);
    expect(h.panel()).toContain("Discarded: Create issue");
  });

  it("an unanswered proposal expires without sending, and its buttons are gone", async () => {
    const h = start();
    const outcome = (await h.invoke(
      "linear.issue.create",
      { team: "ENG", title: "Late" },
      3010,
    )) as unknown as Outcome;
    expect(outcome.status).toBe("expired");
    expect(h.mutations()).toEqual([]);
    expect(button(h, "approve")).toBeUndefined();
  });

  it("previews an update as before → after, with the description as a diff, and sends the ids", async () => {
    const h = start();
    const call = h.invoke("linear.issue.update", {
      identifier: "eng-1",
      state: "Done",
      priority: "low",
      assignee: "none",
      labels: ["ui"],
      description: "The header jumps on scroll.\nFixed in the layout.",
    }) as Promise<unknown> as Promise<Outcome>;
    await shownButton(h, "approve");
    expect(h.panel()).toContain("Approve: Update ENG-1");
    expect(h.panel()).toContain("State: In Progress → Done");
    expect(h.panel()).toContain("Priority: high → low");
    expect(h.panel()).toContain("Assignee: sam → none");
    expect(h.panel()).toContain("Labels: Bug → ui");
    const [diff] = h.panelNodes("diff");
    expect(diff?.text).toBe(
      " The header jumps on scroll.\n-See the screenshot in the ticket.\n+Fixed in the layout.",
    );
    await h.press(button(h, "approve") ?? "");
    expect(await call).toMatchObject({ status: "posted", note: "updated ENG-1" });
    expect(h.mutations()[0]?.query).toContain("issueUpdate(id: $id, input: $input)");
    expect(sentInput(h)).toEqual({
      id: "i-1",
      input: {
        stateId: "s-done",
        priority: 4,
        assigneeId: null,
        labelIds: ["l-ui"],
        description: "The header jumps on scroll.\nFixed in the layout.",
      },
    });
  });

  it("refuses an update that changes nothing, and a wrong state names the ones that exist", async () => {
    const h = start();
    await expect(
      h.invoke("linear.issue.update", {
        identifier: "ENG-1",
        state: "In Progress",
        priority: "high",
      }),
    ).rejects.toThrow(/already looks like that/u);
    await expect(
      h.invoke("linear.issue.update", { identifier: "ENG-1", state: "Blocked" }),
    ).rejects.toThrow(/No state “Blocked”. States: Backlog, Todo, In Progress, Done, Canceled/u);
    await expect(
      h.invoke("linear.issue.create", { team: "ENG", title: "x", labels: ["nope"] }),
    ).rejects.toThrow(/No label “nope”. Labels: Bug, ui/u);
    expect(h.mutations()).toEqual([]);
  });

  it("will not preview a description change against a description the host cut", async () => {
    const cut = JSON.stringify({
      data: { issue: { id: "i-1", identifier: "ENG-1", title: "t", description: "abc" } },
    });
    const h = start({}, [
      {
        match: "issue(id:",
        reply: { status: 200, body: cut.slice(0, cut.indexOf('"abc"') + 3), truncated: true },
      },
    ]);
    await expect(
      h.invoke("linear.issue.update", { identifier: "ENG-1", description: "new" }),
    ).rejects.toThrow(/cut at the response cap/u);
  });

  it("comments with the issue's id and the exact body", async () => {
    const h = start();
    const outcome = await decide(
      h,
      "linear.issue.comment",
      { identifier: "ENG-1", body: "Fixed in **PR 12**.\n\nThanks!" },
      "approve",
    );
    expect(outcome).toMatchObject({ status: "posted", note: "commented on ENG-1" });
    expect(sentInput(h)).toEqual({
      input: { issueId: "i-1", body: "Fixed in **PR 12**.\n\nThanks!" },
    });
  });

  it("reports a failed Post as not confirmed, and a success:false answer too", async () => {
    const down = start({}, [
      { match: "commentCreate(", reply: { status: 502, body: "bad gateway" } },
    ]);
    const outcome = await decide(
      down,
      "linear.issue.comment",
      { identifier: "ENG-1", body: "hi" },
      "approve",
    );
    expect(outcome.status).toBe("failed");
    expect(outcome.note).toMatch(/Not confirmed: HTTP 502/u);
    harness?.cleanup();
    const refused = start({}, [
      {
        match: "issueUpdate(",
        reply: { status: 200, body: { data: { issueUpdate: { success: false } } } },
      },
    ]);
    const second = await decide(
      refused,
      "linear.issue.update",
      { identifier: "ENG-1", state: "Done" },
      "approve",
    );
    expect(second.status).toBe("failed");
    expect(second.note).toMatch(/did not confirm the issueUpdate/u);
  });

  it("refuses a proposal the destinations do not cover before showing anything", async () => {
    const h = start({ endpoint: "https://other.test/graphql" });
    await expect(
      h.invoke("linear.issue.comment", { identifier: "ENG-1", body: "hi" }),
    ).rejects.toThrow(/No POST destination covers/u);
    expect(h.panels).toHaveLength(0);
  });

  it("the panel's own state buttons stage the same card and Post sends the move", async () => {
    const h = start();
    await h.command("ENG-1");
    const move = h.panelNodes("button").find((node) => node.label === "Move to Done");
    await h.press(move?.nodeId ?? "");
    expect(h.mutations()).toEqual([]);
    await h.press(button(h, "approve") ?? "");
    expect(sentInput(h)).toEqual({ id: "i-1", input: { stateId: "s-done" } });
  });
});

describe("the description diff", () => {
  it("marks removed, added and kept lines", () => {
    expect(unified("a\nb\nc", "a\nx\nc")).toBe(" a\n-b\n+x\n c");
    expect(unified("", "one\ntwo")).toBe("+one\n+two");
    expect(unified("one", "")).toBe("-one");
    expect(unified("same", "same")).toBe(" same");
  });
});

describe("a card too large for a plugin frame", () => {
  const comment = (h: H, body: string) =>
    h.invoke("linear.issue.comment", {
      identifier: "ENG-1",
      body,
    }) as Promise<unknown> as Promise<Outcome>;
  const short = { identifier: "ENG-1", body: "Short" };

  it("is refused without staging when a rewrite doubles in the diff, and the next change still works", async () => {
    const h = start();
    const description = "rewritten line\n".repeat(2500);
    await expect(
      h.invoke("linear.issue.update", { identifier: "ENG-1", description }),
    ).rejects.toThrow("too long to show, split it");
    expect(await decide(h, "linear.issue.comment", short, "approve")).toMatchObject({
      status: "posted",
    });
  });

  it("is dropped when the host refuses the publication", async () => {
    harness = createHarness({ settings: SETTINGS, frameBytes: 10_000 });
    const h = harness;
    await expect(comment(h, "x".repeat(20_000))).rejects.toThrow("too long to show, split it");
    expect(await decide(h, "linear.issue.comment", short, "approve")).toMatchObject({
      status: "posted",
    });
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
