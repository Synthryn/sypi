/** @jsxImportSource @sytui/react */
import { createReactView } from "../presentation/react-bridge.tsx";
import { RichText, ScrollArea, Stack, Text } from "@sytui/react";
import type {
  PluginApproval,
  RemoteProfilePeer,
} from "../../../../packages/client/src/remote-profile-peer.ts";
import { createConsentControls } from "./consent.tsx";

export function createPluginApprovalView(
  peer: Pick<RemoteProfilePeer, "getPluginApprovalOffers" | "decidePluginApproval">,
  settled: (target: PluginApproval) => void,
) {
  let target: PluginApproval | null = null;
  const source = createReactView({
    initialState: 0,
    render: (_state, context) => {
      const columns = Math.max(1, context.viewport.columns);
      return (
        <Stack
          direction="column"
          gap={0}
          style={{ layout: { height: { kind: "fraction", weight: 1 }, minHeight: 0 } }}
        >
          <ScrollArea
            followEnd={false}
            label="Host plugin approval details"
            style={{ layout: { height: { kind: "fraction", weight: 1 }, minHeight: 0 } }}
          >
            <Text text="Host-owned plugin approval · Plugin effects can change state or disclose data to external destinations." />
            <RichText
              columns={columns}
              wrap
              blocks={[
                {
                  kind: "paragraph",
                  text: target
                    ? `Original profile: ${target.execution.profileId} · Package: ${target.selector.origin}/${target.selector.packageId} · Capability: ${target.selector.capability} · Target: ${target.selector.targetId} · Destination: ${target.selector.destinationId} · Exact operation: ${target.operation} · Future selector: ${JSON.stringify(target.selector)}`
                    : "No pending plugin approval.",
                },
              ]}
            />
            {consent.render(columns, false)}
          </ScrollArea>
          {consent.render(columns, false, "actions")}
        </Stack>
      );
    },
  });
  const consent = createConsentControls<PluginApproval>({
    commandId: "consent.plugin",
    load: (approval) => peer.getPluginApprovalOffers(approval),
    decide: async (approval, decision, choice) => {
      try {
        await peer.decidePluginApproval(approval, decision, choice);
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
    update(approval: PluginApproval | null) {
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
