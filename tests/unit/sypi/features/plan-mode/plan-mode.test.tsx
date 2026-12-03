import { afterEach, describe, expect, it } from "vitest";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import type { ViewDelivery } from "../../../../../apps/sypi/src/runtime/plugin-views.ts";
import { setPluginProviders } from "../../../../../apps/sypi/src/runtime/roles.ts";
import { delivery, fakeViews } from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import { createRuntimeAdapter } from "../../../../../apps/sypi/src/runtime/adapter.ts";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import { configWith, mountFeature } from "../testing.tsx";
import { planModeFeature } from "../../../../../apps/sypi/src/features/plan-mode/index.ts";
import { readPlanPanel } from "../../../../../apps/sypi/src/features/plan-mode/model.ts";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.view.unmount();
  mounted = undefined;
});

const text = (nodeId: string, body: string): PublicClientNode => ({
  kind: "text",
  nodeId,
  text: body,
});

/** The transition a plan reaches `phase` by when it walks off, planning, review, approved. */
const WALK = ["off", "planning", "review", "approved"];

/** The plan package's plan-mode panel in `phase`, as the package publishes it. */
function planPanel(
  phase: string,
  options: {
    objective?: string;
    session?: string;
    revision?: string;
    transition?: number;
    plan?: boolean;
  } = {},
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
        ...(options.plan === true
          ? [
              {
                kind: "group" as const,
                nodeId: "plan",
                label: "Rework login",
                children: [text("step-0", "1. Change the check")],
              },
              {
                kind: "group" as const,
                nodeId: "risks",
                label: "Risks",
                children: [text("risk-0", "- Sessions drop")],
              },
            ]
          : []),
      ],
    },
  });
  if (base.delivery.kind !== "panel") throw new Error("a panel was expected");
  const { view } = base.delivery;
  const transition = options.transition ?? WALK.indexOf(phase);
  return {
    ...base,
    delivery: {
      kind: "panel",
      view: {
        ...view,
        fallback: { kind: "text", text: `Phase: ${phase}\nTransition: ${transition}\nstatus` },
        scope: { ...view.scope, viewId: "plan-mode" },
        target: {
          ...view.target,
          identity: { ...view.target.identity, sessionId: options.session ?? "s1" },
        },
      },
    },
  };
}

/** `settings` are the plan-mode ones; `first` is what the session already held when it opened. */
async function mount(settings: Record<string, unknown> = {}, first?: ViewDelivery) {
  setPluginProviders([{ id: "plan", provides: [{ role: "plan-view", command: "plan" }] }]);
  const fake = fakeViews();
  if (first) fake.set({ deliveries: [first] });
  const sent: string[] = [];
  const started: { excerpt: string }[] = [];
  const seeded: string[] = [];
  const control = {
    handoff: {
      start: (request: { excerpt: string }) => {
        started.push(request);
        return Promise.resolve({ ok: true as const, sessionId: "fresh" });
      },
    },
    send: (said: string) => {
      seeded.push(said);
      return Promise.resolve({ ok: true as const });
    },
  } as unknown as RuntimeControl;
  const m = await mountFeature(planModeFeature({ views: fake.views, control }), ["statusline"], {
    settings: { planMode: settings },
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
  return {
    ...m,
    sent,
    started,
    seeded,
    publish,
    open: (next: Parameters<typeof fake.open>[0]) => fake.open(next),
  };
}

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

describe("a fresh session for an approved plan", () => {
  const approve = async (t: Awaited<ReturnType<typeof mount>>) => {
    await t.publish(planPanel("review", { plan: true }));
    await t.publish(planPanel("approved", { plan: true }));
  };
  it("never (the default) stays in the session and offers nothing", async () => {
    const t = await mount({}, planPanel("planning", { plan: true }));
    await approve(t);
    expect(t.started).toEqual([]);
    expect(frame(t)).not.toContain("/plan-fresh");
  });

  it("ask offers /plan-fresh in a notice, and the command then seeds a new session with only the plan", async () => {
    const t = await mount({}, planPanel("planning", { plan: true }));
    openSession(t);
    t.config.set(configWith({ plan: { freshSession: "ask" } }));
    await approve(t);
    expect(t.started).toEqual([]);
    expect(frame(t)).toContain("/plan-fresh");
    expect(await t.actions.run("plan.fresh")).toMatchObject({ ok: true });
    expect(t.started).toHaveLength(1);
    expect(t.seeded).toEqual([
      expect.stringContaining("Rework login\n1. Change the check\n\nRisks\n- Sessions drop"),
    ]);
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
