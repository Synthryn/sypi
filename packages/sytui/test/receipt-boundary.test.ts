import { describe, expect, it } from "vitest";
import {
  adaptInteractionDispatchResult,
  adaptPublicArray,
  adaptStepReceipt,
} from "../src/receipt-boundary.ts";
import type { SytuiInteractionDispatchResult } from "../src/index.ts";
import type { SytuiInputErrorEvent } from "../src/public-types.ts";

const secret = "Authorization: Bearer interaction-secret";
const control = "private\u001b]8;;https://example.test\u0007diagnostic\u0007";

describe("public receipt boundary diagnostics", () => {
  it("owns redaction and sanitizes nested dispatch errors", () => {
    const result = adaptInteractionDispatchResult({
      ok: false,
      error: {
        code: secret,
        operation: control,
        expected: [secret, control],
        received: [secret],
        remedy: secret,
        severity: "error",
        redacted: false,
      },
    });

    const error = requireDispatchError(result);
    expect(error.redacted).toBe(true);
    expect(error.code).toBe("SYTUI_APP_FAILURE");
    expect(error.operation).not.toContain(secret);
    expect(error.operation).not.toContain("\u001b");
    expect(error.expected).toEqual(["<redacted>", "privatediagnostic�"]);
    expect(error.received).toEqual(["<redacted>"]);
    expect(error.remedy).toBe("<redacted>");
  });

  it("sanitizes input error events in single and batch-shaped receipts", () => {
    const event = {
      routeGeneration: "0",
      type: "error" as const,
      code: "SYTUI_INPUT_LIMIT_EXCEEDED" as const,
      class: "resource-limit" as const,
      terminalOutcome: "rejected" as const,
      retryability: "never" as const,
      expected: [secret],
      received: [control],
      remedy: secret,
    };
    const step = adaptStepReceipt({
      input: { error: null, events: [event], outcome: "events" },
      output: null,
      events: [],
      outcome: "events",
    });

    const inputError = requireInputError(step.input.events[0]);
    expect(inputError.expected).toEqual(["<redacted>"]);
    expect(inputError.received).toEqual(["privatediagnostic�"]);
    expect(inputError.remedy).toBe("<redacted>");
    expect(JSON.stringify(inputError)).not.toContain(secret);
    expect(JSON.stringify(inputError)).not.toContain("\u001b");

    const batch = adaptPublicArray(
      [
        {
          ok: false,
          error: { ...event, code: secret, operation: control, redacted: true },
        },
        {
          ok: false,
          error: {
            ...event,
            code: "interaction-event-failed",
            operation: control,
            redacted: true,
          },
        },
      ],
      (value) => adaptInteractionDispatchResult(value),
      "dispatch results",
    );
    expect(batch).toHaveLength(2);
    for (const result of batch) {
      const error = requireDispatchError(result);
      expect(error.redacted).toBe(true);
      expect(JSON.stringify(error)).not.toContain(secret);
      expect(JSON.stringify(error)).not.toContain("\u001b");
    }
  });

  it("bounds nested diagnostic arrays rather than materializing unbounded input", () => {
    expect(() =>
      adaptInteractionDispatchResult({
        ok: false,
        error: {
          code: "interaction-event-failed",
          operation: "dispatch",
          expected: Array.from({ length: 257 }, () => "one"),
          received: [],
          remedy: "retry",
          severity: "error",
          redacted: true,
        },
      }),
    ).toThrowError("too many interaction expectations");
  });

  it("preserves bounded pointer metadata on command receipts", () => {
    const pointer = {
      phase: "wheel" as const,
      column: 12,
      row: 7,
      deltaColumn: -2,
      deltaRow: 1,
      modifiers: ["control", "shift"] as const,
    };
    const command = {
      commandId: "scroll",
      actionId: null,
      inputRoute: "pointer" as const,
      targetId: null,
      arguments: {},
      gesture: "scroll" as const,
      button: null,
      pointer,
    };
    const event = { type: "eof" as const, routeGeneration: "0" };
    const receipt = {
      command,
      event,
      handled: true,
      keyboard: null,
      pointer: null,
      route: "pointer" as const,
      targetId: null,
      terminalFocused: false,
      viewport: null,
    };

    const dispatch = adaptInteractionDispatchResult({ ok: true, value: receipt });
    const dispatchValue = requireDispatchValue(dispatch);
    expect(dispatchValue.command?.pointer).toEqual(pointer);
    expect(Object.isFrozen(dispatchValue.command?.pointer)).toBe(true);
    expect(Object.isFrozen(dispatchValue.command?.pointer?.modifiers)).toBe(true);

    const step = adaptStepReceipt({
      input: { error: null, events: [], outcome: "unavailable" },
      output: null,
      events: [receipt],
      outcome: "events",
    });
    expect(step.events[0]?.command?.pointer).toEqual(pointer);
  });

  it("rejects unsafe pointer metadata and modifier lists", () => {
    const event = { type: "eof" as const, routeGeneration: "0" };
    const receipt = (pointer: unknown) => ({
      command: {
        commandId: "scroll",
        actionId: null,
        inputRoute: "pointer" as const,
        targetId: null,
        arguments: {},
        pointer,
      },
      event,
      handled: true,
      keyboard: null,
      pointer: null,
      route: "pointer" as const,
      targetId: null,
      terminalFocused: false,
      viewport: null,
    });

    expect(() =>
      adaptInteractionDispatchResult({
        ok: true,
        value: receipt({
          phase: "move",
          column: 1_000_001,
          row: 0,
          deltaColumn: 0,
          deltaRow: 0,
          modifiers: [],
        }),
      }),
    ).toThrowError("invalid command pointer column");
    expect(() =>
      adaptInteractionDispatchResult({
        ok: true,
        value: receipt({
          phase: "move",
          column: 0,
          row: 0,
          deltaColumn: 0,
          deltaRow: 0,
          modifiers: ["unknown"],
        }),
      }),
    ).toThrowError("invalid command pointer modifiers");
  });

  it("maps unknown interaction error codes to the public fallback", () => {
    const result = adaptInteractionDispatchResult({
      ok: false,
      error: {
        code: "safe-but-unknown",
        operation: "dispatch",
        expected: ["a valid command"],
        received: ["an invalid command"],
        remedy: "retry",
        severity: "error",
        redacted: true,
      },
    });

    const error = requireDispatchError(result);
    expect(error.code).toBe("SYTUI_APP_FAILURE");
    expect(error.redacted).toBe(true);
  });
});

function requireDispatchError(
  result: SytuiInteractionDispatchResult,
): Extract<SytuiInteractionDispatchResult, { readonly ok: false }>["error"] {
  if (result.ok) throw new Error("expected a dispatch failure");
  return result.error;
}

function requireDispatchValue(
  result: SytuiInteractionDispatchResult,
): Extract<SytuiInteractionDispatchResult, { readonly ok: true }>["value"] {
  if (!result.ok) throw new Error("expected a successful interaction result");
  return result.value;
}

function requireInputError(value: unknown): SytuiInputErrorEvent {
  if (!isInputError(value)) throw new Error("expected an input error event");
  return value;
}

function isInputError(value: unknown): value is SytuiInputErrorEvent {
  return isRecord(value) && value.type === "error";
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}
