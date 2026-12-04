import type { PlanModeConfig } from "../../config/domains/plan-mode.ts";
import { PLUGIN_ROLE_VIEWS } from "../../../../../packages/protocol/src/schemas/plugin-manifest.ts";
import type { PublicClientNode } from "../../../../../packages/protocol/src/public-session-nodes.ts";
import type { ModelEntry } from "../../runtime/models.ts";
import type { ViewDelivery } from "../../runtime/plugin-views.ts";
import type { PlanPhase } from "../../state/app-state.ts";

/** What the plan package's panel says about the session's plan mode. */
export interface PlanPanel {
  /** The session the panel belongs to, so another session's panel is not taken for this one's. */
  readonly session: string;
  readonly phase: PlanPhase | "off";
  /** The package's count of this session's transitions; a panel with a higher one is a new transition. */
  readonly transition: number;
  /** What the person asked to plan with `/plan <task>`, when they said. */
  readonly objective: string | undefined;
  /** The plan as the panel lists it (title, steps, risks); `undefined` while no plan is shown. */
  readonly plan: string | undefined;
}

const PHASE = /^Phase: (off|planning|review|approved)$/u;
const TRANSITION = /^Transition: (\d+)$/mu;

/** The panel's `plan` and `risks` groups as plain lines: the title, the numbered steps, then the risks. */
function planText(nodes: readonly PublicClientNode[]): string | undefined {
  const lines = (id: string): string[] => {
    const group = nodes.find((node) => node.nodeId === id);
    return group?.kind !== "group"
      ? []
      : [
          group.label,
          ...group.children.flatMap((child) => (child.kind === "text" ? [child.text] : [])),
        ];
  };
  const steps = lines("plan");
  if (steps.length === 0) return undefined;
  const risks = lines("risks");
  return [...steps, ...(risks.length > 0 ? ["", ...risks] : [])].join("\n");
}

/**
 * The plan-mode panel the plan package published last, read back from its `phase` and
 * `objective` text nodes and the transition in its fallback text: the one with the highest transition, the newest among equals;
 * `undefined` when the package has published none. `provider` is the package filling the
 * `plan-view` role; with none installed there is no panel.
 */
export function readPlanPanel(
  deliveries: readonly ViewDelivery[],
  provider: string | undefined,
): PlanPanel | undefined {
  let found: PlanPanel | undefined;
  if (provider === undefined) return found;
  for (const { delivery } of deliveries) {
    if (delivery.kind !== "panel") continue;
    const { view } = delivery;
    if (view.scope.pluginId !== provider || view.scope.viewId !== PLUGIN_ROLE_VIEWS["plan-view"])
      continue;
    const nodes = view.root.kind === "group" ? view.root.children : [];
    const text = (id: string): string | undefined => {
      const node = nodes.find((child) => child.nodeId === id);
      return node?.kind === "text" ? node.text : undefined;
    };
    const phase = PHASE.exec(text("phase") ?? "")?.[1] as PlanPanel["phase"] | undefined;
    if (phase === undefined) continue;
    const transition = Number(TRANSITION.exec(view.fallback.text)?.[1] ?? 0);
    if (found === undefined || transition >= found.transition)
      found = {
        session: view.target.identity.sessionId,
        phase,
        transition,
        objective: text("objective")?.replace(/^Objective: /u, ""),
        plan: planText(nodes),
      };
  }
  return found;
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
 * session with no panel yet has plan mode off. The caller passes only a new transition.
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

/**
 * The model `wanted` names (its list key, id or display name, ignoring case). When several accounts
 * offer it the one on the current account wins, so the pick never changes account if it need not.
 */
export function findExecuteModel(
  models: readonly ModelEntry[],
  current: ModelEntry | undefined,
  wanted: string,
): ModelEntry | undefined {
  const key = models.find((entry) => entry.key === wanted);
  if (key !== undefined) return key;
  const name = wanted.toLowerCase();
  const named = models.filter(
    (entry) => entry.model.toLowerCase() === name || entry.name.toLowerCase() === name,
  );
  return named.find((entry) => entry.credentialId === current?.credentialId) ?? named[0];
}
