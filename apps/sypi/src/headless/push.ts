import type { RuntimeSession } from "../runtime/connect-shared.ts";
import type { ContextView, GoalView } from "../runtime/control.ts";
import type { QueueView } from "../runtime/queue.ts";
import type { SubagentView } from "../runtime/subagents.ts";
import { pluginCommands } from "./plugin-commands.ts";

type Send = (event: Record<string, unknown>) => void;

/** What a host learns of one child run. */
export const subagentFrame = (agent: SubagentView): Record<string, unknown> => ({
  id: agent.id,
  name: agent.name,
  model: agent.model,
  state: agent.state,
  parentId: agent.parentId ?? null,
  intent: agent.intent ?? null,
  usage: agent.usage ?? null,
  startedAt: agent.startedAt ?? null,
  endedAt: agent.endedAt ?? null,
});

export const queueFrame = (view: QueueView): Record<string, unknown> => ({
  rows: view.rows.map(({ id, sessionId, state, text }) => ({
    id,
    sessionId,
    state,
    text,
  })),
  paused: view.pausedSessions,
});

export const contextFrame = (view: ContextView): Record<string, unknown> => ({
  phase: view.phase,
  ratio: view.ratio,
  reason: view.reason,
  trigger: view.trigger ?? null,
  summary: view.summary ?? null,
  replaced: view.replaced ?? null,
});

/** A frame goes out only when its content moved; the first call is the baseline and sends nothing. */
function onChange(emit: (value: Record<string, unknown>) => void, baseline: unknown) {
  let last = JSON.stringify(baseline);
  return (value: Record<string, unknown>): void => {
    const now = JSON.stringify(value);
    if (now === last) return;
    last = now;
    emit(value);
  };
}

/**
 * Pushes what changes outside a run to the host: `queue_update`, `subagent_update`,
 * `goal_updated`, `context_update`, `available_commands_update`, and what packages publish
 * (`plugin_event` for a notice, `extension_ui_request` for a view that waits for the host).
 * Returns the unsubscribe.
 */
const goalFrame = (view: GoalView | undefined) => ({ goal: view ?? null });

export function pushEvents(session: RuntimeSession, send: Send): () => void {
  const { control, queue, subagents, pluginViews } = session;
  const stops: (() => void)[] = [];

  const rows = onChange(
    (value) => send({ type: "queue_update", ...value }),
    queueFrame(queue.view.get()),
  );
  stops.push(queue.view.subscribe(() => rows(queueFrame(queue.view.get()))));

  const frameOf = (list: readonly SubagentView[]) => ({
    agents: list.map(subagentFrame),
  });
  const children = onChange(
    (value) => send({ type: "subagent_update", ...value }),
    frameOf(subagents.agents.get()),
  );
  stops.push(subagents.agents.subscribe(() => children(frameOf(subagents.agents.get()))));

  const goal = control.goal;
  if (goal !== undefined) {
    const push = onChange(
      (value) => send({ type: "goal_updated", ...value }),
      goalFrame(undefined),
    );
    stops.push(goal.onChanged(() => void goal.state().then((view) => push(goalFrame(view)))));
  }

  if (control.onContextChanged !== undefined && control.context !== undefined) {
    const push = onChange((value) => send({ type: "context_update", ...value }), {});
    stops.push(
      control.onContextChanged(
        () =>
          void control.context?.().then((view) => view !== undefined && push(contextFrame(view))),
      ),
    );
  }

  if (pluginViews !== undefined) {
    const commands = () => ({ commands: pluginCommands(session) });
    const listed = onChange(
      (value) => send({ type: "available_commands_update", ...value }),
      commands(),
    );
    // What was published before the host connected is not news.
    const shown = new Set(pluginViews.deliveries().map((entry) => entry.deliveryId));
    stops.push(
      pluginViews.subscribe(() => {
        listed(commands());
        for (const { deliveryId, delivery, binding } of pluginViews.deliveries()) {
          if (shown.has(deliveryId)) continue;
          shown.add(deliveryId);
          if (delivery.kind === "notification")
            send({
              type: "plugin_event",
              deliveryId,
              severity: delivery.severity,
              text: delivery.text,
            });
          else
            send({
              type: "extension_ui_request",
              deliveryId,
              kind: delivery.kind,
              view: delivery.view,
              nodeIds: (binding?.actions ?? []).map((action) => action.nodeId),
            });
        }
      }),
    );
  }
  return () => {
    for (const stop of stops) stop();
  };
}
