import { afterEach, describe, expect, it } from "vitest";
import { createRuntimeAdapter } from "../../../../../apps/sypi/src/runtime/adapter.ts";
import { configWith } from "../testing.tsx";
import { readPlanPanel } from "../../../../../apps/sypi/src/features/plan-mode/model.ts";
import { mount, planPanel, text, unmount } from "./harness.tsx";
import type { ViewDelivery } from "../../../../../apps/sypi/src/runtime/plugin-views.ts";

afterEach(unmount);

const planCommand = (t: Awaited<ReturnType<typeof mount>>) => {
  const said: (string | undefined)[] = [];
  t.actions.register({
    id: "plugin.command.plan.plan",
    title: "Plan",
    run: (argument) => void said.push(argument),
  });
  return said;
};

describe("the plan key", () => {
  it("starts plan mode while it is off and leaves it while it is on", async () => {
    const t = await mount();
    const said = planCommand(t);
    await t.actions.run("plan.toggle");
    await t.publish(planPanel("planning"));
    await t.actions.run("plan.toggle");
    expect(said).toEqual([undefined, "off"]);
  });

  it("says so when the plan package is not installed", async () => {
    const t = await mount();
    expect(await t.actions.run("plan.toggle")).toMatchObject({ ok: false });
  });
});

describe("the plan-mode chip", () => {
  it("shows while plan mode is on, changes with the phase and goes with it", async () => {
    const t = await mount();
    expect(t.view.frame()).not.toContain("Plan mode");
    await t.publish(planPanel("planning"));
    expect(t.view.frame()).toContain("Plan mode");
    expect(t.view.frame()).not.toContain("your call");
    await t.publish(planPanel("review"));
    expect(t.view.frame()).toContain("Plan mode · your call");
    // Approved hides the chip by default; the plan itself then rides in the agent's context.
    await t.publish(planPanel("approved"));
    expect(t.view.frame()).not.toContain("Plan mode");
    await t.publish(planPanel("off"));
    expect(t.view.frame()).not.toContain("Plan mode");
  });

  it("the texts and the switch are settings applied live", async () => {
    const t = await mount({}, planPanel("review"));
    expect(t.view.frame()).toContain("Plan mode · your call");
    t.config.set(configWith({ planMode: { chipReview: "waiting on you" } }));
    await t.settle();
    expect(t.view.frame()).toContain("waiting on you");
    t.config.set(configWith({ planMode: { chipReview: "" } }));
    await t.settle();
    expect(t.view.frame()).not.toContain("Plan mode");
    t.config.set(configWith({ planMode: { chipApproved: "Plan approved" } }));
    await t.publish(planPanel("approved"));
    expect(t.view.frame()).toContain("Plan approved");
    t.config.set(configWith({ planMode: { enabled: false, chipApproved: "Plan approved" } }));
    await t.settle();
    expect(t.view.frame()).not.toContain("Plan approved");
  });

  it("is not shown for another session's panel", async () => {
    const t = await mount();
    await t.publish(planPanel("planning", { session: "other" }));
    expect(t.view.frame()).not.toContain("Plan mode");
  });
});

