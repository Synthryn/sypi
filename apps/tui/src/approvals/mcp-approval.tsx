/** @jsxImportSource @sytui/react */
import { renderReactLayout } from "../presentation/react-compat.ts";
import { createAppSource } from "sytui";
import { RichText, ScrollArea, Stack, Text } from "@sytui/react";
import type {
  McpApproval,
  RemoteProfilePeer,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { createConsentControls } from "./consent.tsx";

export function createMcpApprovalView(
  peer: Pick<RemoteProfilePeer, "getMcpApprovalOffers" | "decideMcpApproval">,
  settled: (target: McpApproval) => void,
) {
  let target: McpApproval | null = null;
  const source = createAppSource({
    initialState: 0,
    render: (_state, context) => {
      const columns = Math.max(1, context?.viewport.columns ?? 80);
      return renderReactLayout(
        <Stack
          direction="column"
          gap={0}
          style={{ layout: { height: { kind: "fraction", weight: 1 }, minHeight: 0 } }}
        >
          <ScrollArea
            label="MCP tool approval details"
            style={{ layout: { height: { kind: "fraction", weight: 1 }, minHeight: 0 } }}
          >
            <Text text="MCP tool approval · Remote tools can disclose data and have external effects." />
            <RichText
              columns={columns}
              wrap
              blocks={[
                {
                  kind: "paragraph",
                  text: target
                    ? `Original profile: ${target.execution.profileId} · Tool: ${target.tool} · Exact arguments: ${JSON.stringify(target.arguments)} · Future selector: ${JSON.stringify(target.selector)}`
                    : "No pending MCP approval.",
                },
              ]}
            />
            {consent.render(columns, false)}
          </ScrollArea>
          {consent.render(columns, false, "actions")}
        </Stack>,
        {},
      );
    },
  });
  const consent = createConsentControls<McpApproval>({
    load: (approval) => peer.getMcpApprovalOffers(approval),
    decide: async (approval, decision, choice) => {
      try {
        await peer.decideMcpApproval(approval, decision, choice);
        if (JSON.stringify(target) === JSON.stringify(approval)) settled(approval);
      } catch (error) {
        if (JSON.stringify(target) === JSON.stringify(approval))
          consent.update(approval, JSON.stringify(approval), false, true);
        throw error;
      }
    },
    invalidate: () => source.updateState((state) => state + 1),
  });
  return {
    source,
    actions: consent.actions,
    update(approval: McpApproval | null) {
      target = approval;
      consent.update(approval, JSON.stringify(approval), false);
      source.invalidate();
    },
    dispose() {
      consent.dispose();
      source.dispose();
    },
  };
}
