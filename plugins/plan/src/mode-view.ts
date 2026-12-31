import { randomUUID } from "node:crypto";
import type {
  ContributionDelivery,
  ContributionDescriptor,
} from "@synthryn/sypi/sdk/contributions";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Mode } from "./mode.ts";
import type { Effects } from "./mode-store.ts";

export const MODE_VIEW = "plan-mode";
const IDLE =
  "Plan mode is off. Use /plan to start it: the agent researches and proposes a plan first.";
const INTERACTIONS = ["group", "text", "input", "button"] as const;

type Node =
  | { readonly kind: "text"; readonly nodeId: string; readonly text: string }
  | {
      readonly kind: "button";
      readonly nodeId: string;
      readonly label: string;
      /** The client takes the press only once all the panel says was on screen. */
      readonly approves?: true;
    }
  | {
      readonly kind: "input";
      readonly nodeId: string;
      readonly label: string;
      readonly value: string;
      readonly maxBytes: number;
    }
  | {
      readonly kind: "group";
      readonly nodeId: string;
      readonly label: string;
      readonly children: readonly Node[];
    };

const text = (nodeId: string, body: string): Node => ({ kind: "text", nodeId, text: body });
const button = (nodeId: string, label: string): Node => ({ kind: "button", nodeId, label });
const root = (children: readonly Node[]): Extract<Node, { kind: "group" }> => ({
  kind: "group",
  nodeId: "plan-mode",
  label: "Plan mode",
  children,
});

export const modeViewDeclaration = (actionHandler: {
  id: string;
  inputContract: string;
  outputContract: string;
}): ContributionDescriptor => ({
  kind: "view",
  contributionId: "plan-mode-view",
  viewId: MODE_VIEW,
  placement: { surface: "session-panel", position: 1 },
  requiredInteractions: [...INTERACTIONS],
  fallback: { kind: "text", text: IDLE },
  root: root([
    text("status", IDLE),
    { kind: "input", nodeId: "feedback", label: "What should change?", value: "", maxBytes: 2000 },
    button("cancel", "Cancel"),
  ]),
  actionHandler,
});

/** A client reads these two lines back from the fallback text; the transition count lets it act once and never on a replay. */
const phaseLine = (mode: Mode): string => `Phase: ${mode.phase}`;
const transitionLine = (mode: Mode): string => `Transition: ${mode.transition}`;

function planNodes(mode: Mode): Node[] {
  const { plan } = mode;
  if (!plan) return [];
  return [
    {
      kind: "group",
      nodeId: "plan",
      label: plan.title,
      children: plan.steps.map((step, index) =>
        text(
          `step-${index}`,
          `${index + 1}. ${step.text}${step.files.length > 0 ? `\n   files: ${step.files.join(", ")}` : ""}`,
        ),
      ),
    },
    ...(plan.risks.length > 0
      ? [
          {
            kind: "group" as const,
            nodeId: "risks",
            label: "Risks",
            children: plan.risks.map((risk, index) => text(`risk-${index}`, `- ${risk}`)),
          },
        ]
      : []),
  ];
}

const heldNodes = (held: readonly string[]): Node[] =>
  held.length === 0
    ? []
    : [
        {
          kind: "group",
          nodeId: "held",
          label: "Held subagent calls",
          children: held.map((call, index) => text(`held-${index}`, `- ${call}`)),
        },
      ];

function modeNodes(mode: Mode, status: string, draft: string, held: readonly string[]): Node[] {
  const objective = mode.objective ? [text("objective", `Objective: ${mode.objective}`)] : [];
  const head = [text("phase", phaseLine(mode)), text("status", status)];
  switch (mode.phase) {
    case "off":
      return head;
    case "planning":
      return [...head, ...objective, ...heldNodes(held), button("cancel", "Cancel")];
    case "review":
      return [
        ...head,
        ...planNodes(mode),
        ...heldNodes(held),
        {
          kind: "input",
          nodeId: "feedback",
          label: "What should change? (apply, then Revise)",
          value: draft,
          maxBytes: 2000,
        },
        { kind: "button", nodeId: "approve", label: "Approve", approves: true },
        button("revise", "Revise"),
        button("cancel", "Cancel"),
      ];
    case "approved":
      return [...head, ...planNodes(mode), button("cancel", "Clear plan")];
  }
}

const usesKind = (node: Node, kind: Node["kind"]): boolean =>
  node.kind === kind ||
  (node.kind === "group" && node.children.some((child) => usesKind(child, kind)));

/** Publishes the plan-mode panel; each operation and run has its own, replaced by the next publish of it. */
export class ModePanel {
  private readonly revisions = new Map<string, string>();
  constructor(
    private readonly effects: Effects,
    private readonly view: { registrationId: string; revision: string },
  ) {}

  async show(
    occurrenceId: string,
    scope: PluginHostScope,
    mode: Mode,
    status: string,
    draft: string,
    held: readonly string[],
  ): Promise<void> {
    const key = JSON.stringify([scope.operationId, scope.runId]);
    const nodes = modeNodes(mode, status, draft, held);
    // A delivery lists exactly the kinds of node it draws; the registration lists all it may draw.
    const used = INTERACTIONS.filter(
      (kind) => kind === "group" || nodes.some((node) => usesKind(node, kind)),
    );
    const delivery: ContributionDelivery = {
      kind: "panel",
      view: {
        target: {
          identity: {
            runtimeId: scope.runtimeId,
            historyId: scope.historyId,
            sessionId: scope.sessionId,
          },
          operationId: scope.operationId,
        },
        execution: {
          profileId: scope.profileId,
          runId: scope.runId,
          generation: scope.generation,
          configRevision: scope.configRevision,
        },
        scope: {
          pluginId: this.effects.instance.package.id,
          pluginGeneration: this.effects.instance.generation,
          viewId: MODE_VIEW,
          viewRevision: randomUUID(),
        },
        requiredInteractions: used,
        fallback: { kind: "text", text: `${phaseLine(mode)}\n${transitionLine(mode)}\n${status}` },
        root: root(nodes),
      },
    };
    const result = (await this.effects.run(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(key) ?? this.view.revision,
      delivery,
    })) as { revision?: unknown } | null;
    if (typeof result?.revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(key, result.revision);
  }
}
