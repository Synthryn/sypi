import { describe, expect, it } from "vitest";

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
});
