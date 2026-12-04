import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import type { ViewDelivery } from "../../../../../apps/sypi/src/runtime/plugin-views.ts";
import { setPluginProviders } from "../../../../../apps/sypi/src/runtime/roles.ts";
import { delivery, fakeViews } from "../../../../../apps/sypi/src/features/plugin-views/testing.ts";
import { statusline } from "../../../../../apps/sypi/src/features/statusline/index.tsx";
import type { RuntimeControl } from "../../../../../apps/sypi/src/runtime/control.ts";
import type { ModelEntry } from "../../../../../apps/sypi/src/runtime/models.ts";
import { createRuntimeAdapter } from "../../../../../apps/sypi/src/runtime/adapter.ts";
import { mountFeature } from "../testing.tsx";
import { planModeFeature } from "../../../../../apps/sypi/src/features/plan-mode/index.ts";

type Mounted = Awaited<ReturnType<typeof mountFeature>>;
let mounted: Mounted | undefined;
/** Unmounts what `mount` last drew; call it after each test. */
export async function unmount(): Promise<void> {
  await mounted?.view.unmount();
  mounted = undefined;
}

export const text = (nodeId: string, body: string): PublicClientNode => ({
  kind: "text",
  nodeId,
  text: body,
});

/** The transition a plan reaches `phase` by when it walks off, planning, review, approved. */
const WALK = ["off", "planning", "review", "approved"];

/** The plan package's plan-mode panel in `phase`, as the package publishes it. */
export function planPanel(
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

/** A listed model of one account; `provider` is also its credential. */
export const model = (id: string, provider = "acme"): ModelEntry =>
  ({
    key: `${provider}:${id}`,
    credentialId: provider,
    provider,
    providerLabel: provider,
    billing: "API billing",
    model: id,
    name: id,
  }) as ModelEntry;

export interface MountOptions {
  /** What the runtime lists, and the key of the model the session is on. */
  readonly models?: readonly ModelEntry[];
  readonly current?: string;
  /** What the summary model answers, or `undefined` for a runtime that is not asked. */
  readonly summary?: { status: "answered"; text: string } | { status: "failed"; reason: string };
  /** The `plan.*` settings and `prewalk.auto`. */
  readonly plan?: Record<string, unknown>;
  readonly prewalk?: boolean;
}

/** `settings` are the plan-mode ones; `first` is what the session already held when it opened. */
export async function mount(
  settings: Record<string, unknown> = {},
  first?: ViewDelivery,
  options: MountOptions = {},
) {
  setPluginProviders([{ id: "plan", provides: [{ role: "plan-view", command: "plan" }] }]);
  const fake = fakeViews();
  if (first) fake.set({ deliveries: [first] });
  const sent: string[] = [];
  const started: { excerpt: string }[] = [];
  const seeded: string[] = [];
  // As the runtime does: a session cannot be started while a sent message's run is unfinished.
  let running = false;
  const summaries: { instructions: string; material: string; role: string }[] = [];
  const selected: string[] = [];
  let current = options.current;
  const listed = options.models ?? [];
  const models = {
    models: () => Promise.resolve({ ok: true as const, models: listed, current, failures: [] }),
    select: (entry: ModelEntry) => {
      selected.push(entry.key);
      current = entry.key;
      return Promise.resolve({ ok: true as const });
    },
  };
  const control = {
    handoff: {
      summarize: (
        _id: string,
        request: { instructions: string; material: string; role: string },
      ) => {
        summaries.push(request);
        return Promise.resolve(
          options.summary ?? { status: "failed" as const, reason: "no summary model" },
        );
      },
      start: (request: { excerpt: string }) => {
        if (running) return Promise.resolve({ ok: false as const, reason: "A run is active." });
        started.push(request);
        return Promise.resolve({ ok: true as const, sessionId: "fresh" });
      },
    },
    send: (said: string) => {
      seeded.push(said);
      return Promise.resolve({ ok: true as const });
    },
  } as unknown as RuntimeControl;
  const m = await mountFeature(
    planModeFeature({ views: fake.views, control, models }),
    ["statusline", "palette"],
    {
      settings: {
        planMode: settings,
        plan: options.plan ?? {},
        prewalk: { auto: options.prewalk ?? false },
      },
      columns: 120,
      before: ({ actions }) => {
        actions.register({
          id: "session.send",
          title: "Send",
          run: (said) => {
            running = true;
            sent.push(said ?? "");
          },
        });
      },
    },
  );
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
    summaries,
    selected,
    publish,
    open: (next: Parameters<typeof fake.open>[0]) => fake.open(next),
  };
}

/** Everything said in the transcript, once the session exists to hold notices. */
export const frame = (t: Awaited<ReturnType<typeof mount>>) => {
  t.client.flush();
  return JSON.stringify(t.client.get().entities.blocks);
};
export const openSession = (t: Awaited<ReturnType<typeof mount>>, said: readonly string[] = []) => {
  createRuntimeAdapter(t.client).ingest({
    profile: { id: "p", label: "Work" },
    projection: {
      identity: { sessionId: "s1" },
      submissions: [],
      waitingApprovals: [],
      recent: [],
    },
    transcript: said.map((content, index) => ({
      id: `m${index}`,
      kind: index % 2 === 0 ? "user" : "assistant",
      status: "completed",
      content,
    })),
    activity: { intent: null, asks: [], jobs: [], tools: [], todos: [] },
  } as never);
  t.client.flush();
};

export const approve = async (t: Awaited<ReturnType<typeof mount>>) => {
  await t.publish(planPanel("review", { plan: true }));
  await t.publish(planPanel("approved", { plan: true }));
};
