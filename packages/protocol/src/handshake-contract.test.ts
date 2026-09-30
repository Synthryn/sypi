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
const supported = {
  protocol: { major: 1, minor: 4 },
  featureCapabilities: ["session.events"],
  uiInteractionTypes: ["text"],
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
      applicationVersion: { major: 0, minor: 1, patch: 0 },
      execution,
      peer: { kind: peerKind, id: `${peerKind}:primary` },
      requestedCapabilities: ["installer.manage"],
      offeredFeatureCapabilities: ["session.events"],
      supportedUiInteractionTypes: ["text"],
      authenticationContext: { reference: "auth-context:peer", claims: ["installer.manage"] },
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
    supported,
    execution,
    admit,
  );
  const plugin = admitHandshakeFrame(
    frame(handshake("plugin.handshake", "plugin")),
    supported,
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
  expect(client.request.params.applicationVersion).toEqual({ major: 0, minor: 1, patch: 0 });
  expect(client.request.method).toBe("client.handshake");
  expect(client.request.params.peer).toEqual({ kind: "client", id: "client:primary" });
  expect(plugin.request.method).toBe("plugin.handshake");
  expect(plugin.request.params.peer).toEqual({ kind: "plugin", id: "plugin:primary" });
  expect(admitted).toHaveLength(2);

  // A peer may request a capability and claim to be an agent run; neither is a grant.
  expect(client.request.params.requestedCapabilities).toEqual(["installer.manage"]);
  expect(client.request.params.agentRunClaim).toBe(true);
  expect(client.request.params.offeredFeatureCapabilities).toEqual(["session.events"]);
  expect(client.request.params.supportedUiInteractionTypes).toEqual(["text"]);
  expect(client.request.params.authenticationContext).toEqual({
    reference: "auth-context:peer",
    claims: ["installer.manage"],
  });
  expect("grantedCapabilities" in client.request.params).toBe(false);

  const unsupported = admitHandshakeFrame(
    frame(handshake("client.handshake", "client", { protocol: { major: 2, minor: 0 } })),
    supported,
    execution,
    admit,
  );
  const unsupportedMinor = admitHandshakeFrame(
    frame(handshake("client.handshake", "client", { protocol: { major: 1, minor: 5 } })),
    supported,
    execution,
    admit,
  );
  const malformed = admitHandshakeFrame(
    frame(handshake("plugin.handshake", "plugin", { execution: { ...execution, runId: 42 } })),
    supported,
    execution,
    admit,
  );
  const wrongExecution = admitHandshakeFrame(
    frame(
      handshake("client.handshake", "client", { execution: { ...execution, runId: "run:other" } }),
    ),
    supported,
    execution,
    admit,
  );
  const nestedPeerGrant = admitHandshakeFrame(
    frame(
      handshake("plugin.handshake", "plugin", {
        peer: { kind: "plugin", id: "plugin:primary", grantedCapabilities: ["installer.manage"] },
      }),
    ),
    supported,
    execution,
    admit,
  );
  const nestedProtocolGrant = admitHandshakeFrame(
    frame(
      handshake("client.handshake", "client", {
        protocol: { major: 1, minor: 4, grantedCapabilities: ["installer.manage"] },
      }),
    ),
    supported,
    execution,
    admit,
  );
  expect(rejectedCode(unsupported)).toBe("unsupported-major");
  expect(rejectedCode(unsupportedMinor)).toBe("unsupported-minor");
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

it("unsupported interaction capabilities never imply approval", () => {
  let admissions = 0;
  const admit = () => ++admissions;
  const unsupportedApproval = admitHandshakeFrame(
    frame(
      handshake("client.handshake", "client", {
        supportedUiInteractionTypes: ["approval"],
      }),
    ),
    supported,
    execution,
    admit,
  );
  const unsupportedFeature = admitHandshakeFrame(
    frame(
      handshake("plugin.handshake", "plugin", {
        offeredFeatureCapabilities: ["session.events", "feature.future"],
      }),
    ),
    supported,
    execution,
    admit,
  );
  const malformed = [
    { applicationVersion: { major: 1, minor: 0, patch: "0" } },
    { applicationVersion: undefined },
    { offeredFeatureCapabilities: null },
    { offeredFeatureCapabilities: undefined },
    { supportedUiInteractionTypes: ["approval", 1] },
    { authenticationContext: { reference: "auth-context:peer" } },
    { authenticationContext: null },
    {
      authenticationContext: {
        reference: "auth-context:peer",
        claims: [],
        grantedCapabilities: ["installer.manage"],
      },
    },
  ];
  const malformedResults = malformed.map((overrides) =>
    admitHandshakeFrame(
      frame(handshake("client.handshake", "client", overrides)),
      supported,
      execution,
      admit,
    ),
  );

  expect(rejectedCode(unsupportedApproval)).toBe("unsupported-interaction");
  expect(rejectedCode(unsupportedFeature)).toBe("unsupported-capability");
  expect(malformedResults.map(rejectedCode)).toEqual([
    "invalid-handshake",
    "invalid-handshake",
    "invalid-handshake",
    "invalid-handshake",
    "invalid-handshake",
    "invalid-handshake",
    "invalid-handshake",
    "invalid-handshake",
  ]);
  expect(admissions).toBe(0);

  const supportedControl = admitHandshakeFrame(
    frame(handshake("client.handshake", "client")),
    supported,
    execution,
    admit,
  );
  expect(supportedControl.status).toBe("admitted");
  if (supportedControl.status !== "admitted") throw new Error("supported client rejected");
  expect(supportedControl.request.params.requestedCapabilities).toEqual(["installer.manage"]);
  expect(supportedControl.request.params.agentRunClaim).toBe(true);
  expect("grantedCapabilities" in supportedControl.request.params).toBe(false);
  expect(admissions).toBe(1);
});
