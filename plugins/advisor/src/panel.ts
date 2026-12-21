import { randomUUID } from "node:crypto";
import type {
  ContributionDelivery,
  ContributionDescriptor,
} from "@synthryn/sypi/sdk/contributions";
import type { PluginHostScope } from "@synthryn/sypi/sdk/host";
import type { Host } from "./host.ts";

const IDLE = "Use /advisor ask <question> for a second opinion, or /advisor status.";

interface TextNode {
  readonly kind: "text";
  readonly nodeId: string;
  readonly text: string;
}
interface GroupNode {
  readonly kind: "group";
  readonly nodeId: string;
  readonly label: string;
  readonly children: readonly (TextNode | GroupNode)[];
}
const textNode = (nodeId: string, text: string): TextNode => ({ kind: "text", nodeId, text });
const root = (children: readonly (TextNode | GroupNode)[]): GroupNode => ({
  kind: "group",
  nodeId: "panel",
  label: "Advisor",
  children,
});

export const viewDeclaration: ContributionDescriptor = {
  kind: "view",
  contributionId: "advisor-view",
  viewId: "advisor",
  actionHandler: null,
  placement: { surface: "session-panel", position: 0 },
  requiredInteractions: ["group", "text"],
  fallback: { kind: "text", text: IDLE },
  root: root([textNode("status", IDLE)]),
};

/** What the card shows: a status chip line, optional question and advice, and a line of facts. */
export interface Card {
  /** Starts with a status glyph (✓ ⚠ ✗ ●) so the host draws it as a chip. */
  readonly status: string;
  readonly question?: string;
  readonly advice?: string;
  readonly facts?: string;
}

const MAX_TEXT = 12_000;

const section = (id: string, label: string, text: string): GroupNode => ({
  kind: "group",
  nodeId: id,
  label,
  children: [textNode(`${id}-text`, text.slice(0, MAX_TEXT))],
});

function nodes(card: Card): (TextNode | GroupNode)[] {
  const children: (TextNode | GroupNode)[] = [textNode("status", card.status)];
  if (card.question) children.push(section("question", "Question", card.question));
  if (card.advice) children.push(section("advice", "Advice", card.advice));
  if (card.facts) children.push(textNode("facts", card.facts));
  return children;
}

/** Publishes `card` as the advisor panel of this operation; a later publish of the same operation updates it. */
export class Panel {
  private readonly revisions = new Map<string, string>();
  constructor(
    private readonly host: Host,
    private readonly view: { registrationId: string; revision: string },
  ) {}
  async show(occurrenceId: string, scope: PluginHostScope, card: Card) {
    const children = nodes(card);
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
          pluginId: this.host.instance.package.id,
          pluginGeneration: this.host.instance.generation,
          viewId: "advisor",
          viewRevision: randomUUID(),
        },
        requiredInteractions: ["group", "text"],
        fallback: { kind: "text", text: card.status },
        root: root(children),
      },
    };
    const result = (await this.host.effect(occurrenceId, {
      kind: "presentation.publish",
      registrationId: this.view.registrationId,
      expectedRevision: this.revisions.get(occurrenceId) ?? this.view.revision,
      delivery,
    })) as { revision?: unknown } | null;
    if (typeof result?.revision !== "string") throw new Error("Invalid presentation response");
    this.revisions.set(occurrenceId, result.revision);
  }
  done(occurrenceId: string) {
    this.revisions.delete(occurrenceId);
  }
}