describe("what the agent is told when the person moves plan mode", () => {
  it("approving a plan sends the approval message, once", async () => {
    const t = await mount({}, planPanel("review"));
    await t.publish(planPanel("approved"));
    expect(t.sent).toEqual([
      "The plan is approved. Seed the todo list from its steps, then carry it out.",
    ]);
    await t.publish(planPanel("approved", { revision: "again" }));
    expect(t.sent).toHaveLength(1);
  });

  it("revising sends the revise message", async () => {
    const t = await mount({}, planPanel("review"));
    await t.publish(planPanel("planning", { transition: 3 }));
    expect(t.sent).toEqual(["Revise the plan as I asked, then submit it again."]);
  });

  it("starting with a task sends the task as the person's message", async () => {
    const t = await mount();
    await t.publish(planPanel("planning", { objective: "fix the login bug" }));
    expect(t.sent).toEqual(["fix the login bug"]);
  });

  it("starting without a task, or cancelling, sends nothing", async () => {
    const t = await mount();
    await t.publish(planPanel("planning"));
    await t.publish(planPanel("review"));
    await t.publish(planPanel("off", { transition: 3 }));
    expect(t.sent).toEqual([]);
  });

  it("each message is a setting: wording, empty to send nothing, or the whole surface off", async () => {
    const t = await mount({ approvedMessage: "Go.", revisedMessage: "" }, planPanel("review"));
    await t.publish(planPanel("planning", { transition: 3 }));
    expect(t.sent).toEqual([]);
    await t.publish(planPanel("review", { transition: 4 }));
    await t.publish(planPanel("approved", { transition: 5 }));
    expect(t.sent).toEqual(["Go."]);

    t.config.set(configWith({ planMode: { sendObjective: false } }));
    await t.publish(planPanel("planning", { objective: "fix the login bug", transition: 6 }));
    expect(t.sent).toEqual(["Go."]);

    t.config.set(configWith({ planMode: { enabled: false, approvedMessage: "Go." } }));
    await t.publish(planPanel("review", { transition: 7 }));
    await t.publish(planPanel("approved", { transition: 8 }));
    expect(t.sent).toEqual(["Go."]);
  });

  it("a plan a session already held when it was opened is not a change, however late it is shown", async () => {
    const t = await mount({}, planPanel("approved", { objective: "old task" }));
    expect(t.sent).toEqual([]);
    // Another session is opened: the snapshot it holds lands, then the client shows it.
    t.client.switchSession("s2");
    t.open({
      deliveries: [
        planPanel("planning", { session: "s2", objective: "task of the other session" }),
      ],
    });
    await t.settle();
    expect(t.sent).toEqual([]);
    expect(t.view.frame()).toContain("Plan mode");
    // The package repeating the same transition (a refreshed panel) is not a new one either.
    await t.publish(planPanel("planning", { session: "s2", revision: "again" }));
    expect(t.sent).toEqual([]);
    // Only what the person does from here on counts.
    await t.publish(planPanel("review", { session: "s2" }));
    await t.publish(planPanel("approved", { session: "s2" }));
    expect(t.sent).toHaveLength(1);
  });

  it("a session opened with nothing is told its first /plan task", async () => {
    const t = await mount({}, planPanel("approved", { objective: "old task" }));
    t.client.switchSession("s2");
    t.open({ deliveries: [] });
    await t.settle();
    await t.publish(planPanel("planning", { session: "s2", objective: "fix the login bug" }));
    expect(t.sent).toEqual(["fix the login bug"]);
  });

  it("the sessions of other panels are not acted on", async () => {
    const t = await mount();
    await t.publish(planPanel("planning", { session: "other", objective: "not mine" }));
    expect(t.sent).toEqual([]);
  });
});

/** Everything said in the transcript, once the session exists to hold notices. */
const frame = (t: Awaited<ReturnType<typeof mount>>) => {
  t.client.flush();
  return JSON.stringify(t.client.get().entities.blocks);
};
const openSession = (t: Awaited<ReturnType<typeof mount>>) => {
  createRuntimeAdapter(t.client).ingest({
    profile: { id: "p", label: "Work" },
    projection: {
      identity: { sessionId: "s1" },
      submissions: [],
      waitingApprovals: [],
      recent: [],
    },
    transcript: [],
    activity: { intent: null, asks: [], jobs: [], tools: [], todos: [] },
  } as never);
  t.client.flush();
};

