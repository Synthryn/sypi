import { describe, expect, it } from "vitest";

import {
  PromptCompletionController,
  PromptHistoryController,
  type ControllerResult,
  type PromptCompletionItem,
} from "../src/index.ts";

function value<Value>(result: ControllerResult<Value>): Value {
  if (!result.ok) throw new Error(`unexpected controller failure: ${result.error.code}`);
  return result.value;
}

interface PendingRequest {
  readonly query: string;
  readonly signal: AbortSignal;
  readonly resolve: (items: readonly PromptCompletionItem[]) => void;
}

describe("prompt completion controller", () => {
  it("suppresses stale async results and aborts the superseded request", async () => {
    const pending: PendingRequest[] = [];
    const controller = new PromptCompletionController({
      provider: ({ query, signal }) =>
        new Promise<readonly PromptCompletionItem[]>((resolve) => {
          pending.push({ query, signal, resolve });
        }),
    });

    const first = controller.setQuery("a");
    const second = controller.setQuery("ab");
    await Promise.resolve();
    expect(pending.map((request) => request.query)).toEqual(["a", "ab"]);
    expect(pending[0]?.signal.aborted).toBe(true);
    expect(controller.snapshot).toMatchObject({ query: "ab", loading: true, open: true });

    pending[1]?.resolve([{ id: "ab", label: "about" }]);
    await expect(second).resolves.toMatchObject({
      ok: true,
      value: { query: "ab", loading: false },
    });
    pending[0]?.resolve([{ id: "a", label: "stale" }]);
    await expect(first).resolves.toMatchObject({
      ok: true,
      value: { query: "ab", items: [{ id: "ab" }] },
    });
    expect(controller.snapshot.items).toEqual([{ id: "ab", label: "about" }]);
  });

  it("keeps keyboard, pointer, disabled, and cancellation routes bounded", async () => {
    let completePending: ((items: readonly PromptCompletionItem[]) => void) | undefined;
    const controller = new PromptCompletionController({
      loop: true,
      provider: () =>
        new Promise<readonly PromptCompletionItem[]>((resolve) => {
          completePending = resolve;
        }),
    });
    const request = controller.setQuery("find");
    await Promise.resolve();
    completePending?.([
      { id: "one", label: "one" },
      { id: "disabled", label: "disabled", disabled: true },
      { id: "two", label: "two" },
    ]);
    await request;

    expect(value(controller.dispatch({ kind: "keyboard", key: "ArrowDown" }))).toMatchObject({
      commandId: "prompt.completion.next",
      snapshot: { activeIndex: 2 },
    });
    expect(
      value(controller.dispatch({ kind: "pointer", gesture: "activate", index: 0 })),
    ).toMatchObject({
      commandId: "prompt.completion.select",
      activated: true,
      snapshot: { activeIndex: 0 },
    });
    expect(controller.dispatch({ kind: "pointer", gesture: "activate", index: 1 })).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    expect(value(controller.dispatch({ kind: "keyboard", key: "Enter" }))).toMatchObject({
      commandId: "prompt.completion.accept",
      activated: true,
    });

    const pendingRequest = controller.setQuery("cancel");
    expect(controller.snapshot.loading).toBe(true);
    await Promise.resolve();
    expect(value(controller.cancel()).loading).toBe(false);
    completePending?.([{ id: "late", label: "late" }]);
    await pendingRequest;
    expect(controller.snapshot.items).toEqual([
      { id: "one", label: "one" },
      { id: "disabled", label: "disabled", disabled: true },
      { id: "two", label: "two" },
    ]);
  });

  it("turns provider and candidate failures into a safe status", async () => {
    const rejected = new PromptCompletionController({
      provider: async () => Promise.reject(new Error("secret")),
    });
    await rejected.setQuery("x");
    expect(rejected.snapshot).toMatchObject({
      loading: false,
      error: "completion unavailable",
      items: [],
    });

    const invalid = new PromptCompletionController({
      provider: () => [
        { id: "same", label: "one" },
        { id: "same", label: "two" },
      ],
    });
    await invalid.setQuery("x");
    expect(invalid.snapshot.error).toBe("completion unavailable");
  });
});

describe("prompt history controller", () => {
  it("deduplicates bounded history, navigates it, and restores stashes", () => {
    const controller = new PromptHistoryController({ history: ["older", "newer"] });
    expect(controller.snapshot.entries.map((entry) => entry.value)).toEqual(["older", "newer"]);
    value(controller.record("newer"));
    expect(controller.snapshot.entries.map((entry) => entry.value)).toEqual(["newer", "older"]);
    value(controller.open());
    expect(value(controller.dispatch({ kind: "keyboard", key: "ArrowDown" }))).toMatchObject({
      commandId: "prompt.history.next",
      snapshot: { activeIndex: 1 },
    });
    expect(
      value(controller.dispatch({ kind: "pointer", gesture: "activate", index: 0 })),
    ).toMatchObject({
      commandId: "prompt.history.select",
      activated: true,
    });
    value(controller.stash("draft"));
    const restored = value(controller.takeStash());
    expect(restored.value).toBe("draft");
    expect(restored.snapshot.stash).toEqual([]);
  });

  it("rejects empty values and trims entries without unbounded state", () => {
    const controller = new PromptHistoryController({ maxEntries: 2, maxStashes: 1, maxBytes: 16 });
    expect(controller.record("")).toMatchObject({
      ok: false,
      error: { code: "controller-invalid-input" },
    });
    value(controller.record("one"));
    value(controller.record("two"));
    value(controller.record("three"));
    expect(controller.snapshot.entries.map((entry) => entry.value)).toEqual(["three", "two"]);
    value(controller.stash("draft"));
    value(controller.stash("new draft"));
    expect(controller.snapshot.stash.map((entry) => entry.value)).toEqual(["new draft"]);
  });
});
