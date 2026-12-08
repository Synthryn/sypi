import { createElement } from "react";
import type { ToolKind } from "../../config/domains/tools.ts";
import type { ClientStore } from "../../state/client-store.ts";
import type { SlotRegistry } from "../../slots/registry.ts";
import type { Feature } from "../feature.ts";
import { ToolCard, type ToolCardProps } from "./card.tsx";
import { declareMinimalCards } from "./minimal.tsx";
import { KIND_SLUGS } from "./model.ts";

const card = (client: ClientStore, kind: ToolKind | undefined) => (props: ToolCardProps) =>
  createElement(ToolCard, { client, kind, toolCallId: props.toolCallId });

/** The family default draws any tool, MCP tools and unknown ones included. */
export function declareCards(slots: SlotRegistry, client: ClientStore): void {
  slots.declare("tool.card.", card(client, undefined));
  for (const [id, kind] of Object.entries(KIND_SLUGS)) {
    slots.declare(`tool.card.${id}`, card(client, kind));
  }
  declareMinimalCards(slots, client);
}

/** The card of each tool call of a message: header with status and time, expandable body. */
export const toolCards: Feature = {
  id: "tool-cards",
  install({ slots, client, actions }) {
    declareCards(slots, client);
    return actions.provide({
      id: "tool.expandLast",
      title: "Expand last tool card",
      keys: ["ctrl+e"],
      run() {
        const state = client.get();
        const sessionId = state.activeSessionId;
        const messageIds = state.entities.sessions[sessionId ?? ""]?.messageIds ?? [];
        for (const messageId of messageIds.toReversed()) {
          const id = state.entities.messages[messageId]?.toolCallIds.at(-1);
          if (id !== undefined && sessionId !== undefined) {
            client.toggleExpanded(sessionId, id);
            return undefined;
          }
        }
        return { ok: false, reason: "No tool call to expand." };
      },
    });
  },
};
