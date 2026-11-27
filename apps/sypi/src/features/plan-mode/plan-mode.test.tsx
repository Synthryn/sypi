import { afterEach, describe, expect, it, vi } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-contract.ts";
import type { ViewDelivery } from "../../runtime/plugin-views.ts";
import { delivery, fakeViews } from "../plugin-views/testing.ts";
import { statusline } from "../statusline/index.tsx";
import { configWith, mountFeature } from "../testing.tsx";
import { planModeFeature } from "./index.ts";
import { readPlanPanel } from "./model.ts";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
  vi.useRealTimers();
});

const text = (nodeId: string, body: string): PublicClientNode => ({
  kind: "text",
  nodeId,
  text: body,
});

/** The plan package's plan-mode panel in `phase`, as the package publishes it. */
function planPanel(
  phase: string,
  options: { objective?: string; session?: string; revision?: string } = {},
): ViewDelivery {
  const base = delivery({
    packageId: "plan",
    revision: options.revision ?? phase,
    root: {
      kind: "group",
      nodeId: "plan-mode",
      label: "Plan mode",
      children: [
        text("phase", `Phase: ${phase}`),
        text("status", "whatever the package says"),
        ...(options.objective === undefined
          ? []
          : [text("objective", `Objective: ${options.objective}`)]),
      ],
    },
  });
  if (base.delivery.kind !== "panel") throw new Error("a panel was expected");
  const { view } = base.delivery;
  return {
    ...base,
    delivery: {
      kind: "panel",
      view: {
        ...view,
        scope: { ...view.scope, viewId: "plan-mode" },
        target: {
          ...view.target,
          identity: { ...view.target.identity, sessionId: options.session ?? "s1" },
        },
      },
    },
  };
}

/** `settings` are the plan-mode ones; the quiet time after opening a session is off unless a test sets it. */
async function mount(settings: Record<string, unknown> = {}, first?: ViewDelivery) {
  const fake = fakeViews();
  if (first) fake.set({ deliveries: [first] });
  const sent: string[] = [];
  const m = await mountFeature(planModeFeature({ views: fake.views }), ["statusline"], {
    settings: { planMode: { settleMs: 0, ...settings } },
    columns: 120,
    before: ({ actions }) => {
      actions.register({
        id: "session.send",
        title: "Send",
        run: (said) => void sent.push(said ?? ""),
      });
    },
  });
  mounted = m;
  statusline.install({ ...m });
  m.client.switchSession("s1");
  await m.settle();
  const publish = async (...panels: ViewDelivery[]) => {
    fake.set({ deliveries: panels });
    await m.settle();
  };
  return { ...m, sent, publish };
}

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
    await t.publish(planPanel("planning"));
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
    await t.publish(planPanel("off"));
    expect(t.sent).toEqual([]);
  });

  it("each message is a setting: wording, empty to send nothing, or the whole surface off", async () => {
    const t = await mount({ approvedMessage: "Go.", revisedMessage: "" }, planPanel("review"));
    await t.publish(planPanel("planning"));
    expect(t.sent).toEqual([]);
    await t.publish(planPanel("review", { revision: "2" }));
    await t.publish(planPanel("approved"));
    expect(t.sent).toEqual(["Go."]);

    t.config.set(configWith({ planMode: { sendObjective: false } }));
    await t.publish(planPanel("planning", { objective: "fix the login bug", revision: "3" }));
    expect(t.sent).toEqual(["Go."]);

    t.config.set(configWith({ planMode: { enabled: false, approvedMessage: "Go." } }));
    await t.publish(planPanel("review", { revision: "4" }));
    await t.publish(planPanel("approved", { revision: "5" }));
    expect(t.sent).toEqual(["Go."]);
  });

  it("a plan found when the screen opens, or when another session is opened, is not a change", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.parse("2026-11-27T12:00:00Z"));
    const t = await mount({ settleMs: 1000 }, planPanel("approved", { objective: "old task" }));
    expect(t.sent).toEqual([]);
    // The other session's plan arrives just after it opens: it is shown, not acted on.
    t.client.switchSession("s2");
    await t.publish(
      planPanel("planning", { session: "s2", objective: "task of the other session" }),
    );
    expect(t.sent).toEqual([]);
    expect(t.view.frame()).toContain("Plan mode");
    // Later changes in it are the person's.
    vi.setSystemTime(Date.now() + 2000);
    await t.publish(planPanel("review", { session: "s2" }));
    await t.publish(planPanel("approved", { session: "s2" }));
    expect(t.sent).toHaveLength(1);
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
      readPlanPanel([planPanel("planning"), planPanel("review"), unrelated, unreadable])?.phase,
    ).toBe("review");
    expect(readPlanPanel([unrelated, unreadable])).toBeUndefined();
    expect(readPlanPanel([])).toBeUndefined();
  });
});
