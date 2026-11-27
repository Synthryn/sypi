import type { PlanModeConfig } from "../../config/domains/plan-mode.ts";
import type { ViewDelivery } from "../../runtime/plugin-views.ts";
import type { PlanPhase } from "../../state/app-state.ts";

/** What the plan package's panel says about the session's plan mode. */
export interface PlanPanel {
  /** The session the panel belongs to, so another session's panel is not taken for this one's. */
  readonly session: string;
  readonly phase: PlanPhase | "off";
  /** What the person asked to plan with `/plan <task>`, when they said. */
  readonly objective: string | undefined;
}

const PHASE = /^Phase: (off|planning|review|approved)$/u;

/**
 * The newest plan-mode panel the plan package published, read back from its `phase` and
 * `objective` text nodes; `undefined` when the package has published none.
 */
export function readPlanPanel(deliveries: readonly ViewDelivery[]): PlanPanel | undefined {
  for (const { delivery } of deliveries.toReversed()) {
    if (delivery.kind !== "panel") continue;
    const { view } = delivery;
    if (view.scope.pluginId !== "plan" || view.scope.viewId !== "plan-mode") continue;
    const nodes = view.root.kind === "group" ? view.root.children : [];
    const text = (id: string): string | undefined => {
      const node = nodes.find((child) => child.nodeId === id);
      return node?.kind === "text" ? node.text : undefined;
    };
    const phase = PHASE.exec(text("phase") ?? "")?.[1] as PlanPanel["phase"] | undefined;
    if (phase === undefined) continue;
    return {
      session: view.target.identity.sessionId,
      phase,
      objective: text("objective")?.replace(/^Objective: /u, ""),
    };
  }
  return undefined;
}

/** The status-line text for a phase; empty or `null` hides the chip. */
export function chipText(phase: PlanPhase | undefined, config: PlanModeConfig): string | null {
  if (!config.enabled || phase === undefined) return null;
  return {
    planning: config.chipPlanning,
    review: config.chipReview,
    approved: config.chipApproved,
  }[phase];
}

/**
 * The message the agent gets because the person moved plan mode on: the task they gave when it
 * starts, a nudge to begin when they approve, one to revise when they send the plan back. A
 * session with no panel yet has plan mode off.
 */
export function followUp(
  before: PlanPanel | undefined,
  after: PlanPanel | undefined,
  config: PlanModeConfig,
): string | undefined {
  const was = before?.phase ?? "off";
  if (!config.enabled || after === undefined || was === after.phase) return undefined;
  if (after.phase === "planning" && was === "review") return config.revisedMessage;
  if (after.phase === "approved" && was === "review") return config.approvedMessage;
  if (after.phase === "planning") return config.sendObjective ? after.objective : undefined;
  return undefined;
}
