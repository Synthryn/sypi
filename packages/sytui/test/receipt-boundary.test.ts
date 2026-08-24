import { describe, expect, it } from "vitest";
import {
  adaptInteractionDispatchResult,
  adaptPublicArray,
  adaptRunReceipt,
  adaptStepReceipt,
} from "../src/receipt-boundary.ts";
import type { SytuiInteractionDispatchResult } from "../src/index.ts";
import type { SytuiInputErrorEvent } from "../src/public-types.ts";

const secret = "Authorization: Bearer interaction-secret";
const control = "private\u001b]8;;https://example.test\u0007diagnostic\u0007";

describe("public receipt boundary diagnostics", () => {
  it("requires a coherent typed termination signal on run receipts", () => {
    const receipt = {
      close: {
        finishedAtMs: null,
        issues: [],
        outcome: "closed" as const,
        startedAtMs: null,
        steps: [],
      },
      error: null,
      framesWritten: 0,
      inputEvents: 0,
      outcome: "terminated" as const,
      signal: "SIGTERM" as const,
      steps: 0,
    };

    expect(adaptRunReceipt(receipt)).toMatchObject({
      outcome: "terminated",
      signal: "SIGTERM",
    });
    expect(() => adaptRunReceipt({ ...receipt, signal: null })).toThrowError(
      "terminated run must include a termination signal",
    );
    expect(() =>
      adaptRunReceipt({ ...receipt, outcome: "closed" as const, signal: "SIGTERM" as const }),
    ).toThrowError("termination signal requires a terminated run");
    expect(() => adaptRunReceipt({ ...receipt, signal: "SIGTSTP" })).toThrowError(
      "invalid run signal",
    );
  });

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

  it("rejects malformed IME caret and selection metadata at the public boundary", () => {
    const receipt = {
      input: {
        error: null,
        events: [
          {
            routeGeneration: "0",
            type: "text" as const,
            text: "A😀",
            preedit: "A😀",
            composition: "update" as const,
            compositionCursor: 2,
            selectionStart: 3,
            selectionEnd: 3,
          },
        ],
        outcome: "events" as const,
      },
      output: null,
      events: [],
      outcome: "events" as const,
    };

    expect(() => adaptStepReceipt(receipt)).toThrowError(
      "invalid composition caret or selection metadata",
    );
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
      axis: "both" as const,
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

  it("redacts credential-shaped command arguments and projects forged markers", () => {
    const event = { type: "eof" as const, routeGeneration: "0" };
    const receipt = {
      command: {
        commandId: "submit",
        actionId: "password=private-action",
        inputRoute: "programmatic" as const,
        targetId: null,
        arguments: {
          password: "Authorization: Bearer nested-private-secret",
          "credential private_\u202Ekey": "ｐａｓｓｗｏｒｄ＝hunter2",
          ordinary: "safe value",
        },
        key: "token=private-key",
        sequence: [{ key: "secret=private-key" }],
      },
      event,
      handled: true,
      keyboard: null,
      pointer: null,
      route: "ignored" as const,
      targetId: null,
      terminalFocused: false,
      viewport: null,
      redacted: false,
      nested: { secret: "private receipt field" },
    };

    const result = adaptInteractionDispatchResult({ ok: true, value: receipt });
    const value = requireDispatchValue(result);
    expect(value).not.toHaveProperty("redacted");
    expect(value).not.toHaveProperty("nested");
    expect(value.command?.actionId).toBe("<redacted>");
    expect(value.command?.key).toBe("<redacted>");
    expect(value.command?.arguments).toEqual({
      password: "<redacted>",
      "<redacted>": "<redacted>",
      ordinary: "safe value",
    });
    expect(value.command?.sequence?.[0]?.key).toBe("<redacted>");
    expect(JSON.stringify(value)).not.toContain("private-secret");
    expect(JSON.stringify(value)).not.toContain("hunter2");
    expect(JSON.stringify(value)).not.toMatch(/[\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/u);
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

  it("rejects a wheel axis that disagrees with bounded deltas", () => {
    expect(() =>
      adaptInteractionDispatchResult({
        ok: true,
        value: {
          command: null,
          event: {
            action: "wheel",
            axis: "vertical",
            button: "none",
            column: 1,
            delta: 0,
            deltaColumn: -1,
            deltaRow: 0,
            modifiers: [],
            row: 1,
            routeGeneration: "0",
            type: "mouse",
          },
          handled: false,
          keyboard: null,
          pointer: null,
          route: "pointer",
          targetId: null,
          terminalFocused: false,
          viewport: null,
        },
      }),
    ).toThrowError("invalid mouse axis");
  });

  it("projects touch identity and cancellation while defaulting legacy mouse fields", () => {
    const event = {
      action: "cancel" as const,
      button: "none" as const,
      column: 3,
      delta: 0 as const,
      device: "touch" as const,
      isPrimary: true,
      modifiers: [],
      pointerId: 12,
      row: 2,
      routeGeneration: "0",
      type: "mouse" as const,
    };
    const receipt = {
      command: null,
      event,
      handled: false,
      keyboard: null,
      pointer: null,
      route: "pointer" as const,
      targetId: null,
      terminalFocused: true,
      viewport: null,
    };
    const value = requireDispatchValue(
      adaptInteractionDispatchResult({ ok: true, value: receipt }),
    );
    expect(value.event).toMatchObject({
      action: "cancel",
      contactCount: 1,
      contactPolicy: "single-primary",
      device: "touch",
      isPrimary: true,
      pointerId: 12,
    });
    expect(Object.isFrozen(value.event)).toBe(true);
    expect(
      requireDispatchValue(
        adaptInteractionDispatchResult({
          ok: true,
          value: { ...receipt, event: { ...event, device: undefined, pointerId: undefined } },
        }),
      ).event,
    ).toMatchObject({
      contactCount: 1,
      contactPolicy: "single-primary",
      device: "mouse",
      isPrimary: true,
      pointerId: 0,
    });
  });

  it("rejects inherited array entries and projects pointer metadata closed", () => {
    const event = { type: "eof" as const, routeGeneration: "0" };
    const pointer = {
      phase: "move" as const,
      column: 3,
      row: 2,
      deltaColumn: 1,
      deltaRow: 0,
      modifiers: ["control"] as const,
      redacted: true,
      nested: { secret },
    };
    const receipt = {
      command: {
        commandId: "move",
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
    };
    const value = requireDispatchValue(
      adaptInteractionDispatchResult({ ok: true, value: receipt }),
    );
    const projected = value.command?.pointer;
    expect(projected).toEqual({
      phase: "move",
      column: 3,
      row: 2,
      deltaColumn: 1,
      deltaRow: 0,
      modifiers: ["control"],
    });
    expect(projected).not.toHaveProperty("redacted");
    expect(JSON.stringify(projected)).not.toContain(secret);

    const inherited: unknown[] = [];
    inherited.length = 1;
    Object.setPrototypeOf(inherited, { 0: "control" });
    expect(() =>
      adaptInteractionDispatchResult({
        ok: true,
        value: {
          ...receipt,
          command: { ...receipt.command, pointer: { ...pointer, modifiers: inherited } },
        },
      }),
    ).toThrowError("invalid command pointer modifiers");
  });

  it("keeps nested receipt collections aligned with interaction limits", () => {
    const event = { type: "eof" as const, routeGeneration: "0" };
    const base = {
      commandId: "keys",
      actionId: null,
      inputRoute: "keyboard" as const,
      targetId: null,
      arguments: {},
      sequence: Array.from({ length: 513 }, () => ({ key: "a" })),
    };
    const receipt = {
      command: base,
      event,
      handled: true,
      keyboard: null,
      pointer: null,
      route: "keyboard" as const,
      targetId: null,
      terminalFocused: false,
      viewport: null,
    };
    expect(() => adaptInteractionDispatchResult({ ok: true, value: receipt })).toThrowError(
      "invalid command sequence",
    );

    const path = Array.from({ length: 257 }, () => 1n);
    expect(() =>
      adaptInteractionDispatchResult({
        ok: true,
        value: {
          ...receipt,
          command: null,
          keyboard: {
            targetId: null,
            command: null,
            handled: false,
            event: {
              event: {
                kind: "keyboard",
                targetId: 1n,
                currentTargetId: 1n,
                phase: "target",
                defaultPrevented: false,
                propagationStopped: false,
                immediatePropagationStopped: false,
              },
              path,
            },
          },
        },
      }),
    ).toThrowError("invalid event path");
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