const approve = async (t: Awaited<ReturnType<typeof mount>>) => {
  await t.publish(planPanel("review", { plan: true }));
  await t.publish(planPanel("approved", { plan: true }));
};
describe("a fresh session for an approved plan", () => {
  it("never (the default) stays in the session and offers nothing", async () => {
    const t = await mount({}, planPanel("planning", { plan: true }));
    await approve(t);
    expect(t.started).toEqual([]);
    expect(frame(t)).not.toContain("/plan-fresh");
  });

  it("ask opens a question; yes seeds a new session with only the plan", async () => {
    const t = await mount({}, planPanel("planning", { plan: true }));
    openSession(t);
    t.config.set(configWith({ plan: { freshSession: "ask" } }));
    await approve(t);
    expect(t.started).toEqual([]);
    expect(t.sent).toEqual([]);
    expect(t.view.frame()).toContain("Continue in a fresh session?");
    await t.view.user.keyboard("{Enter}");
    await t.settle();
    expect(t.view.frame()).not.toContain("Continue in a fresh session?");
    expect(t.sent).toEqual([]);
    expect(t.started).toHaveLength(1);
    expect(t.seeded).toEqual([
      expect.stringContaining("Rework login\n1. Change the check\n\nRisks\n- Sessions drop"),
    ]);
  });

  it("ask: clicking Stay here continues in this session", async () => {
    const t = await mount({}, planPanel("planning", { plan: true }));
    openSession(t);
    t.config.set(configWith({ plan: { freshSession: "ask" } }));
    await approve(t);
    await t.view.user.pointer({ target: t.view.getByText("Stay here"), action: "click" });
    await t.settle();
    expect(t.started).toEqual([]);
    expect(t.sent).toEqual([expect.stringContaining("approved")]);
  });

  it("ask: switching session before the answer closes the question and sends nothing", async () => {
    const t = await mount({}, planPanel("planning", { plan: true }));
    openSession(t);
    t.config.set(configWith({ plan: { freshSession: "ask" } }));
    await approve(t);
    expect(t.view.frame()).toContain("Continue in a fresh session?");
    t.client.switchSession("s2");
    await t.settle();
    expect(t.view.frame()).not.toContain("Continue in a fresh session?");
    await t.view.user.keyboard("{Enter}");
    await t.settle();
    expect(t.sent).toEqual([]);
    expect(t.started).toEqual([]);
  });

  it("ask: Escape continues here with the approval message and starts nothing", async () => {
    const t = await mount({}, planPanel("planning", { plan: true }));
    openSession(t);
    t.config.set(configWith({ plan: { freshSession: "ask" } }));
    await approve(t);
    await t.view.user.keyboard("{Escape}");
    await t.settle();
    expect(t.view.frame()).not.toContain("Continue in a fresh session?");
    expect(t.started).toEqual([]);
    expect(t.sent).toEqual([expect.stringContaining("approved")]);
    // The run it began is still going, so a fresh session is refused, as the runtime does.
    expect(await t.actions.run("plan.fresh")).toMatchObject({ ok: false });
  });

  it("always starts it on approval, instead of sending the approval message here", async () => {
    const t = await mount({}, planPanel("planning", { plan: true }));
    t.config.set(configWith({ plan: { freshSession: "always" } }));
    await approve(t);
    expect(t.started).toHaveLength(1);
    expect(t.sent).toEqual([]);
  });

  it("refuses while no plan is approved", async () => {
    const t = await mount({}, planPanel("review", { plan: true }));
    expect(await t.actions.run("plan.fresh")).toMatchObject({ ok: false });
    expect(t.started).toEqual([]);
  });
});

describe("reading the package's panel", () => {
  it("takes the newest plan-mode panel and ignores other views and unreadable ones", () => {
    const other = { ...planPanel("approved"), deliveryId: "x" };
    if (other.delivery.kind !== "panel") throw new Error("panel");
    const unrelated: ViewDelivery = {
      ...other,
      delivery: {
        kind: "panel",
        view: { ...other.delivery.view, scope: { ...other.delivery.view.scope, viewId: "plan" } },
      },
    };
    const garbled = planPanel("review");
    if (garbled.delivery.kind !== "panel") throw new Error("panel");
    const unreadable: ViewDelivery = {
      ...garbled,
      delivery: {
        kind: "panel",
        view: {
          ...garbled.delivery.view,
          root: { kind: "group", nodeId: "r", label: "", children: [text("phase", "soon")] },
        },
      },
    };
    expect(
      readPlanPanel([planPanel("planning"), planPanel("review"), unrelated, unreadable], "plan")
        ?.phase,
    ).toBe("review");
    expect(readPlanPanel([unrelated, unreadable], "plan")).toBeUndefined();
    expect(readPlanPanel([], "plan")).toBeUndefined();
    // The highest transition wins over a later panel that is only a refresh of an older state.
    expect(
      readPlanPanel([planPanel("approved"), planPanel("planning", { revision: "late" })], "plan")
        ?.phase,
    ).toBe("approved");
  });

  it("reads the panel of whichever package fills the plan-view role, and none without one", () => {
    const panel = planPanel("review");
    expect(readPlanPanel([panel], undefined)).toBeUndefined();
    expect(readPlanPanel([panel], "another-planner")).toBeUndefined();
    expect(readPlanPanel([panel], "plan")?.phase).toBe("review");
  });
});
