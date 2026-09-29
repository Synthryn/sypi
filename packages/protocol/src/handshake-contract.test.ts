import { expect, it } from "vitest";
import {
  admitApprovalFrame,
  admitCancellationFrame,
  admitHandshakeFrame,
  type CancellationTarget,
  type ExecutionIdentity,
  type HandshakeRequest,
} from "./handshake-contract.ts";

const largeId = "9007199254740993";
const execution: ExecutionIdentity = {
  profileId: "profile:alpha",
  runId: "run:41",
  generation: "9007199254740994",
  configRevision: "9007199254740995",
};

function frame(value: unknown): Uint8Array {
  return new TextEncoder().encode(`${JSON.stringify(value)}\n`);
}

function handshake(
  method: "client.handshake" | "plugin.handshake",
  peerKind: "client" | "plugin",
  overrides: Record<string, unknown> = {},
) {
  return {
    jsonrpc: "2.0",
    id: largeId,
    method,
    params: {
      sequenceId: largeId,
      protocol: { major: 1, minor: 4 },
      execution,
      peer: { kind: peerKind, id: `${peerKind}:primary` },
      requestedCapabilities: ["installer.manage"],
      ...(peerKind === "client" ? { agentRunClaim: true } : {}),
      ...overrides,
    },
  };
}

function rejectedCode(result: { status: string; error?: { code: string } }): string | undefined {
  return result.status === "rejected" ? result.error?.code : undefined;
}

it("client and plugin peers retain distinct contract identities", () => {
  const admitted: HandshakeRequest[] = [];
  const admit = (request: HandshakeRequest) => {
    admitted.push(request);
    return "probe-ready";
  };
  const client = admitHandshakeFrame(
    frame(handshake("client.handshake", "client")),
    1,
    execution,
    admit,
  );
  const plugin = admitHandshakeFrame(
    frame(handshake("plugin.handshake", "plugin")),
    1,
    execution,
    admit,
  );

  expect(client.status).toBe("admitted");
  expect(plugin.status).toBe("admitted");
  if (client.status !== "admitted" || plugin.status !== "admitted")
    throw new Error("valid peer rejected");
  expect(client.request.id).toBe(largeId);
  expect(client.request.params.sequenceId).toBe(largeId);
  expect(client.request.params.execution).toEqual(execution);
  expect(client.request.method).toBe("client.handshake");
  expect(client.request.params.peer).toEqual({ kind: "client", id: "client:primary" });
  expect(plugin.request.method).toBe("plugin.handshake");
  expect(plugin.request.params.peer).toEqual({ kind: "plugin", id: "plugin:primary" });
  expect(admitted).toHaveLength(2);

  // A peer may request a capability and claim to be an agent run; neither is a grant.
  expect(client.request.params.requestedCapabilities).toEqual(["installer.manage"]);
  expect(client.request.params.agentRunClaim).toBe(true);
  expect("grantedCapabilities" in client.request.params).toBe(false);

  const unsupported = admitHandshakeFrame(
    frame(handshake("client.handshake", "client", { protocol: { major: 2, minor: 0 } })),
    1,
    execution,
    admit,
  );
  const malformed = admitHandshakeFrame(
    frame(handshake("plugin.handshake", "plugin", { execution: { ...execution, runId: 42 } })),
    1,
    execution,
    admit,
  );
  const wrongExecution = admitHandshakeFrame(
    frame(
      handshake("client.handshake", "client", { execution: { ...execution, runId: "run:other" } }),
    ),
    1,
    execution,
    admit,
  );
  const nestedPeerGrant = admitHandshakeFrame(
    frame(
      handshake("plugin.handshake", "plugin", {
        peer: { kind: "plugin", id: "plugin:primary", grantedCapabilities: ["installer.manage"] },
      }),
    ),
    1,
    execution,
    admit,
  );
  const nestedProtocolGrant = admitHandshakeFrame(
    frame(
      handshake("client.handshake", "client", {
        protocol: { major: 1, minor: 4, grantedCapabilities: ["installer.manage"] },
      }),
    ),
    1,
    execution,
    admit,
  );
  expect(rejectedCode(unsupported)).toBe("unsupported-major");
  expect(rejectedCode(malformed)).toBe("invalid-handshake");
  expect(rejectedCode(wrongExecution)).toBe("execution-mismatch");
  expect(rejectedCode(nestedPeerGrant)).toBe("invalid-handshake");
  expect(rejectedCode(nestedProtocolGrant)).toBe("invalid-handshake");
  expect(admitted).toHaveLength(2);

  const target: CancellationTarget = { execution, requestId: largeId, sequenceId: largeId };
  let cancelled = 0;
  const cancel = () => ++cancelled;
  const validCancellation = admitCancellationFrame(
    frame({
      jsonrpc: "2.0",
      id: "cancel:1",
      method: "client.session.cancel",
      params: { target },
    }),
    target,
    cancel,
  );
  const unrelatedCancellation = admitCancellationFrame(
    frame({
      jsonrpc: "2.0",
      id: "cancel:2",
      method: "plugin.session.cancel",
      params: { target: { ...target, requestId: "request:other" } },
    }),
    target,
    cancel,
  );
  expect(validCancellation.status).toBe("admitted");
  expect(rejectedCode(unrelatedCancellation)).toBe("cancellation-target-mismatch");
  expect(cancelled).toBe(1);

  let decisions = 0;
  const approve = () => ++decisions;
  const approval = (runId: string, nonce: string) =>
    frame({
      jsonrpc: "2.0",
      id: "approval:1",
      method: "client.approval.decide",
      params: { execution: { ...execution, runId }, nonce, decision: "approve" },
    });
  const validApproval = admitApprovalFrame(
    approval(execution.runId, "nonce:1"),
    execution,
    "nonce:1",
    approve,
  );
  const wrongRunApproval = admitApprovalFrame(
    approval("run:other", "nonce:1"),
    execution,
    "nonce:1",
    approve,
  );
  const wrongNonceApproval = admitApprovalFrame(
    approval(execution.runId, "nonce:other"),
    execution,
    "nonce:1",
    approve,
  );
  expect(validApproval.status).toBe("admitted");
  expect(rejectedCode(wrongRunApproval)).toBe("execution-mismatch");
  expect(rejectedCode(wrongNonceApproval)).toBe("approval-nonce-mismatch");
  expect(decisions).toBe(1);
});
