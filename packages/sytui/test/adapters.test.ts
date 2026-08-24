import { describe, expect, it, vi } from "vitest";

import {
  createSytuiAuthAdapter,
  createSytuiExternalEditorAdapter,
  createSytuiSettingsForm,
  createSytuiSettingsSource,
  runSytuiTransaction,
  type SytuiAdapterResult,
  type SytuiAuthSnapshot,
  type SytuiSettingsSnapshot,
} from "../src/index.ts";

function valueOf<Value>(result: SytuiAdapterResult<Value>): Value {
  if (!result.ok) throw new Error(result.error.code);
  return result.value;
}

function failureCode<Value>(result: SytuiAdapterResult<Value>): string {
  if (result.ok) throw new Error("expected adapter failure");
  return result.error.code;
}

interface Settings {
  readonly compact: boolean;
  readonly profile: string;
}

function settingsCodec(value: unknown): SytuiAdapterResult<Settings> {
  if (!isRecord(value)) return invalidSettings();
  const compact = value.compact;
  const profile = value.profile;
  if (typeof compact !== "boolean" || typeof profile !== "string") return invalidSettings();
  return { ok: true, value: { compact, profile } };
}

function invalidSettings(): SytuiAdapterResult<Settings> {
  return {
    ok: false,
    error: {
      code: "SETTINGS_INVALID",
      message: "settings value is invalid",
      remedy: "provide a complete settings value",
      redacted: true,
    },
  };
}

function singleSettingCodec(value: unknown): SytuiAdapterResult<{ readonly value: string }> {
  if (!isRecord(value)) {
    return {
      ok: false,
      error: {
        code: "SETTINGS_INVALID",
        message: "settings value is invalid",
        remedy: "provide a string setting",
        redacted: true,
      },
    };
  }
  const setting = value.value;
  if (typeof setting !== "string") {
    return {
      ok: false,
      error: {
        code: "SETTINGS_INVALID",
        message: "settings value is invalid",
        remedy: "provide a string setting",
        redacted: true,
      },
    };
  }
  return { ok: true, value: { value: setting } };
}

interface NestedSettings {
  readonly profile: string;
  readonly labels: readonly string[];
  readonly view: { readonly dense: boolean };
}

function nestedSettingsCodec(value: unknown): SytuiAdapterResult<NestedSettings> {
  if (!isRecord(value)) return invalidNestedSettings();
  const profile = value.profile;
  const labels = value.labels;
  const view = value.view;
  if (
    typeof profile !== "string" ||
    !Array.isArray(labels) ||
    !labels.every((label) => typeof label === "string") ||
    !isRecord(view) ||
    typeof view.dense !== "boolean"
  ) {
    return invalidNestedSettings();
  }
  return {
    ok: true,
    value: {
      profile,
      labels,
      view: { dense: view.dense },
    },
  };
}

