import { fileURLToPath } from "node:url";
import { describe, expect, it, vi } from "vitest";
import {
  createTelemetryProjector,
  createTelemetryRecorder,
  projectTelemetryStack,
  type TelemetryProjection,
} from "../src/core/telemetry-projection.ts";

const HOSTILE = {
  prompt: "refactor the payroll importer for Northwind Traders",
  file: "/Users/jane/Documents/tax-2026/payroll-final.csv",
  project: "acme-internal-billing",
  secret: "sk-live-9f2b7c1d4e6a8b0c",
};

function projector() {
  return createTelemetryProjector({
    errors: ["process.uncaught", "provider.request"],
    features: ["profiles", "sessions"],
    tools: ["bash", "edit"],
    commands: ["help", "model"],
  });
}

function shippedFrame(): string {
  return fileURLToPath(new URL("../src/core/agent-session.ts", import.meta.url));
}

describe("telemetry projection", () => {
  it("projects only approved anonymous usage names and bounded counts", () => {
    const telemetry = projector();

    expect(telemetry.project({ kind: "feature", name: "profiles", count: 3 })).toEqual({
      event: "sypi.feature",
      properties: { name: "profiles", count: 3 },
    });
    expect(telemetry.project({ kind: "tool", name: "bash", count: 1 })).toEqual({
      event: "sypi.tool",
      properties: { name: "bash", count: 1 },
    });
    expect(telemetry.project({ kind: "command", name: "model", count: 2 })).toEqual({
      event: "sypi.command",
      properties: { name: "model", count: 2 },
    });
    expect(telemetry.project({ kind: "feature", name: HOSTILE.project, count: 1 })).toBeUndefined();
    expect(telemetry.project({ kind: "tool", name: "bash", count: 10_001 })).toBeUndefined();
  });

  it("rejects payload-shaped additions instead of filtering detailed content", () => {
    const telemetry = projector();
    for (const [field, value] of Object.entries(HOSTILE)) {
      expect(
        telemetry.project({ kind: "tool", name: "edit", count: 1, [field]: value }),
        `admitted ${field}`,
      ).toBeUndefined();
    }
    expect(
      telemetry.project({
        kind: "error",
        code: "process.uncaught",
        stack: "Error: failed",
        message: HOSTILE.secret,
      }),
    ).toBeUndefined();
  });

  it("projects approved error codes without error messages", () => {
    const telemetry = projector();
    const stack = [
      `Error: ${HOSTILE.prompt} ${HOSTILE.secret}`,
      `    at run (${shippedFrame()}:42:7)`,
      `    at load (${HOSTILE.file}:8:2)`,
    ].join("\n");

    const projection = telemetry.project({ kind: "error", code: "process.uncaught", stack });
    expect(projection).toEqual({
      event: "sypi.error",
      properties: {
        code: "process.uncaught",
        stack: ["core/agent-session.ts:42:7", "<external>"],
      },
    });
    const serialized = JSON.stringify(projection);
    for (const value of Object.values(HOSTILE)) expect(serialized).not.toContain(value);
  });

  it("rejects unapproved errors and malformed signal shapes", () => {
    const telemetry = projector();
    expect(telemetry.project({ kind: "error", code: "project.failed" })).toBeUndefined();
    expect(telemetry.project({ kind: "command", name: "help" })).toBeUndefined();
    expect(telemetry.project({ kind: "prompt", name: "help", count: 1 })).toBeUndefined();
    expect(telemetry.project(HOSTILE.prompt)).toBeUndefined();
  });

  it("bounds stack work and freezes every projection", () => {
    const stack = Array.from(
      { length: 20 },
      (_, index) => `    at run (${shippedFrame()}:${index + 1}:1)`,
    ).join("\n");
    const projection = projector().project({ kind: "error", code: "provider.request", stack });

    expect(projection?.properties).toHaveProperty("stack");
    if (projection?.event !== "sypi.error") throw new Error("expected error projection");
    expect(projection.properties.stack).toHaveLength(8);
    expect(Object.isFrozen(projection.properties.stack)).toBe(true);
    expect(Object.isFrozen(projection.properties)).toBe(true);
    expect(Object.isFrozen(projection)).toBe(true);
    expect(
      projector().project({
        kind: "error",
        code: "provider.request",
        stack: `Error\n${"x".repeat(16_385)}`,
      }),
    ).toBeUndefined();
    expect(projectTelemetryStack("x".repeat(16_385))).toEqual([]);
    expect(projectTelemetryStack(`    at run (${shippedFrame()}:999999999:1)`)).toEqual([
      "<external>",
    ]);
  });

  it("copies and validates the static allowlist", () => {
    const tools = ["bash"];
    const telemetry = createTelemetryProjector({
      errors: [],
      features: [],
      tools,
      commands: [],
    });
    tools.push("customer-project");

    expect(telemetry.project({ kind: "tool", name: "customer-project", count: 1 })).toBeUndefined();
    expect(() =>
      createTelemetryProjector({
        errors: [],
        features: [HOSTILE.file],
        tools: [],
        commands: [],
      }),
    ).toThrow("telemetry feature allowlist contains an invalid name");
  });

  it("rejects endpoint and key configuration without creating transport", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    try {
      expect(() =>
        createTelemetryProjector({
          errors: [],
          features: [],
          tools: [],
          commands: [],
          endpoint: "https://telemetry.example.invalid/ingest",
        }),
      ).toThrow("telemetry projection configuration is invalid");
      expect(() =>
        createTelemetryProjector({
          errors: [],
          features: [],
          tools: [],
          commands: [],
          key: "product-owned-only",
        }),
      ).toThrow("telemetry projection configuration is invalid");

      projector().project({ kind: "feature", name: "profiles", count: 1 });
      expect(fetchSpy).not.toHaveBeenCalled();
    } finally {
      fetchSpy.mockRestore();
    }
  });

  it("does not treat the stack message line as a frame", () => {
    expect(projectTelemetryStack(`Error: ${HOSTILE.prompt}`)).toEqual([]);
  });

  it("sanitizes error messages and keeps the projection clean", () => {
    const projection = projector().project({
      kind: "error",
      code: "process.uncaught",
      type: "TypeError",
      message:
        "failed to read /Users/jane/tax-2026/payroll-final.csv with sk-live-9f2b7c1d4e6a8b0c",
    });

    expect(projection).toEqual({
      event: "sypi.error",
      properties: {
        code: "process.uncaught",
        type: "TypeError",
        message: "failed to read with",
        stack: [],
      },
    });
    const serialized = JSON.stringify(projection);
    for (const value of Object.values(HOSTILE)) expect(serialized).not.toContain(value);
  });

  it("drops a non-identifier error type instead of losing the crash event", () => {
    expect(
      projector().project({
        kind: "error",
        code: "process.uncaught",
        type: "my thing",
      }),
    ).toEqual({ event: "sypi.error", properties: { code: "process.uncaught", stack: [] } });
  });

  it("rejects a message that sanitizes to nothing but paths or credentials", () => {
    expect(
      projector().project({
        kind: "error",
        code: "process.uncaught",
        message: `${HOSTILE.file} ${HOSTILE.secret}`,
      }),
    ).toBeUndefined();
  });

  it("admits error messages up to the schema cap", () => {
    const projection = projector().project({
      kind: "error",
      code: "process.uncaught",
      message: "y".repeat(512),
    });

    expect(projection?.event).toBe("sypi.error");
    if (projection?.event !== "sypi.error") throw new Error("expected error projection");
    expect(projection.properties.message).toHaveLength(512);
  });

  it("checks live consent before projection and reports capture failure", () => {
    let consent = false;
    const capture = vi.fn<(projection: TelemetryProjection) => void>();
    const recorder = createTelemetryRecorder({
      consent: () => consent,
      projector: projector(),
      capture,
    });

    expect(recorder.record({ kind: "tool", name: "bash", count: 1 })).toBe("disabled");
    expect(capture).not.toHaveBeenCalled();
    consent = true;
    expect(recorder.record({ kind: "tool", name: HOSTILE.project, count: 1 })).toBe("rejected");
    expect(recorder.record({ kind: "tool", name: "bash", count: 1 })).toBe("recorded");
    expect(capture).toHaveBeenCalledOnce();

    const failed = createTelemetryRecorder({
      consent: () => true,
      projector: projector(),
      capture: () => {
        throw new Error("transport unavailable");
      },
    });
    expect(failed.record({ kind: "tool", name: "bash", count: 1 })).toBe("failed");

    const captureWhenConsentFails = vi.fn<(projection: TelemetryProjection) => void>();
    const consentFailure = createTelemetryRecorder({
      consent: () => {
        throw new Error("settings unavailable");
      },
      projector: projector(),
      capture: captureWhenConsentFails,
    });
    expect(consentFailure.record({ kind: "tool", name: "bash", count: 1 })).toBe("disabled");
    expect(captureWhenConsentFails).not.toHaveBeenCalled();
  });
});
