/** @jsxImportSource @sytui/jsx */

import { describe, expect, it } from "vitest";
import { TextInputController, type ClipboardOperationOptions } from "@sytui/controllers";
import {
  createInputInteractionArtifactSnapshot,
  type InputInteractionArtifactSnapshot,
  type InputKeyEvent,
} from "@sytui/host-node";
import { renderElement, type UIElement } from "@sytui/jsx";

import {
  cleanupInputBindingOperations,
  createActionInteractionOptions,
  type SytuiInputBinding,
  type SytuiInputClipboardCapability,
  type SytuiTextInputController,
} from "../src/input-binding.ts";
import { createClipboardBindingLifecycle } from "../src/input-clipboard.ts";

function artifactsFor(element: UIElement): InputInteractionArtifactSnapshot {
  const rendered = renderElement(element, {
    baseRevision: null,
    revision: 1n,
    sessionGeneration: 1n,
    viewport: { columns: 20, rows: 4 },
  });
  if (!rendered.ok) throw new Error(`render failed: ${rendered.error.code}`);
  return createInputInteractionArtifactSnapshot(rendered.value.result);
}

function key(
  value: string,
  modifiers: readonly ("ctrl" | "alt" | "meta" | "shift")[] = [],
  routeGeneration = "1",
): InputKeyEvent {
  return { key: value, modifiers, routeGeneration, type: "key" };
}

function requireAsyncKey(
  options: ReturnType<typeof createActionInteractionOptions>,
): NonNullable<NonNullable<typeof options>["onKeyAsync"]> {
  const handler = options?.onKeyAsync;
  if (handler === undefined) throw new Error("async clipboard key bridge unavailable");
  return handler;
}

function deferred<Value>(): {
  readonly promise: Promise<Value>;
  readonly resolve: (value: Value) => void;
} {
  let resolvePromise: ((value: Value) => void) | undefined;
  const promise = new Promise<Value>((resolve) => {
    resolvePromise = resolve;
  });
  if (resolvePromise === undefined) throw new Error("deferred promise did not initialize");
  return { promise, resolve: resolvePromise };
}

function bridge(
  binding: SytuiInputBinding,
  artifacts: InputInteractionArtifactSnapshot,
): ReturnType<typeof createActionInteractionOptions> {
  return createActionInteractionOptions(
    undefined,
    undefined,
    undefined,
    [binding],
    () => artifacts,
    () => binding.nodeId,
  );
}

function inputArtifacts(nodeId: bigint): InputInteractionArtifactSnapshot {
  return artifactsFor(
    <input
      id={nodeId}
      semantics={{ name: "clipboard input", role: "textbox" }}
      style={{ interaction: { focusable: true } }}
    />,
  );
}

function cleanupBinding(nodeId: bigint, unsubscribe: () => void): SytuiInputBinding {
  const controller: SytuiTextInputController = {
    snapshot: { focused: false },
    dispatch: () => ({ ok: true as const, value: undefined }),
    subscribe: () => unsubscribe,
  };
  return {
    nodeId,
    controller,
    clipboard: { capability: {} },
  };
}

function cleanupAttempt(attempts: number[], index: number, throwsOnce: boolean): () => void {
  if (!throwsOnce) {
    return () => {
      attempts[index] = (attempts[index] ?? 0) + 1;
    };
  }
  return () => {
    attempts[index] = (attempts[index] ?? 0) + 1;
    if (attempts[index] === 1) throw new Error(`unsubscribe ${index}`);
  };
}

function cleanupBindingForIndex(attempts: number[], index: number): SytuiInputBinding {
  return cleanupBinding(BigInt(index + 1), cleanupAttempt(attempts, index, index < 18));
}

function requireAggregate(value: unknown): AggregateError {
  if (!(value instanceof AggregateError)) throw new Error("expected aggregate cleanup failure");
  return value;
}

function errorMessage(value: unknown): string {
  if (!(value instanceof Error)) throw new Error("expected an error result");
  return value.message;
}

function hasRedactedMessage(value: unknown, expected: string, forbidden: string): boolean {
  const message = errorMessage(value);
  return message.includes(expected) && !message.includes(forbidden);
}

