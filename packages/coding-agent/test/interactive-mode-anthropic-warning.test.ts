import { describe, expect, test, vi } from "vitest";
import { InteractiveMode } from "../src/modes/interactive/interactive-mode.ts";

function createSettingsManager(warnings: { anthropicExtraUsage?: boolean } = {}) {
  return {
    getWarnings: vi.fn<() => { anthropicExtraUsage?: boolean }>().mockReturnValue(warnings),
  };
}

function createModelRuntime(credential: { type: "oauth" } | undefined, apiKey?: string) {
  return {
    checkAuth: vi.fn<() => Promise<{ type: "oauth" } | undefined>>().mockResolvedValue(credential),
    getAuth: vi
      .fn<() => Promise<{ auth: { apiKey: string } } | undefined>>()
      .mockResolvedValue(apiKey ? { auth: { apiKey } } : undefined),
  };
}

type MaybeWarnThis = {
  anthropicSubscriptionWarningShown: boolean;
  settingsManager: ReturnType<typeof createSettingsManager>;
  session: { modelRuntime: ReturnType<typeof createModelRuntime> };
  setStartupDiagnostic(diagnostic: {
    id: string;
    severity: "warning";
    summary: string;
    detail: string;
    action: { id: string; label: string };
  }): void;
};

const interactivePrototype = InteractiveMode.prototype as unknown as {
  maybeWarnAboutAnthropicSubscriptionAuth(
    this: MaybeWarnThis,
    model?: { provider: string },
  ): Promise<void>;
};

describe("InteractiveMode.maybeWarnAboutAnthropicSubscriptionAuth", () => {
  test("warns once when Anthropic subscription auth is detected", async () => {
    const modelRuntime = createModelRuntime(undefined, "sk-ant-oat01-test");
    const fakeThis: MaybeWarnThis = {
      anthropicSubscriptionWarningShown: false,
      settingsManager: createSettingsManager(),
      session: { modelRuntime },
      setStartupDiagnostic: vi.fn<() => void>(),
    };

    await interactivePrototype.maybeWarnAboutAnthropicSubscriptionAuth.call(fakeThis, {
      provider: "anthropic",
    });
    await interactivePrototype.maybeWarnAboutAnthropicSubscriptionAuth.call(fakeThis, {
      provider: "anthropic",
    });

    // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
    expect(fakeThis.setStartupDiagnostic).toHaveBeenCalledTimes(1);
    expect(modelRuntime.getAuth).toHaveBeenCalledTimes(1);
  });

  test("warns when Anthropic OAuth is stored even if token refresh lookup would fail", async () => {
    const modelRuntime = createModelRuntime({ type: "oauth" });
    const fakeThis: MaybeWarnThis = {
      anthropicSubscriptionWarningShown: false,
      settingsManager: createSettingsManager(),
      session: { modelRuntime },
      setStartupDiagnostic: vi.fn<() => void>(),
    };

    await interactivePrototype.maybeWarnAboutAnthropicSubscriptionAuth.call(fakeThis, {
      provider: "anthropic",
    });

    // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
    expect(fakeThis.setStartupDiagnostic).toHaveBeenCalledTimes(1);
    expect(modelRuntime.getAuth).not.toHaveBeenCalled();
  });

  test("does not warn for non-Anthropic models", async () => {
    const modelRuntime = createModelRuntime(undefined);
    const fakeThis: MaybeWarnThis = {
      anthropicSubscriptionWarningShown: false,
      settingsManager: createSettingsManager(),
      session: { modelRuntime },
      setStartupDiagnostic: vi.fn<() => void>(),
    };

    await interactivePrototype.maybeWarnAboutAnthropicSubscriptionAuth.call(fakeThis, {
      provider: "openai",
    });

    // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
    expect(fakeThis.setStartupDiagnostic).not.toHaveBeenCalled();
    expect(modelRuntime.getAuth).not.toHaveBeenCalled();
  });

  test("does not warn when Anthropic extra usage warning is disabled", async () => {
    const modelRuntime = createModelRuntime(undefined);
    const fakeThis: MaybeWarnThis = {
      anthropicSubscriptionWarningShown: false,
      settingsManager: createSettingsManager({ anthropicExtraUsage: false }),
      session: { modelRuntime },
      setStartupDiagnostic: vi.fn<() => void>(),
    };

    await interactivePrototype.maybeWarnAboutAnthropicSubscriptionAuth.call(fakeThis, {
      provider: "anthropic",
    });

    // oxlint-disable-next-line typescript/unbound-method -- test spy/expect references must stay unbound: binding would break vitest spy identity
    expect(fakeThis.setStartupDiagnostic).not.toHaveBeenCalled();
    expect(modelRuntime.checkAuth).not.toHaveBeenCalled();
    expect(modelRuntime.getAuth).not.toHaveBeenCalled();
  });
});
