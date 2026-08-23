import { describe, expect, it } from "vitest";

import { ACCESSIBILITY_BRIDGE_REVISION, type AccessibilityProjectionInput } from "@sytui/core";
import { parseJsonStrict, type BridgeAction, type JsonObject, type JsonValue } from "@sytui/spec";
import {
  ACCESSIBILITY_LINE_PROTOCOL,
  ACCESSIBILITY_LINE_PROTOCOL_REVISION,
  createLineAccessibilityTransport,
  createOptionalLineAccessibilityHost,
  type AccessibilityLineHost,
  type OptionalAccessibilityLineHostResult,
} from "../src/index.ts";

const state = Object.freeze({ checked: null, disabled: false, expanded: null, selected: false });
const input: AccessibilityProjectionInput = {
  sessionGeneration: 11n,
  revision: 3n,
  focusedNodeId: 2n,
  nodes: [
    {
      id: 1n,
      parentId: null,
      role: "textbox",
      name: "query",
      value: "draft value",
      state,
      actions: ["focus", "set-value"],
    },
    {
      id: 2n,
      parentId: null,
      role: "status",
      name: "status",
      text: "saved",
      live: "polite",
      state,
    },
    {
      id: 3n,
      parentId: null,
      role: "textbox",
      name: "token",
      value: "do not send this secret",
      sensitive: true,
      state,
    },
  ],
};

function peerHello(contracts: readonly string[] = ["0.4"]): string {
  return JSON.stringify({
    protocol: ACCESSIBILITY_LINE_PROTOCOL,
    protocolRevision: ACCESSIBILITY_LINE_PROTOCOL_REVISION,
    kind: "hello",
    bridgeRevisions: [ACCESSIBILITY_BRIDGE_REVISION],
    accessibilityContractRevisions: contracts,
  });
}

function requireHost(result: OptionalAccessibilityLineHostResult): AccessibilityLineHost {
  if (result.outcome === "available") return result.host;
  throw new Error(JSON.stringify(result));
}

function parseLine(lines: readonly string[], index: number): JsonObject {
  const line = lines[index];
  if (line === undefined) throw new Error(`missing line ${index}`);
  const parsed = parseJsonStrict(line);
  if (!parsed.ok || !isJsonObject(parsed.value)) {
    throw new Error(`line ${index} is not an object`);
  }
  return parsed.value;
}