function capability(
  readText: ((options: ClipboardOperationOptions) => string | PromiseLike<string>) | undefined,
  writeText:
    | ((text: string, options: ClipboardOperationOptions) => boolean | PromiseLike<boolean>)
    | undefined,
  routeGeneration = "1",
): SytuiInputClipboardCapability {
  return {
    ...(readText === undefined
      ? {}
      : {
          readText: async (options: ClipboardOperationOptions) => {
            const text = await readText(options);
            return {
              ok: true as const,
              value: {
                operation: "read-text" as const,
                status: "accepted" as const,
                text,
                bytes: new TextEncoder().encode(text).byteLength,
                removedControls: 0,
              },
            };
          },
        }),
    ...(writeText === undefined
      ? {}
      : {
          writeText: async (text: string, options: ClipboardOperationOptions) => ({
            ok: true as const,
            value: {
              operation: "write-text" as const,
              status: "accepted" as const,
              bytes: new TextEncoder().encode(text).byteLength,
              removedControls: 0,
              accepted: await writeText(text, options),
            },
          }),
        }),
    route: { routeId: "test-route", routeGeneration },
  };
}

describe("public async input clipboard bridge", () => {
  it("attempts every unsubscribe, bounds failures, and retries failed cleanup", () => {
    const attempts = Array.from({ length: 20 }, () => 0);
    const bindings = attempts.map((_attempt, index) => cleanupBindingForIndex(attempts, index));
    const lifecycle = createClipboardBindingLifecycle(() => bindings);

    expect(lifecycle.hasAsyncCapability).toBe(true);
    let failure: unknown = null;
    try {
      lifecycle.dispose();
    } catch (cause: unknown) {
      failure = cause;
    }
    expect(requireAggregate(failure).errors).toHaveLength(16);
    expect(attempts).toEqual(Array.from({ length: 20 }, () => 1));

    expect(() => lifecycle.dispose()).not.toThrow();
    expect(attempts.slice(0, 18)).toEqual(Array.from({ length: 18 }, () => 2));
    expect(attempts.slice(18)).toEqual([1, 1]);
    expect(() => lifecycle.dispose()).not.toThrow();
    expect(attempts.slice(18)).toEqual([1, 1]);
  });

  it("routes copy and cut through one bounded capability with gesture policy", async () => {
    const controller = new TextInputController({ value: "A😀B" });
    expect(controller.setSelection(1, "A😀".length)).toMatchObject({ ok: true });
    const writes: Array<{ readonly text: string; readonly options: ClipboardOperationOptions }> =
      [];
    const clipboard = capability(undefined, (text, options) => {
      writes.push({ text, options });
      return true;
    });
    const nodeId = 41n;
    const options = bridge(
      {
        nodeId,
        controller,
        clipboard: {
          capability: clipboard,
          options: { timeoutMs: 123, privacy: "private" },
        },
      },
      inputArtifacts(nodeId),
    );
    const onKeyAsync = requireAsyncKey(options);

    expect(await onKeyAsync(key("c", ["ctrl"]))).toBe(true);
    expect(writes).toHaveLength(1);
    expect(writes[0]).toMatchObject({
      text: "😀",
      options: { timeoutMs: 123, privacy: "private", userGesture: true },
    });
    expect(writes[0]?.options.route).toEqual({
      routeId: "test-route",
      routeGeneration: "1",
    });

    expect(await onKeyAsync(key("x", ["ctrl"]))).toBe(true);
    expect(controller.snapshot.value).toBe("AB");
  });

  it("keeps unsupported partial capability operations unhandled", async () => {
    const readOnlyController = new TextInputController({ value: "before" });
    const readOnlyNodeId = 45n;
    const readOnlyOptions = bridge(
      {
        nodeId: readOnlyNodeId,
        controller: readOnlyController,
        clipboard: { capability: capability(() => "from clipboard", undefined) },
      },
      inputArtifacts(readOnlyNodeId),
    );
    const readOnlyKey = requireAsyncKey(readOnlyOptions);

    expect(await readOnlyKey(key("c", ["ctrl"]))).toBe(false);
    expect(await readOnlyKey(key("v", ["ctrl"]))).toBe(true);
    expect(readOnlyController.snapshot.value).toBe("beforefrom clipboard");

    const writeOnlyController = new TextInputController({ value: "before" });
    expect(writeOnlyController.setSelection(0, 6)).toMatchObject({ ok: true });
    const writes: string[] = [];
    const writeOnlyNodeId = 46n;
    const writeOnlyOptions = bridge(
      {
        nodeId: writeOnlyNodeId,
        controller: writeOnlyController,
        clipboard: {
          capability: capability(undefined, (text) => {
            writes.push(text);
            return true;
          }),
        },
      },
      inputArtifacts(writeOnlyNodeId),
    );
    const writeOnlyKey = requireAsyncKey(writeOnlyOptions);

    expect(await writeOnlyKey(key("v", ["ctrl"]))).toBe(false);
    expect(await writeOnlyKey(key("c", ["ctrl"]))).toBe(true);
    expect(writes).toEqual(["before"]);
    expect(writeOnlyController.snapshot.value).toBe("before");
  });

  it("does not apply a late paste after the editor revision changes", async () => {
    const controller = new TextInputController({ value: "before" });
    const pending = deferred<string>();
    let signal: AbortSignal | undefined;
    const clipboard = capability((options) => {
      signal = options.signal;
      return pending.promise;
    }, undefined);
    const nodeId = 42n;
    const options = bridge(
      { nodeId, controller, clipboard: { capability: clipboard } },
      inputArtifacts(nodeId),
    );
    const onKeyAsync = requireAsyncKey(options);
    const paste = onKeyAsync(key("v", ["ctrl"]));
    await Promise.resolve();
    expect(signal).toBeDefined();
    expect(controller.setValue("changed")).toMatchObject({ ok: true });
    pending.resolve("late paste");
    expect(await paste).toBe(true);
    expect(controller.snapshot.value).toBe("changed");
  });

  it("aborts an in-flight read on route changes and blur", async () => {
    const controller = new TextInputController({ value: "stable" });
    const first = deferred<string>();
    let signal: AbortSignal | undefined;
    const clipboard = capability((options) => {
      signal = options.signal;
      return first.promise;
    }, undefined);
    const nodeId = 43n;
    const binding: SytuiInputBinding = { nodeId, controller, clipboard: { capability: clipboard } };
    const options = bridge(binding, inputArtifacts(nodeId));
    const onKeyAsync = requireAsyncKey(options);
    const paste = onKeyAsync(key("v", ["ctrl"]));
    await Promise.resolve();
    expect(signal).toBeDefined();
    expect(await onKeyAsync(key("a", [], "2"))).toBe(true);
    expect(signal?.aborted).toBe(true);
    first.resolve("stale");
    expect(await paste).toBe(true);
    expect(controller.snapshot.value).toBe("stablea");

    const second = deferred<string>();
    const readClipboard = capability(
      (operation) => {
        signal = operation.signal;
        return second.promise;
      },
      undefined,
      "2",
    );
    const blurOptions = bridge(
      { ...binding, clipboard: { capability: readClipboard } },
      inputArtifacts(nodeId),
    );
    const blurKey = requireAsyncKey(blurOptions);
    const pendingPaste = blurKey(key("v", ["ctrl"], "2"));
    await Promise.resolve();
    expect(controller.dispatch({ kind: "command", commandId: "input.blur" })).toMatchObject({
      ok: true,
    });
    expect(signal?.aborted).toBe(true);
    second.resolve("ignored");
    expect(await pendingPaste).toBe(true);
    expect(controller.snapshot.value).toBe("stablea");
  });

  it("cancels pending capability work when the facade closes", async () => {
    const controller = new TextInputController({ value: "stable" });
    const pending = deferred<string>();
    let signal: AbortSignal | undefined;
    const clipboard = capability((options) => {
      signal = options.signal;
      return pending.promise;
    }, undefined);
    const nodeId = 44n;
    const options = bridge(
      { nodeId, controller, clipboard: { capability: clipboard } },
      inputArtifacts(nodeId),
    );
    const onKeyAsync = requireAsyncKey(options);
    const paste = onKeyAsync(key("v", ["ctrl"]));
    await Promise.resolve();
    cleanupInputBindingOperations(options);
    expect(signal?.aborted).toBe(true);
    pending.resolve("ignored");
    expect(await paste).toBe(true);
  });

  it("rejects malformed structural capabilities without invoking a forged method", async () => {
    const controller = new TextInputController({ value: "stable" });
    const forged = capability(() => "ignored", undefined);
    Object.defineProperty(forged, "readText", { value: "not callable" });
    const nodeId = 47n;
    const options = bridge(
      { nodeId, controller, clipboard: { capability: forged } },
      inputArtifacts(nodeId),
    );

    await expect(requireAsyncKey(options)(key("v", ["ctrl"]))).rejects.toSatisfy((cause: unknown) =>
      errorMessage(cause).includes("malformed clipboard capability"),
    );
    expect(controller.snapshot.value).toBe("stable");
  });

  it.each([
    ["missing receipt", { ok: true, value: { operation: "read-text" } }],
    [
      "escape sequence",
      {
        ok: true,
        value: {
          operation: "read-text",
          status: "accepted",
          text: "\u001b[31msecret",
          bytes: 12,
          removedControls: 0,
        },
      },
    ],
    [
      "oversized text",
      {
        ok: true,
        value: {
          operation: "read-text",
          status: "accepted",
          text: "x".repeat(65_537),
          bytes: 65_537,
          removedControls: 0,
        },
      },
    ],
    [
      "unpaired surrogate",
      {
        ok: true,
        value: {
          operation: "read-text",
          status: "accepted",
          text: "\ud800",
          bytes: 3,
          removedControls: 0,
        },
      },
    ],
  ])("rejects forged %s read receipts", async (_name, receipt) => {
    const controller = new TextInputController({ value: "stable" });
    const forged = capability(() => "ignored", undefined);
    Object.defineProperty(forged, "readText", { value: () => receipt });
    const nodeId = 48n;
    const options = bridge(
      { nodeId, controller, clipboard: { capability: forged } },
      inputArtifacts(nodeId),
    );

    await expect(requireAsyncKey(options)(key("v", ["ctrl"]))).rejects.toSatisfy((cause: unknown) =>
      hasRedactedMessage(cause, "malformed clipboard read-text receipt", "secret"),
    );
    expect(controller.snapshot.value).toBe("stable");
  });

  it("rejects forged write receipts with unbounded metrics", async () => {
    const controller = new TextInputController({ value: "stable" });
    expect(controller.setSelection(0, 6)).toMatchObject({ ok: true });
    const forged = capability(undefined, () => true);
    Object.defineProperty(forged, "writeText", {
      value: () => ({
        ok: true,
        value: {
          operation: "write-text",
          status: "accepted",
          bytes: Number.POSITIVE_INFINITY,
          removedControls: 0,
        },
      }),
    });
    const nodeId = 49n;
    const options = bridge(
      { nodeId, controller, clipboard: { capability: forged } },
      inputArtifacts(nodeId),
    );

    await expect(requireAsyncKey(options)(key("c", ["ctrl"]))).rejects.toSatisfy((cause: unknown) =>
      errorMessage(cause).includes("malformed clipboard write-text receipt"),
    );
    expect(controller.snapshot.value).toBe("stable");
  });

  it("redacts thrown capability details and rejects unredacted error receipts", async () => {
    const controller = new TextInputController({ value: "stable" });
    const thrown = capability(() => "ignored", undefined);
    Object.defineProperty(thrown, "readText", {
      value: () => {
        throw new Error("password=clipboard-secret");
      },
    });
    const thrownNodeId = 50n;
    const thrownOptions = bridge(
      { nodeId: thrownNodeId, controller, clipboard: { capability: thrown } },
      inputArtifacts(thrownNodeId),
    );
    await expect(requireAsyncKey(thrownOptions)(key("v", ["ctrl"]))).rejects.toSatisfy(
      (cause: unknown) =>
        hasRedactedMessage(cause, "clipboard read capability threw", "clipboard-secret"),
    );

    const malformed = capability(() => "ignored", undefined);
    Object.defineProperty(malformed, "readText", {
      value: () => ({
        ok: false,
        error: {
          code: "clipboard-adapter-failed",
          operation: "clipboard.read-text",
          expected: ["a safe receipt"],
          received: ["password=clipboard-secret"],
          remedy: "retry",
          redacted: false,
        },
      }),
    });
    const malformedNodeId = 51n;
    const malformedOptions = bridge(
      { nodeId: malformedNodeId, controller, clipboard: { capability: malformed } },
      inputArtifacts(malformedNodeId),
    );
    await expect(requireAsyncKey(malformedOptions)(key("v", ["ctrl"]))).rejects.toSatisfy(
      (cause: unknown) =>
        hasRedactedMessage(cause, "malformed clipboard read-text receipt", "clipboard-secret"),
    );
  });
});