function invalidNestedSettings(): SytuiAdapterResult<NestedSettings> {
  return {
    ok: false,
    error: {
      code: "SETTINGS_INVALID",
      message: "settings value is invalid",
      remedy: "provide nested settings data",
      redacted: true,
    },
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

const signedOut: SytuiAuthSnapshot = {
  status: "signed-out",
  principal: null,
  revision: 0,
  error: null,
};

describe("public takeover adapters", () => {
  it("keeps auth state caller-owned and rejects unhandled login actions", async () => {
    let calls = 0;
    const adapter = createSytuiAuthAdapter({
      initial: signedOut,
      onAction: () => {
        calls += 1;
        return { outcome: "completed" as const };
      },
    });
    const listener: SytuiAuthSnapshot[] = [];
    adapter.subscribe((snapshot) => listener.push(snapshot));
    const signedIn = valueOf(
      adapter.setSnapshot({
        status: "signed-in",
        principal: { id: "user-1", label: "Developer", provider: "local" },
        revision: 1,
        error: null,
      }),
    );

    expect(signedIn.principal?.id).toBe("user-1");
    expect(listener).toHaveLength(1);
    expect(valueOf(await adapter.dispatch({ type: "logout" })).outcome).toBe("completed");
    expect(calls).toBe(1);

    const noHandler = createSytuiAuthAdapter();
    const rejected = await noHandler.dispatch({ type: "login" });
    expect(failureCode(rejected)).toBe("SYTUI_AUTH_HANDLER_UNAVAILABLE");
    expect(noHandler.snapshot).toStrictEqual(signedOut);
  });

  it("rejects stale or structurally invalid auth snapshots", () => {
    const adapter = createSytuiAuthAdapter({ initial: signedOut });
    const stale = adapter.setSnapshot(signedOut);
    expect(stale.ok).toBe(true);
    const malformed = adapter.setSnapshot({
      status: "signed-in",
      principal: null,
      revision: 2,
      error: null,
    });
    expect(malformed.ok).toBe(false);
  });

  it("serializes auth actions and rejects a stale compare-and-set revision", async () => {
    let releaseFirst: (() => void) | undefined;
    let markStarted: (() => void) | undefined;
    const firstStarted = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const firstGate = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });
    let active = 0;
    let maximumActive = 0;
    let calls = 0;
    const adapter = createSytuiAuthAdapter({
      initial: signedOut,
      onAction: async (_action, snapshot) => {
        calls += 1;
        active += 1;
        maximumActive = Math.max(maximumActive, active);
        try {
          markStarted?.();
          await firstGate;
          return {
            outcome: "completed" as const,
            snapshot: {
              status: "signed-in" as const,
              principal: { id: "user-1", label: "Developer" },
              revision: snapshot.revision + 1,
              error: null,
            },
          };
        } finally {
          active -= 1;
        }
      },
    });
    const first = adapter.dispatch(
      { type: "login", requestId: "login-1" },
      { expectedRevision: 0 },
    );
    await firstStarted;
    const second = adapter.dispatch(
      { type: "logout", requestId: "logout-1" },
      { expectedRevision: 0 },
    );
    releaseFirst?.();

    expect((await first).ok).toBe(true);
    expect(failureCode(await second)).toBe("SYTUI_AUTH_REVISION_CONFLICT");
    expect(calls).toBe(1);
    expect(maximumActive).toBe(1);
    expect(adapter.snapshot.revision).toBe(1);
  });

  it("cancels an in-flight auth action without committing its late decision", async () => {
    const controller = new AbortController();
    let contextSignal: AbortSignal | undefined;
    const adapter = createSytuiAuthAdapter({
      onAction: async (_action, _snapshot, context) => {
        contextSignal = context?.signal;
        await new Promise<void>((resolve) => {
          contextSignal?.addEventListener("abort", () => resolve(), { once: true });
        });
        return {
          outcome: "completed" as const,
          snapshot: {
            status: "signed-in" as const,
            principal: { id: "late", label: "late" },
            revision: 1,
            error: null,
          },
        };
      },
    });
    const pending = adapter.dispatch({ type: "login" }, { signal: controller.signal });
    await vi.waitFor(() => expect(contextSignal).toBeDefined());
    controller.abort();

    const result = await pending;
    expect(valueOf(result).outcome).toBe("cancelled");
    expect(adapter.snapshot).toStrictEqual(signedOut);
    expect(contextSignal?.aborted).toBe(true);
  });

  it("isolates failing auth listeners after publishing the new snapshot", () => {
    const adapter = createSytuiAuthAdapter({ initial: signedOut });
    const healthy = vi.fn<() => void>();
    adapter.subscribe(() => {
      throw new Error("subscriber failed");
    });
    adapter.subscribe(healthy);

    expect(
      adapter.setSnapshot({
        status: "signed-in",
        principal: { id: "user-1", label: "Developer" },
        revision: 1,
        error: null,
      }).ok,
    ).toBe(true);
    expect(healthy).toHaveBeenCalledTimes(1);
    expect(adapter.listenerFailure?.code).toBe("SYTUI_ADAPTER_LISTENER_FAILED");
    adapter.setSnapshot({
      status: "signed-out",
      principal: null,
      revision: 2,
      error: null,
    });
    expect(healthy).toHaveBeenCalledTimes(2);
  });

  it("validates settings through the application codec before notifying", async () => {
    const source = createSytuiSettingsSource({
      codec: { parse: settingsCodec },
      initialValues: { compact: false, profile: "default" },
    });
    const revisions: number[] = [];
    source.subscribe((snapshot) => revisions.push(snapshot.revision));
    const form = createSytuiSettingsForm({
      fields: [
        {
          key: "profile",
          kind: "text",
          label: "profile",
          parse: (input: string) => ({ ok: true as const, value: input }),
        },
        {
          key: "compact",
          kind: "boolean",
          label: "compact",
          parse: (input: string) => ({ ok: true as const, value: input === "true" }),
        },
      ],
      source,
    });
    expect(valueOf(source.setValues({ compact: true, profile: "fast" })).values.profile).toBe(
      "fast",
    );
    expect(revisions).toStrictEqual([1]);
    expect(valueOf(form.setField("compact", "false")).values.compact).toBe(false);
    expect(valueOf(form.reset()).values).toStrictEqual({ compact: false, profile: "default" });
    expect((await form.submit()).ok).toBe(false);
  });

  it("bounds external editor handoffs and never invokes the bridge for malformed input", async () => {
    let calls = 0;
    const adapter = createSytuiExternalEditorAdapter((request) => {
      calls += 1;
      return { outcome: "completed" as const, content: `${request.content}\nupdated` };
    });
    const malformed = await adapter.handoff({
      requestId: "bad\nrequest",
      filePath: "/tmp/draft.md",
      content: "draft",
      mode: "open",
    });
    expect(malformed.ok).toBe(false);
    expect(calls).toBe(0);
    const completed = await adapter.handoff({
      requestId: "request-1",
      filePath: "/tmp/draft.md",
      content: "draft",
      maxBytes: 128,
      mode: "save",
    });
    const receipt = valueOf(completed);
    expect(receipt.outcome).toBe("completed");
    expect(receipt.content).toBe("draft\nupdated");
    expect(receipt.bytes).toBeGreaterThan(0);
    expect(calls).toBe(1);
  });

  it("returns redacted failure receipts for transactions and attempts rollback", async () => {
    const rollback: string[] = [];
    const result = await runSytuiTransaction({
      action: "settings.save",
      execute: () => {
        throw new Error("password=super-secret");
      },
      rollback: (context) => {
        rollback.push(context.failure.message);
      },
      transactionId: "txn-1",
    });
    const receipt = valueOf(result);
    expect(receipt.outcome).toBe("rolled-back");
    expect(receipt.rollback).toBe("completed");
    expect(receipt.error?.message).not.toContain("super-secret");
    expect(rollback).toHaveLength(1);

    const noRollback = valueOf(
      await runSytuiTransaction({
        action: "settings.save",
        execute: () => Promise.reject(new Error("failed")),
        transactionId: "txn-2",
      }),
    );
    expect(noRollback.rollback).toBe("unavailable");
    expect(noRollback.outcome).toBe("failed");
    expect(
      valueOf(
        await runSytuiTransaction({
          action: "settings.save",
          execute: () => "saved",
          transactionId: "txn-3",
        }),
      ).value,
    ).toBe("saved");
  });

  it("keeps source snapshots immutable at the public boundary", () => {
    const source = createSytuiSettingsSource({
      codec: { parse: singleSettingCodec },
      initialValues: { value: "ready" },
    });
    const snapshot: SytuiSettingsSnapshot<{ readonly value: string }> = source.snapshot;
    expect(Object.isFrozen(snapshot)).toBe(true);
    expect(snapshot.values.value).toBe("ready");
  });

  it("copies and deeply freezes settings values before publishing them", () => {
    const initial: {
      profile: string;
      labels: string[];
      view: { dense: boolean };
    } = {
      profile: "default",
      labels: ["one"],
      view: { dense: false },
    };
    const source = createSytuiSettingsSource({
      codec: { parse: nestedSettingsCodec },
      initialValues: initial,
    });
    initial.labels.push("caller-mutation");
    initial.view.dense = true;
    expect(source.snapshot.values).toStrictEqual({
      profile: "default",
      labels: ["one"],
      view: { dense: false },
    });
    expect(Object.isFrozen(source.snapshot.values)).toBe(true);
    expect(Object.isFrozen(source.snapshot.values.labels)).toBe(true);
    expect(Object.isFrozen(source.snapshot.values.view)).toBe(true);

    const next = {
      profile: "fast",
      labels: ["two"],
      view: { dense: false },
    };
    expect(source.setValues(next).ok).toBe(true);
    next.labels.push("caller-mutation");
    next.view.dense = true;
    expect(source.snapshot.values).toStrictEqual({
      profile: "fast",
      labels: ["two"],
      view: { dense: false },
    });
  });

  it("tracks settings dirtiness against the last saved baseline", async () => {
    const source = createSytuiSettingsSource({
      codec: { parse: settingsCodec },
      initialValues: { compact: false, profile: "default" },
    });
    const form = createSytuiSettingsForm({
      fields: [
        {
          key: "profile",
          kind: "text",
          label: "profile",
          parse: (input: string) => ({ ok: true as const, value: input }),
        },
        {
          key: "compact",
          kind: "boolean",
          label: "compact",
          parse: (input: string) => ({ ok: true as const, value: input === "true" }),
        },
      ],
      onSubmit: () => undefined,
      source,
    });
    expect(form.snapshot.dirty).toBe(false);
    form.setField("profile", "fast");
    expect(form.snapshot.dirty).toBe(true);
    expect(valueOf(await form.submit()).outcome).toBe("completed");
    expect(form.snapshot.dirty).toBe(false);
    form.setField("compact", "true");
    expect(form.snapshot.dirty).toBe(true);
    form.reset();
    expect(form.snapshot.dirty).toBe(false);
    expect(form.snapshot.values).toStrictEqual({ compact: false, profile: "fast" });
  });

  it("bounds editor lifecycle with cancellation, single-flight, and disposal", async () => {
    const controller = new AbortController();
    let contextSignal: AbortSignal | undefined;
    let release: (() => void) | undefined;
    let markFinished: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const finished = new Promise<void>((resolve) => {
      markFinished = resolve;
    });
    const adapter = createSytuiExternalEditorAdapter(async (_request, context) => {
      contextSignal = context?.signal;
      contextSignal?.addEventListener("abort", () => release?.(), { once: true });
      try {
        await gate;
        return { outcome: "completed" as const, content: "updated" };
      } finally {
        markFinished?.();
      }
    });
    const pending = adapter.handoff(
      { requestId: "request-1", filePath: "/tmp/draft.md", content: "draft", mode: "save" },
      { signal: controller.signal },
    );
    await vi.waitFor(() => expect(contextSignal).toBeDefined());
    expect(
      failureCode(
        await adapter.handoff({
          requestId: "request-2",
          filePath: "/tmp/draft.md",
          content: "draft",
          mode: "save",
        }),
      ),
    ).toBe("SYTUI_EDITOR_BUSY");
    controller.abort();
    expect(contextSignal?.aborted).toBe(true);
    release?.();
    expect(valueOf(await pending).outcome).toBe("cancelled");
    await finished;
    await new Promise<void>((resolve) => setImmediate(resolve));

    const next = await adapter.handoff({
      requestId: "request-3",
      filePath: "/tmp/draft.md",
      content: "draft",
      mode: "save",
    });
    expect(valueOf(next).content).toBe("updated");
    adapter.dispose();
    expect(
      failureCode(
        await adapter.handoff({
          requestId: "request-4",
          filePath: "/tmp/draft.md",
          content: "draft",
          mode: "save",
        }),
      ),
    ).toBe("SYTUI_EDITOR_ADAPTER_CLOSED");
  });

  it("returns a bounded timeout while retaining single-flight ownership", async () => {
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const adapter = createSytuiExternalEditorAdapter(
      async () => {
        await gate;
        return { outcome: "completed" as const, content: "late" };
      },
      { timeoutMs: 5 },
    );
    const timedOut = await adapter.handoff({
      requestId: "request-timeout",
      filePath: "/tmp/draft.md",
      content: "draft",
      mode: "save",
    });
    expect(failureCode(timedOut)).toBe("SYTUI_EDITOR_TIMEOUT");
    expect(
      failureCode(
        await adapter.handoff({
          requestId: "request-busy",
          filePath: "/tmp/draft.md",
          content: "draft",
          mode: "save",
        }),
      ),
    ).toBe("SYTUI_EDITOR_BUSY");
    release?.();
    adapter.dispose();
  });

  it("aborts an active editor handoff when the adapter is disposed", async () => {
    const gate = Promise.withResolvers<void>();
    let contextSignal: AbortSignal | undefined;
    const adapter = createSytuiExternalEditorAdapter(async (_request, context) => {
      contextSignal = context?.signal;
      await gate.promise;
      return { outcome: "completed" as const, content: "late" };
    });
    const pending = adapter.handoff({
      requestId: "request-dispose",
      filePath: "/tmp/draft.md",
      content: "draft",
      mode: "save",
    });
    await vi.waitFor(() => expect(contextSignal).toBeDefined());
    adapter.dispose();
    expect(contextSignal?.aborted).toBe(true);
    gate.resolve();
    expect(failureCode(await pending)).toBe("SYTUI_EDITOR_ADAPTER_CLOSED");
  });

  it("isolates failing settings listeners after committing their snapshot", () => {
    const source = createSytuiSettingsSource({
      codec: { parse: singleSettingCodec },
      initialValues: { value: "ready" },
    });
    const healthy = vi.fn<() => void>();
    source.subscribe(() => {
      throw new Error("subscriber failed");
    });
    source.subscribe(healthy);
    expect(source.setValues({ value: "next" }).ok).toBe(true);
    expect(healthy).toHaveBeenCalledTimes(1);
    expect(source.listenerFailure?.code).toBe("SYTUI_ADAPTER_LISTENER_FAILED");
  });
});
