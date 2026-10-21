import { encodeRpcResponse, parseRpcEnvelope } from "../../packages/protocol/src/rpc-envelope.ts";
import type { ControlValue } from "../../packages/protocol/src/session-contract.ts";
import { createRemoteProfilePeer } from "../../packages/client/src/remote-profile-peer.ts";

/** Scripts the transport boundary; response validation remains in the production peer. */
export function scriptedRemotePeer(result: ControlValue) {
  const response = { result, wrongId: false, remoteError: false };
  const requests: { method: string; params: unknown }[] = [];
  const peer = createRemoteProfilePeer({
    async sendFrame(frame) {
      const request = parseRpcEnvelope(frame);
      if (request.kind !== "request") throw new Error("expected request");
      requests.push({
        method: request.method,
        params: JSON.parse(JSON.stringify(request.params)),
      });
      return encodeRpcResponse(
        response.wrongId ? "foreign" : request.id,
        response.remoteError
          ? { error: { code: -32004, message: "private-sentinel" } }
          : { result: response.result },
      );
    },
    onFrame: () => () => {},
    close: async () => {},
  });
  return { peer, response, requests };
}