function requiredString(object: JsonObject, key: string): string {
  const value: JsonValue | undefined = object[key];
  if (typeof value !== "string") throw new Error(`line field ${key} is not a string`);
  return value;
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

describe("line accessibility host adapter", () => {
  it("round-trips focus, values, redaction, live regions, and actions", async () => {
    const lines: string[] = [];
    const actions: BridgeAction[] = [];
    const host = requireHost(
      createOptionalLineAccessibilityHost({
        sessionGeneration: 11n,
        line: {
          writeLine: (line) => {
            lines.push(line);
          },
        },
        actionSink: (value) => {
          actions.push(value);
        },
      }),
    );

    await host.transport.announce();
    expect(await host.receiveLine(peerHello())).toMatchObject({
      ok: true,
      value: { kind: "hello-accepted", accessibilityContractRevision: "0.4" },
    });
    expect(await host.host.publish(input)).toMatchObject({ ok: true });

    const snapshot = parseLine(lines, 1);
    expect(snapshot).toMatchObject({
      kind: "snapshot",
      protocol: ACCESSIBILITY_LINE_PROTOCOL,
      snapshot: {
        spec: { revision: "0.4" },
        focusedNodeId: "2",
        nodes: [
          { id: "1", value: "draft value" },
          { id: "2" },
          { id: "3", value: null, redacted: true },
        ],
        liveUpdates: [{ nodeId: "2", politeness: "polite", text: "saved" }],
      },
    });
    expect(JSON.stringify(snapshot)).not.toContain("do not send this secret");

    const projectionEpoch = requiredString(snapshot, "projectionEpoch");
    const projectionIdentity = requiredString(snapshot, "projectionIdentity");
    const action = {
      spec: { contractId: "accessibility", revision: "0.4" },
      sessionGeneration: "11",
      revision: "3",
      nodeId: "1",
      action: "set-value",
      value: "next value",
    } as const;
    const result = await host.receiveLine(
      JSON.stringify({
        protocol: ACCESSIBILITY_LINE_PROTOCOL,
        protocolRevision: ACCESSIBILITY_LINE_PROTOCOL_REVISION,
        bridgeRevision: ACCESSIBILITY_BRIDGE_REVISION,
        kind: "action",
        action,
        projectionEpoch,
        projectionIdentity,
      }),
    );
    expect(result).toMatchObject({ ok: true, value: { kind: "action-accepted" } });
    expect(actions).toEqual([action]);
    await host.close();
  });

  it("negotiates revisions and fails closed before or after an incompatible peer", async () => {
    const lines: string[] = [];
    const transport = createLineAccessibilityTransport({
      writeLine: (line) => {
        lines.push(line);
      },
    });
    expect(transport.negotiation).toBe("pending");
    expect(transport.receiveLine(JSON.stringify({ kind: "resync" }))).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_NEGOTIATION_REQUIRED" },
    });
    expect(transport.receiveLine(peerHello(["0.2"]))).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED" },
    });
    expect(transport.negotiation).toBe("rejected");
    await transport.close?.();
  });

  it("refuses an incompatible bridge peer even when it accepts the current snapshot contract", async () => {
    const transport = createLineAccessibilityTransport({ writeLine: () => undefined });
    const result = transport.receiveLine(
      JSON.stringify({
        protocol: ACCESSIBILITY_LINE_PROTOCOL,
        protocolRevision: ACCESSIBILITY_LINE_PROTOCOL_REVISION,
        kind: "hello",
        bridgeRevisions: ["0.2"],
        accessibilityContractRevisions: ["0.4"],
      }),
    );

    expect(result).toMatchObject({
      ok: false,
      error: {
        code: "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED",
        remedy:
          "advertise bridge 0.1 and accessibility contract 0.4, or remove unsupported semantic roles",
      },
    });
    expect(transport.negotiation).toBe("rejected");
    await transport.close?.();
  });

  it("labels compatible legacy output and refuses a newer role before writing", async () => {
    const lines: string[] = [];
    const host = requireHost(
      createOptionalLineAccessibilityHost({
        sessionGeneration: 11n,
        line: {
          accessibilityContractRevision: "0.3",
          writeLine: (line) => {
            lines.push(line);
          },
        },
      }),
    );

    await host.transport.announce();
    expect(await host.receiveLine(peerHello(["0.3"]))).toMatchObject({ ok: true });
    expect(await host.host.publish(input)).toMatchObject({ ok: true });
    expect(parseLine(lines, 1)).toMatchObject({ snapshot: { spec: { revision: "0.3" } } });

    const radio = await host.host.publish({
      ...input,
      revision: 4n,
      focusedNodeId: null,
      nodes: [
        {
          id: 1n,
          parentId: null,
          role: "radio",
          name: "automatic",
          state,
        },
      ],
    });
    expect(radio).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_CONTRACT_UNSUPPORTED" },
    });
    expect(lines).toHaveLength(2);
    await host.close();
  });

  it("retains partial UTF-8 lines only until a bounded terminator arrives", async () => {
    const transport = createLineAccessibilityTransport({ writeLine: () => undefined });
    const hello = peerHello();
    expect(await transport.feed(hello.slice(0, 12))).toHaveLength(0);
    expect(await transport.feed(`${hello.slice(12)}\n`)).toMatchObject([
      { ok: true, value: { kind: "hello" } },
    ]);
    expect(transport.negotiation).toBe("accepted");
    await transport.close?.();
  });

  it("bounds complete and partial lines without exposing hostile payloads", async () => {
    const transport = createLineAccessibilityTransport({
      writeLine: () => undefined,
      limits: { maxLineBytes: 256, maxBufferedBytes: 256, maxLinesPerFeed: 2 },
    });
    const hostile = `{"kind":"hello","secret":"${"x".repeat(800)}"}`;
    const result = transport.receiveLine(hostile);
    expect(result).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_LINE_LIMIT" },
    });
    expect(JSON.stringify(result)).not.toContain("x".repeat(32));
    expect(await transport.feed("x".repeat(257))).toMatchObject([
      { ok: false, error: { code: "SYTUI_ACCESSIBILITY_HOST_LINE_LIMIT" } },
    ]);
    await transport.close?.();
    expect(transport.receiveLine(peerHello())).toMatchObject({
      ok: false,
      error: { code: "SYTUI_ACCESSIBILITY_HOST_CLOSED" },
    });
  });

  it("closes an injected writer exactly once", async () => {
    let closes = 0;
    const host = requireHost(
      createOptionalLineAccessibilityHost({
        sessionGeneration: 11n,
        line: {
          writeLine: () => undefined,
          close: () => {
            closes += 1;
          },
        },
      }),
    );
    await Promise.all([host.close(), host.close(), host.close()]);
    expect(closes).toBe(1);
  });
});
